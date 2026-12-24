import Foundation

let recordLimit = 16_384

// Match only Foundation's single, empty-attributes run. Never look up
// archive classes, invoke an unarchiver, or search for a string mid-stream.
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

    private static func length(_ size: Int) -> [UInt8] {
        if size <= 127 { return [UInt8(size)] }
        return [0x81, UInt8(size & 255), UInt8(size >> 8)]
    }

    static func decode(_ archive: Data) -> String? {
        guard archive.count <= recordLimit else { return nil }
        let bytes = Array(archive)
        for mutable in [false, true] {
            let header = prefix(mutable: mutable)
            guard bytes.starts(with: header) else { continue }
            var rest = bytes.dropFirst(header.count)
            guard let tag = rest.first, rest.count >= 3 else { return nil }
            let size = tag == 0x81 ? Int(rest[rest.startIndex + 1]) + 256 * Int(rest[rest.startIndex + 2]) : Int(tag)
            let encoded = length(size)
            guard size <= recordLimit, rest.starts(with: encoded) else { return nil }
            rest = rest.dropFirst(encoded.count)
            guard rest.count >= size, let value = String(bytes: rest.prefix(size), encoding: .utf8) else { return nil }
            var trailer: [UInt8] = [0x86, 0x84, 2, 0x69, 0x49, 1] + length(value.utf16.count)
            trailer += [0x92, 0x84, 0x84, 0x84, 12] + "NSDictionary".utf8
            trailer += [0, mutable ? 0x95 : 0x94, 0x84, 1, 0x69, 0, 0x86, 0x86]
            return rest.dropFirst(size).elementsEqual(trailer) ? value : nil
        }
        return nil
    }
}

func allowedText(_ value: String) -> Bool {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, !value.utf8.contains(0), !value.contains("\u{fffc}"),
          !value.localizedCaseInsensitiveContains("file://") else { return false }
    // Also suppress filename-only messages from senders with missing attachment metadata.
    return !trimmed.hasPrefix("/") && !trimmed.hasPrefix("~/") &&
        trimmed.range(of: #"\.[A-Za-z0-9]{1,16}\z"#, options: .regularExpression) == nil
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
