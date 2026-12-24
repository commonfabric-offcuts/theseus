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

    // A new run can introduce a dictionary or refer to one already written.
    // Foundation assigns different type references for mutable class chains.
    // Attribute values stay opaque. Only consume the dictionary envelope.
    private static func dictionary(_ tail: inout ArraySlice<UInt8>, first: Bool,
                                   mutable: Bool, runType: UInt8) -> Bool {
        var header: [UInt8] = [0x92, 0x84]
        if first {
            header += [0x84, 0x84, 12] + "NSDictionary".utf8
            header += [0, mutable ? 0x95 : 0x94, 0x84, 1, 0x69]
        } else {
            header += [runType + 1, runType + 2]
        }
        guard tail.starts(with: header) else { return false }
        tail = tail.dropFirst(header.count)
        guard let count = tail.popFirst(), count <= 127 else { return false }
        if count == 0 { return tail.popFirst() == 0x86 }
        guard tail.first == 0x92 else { return false }
        // A dictionary ends immediately before another run or the outer
        // terminator. Its last value ends an object or references an earlier one.
        for end in tail.indices where tail[end] == 0x86 {
            let next = end + 1
            guard next < tail.endIndex,
                  tail[next] == runType || (next == tail.endIndex - 1 && tail[next] == 0x86) else { continue }
            guard end - tail.startIndex >= Int(count) * 4,
                  tail[end - 1] == 0x86 || tail[end - 1] >= 0x92 else { return false }
            tail = tail[next...]
            return true
        }
        return false
    }

    private static func completeRuns(_ attributes: ArraySlice<UInt8>, mutable: Bool, length: Int) -> Bool {
        let start: [UInt8] = [0x86, 0x84, 2, 0x69, 0x49]
        let runType: UInt8 = mutable ? 0x99 : 0x97
        guard attributes.starts(with: start),
              Data(attributes).range(of: Data("__kIMFileTransferGUIDAttributeName".utf8)) == nil else { return false }
        var tail = attributes.dropFirst(start.count)
        var remaining = length
        var dictionaries = 0
        while remaining > 0 {
            guard let id = readSize(&tail), id > 0, id <= dictionaries + 1,
                  let units = readSize(&tail), units > 0, units <= remaining else { return false }
            if id > dictionaries {
                guard dictionary(&tail, first: dictionaries == 0, mutable: mutable, runType: runType) else { return false }
                dictionaries += 1
            }
            remaining -= units
            if remaining > 0 && tail.popFirst() != runType { return false }
        }
        return tail.elementsEqual([0x86])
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

struct Event: Codable {
    let v: Int
    let guid: String
    let alias: String
    let generation: Int64
    let sent_ms: Int64
    let text: String

    func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let bytes = try encoder.encode(self)
        try require(bytes.count <= recordLimit && v == 1 && validGUID(guid) && validAlias(alias)
                    && generation > 0 && sent_ms > 0 && allowedText(text), .invalidRecord)
        return bytes
    }

    static func verify(_ data: Data, id: String) throws -> Event {
        guard data.count <= recordLimit, let e = try? JSONDecoder().decode(Event.self, from: data),
              e.guid == id, try e.encoded() == data else { throw Fault.invalidRecord }
        return e
    }
}
