import CryptoKit
import Darwin
import Foundation
import ImageIO
import SQLite3

private let mib = 1024 * 1024

// Separate from text policy. A trusted provider must attest the full opt-in
// list, the sender's agreement and original (not forwarded/quoted) media.
struct ImageGrant: Decodable, Equatable {
    let token, assistant, account, chat, identifier: String
    let participants: [String]
    let generation, since_ms, boundary: Int64
    let third_party_agreement: Bool

    func scope(_ event: Event, _ policy: Policy, _ row: Int64) -> String? {
        guard event.v == 1 || event.v == 2, !token.isEmpty, !assistant.isEmpty,
              third_party_agreement, account == policy.account, generation == event.generation,
              boundary >= 0, row > boundary, since_ms > 0, event.sent_ms > since_ms else { return nil }
        if event.v == 1 {
            guard event.alias == policy.alias, chat == policy.chat, identifier == policy.handle,
                  participants == [policy.handle] else { return nil }
            return hexHash(policy.handle)
        }
        guard let groups = policy.groups, let sender = event.from,
              let g = groups.first(where: { $0.alias == event.alias }),
              chat == g.chat, identifier == g.identifier, since_ms >= g.since_ms,
              g.members[sender] != nil, g.members.values.sorted() == participants,
              groups.filter({ $0.members == g.members }).count == 1 else { return nil }
        return g.digest
    }
}

// No installed entry point supplies this capability. Decoding must run in
// a separate bounded worker. Only the private sink may receive the pixels.
struct ImageChannel {
    let approval: (String, String) -> ImageGrant?
    // A filename alone cannot prove exclusive provenance. The provider
    // must attest this exact local file version for this GUID and no other.
    let original: (String, stat) -> Bool
    let decode: (Data, String, TimeInterval) throws -> Data
    let send: (Data) throws -> Void

    func stage(_ event: Event, _ row: Int64, _ policy: Policy, _ db: Database,
               _ dir: Directory, _ file: stat, _ data: Data, verify: () throws -> Void) throws {
        guard let grant = approval(event.alias, event.guid),
              let scope = grant.scope(event, policy, row) else { return }
        let deadline = ProcessInfo.processInfo.systemUptime + 5
        guard let images = try? collect(db, row, dir, event.guid, deadline, check: {
            try verify()
            try require(grant == approval(event.alias, event.guid) && ProcessInfo.processInfo.systemUptime < deadline)
        }) else { return }
        try verify()
        guard grant == approval(event.alias, event.guid),
              ProcessInfo.processInfo.systemUptime < deadline else { return }
        // The event hash binds the original sender, caption, route and GUID.
        // A private transport failure only loses the optional bundle.
        func sha(_ bytes: Data) -> String {
            SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        }
        let packet: [String: Any] = [
            "v": 1, "grant": grant.token, "assistant": grant.assistant, "scope": scope,
            "alias": event.alias, "guid": event.guid, "sent_ms": event.sent_ms,
            "generation": event.generation, "device": file.st_dev, "inode": file.st_ino,
            "event_sha256": sha(data), "sha256": images.map(sha),
            "images": images.map { $0.base64EncodedString() }
        ]
        try? send(canonical(packet))
        try verify()
    }

    private func collect(_ db: Database, _ row: Int64, _ dir: Directory, _ guid: String,
                         _ deadline: TimeInterval, check: () throws -> Void) throws -> [Data] {
        // Keep invalid or dangling joins in the count. A shared reference
        // cannot establish which chat the attachment came from.
        var items = [(String, String)]()
        try require(try db.scalar("""
            SELECT 1 FROM pragma_table_list WHERE schema='main' AND name='attachment'
              AND type='table' AND wr=0 AND NOT EXISTS (
                SELECT 1 FROM pragma_table_xinfo('attachment') WHERE lower(name)='rowid'
                AND (upper(type)<>'INTEGER' OR pk<>1 OR hidden<>0))
            """) == "1")
        try db.rows("""
            SELECT a.filename, a.mime_type FROM message_attachment_join j
            LEFT JOIN attachment a ON a.ROWID=j.attachment_id AND a.is_outgoing=0
              AND a.is_sticker=0 AND a.transfer_state=5
              AND NOT EXISTS (SELECT 1 FROM message_attachment_join other
                              WHERE other.attachment_id=j.attachment_id AND other.message_id IS NOT j.message_id)
              AND NOT EXISTS (SELECT 1 FROM attachment peer
                              WHERE peer.ROWID<>a.ROWID AND peer.filename=a.filename COLLATE NOCASE)
            WHERE j.message_id=CAST(? AS INTEGER) ORDER BY j.ROWID LIMIT 5
            """, [String(row)]) { result in
            guard items.count < 4, let name = string(result, 0, limit: 1024),
                  let mime = string(result, 1, limit: 32), imageTypes[mime] != nil,
                  !items.contains(where: { $0.0 == name }) else { throw Fault.invalidRecord }
            items.append((name, mime))
        }
        try require(!items.isEmpty)
        var input = 16 * mib, output = 8 * mib
        var images = [Data]()
        for (name, mime) in items {
            try check()
            let data = try localImage(dir, name, limit: min(8 * mib, input)) { version in
                try check()
                try require(original(guid, version))
            }
            input -= data.count
            let remaining = deadline - ProcessInfo.processInfo.systemUptime
            try require(remaining > 0)
            try check()
            let png = try decode(data, mime, remaining)
            try require(!png.isEmpty && png.count <= min(4 * mib, output))
            output -= png.count
            images.append(png)
        }
        return images
    }
}

private func localImage(_ dir: Directory, _ name: String, limit: Int, approve: (stat) throws -> Void) throws -> Data {
    let prefix = "~/Library/Messages/Attachments/"
    try require(name.hasPrefix(prefix) && !name.utf8.contains(0))
    let parts = name.dropFirst(prefix.count).components(separatedBy: "/")
    try require((1...12).contains(parts.count) && parts.allSatisfy {
        !$0.isEmpty && $0 != "." && $0 != ".." && $0.utf8.count <= 255
    })
    var parent = dup(dir.fd)
    defer { close(parent) }
    for component in ["Attachments"] + parts.dropLast() {
        let next = openat(parent, component, readFlags | O_DIRECTORY)
        close(parent)
        parent = next
        _ = try checkFD(parent, owner: dir.owner, group: nil, mode: 0o700, directory: true, messages: true)
    }
    let leaf = parts[parts.count - 1]
    var before = stat()
    try require(fstatat(parent, leaf, &before, AT_SYMLINK_NOFOLLOW) == 0 &&
                before.st_mode & S_IFMT == S_IFREG && before.st_flags & UInt32(SF_DATALESS) == 0 &&
                before.st_size > 0 && before.st_size <= limit)
    try approve(before)
    let fd = openat(parent, leaf, readFlags)
    defer { close(fd) }
    func check() throws {
        let info = try checkFD(fd, owner: dir.owner, group: nil, mode: 0o600, messages: true)
        try require(fileIdentity(info) == fileIdentity(before) && info.st_size == before.st_size &&
                    info.st_flags & UInt32(SF_DATALESS) == 0 && info.st_ctimespec.tv_sec == before.st_ctimespec.tv_sec &&
                    info.st_ctimespec.tv_nsec == before.st_ctimespec.tv_nsec)
    }
    try check()
    var data = Data(count: Int(before.st_size) + 1)
    let count = data.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
    try require(count == before.st_size)
    try check()
    data.count = count
    return data
}

private let imageTypes = ["image/jpeg": "public.jpeg", "image/png": "public.png", "image/heic": "public.heic"]

// Worker only. Draw into a new bitmap so source metadata never travels.
func normalizedImage(_ data: Data, _ mime: String) throws -> Data {
    guard let type = imageTypes[mime], data.count <= 8 * mib,
          let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
          CGImageSourceGetType(source) as String? == type, CGImageSourceGetCount(source) == 1,
          CGImageSourceGetStatus(source) == .statusComplete,
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let w = properties[kCGImagePropertyPixelWidth] as? Int,
          let h = properties[kCGImagePropertyPixelHeight] as? Int,
          (1...8192).contains(w), (1...8192).contains(h), w * h <= 32_000_000 else { throw Fault.invalidRecord }
    let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                    kCGImageSourceCreateThumbnailWithTransform: true,
                                    kCGImageSourceThumbnailMaxPixelSize: min(3072, max(w, h)),
                                    kCGImageSourceShouldCacheImmediately: true]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
          CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete,
          let space = CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
                              bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
          else { throw Fault.invalidRecord }
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    let output = NSMutableData()
    guard let pixels = ctx.makeImage(),
          let target = CGImageDestinationCreateWithData(output, "public.png" as CFString, 1, nil)
          else { throw Fault.invalidRecord }
    CGImageDestinationAddImage(target, pixels, nil)
    try require(CGImageDestinationFinalize(target) && output.length <= 4 * mib, .invalidRecord)
    return output as Data
}
