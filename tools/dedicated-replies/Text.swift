import Foundation

let recordLimit = 16_384

// Read only the leading NSString from a bounded Foundation typed stream.
// Never look up classes, unarchive objects or search for a string mid-stream.
enum PlainRun {
    private static func prefix(mutable: Bool) -> [UInt8] {
        var bytes: [UInt8] = [4, 11] + "streamtyped".utf8
        bytes += [0x81, 0xe8, 3, 0x84, 1, 0x40, 0x84]
        func type(_ name: String, version: UInt8 = 0) {
            bytes += [0x84, 0x84, UInt8(name.utf8.count)] + name.utf8 + [version]
        }
        if mutable { type("NSMutableAttributedString") }
        type("NSAttributedString")
        type("NSObject")
        bytes += [0x85, 0x92, 0x84]
        if mutable { type("NSMutableString", version: 1) }
        type("NSString", version: 1)
        bytes += [mutable ? 0x95 : 0x94, 0x84, 1, 0x2b]
        return bytes
    }

    private static func readSize(_ bytes: inout ArraySlice<UInt8>) -> Int? {
        guard let tag = bytes.popFirst() else { return nil }
        if tag <= 127 { return Int(tag) }
        guard tag == 0x81, let low = bytes.popFirst(), let high = bytes.popFirst() else { return nil }
        let n = Int(low) + 256 * Int(high)
        return (128...recordLimit).contains(n) ? n : nil
    }

    // Verify each declared key/value before consuming the dictionary end.
    // The two one-byte reference spaces start after the known class chain.
    // Unknown layouts fail closed. No class lookup or object decoding occurs.
    private struct Fields {
        enum Value { case string(String), other }
        var tail: ArraySlice<UInt8>
        let mutable: Bool
        var runType: UInt8 { mutable ? 0x99 : 0x97 }
        var rootClass: UInt8 { mutable ? 0x95 : 0x94 }
        var stringClass: UInt8 { runType - 1 }

        // Class, instance and numeric encoding references share one sequence.
        // Only completed values may be referenced as dictionary entries.
        var nextObject: Int
        var classes: [Int: String] = [:]
        var values: [Int: Value] = [:]
        var encodings: [Int: String] = [:]
        var symbols: [Int: String] = [:]
        var nextSymbol: Int

        init(_ bytes: ArraySlice<UInt8>, mutable: Bool) {
            tail = bytes
            self.mutable = mutable
            let run = mutable ? 0x99 : 0x97
            nextObject = run + 2 // First dictionary instance and class.
            nextSymbol = run + 3 // iI, NSDictionary and i.
            symbols[run + 2] = "i"
            classes[run - 1] = "NSString"
        }

        mutating func byte() throws -> UInt8 {
            guard let b = tail.popFirst() else { throw Fault.invalidRecord }
            return b
        }

        mutating func expect(_ tag: UInt8) throws {
            guard try byte() == tag else { throw Fault.invalidRecord }
        }

        mutating func string() throws -> String {
            guard let size = readSize(&tail), size <= tail.count,
                  let text = String(bytes: tail.prefix(size), encoding: .utf8) else { throw Fault.invalidRecord }
            tail = tail.dropFirst(size)
            return text
        }

        mutating func symbol() throws -> String {
            let tag = try byte()
            if tag != 0x84 {
                guard let name = symbols[Int(tag)] else { throw Fault.invalidRecord }
                return name
            }
            let name = try string()
            guard !symbols.values.contains(name) else { throw Fault.invalidRecord }
            symbols[nextSymbol] = name
            nextSymbol += 1
            return name
        }

        mutating func className() throws -> String {
            let tag = try byte()
            if tag != 0x84 {
                guard let name = classes[Int(tag)] else { throw Fault.invalidRecord }
                return name
            }
            let name = try symbol()
            guard ["NSNumber", "NSDate", "NSURL"].contains(name),
                  !classes.values.contains(name) else { throw Fault.invalidRecord }
            classes[nextObject] = name
            nextObject += 1
            try expect(0)
            if name == "NSNumber" {
                try expect(0x84)
                guard try symbol() == "NSValue" else { throw Fault.invalidRecord }
                try expect(0)
                nextObject += 1
            }
            try expect(rootClass)
            return name
        }

        mutating func numberType() throws -> String {
            guard try symbol() == "*" else { throw Fault.invalidRecord }
            let tag = try byte()
            if tag != 0x84 {
                guard let type = encodings[Int(tag)] else { throw Fault.invalidRecord }
                return type
            }
            let type = try symbol()
            encodings[nextObject] = type
            nextObject += 1
            return type
        }

        mutating func scalar(_ type: String) throws {
            guard ["c", "i", "q", "Q", "f", "d"].contains(type), try symbol() == type else { throw Fault.invalidRecord }
            // A character is one raw byte, even when its value matches a numeric tag.
            if type == "c" {
                _ = try byte()
                return
            }
            let tag = try byte()
            let size: Int
            switch tag {
            case 0x81: size = 2
            case 0x82: size = 4
            case 0x83 where type == "d": size = 8
            case 0x83 where type == "f": size = 4
            case 0x87 where type == "q" || type == "Q": size = 8 // Foundation's wide integer
            case 0...127, 0x92...0xff: size = 0
            default: throw Fault.invalidRecord
            }
            guard size <= tail.count else { throw Fault.invalidRecord }
            tail = tail.dropFirst(size)
        }

        mutating func object(stringOnly: Bool = false) throws -> Value {
            try expect(0x92) // shared @ type
            let tag = try byte()
            if tag != 0x84 {
                guard let value = values[Int(tag)] else { throw Fault.invalidRecord }
                if stringOnly, case .other = value { throw Fault.invalidRecord }
                return value
            }
            let id = nextObject
            nextObject += 1
            let name = try className()
            // A URL may contain one string, never another URL or an object graph.
            guard !stringOnly || name == "NSString" else { throw Fault.invalidRecord }
            var value = Value.other
            switch name {
            case "NSString":
                try expect(stringClass) // shared + type
                value = .string(try string())
            case "NSNumber":
                let type = try numberType()
                try scalar(type)
            case "NSDate":
                try scalar("d")
            case "NSURL":
                guard try symbol() == "c" else { throw Fault.invalidRecord }
                try expect(0) // no base URL
                _ = try object(stringOnly: true)
            default: throw Fault.invalidRecord
            }
            try expect(0x86)
            values[id] = value
            return value
        }

        mutating func dictionary(first: Bool) throws {
            var header: [UInt8] = [0x92, 0x84]
            if first {
                header += [0x84, 0x84, 12] + "NSDictionary".utf8
                header += [0, rootClass, 0x84, 1, 0x69]
            } else {
                header += [runType + 1, runType + 2]
                nextObject += 1
            }
            guard tail.starts(with: header) else { throw Fault.invalidRecord }
            tail = tail.dropFirst(header.count)
            let count = try byte()
            guard count <= 127 else { throw Fault.invalidRecord }
            var keys = Set<String>()
            for _ in 0..<Int(count) {
                guard case .string(let key) = try object(stringOnly: true), !key.isEmpty,
                      keys.insert(key).inserted else { throw Fault.invalidRecord }
                _ = try object()
            }
            try expect(0x86)
        }
    }

    private static func completeRuns(_ attributes: ArraySlice<UInt8>, mutable: Bool, length: Int) -> Bool {
        let start: [UInt8] = [0x86, 0x84, 2, 0x69, 0x49]
        guard attributes.starts(with: start) else { return false }
        var fields = Fields(attributes.dropFirst(start.count), mutable: mutable)
        var remaining = length
        var dictionaries = 0
        while remaining > 0 {
            guard let id = readSize(&fields.tail), id > 0, id <= dictionaries + 1,
                  let units = readSize(&fields.tail), units > 0, units <= remaining else { return false }
            if id > dictionaries {
                do { try fields.dictionary(first: dictionaries == 0) }
                catch { return false }
                dictionaries += 1
            }
            remaining -= units
            if remaining > 0 && fields.tail.popFirst() != fields.runType { return false }
        }
        return fields.tail.elementsEqual([0x86])
    }

    static func decode(_ archive: Data) -> String? {
        guard archive.count <= recordLimit else { return nil }
        let bytes = Array(archive)
        for mutable in [false, true] {
            let header = prefix(mutable: mutable)
            guard bytes.starts(with: header) else { continue }
            var rest = bytes.dropFirst(header.count)
            guard let size = readSize(&rest), rest.count >= size,
                  let value = String(bytes: rest.prefix(size), encoding: .utf8) else { return nil }
            guard completeRuns(rest.dropFirst(size), mutable: mutable, length: value.utf16.count) else { return nil }
            return value
        }
        return nil
    }
}

func allowedText(_ value: String) -> Bool {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, !value.utf8.contains(0), !value.unicodeScalars.contains("\u{fffc}"),
          !value.localizedCaseInsensitiveContains("file://") else { return false }
    guard !trimmed.hasPrefix("/"), !trimmed.hasPrefix("~/") else { return false }
    // Missing attachment metadata can leave only the filename. A final
    // decimal, version, domain or period in prose is not a file extension.
    let files = #"(?i)(?:\A|[/\\])[^/\\\r\n]{1,255}\.(?:heic|heif|jpg|jpeg|png|gif|webp|tiff?|bmp|svg|dng|avif|mov|mp4|m4v|avi|mp3|wav|m4[abr]|caf|amr|aif[fc]?|aac|flac|alac|ogg|oga|opus|wma|ac3|pdf|docx?|xlsx?|pptx?|rtf|txt|pages|numbers|key|csv|vcf|ics|zip|gz|dmg|pkg)\z"#
    return trimmed.range(of: files, options: .regularExpression) == nil
}

let reactions = ["love", "like", "dislike", "laugh", "emphasize", "question", "emoji"]

struct Event: Decodable {
    let v: Int
    let guid: String
    let alias: String
    let from: String?
    let generation: Int64
    let sent_ms: Int64
    var text: String?
    var kind: String?
    var target_guid: String?
    var target_from_me: Bool?
    var target_sent_ms: Int64?
    var target_digest: String?
    var reaction: String?
    var emoji: String?
    var removed: Bool?
    var digest: String?
    var read_ms: Int64?

    var expiryAnchor: Int64 { read_ms ?? sent_ms }
    var groupAlias: String { from == nil ? "" : alias }

    func encoded() throws -> Data {
        func hashOK(_ value: String?) -> Bool {
            value?.range(of: #"\A[0-9a-f]{64}\z"#, options: .regularExpression) != nil
        }
        try require(validGUID(guid) && validAlias(alias) && generation > 0 && sent_ms > 0 &&
                    (from.map { validAlias($0) && $0 != alias } ?? true), .invalidRecord)
        var fields: [String: Any] = ["v": v, "guid": guid, "alias": alias,
                                     "generation": generation, "sent_ms": sent_ms]
        switch v {
        case 1, 2:
            guard (v == 2) == (from != nil), let text, allowedText(text) else { throw Fault.invalidRecord }
            fields["text"] = text
            if let from { fields["from"] = from }
        case 3:
            guard kind == "tapback", let target_guid, validGUID(target_guid), target_guid != guid,
                  let target_from_me, let target_sent_ms, target_sent_ms > 0,
                  target_from_me ? hashOK(target_digest) : target_digest == nil,
                  let removed, let reaction, reactions.contains(reaction),
                  reaction == "emoji" ? (emoji.map { $0.count == 1 && $0.utf8.count <= 16 } ?? false)
                                      : emoji == nil else { throw Fault.invalidRecord }
            fields["kind"] = "tapback"
            fields["from"] = from as Any
            fields["target_guid"] = target_guid
            fields["target_sent_ms"] = target_sent_ms
            fields["target_from_me"] = target_from_me
            fields["target_digest"] = target_digest as Any
            fields["reaction"] = reaction
            fields["emoji"] = emoji as Any
            fields["removed"] = removed
        case 4:
            guard kind == "read", from == nil, let read_ms, read_ms >= sent_ms,
                  let digest, hashOK(digest) else { throw Fault.invalidRecord }
            fields["kind"] = "read"
            fields["read_ms"] = read_ms
            fields["digest"] = digest
        default: throw Fault.invalidRecord
        }
        let bytes = try canonical(fields)
        try require(bytes.count <= recordLimit, .invalidRecord)
        return bytes
    }

    static func verify(_ data: Data, id: String) throws -> Event {
        guard data.count <= recordLimit, let e = try? JSONDecoder().decode(Event.self, from: data),
              e.guid == id, try e.encoded() == data else { throw Fault.invalidRecord }
        return e
    }
}
