import CryptoKit
import Foundation
import SQLite3

/// All statements are fixed by the reader. Keep filenames and SQLite errors out of diagnostics.
final class Database {
    private let handle: OpaquePointer
    private let contention: Fault

    init(_ path: String, readOnly: Bool) throws {
        let flags = (readOnly ? SQLITE_OPEN_READONLY : SQLITE_OPEN_READWRITE) | SQLITE_OPEN_URI | SQLITE_OPEN_NOFOLLOW
        let uri = URL(fileURLWithPath: path).absoluteString + (readOnly ? "?mode=ro" : "?mode=rw")
        var db: OpaquePointer?
        guard sqlite3_open_v2(uri, &db, flags, nil) == SQLITE_OK, let db else {
            sqlite3_close(db)
            throw Fault.access
        }
        handle = db
        contention = readOnly ? .busy : .database
        sqlite3_busy_timeout(db, 250)
        sqlite3_limit(db, SQLITE_LIMIT_LENGTH, 256 * 1024)
        try execute("PRAGMA trusted_schema=OFF")
        if readOnly {
            try require(sqlite3_db_readonly(db, "main") == 1, .access)
            try execute("PRAGMA query_only=ON")
            #if OFFLINE
            try installSyntheticGuard(db)
            #endif
            try execute("BEGIN")
        } else {
            try execute("PRAGMA synchronous=FULL")
            try execute("PRAGMA fullfsync=ON")
        }
    }

    deinit { sqlite3_close(handle) }

    func rows(_ sql: String, _ values: [String] = [], skipOversize: Bool = false,
              _ visit: (OpaquePointer) throws -> Void) throws {
        var stmt: OpaquePointer?
        let result = sqlite3_prepare_v2(handle, sql, -1, &stmt, nil)
        if result == SQLITE_BUSY || result == SQLITE_LOCKED { throw contention }
        guard result == SQLITE_OK, let stmt else {
            throw Fault.database
        }
        defer { sqlite3_finalize(stmt) }
        try require(sqlite3_bind_parameter_count(stmt) == values.count, .database)
        for (index, value) in values.enumerated() {
            let copy = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
            try require(sqlite3_bind_text(stmt, Int32(index + 1), value, -1, copy) == SQLITE_OK, .database)
        }
        while true {
            switch sqlite3_step(stmt) {
            case SQLITE_ROW: try visit(stmt)
            case SQLITE_DONE: return
            case SQLITE_TOOBIG where skipOversize: return
            case SQLITE_BUSY, SQLITE_LOCKED: throw contention
            default: throw Fault.database
            }
        }
    }

    func execute(_ sql: String, _ args: [String] = []) throws {
        try rows(sql, args) { _ in }
    }

    func scalar(_ sql: String, _ args: [String] = []) throws -> String? {
        var value: String?
        try rows(sql, args) { row in
            guard let result = sqlite3_column_text(row, 0) else { throw Fault.database }
            value = String(cString: result)
        }
        return value
    }
}

func hexHash(_ text: String) -> String {
    SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
}

struct GroupPolicy: Codable {
    let alias: String
    let chat: String
    let digest: String
    let identifier: String
    let members: [String: String]
    let since_ms: Int64

    static func key(_ chat: String, _ handles: [String]) -> String {
        hexHash(([chat] + handles.sorted()).joined(separator: "\n"))
    }

    static func validChat(_ chat: String, _ identifier: String) -> Bool {
        (1...254).contains(identifier.utf8.count) && identifier.utf8.allSatisfy { (33...126).contains($0) } &&
            chat.range(of: #"\A(?:iMessage|any);\+;[!-~]{1,254}\z"#, options: .regularExpression) != nil
    }

    // Exactly the sender's HANDLES formats. Never fold case for identity.
    static func validHandle(_ value: String) -> Bool {
        let handle = #"\A(?:\+[1-9][0-9]{1,14}|[A-Za-z0-9_+.'%-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\z"#
        return value.utf8.count <= 254 && value.utf8.allSatisfy { $0 < 128 } &&
            value.range(of: handle, options: .regularExpression) != nil
    }

    func valid(direct: Policy) -> Bool {
        since_ms > 0 && Self.validChat(chat, identifier) && members.count == 2 &&
            members.values.contains(direct.handle) && !members.values.contains(direct.account) &&
            Set(members.values.map { $0.lowercased() }).count == 2 &&
            members.allSatisfy { Self.validHandle($1) && $0 == "m-" + hexHash($1).prefix(12) } &&
            digest == Self.key(chat, Array(members.values)) && alias == "g-" + digest.prefix(12) &&
            alias != direct.alias && members[direct.alias] == nil
    }
}

enum Lapse: String, Codable {
    case catchUp = "catch-up"
    case skip
}

struct Policy: Codable {
    let enabled: Bool
    let generation: Int64
    let account: String
    let alias: String
    let chat: String
    let handle: String
    let host_uid: uid_t
    var groups: [GroupPolicy]?
    let lapse: Lapse?

    static func read(_ dir: Directory) throws -> Data {
        guard var data = try dir.read("policy.json", limit: recordLimit) else { throw Fault.invalidPolicy }
        if data.last == 10 { data.removeLast() }
        return data
    }

    static func load(_ dir: Directory, _ host: uid_t) throws -> (Policy, Data) {
        let data = try read(dir)
        guard let p = try? JSONDecoder().decode(Policy.self, from: data),
              p.generation > 0, p.generation <= 9_007_199_254_740_991, p.host_uid == host,
              !p.enabled || p.lapse != nil, validAlias(p.alias),
              // Match the same bytes as the binary chat GUID comparison in Messages.
              p.chat.utf8.elementsEqual(("iMessage;-;" + p.handle).utf8) ||
              p.chat.utf8.elementsEqual(("any;-;" + p.handle).utf8),
              [p.account, p.handle].allSatisfy({ !$0.isEmpty && $0.utf8.count <= 254 &&
                  $0.utf8.allSatisfy { $0 >= 33 && $0 <= 126 } }) else { throw Fault.invalidPolicy }
        var prior = ""
        for group in p.groups ?? [] {
            try require(group.alias > prior && group.valid(direct: p), .invalidPolicy)
            prior = group.alias
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        try require(try encoder.encode(p) == data, .invalidPolicy)
        return (p, data)
    }

    // Use the same canonical encoding as a pre-groups direct policy.
    func consentFingerprint() throws -> String {
        var consent = self
        consent.groups = nil
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return digest(try encoder.encode(consent))
    }
}

func validAlias(_ s: String) -> Bool {
    s.range(of: #"\A[a-z][a-z0-9-]{0,47}\z"#, options: .regularExpression) != nil
}

func validGUID(_ s: String) -> Bool {
    s.utf8.count == 36 && UUID(uuidString: s)?.uuidString == s
}

// These fields share the checkpoint's single SQLite row. An interrupted
// rename can leave either expiry visible, never a third one.
struct Renewal: Codable {
    let observed: Int64
    let pending: Int64
    let lapsed: Bool
}

struct FirstFault: Codable {
    let code: Fault
    let at_ms: Int64
}

struct GroupBoundary: Codable {
    // Only fresh approval can reset this flag. Ordinary text stays unchanged.
    var imagesStopped: Bool?
    let boundary: Int64
    let activation: Int64
    let identifier: String
}

// Resume below an unreadable bubble without losing an earlier text or
// opening an unbounded number of bodies during one lease.
struct ReadSearch: Codable {
    let highest: Int64
    let read: Int64
    let sent: Int64
    let row: Int64
}

struct Checkpoint: Codable {
    var generation: Int64
    var policy: String
    var store: String
    var activation: Int64
    var boundary: Int64
    var checked: Int64
    var cursor: Int64
    var high: Int64
    var active: Bool
    var renewal: Renewal?
    var first_fault: FirstFault?
    var groups: [String: GroupBoundary]?
    // Old checkpoints decode with nil and keep their text-only grant. Only
    // activation of a new generation installs a feedback cursor.
    var read_ns: Int64?
    var readSearch: ReadSearch?

    // Save with the same cursor and renewal pair. A retry keeps the original
    // boundary. A stop and re-approval between scans changes since_ms.
    @discardableResult
    mutating func reconcileGroups(_ policy: Policy) -> Set<String> {
        var continuing = Set<String>()
        var next = [String: GroupBoundary]()
        for group in policy.groups ?? [] {
            if let old = groups?[group.digest], old.activation == group.since_ms,
               old.identifier == group.identifier {
                next[group.digest] = old
                continuing.insert(group.alias)
            } else {
                next[group.digest] = GroupBoundary(boundary: cursor, activation: group.since_ms,
                                                   identifier: group.identifier)
            }
        }
        groups = next
        return continuing
    }

    static func stopped(generation: Int64, at now: Int64, first: FirstFault) -> Checkpoint {
        Checkpoint(generation: generation, policy: "", store: "", activation: 0,
                   boundary: 0, checked: now, cursor: 0, high: 0, active: false, first_fault: first)
    }

    func accepts(_ expiry: Int64, at now: Int64) -> Bool {
        guard checked > 0, checked <= now else { return false }
        if let renewal {
            return renewal.observed >= checked + leaseMS && renewal.observed <= renewal.pending &&
                renewal.pending <= now + leaseMS &&
                (expiry == renewal.observed || expiry == renewal.pending)
        }
        return expiry == checked + leaseMS
    }

    mutating func disable(_ fault: FirstFault) {
        active = false
        groups = nil
        renewal = nil
        if first_fault == nil {
            first_fault = fault
        }
    }
}

final class Ledger {
    let db: Database

    init(_ dir: Directory) throws {
        for suffix in ["-wal", "-shm", "-journal"] {
            if let file = try dir.openFile("state.sqlite3" + suffix) { close(file) }
        }
        guard let file = try dir.openFile("state.sqlite3", create: true) else { throw Fault.access }
        close(file)
        db = try Database(dir.path + "/state.sqlite3", readOnly: false)
        try db.execute("CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)")
        try db.execute("""
            CREATE TABLE IF NOT EXISTS events(guid TEXT PRIMARY KEY, hash TEXT NOT NULL,
                sent INTEGER NOT NULL, pending INTEGER NOT NULL, conflict INTEGER NOT NULL DEFAULT 0,
                prior_receipt TEXT NOT NULL, group_alias TEXT)
            """)
        // Old direct reservations have no group. Persist the alias in the
        // reservation itself, including across an exit before the file rename.
        if try db.scalar("SELECT 1 FROM pragma_table_info('events') WHERE name='group_alias'") == nil {
            try db.execute("ALTER TABLE events ADD COLUMN group_alias TEXT")
        }
        try db.execute("CREATE INDEX IF NOT EXISTS outstanding ON events(guid) WHERE pending=1")
    }

    func load() throws -> Checkpoint? {
        guard let value = try db.scalar("SELECT value FROM state WHERE id=1") else { return nil }
        return try JSONDecoder().decode(Checkpoint.self, from: Data(value.utf8))
    }

    func save(_ state: Checkpoint) throws {
        let value = try JSONEncoder().encode(state)
        try db.execute("INSERT OR REPLACE INTO state VALUES(1,?)", [String(decoding: value, as: UTF8.self)])
    }
}
