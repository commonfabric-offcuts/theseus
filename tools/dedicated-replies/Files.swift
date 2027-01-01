import Darwin
import Foundation
import CryptoKit

enum Fault: String, Error, Codable {
    case unsafePath, access, invalidPolicy, staleConsent, changedIdentity, database, replacedStore
    case cursorRegression, unsupportedSchema, invalidRecord, invalidReceipt, full, conflict, expired
    case paused, activated, ready, busy, early, lapsed
}

func require(_ ok: Bool, _ failure: Fault = .unsafePath) throws {
    if !ok { throw failure }
}

func digest(_ data: Data) -> String {
    Data(SHA256.hash(data: data)).base64EncodedString()
}

func canonical(_ value: Any) throws -> Data {
    try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])
}

func fileIdentity(_ info: stat) -> String {
    "\(info.st_dev):\(info.st_ino):\(info.st_birthtimespec.tv_sec):\(info.st_birthtimespec.tv_nsec)"
}

func checkFD(_ fd: Int32, owner: uid_t, group: gid_t?, mode: mode_t,
             directory: Bool = false, messages: Bool = false) throws -> stat {
    var s = stat()
    try require(fd >= 0 && fstat(fd, &s) == 0 && s.st_uid == owner &&
                (group == nil || s.st_gid == group) &&
                s.st_mode & S_IFMT == (directory ? S_IFDIR : S_IFREG) && (directory || s.st_nlink == 1))
    if messages && !directory {
        // Apple may set read bits on files inside its owner-only directory.
        try require(s.st_mode & 0o400 != 0 && s.st_mode & 0o022 == 0 && s.st_mode & 0o7111 == 0)
    } else {
        try require(s.st_mode & 0o7777 == mode)
    }
    // POSIX bits alone cannot exclude an extended ACL grant.
    if let acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED) {
        defer { acl_free(UnsafeMutableRawPointer(acl)) }
        var entry: acl_entry_t?
        var index = ACL_FIRST_ENTRY
        while acl_get_entry(acl, Int32(index.rawValue), &entry) == 0 {
            guard messages, let current = entry else { throw Fault.unsafePath }
            var tag = ACL_UNDEFINED_TAG
            try require(acl_get_tag_type(current, &tag) == 0 && tag == ACL_EXTENDED_DENY)
            index = ACL_NEXT_ENTRY
        }
    } else {
        try require(errno == ENOENT)
    }
    return s
}

let readFlags = O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC | O_NOCTTY

final class Directory {
    let path: String
    let owner: uid_t
    let group: gid_t?
    let mode: mode_t
    let messages: Bool
    let fd: Int32
    let identity: String
    var fileMode: mode_t { group == nil ? 0o600 : 0o640 }

    init(_ path: String, owner: uid_t, group: gid_t? = nil, mode: mode_t, messages: Bool = false) throws {
        self.path = path
        self.owner = owner
        self.group = group
        self.mode = mode
        self.messages = messages
        fd = open(path, readFlags | O_DIRECTORY)
        do {
            identity = try fileIdentity(checkFD(fd, owner: owner, group: group, mode: mode,
                                                directory: true, messages: messages))
        } catch {
            if fd >= 0 { close(fd) }
            throw error
        }
    }

    deinit { close(fd) }

    func recheck() throws {
        let current = try Directory(path, owner: owner, group: group, mode: mode, messages: messages)
        try require(current.identity == identity)
    }

    func openFile(_ name: String, create: Bool = false) throws -> Int32? {
        try require(!name.contains("/") && name != "." && name != ".." && !(messages && create))
        let file = openat(fd, name, readFlags | (create ? O_CREAT : 0), fileMode)
        if file < 0 && errno == ENOENT && !create { return nil }
        do {
            _ = try checkFD(file, owner: owner, group: group, mode: fileMode, messages: messages)
            return file
        } catch {
            if file >= 0 { close(file) }
            throw error
        }
    }

    func read(_ name: String, limit: Int) throws -> Data? {
        try snapshot(name, limit: limit)?.data
    }

    func snapshot(_ name: String, limit: Int) throws -> (data: Data, identity: String)? {
        guard let file = try openFile(name) else { return nil }
        defer { close(file) }
        var info = stat()
        try require(fstat(file, &info) == 0 && info.st_size <= limit)
        var data = Data(count: limit + 1)
        let n = data.withUnsafeMutableBytes { Darwin.read(file, $0.baseAddress, $0.count) }
        try require(n == info.st_size && n >= 0)
        data.count = n
        return (data, fileIdentity(info))
    }

    // Temporary files remain private until their contents have been synced.
    // RENAME_EXCL makes the complete record visible exactly once, without replacement.
    func publish(_ name: String, _ data: Data, replaceStatus: Bool = false,
                 beforeRename: ((stat) throws -> Void)? = nil) throws -> Bool {
        try require(owner == geteuid() && !name.contains("/") && (!replaceStatus || name == "status.json"))
        if let existing = try openFile(name) {
            close(existing)
            if !replaceStatus { return false }
        }
        let temp = ".writing-" + UUID().uuidString
        let file = openat(fd, temp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW_ANY | O_CLOEXEC, 0o600)
        try require(file >= 0, .access)
        defer { close(file); unlinkat(fd, temp, 0) }
        let count = data.withUnsafeBytes { Darwin.write(file, $0.baseAddress, $0.count) }
        try require(count == data.count && fchmod(file, fileMode) == 0 && fsync(file) == 0, .access)
        let info = try checkFD(file, owner: owner, group: group, mode: fileMode)
        try beforeRename?(info)
        let result = renameatx_np(fd, temp, fd, name, replaceStatus ? 0 : UInt32(RENAME_EXCL))
        if result != 0 && errno == EEXIST && !replaceStatus { return false }
        try require(result == 0 && fsync(fd) == 0, .access)
        return true
    }

    func remove(_ name: String) throws {
        guard let file = try openFile(name) else { return }
        defer { close(file) }
        try require(unlinkat(fd, name, 0) == 0 && fsync(fd) == 0, .access)
    }

    func names(limit: Int) throws -> [String] {
        let copy = openat(fd, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard copy >= 0, let dir = fdopendir(copy) else {
            if copy >= 0 { close(copy) }
            throw Fault.unsafePath
        }
        defer { closedir(dir) }
        var result: [String] = []
        while true {
            errno = 0
            guard let entry = readdir(dir) else {
                try require(errno == 0)
                return result
            }
            let name = withUnsafeBytes(of: entry.pointee.d_name) {
                String(validatingUTF8: $0.baseAddress!.assumingMemoryBound(to: CChar.self))
            }
            guard let name else { throw Fault.unsafePath }
            if name == "." || name == ".." { continue }
            try require(result.count < limit)
            result.append(name)
        }
    }
}

struct Locations {
    let home: String
    let spool: String
    let admin: uid_t
    let host: uid_t
    let group: gid_t
    var dbPath: String { home + "/Library/Messages/chat.db" }
    var privatePath: String { home + "/.theseus-replies" }

    func repliesDirectory() throws -> Directory {
        _ = try Directory(spool, owner: admin, group: group, mode: 0o750)
        return try Directory(spool + "/replies", owner: geteuid(), group: group, mode: 0o2750)
    }

    func receiptsDirectory() throws -> Directory {
        try Directory(spool + "/reply-acks", owner: host, group: group, mode: 0o2750)
    }
}

extension Directory {
    // Only called while holding the private single-reader lock.
    func cleanTemporary(_ name: String) throws -> Bool {
        guard name.hasPrefix(".writing-"), validGUID(String(name.dropFirst(9))) else { return false }
        let file = openat(fd, name, readFlags)
        try require(file >= 0)
        defer { close(file) }
        var info = stat()
        try require(fstat(file, &info) == 0 && (info.st_mode & 0o7777 == 0o600 || info.st_mode & 0o7777 == fileMode))
        _ = try checkFD(file, owner: geteuid(), group: group, mode: info.st_mode & 0o7777)
        try require(unlinkat(fd, name, 0) == 0, .access)
        return true
    }
}

extension Locations {
    // An older direct-only installation has no candidate directory. A present
    // but unsafe directory is never equivalent to an absent one.
    func candidatesDirectory(required: Bool) throws -> Directory? {
        let root = try Directory(spool, owner: admin, group: group, mode: 0o750)
        var info = stat()
        if !required && fstatat(root.fd, "candidates", &info, AT_SYMLINK_NOFOLLOW) != 0 && errno == ENOENT {
            return nil
        }
        return try Directory(spool + "/candidates", owner: geteuid(), group: group, mode: 0o2750)
    }
}

struct Candidate: Decodable {
    let digest: String
    let display_name: String?
    let first_seen_ms: Int64
    let guid: String
    let identifier: String
    let members: [String]

    func encoded() throws -> Data {
        try canonical(["digest": digest, "display_name": (display_name as Any?) ?? NSNull(), "first_seen_ms": first_seen_ms,
                       "guid": guid, "identifier": identifier, "members": members, "v": 1] as [String: Any])
    }

    // Presence follows the Messages snapshot independently of approval. Never
    // rewrite a continuing chat or reset first_seen_ms when the user taps Stop.
    static func sync(_ dir: Directory, _ current: [String: Candidate]) throws {
        var missing = current
        for name in try dir.names(limit: Int.max) {
            if try dir.cleanTemporary(name) { continue }
            try require(name.range(of: #"\A[0-9a-f]{64}\.json\z"#, options: .regularExpression) != nil)
            let key = String(name.dropLast(5))
            guard let item = current[key] else {
                try dir.remove(name)
                continue
            }
            // Discovery can outlive an interrupted pass and a clock correction.
            // The checkpoint and lease govern consent, never the file's age.
            guard let data = try dir.read(name, limit: recordLimit),
                  let original = try? JSONDecoder().decode(Self.self, from: data),
                  original.digest == key, original.guid == item.guid, original.members == item.members,
                  original.first_seen_ms > 0,
                  try original.encoded() == data else { throw Fault.invalidRecord }
            if original.identifier == item.identifier {
                missing[key] = nil
            } else {
                try dir.remove(name)
            }
        }
        for (key, item) in missing {
            var data = try item.encoded()
            if data.count > recordLimit, item.display_name != nil {
                // An optional, untrusted name must not crowd out the membership.
                data = try Candidate(digest: key, display_name: nil, first_seen_ms: item.first_seen_ms,
                                     guid: item.guid, identifier: item.identifier, members: item.members).encoded()
            }
            guard data.count <= recordLimit else { continue }
            try require(try dir.publish(key + ".json", data), .conflict)
        }
    }
}
