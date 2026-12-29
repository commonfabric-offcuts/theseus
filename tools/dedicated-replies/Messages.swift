import Darwin
import Foundation
import SQLite3

private let epochMS: Int64 = 978_307_200_000

private func bytes(_ row: OpaquePointer, _ column: Int32, limit: Int) -> Data? {
    let size = Int(sqlite3_column_bytes(row, column))
    guard size > 0, size <= limit, let pointer = sqlite3_column_blob(row, column) else { return nil }
    return Data(bytes: pointer, count: size)
}

private func string(_ row: OpaquePointer, _ column: Int32, limit: Int) -> String? {
    guard sqlite3_column_type(row, column) == SQLITE_TEXT,
          let raw = bytes(row, column, limit: limit) else { return nil }
    return String(data: raw, encoding: .utf8)
}

// Closing a second descriptor for a database or SHM file can release
// SQLite's process-wide POSIX locks. Hold the pins for the full snapshot.
private final class StoreFile {
    let fd: Int32
    let identity: String

    init(_ fd: Int32) throws {
        self.fd = fd
        do {
            identity = try fileIdentity(checkFD(fd, owner: geteuid(), group: nil, mode: 0o600, messages: true))
        } catch {
            close(fd)
            throw error
        }
    }

    deinit { close(fd) }
}

final class Messages {
    private let dir: Directory
    private let db: Database
    private let pins: [String: StoreFile]
    private let extra: String
    private let hasDisplayName: Bool
    private var approvedRows = [Int64: GroupPolicy]()
    let identity: String
    let high: Int64

    init(_ paths: Locations) throws {
        dir = try Directory(paths.home + "/Library/Messages", owner: geteuid(), mode: 0o700, messages: true)
        var files = [String: StoreFile]()
        for name in ["chat.db", "chat.db-wal", "chat.db-shm", "chat.db-journal"] {
            if let fd = try dir.openFile(name) { files[name] = try StoreFile(fd) }
        }
        guard let main = files["chat.db"] else { throw Fault.access }
        // In WAL mode, require the writer to have initialized both sidecars.
        // Do not create them or use immutable=1, which can miss committed rows.
        var versions = [UInt8](repeating: 0, count: 2)
        try require(pread(main.fd, &versions, 2, 18) == 2, .access)
        if versions.contains(2) {
            try require(files["chat.db-wal"] != nil && files["chat.db-shm"] != nil, .access)
        }
        pins = files
        identity = main.identity
        db = try Database(paths.dbPath, readOnly: true)
        (extra, hasDisplayName) = try Self.validate(db)
        guard let value = try db.scalar("SELECT coalesce(max(ROWID),0) FROM message"),
              let maxID = Int64(value), maxID >= 0 else { throw Fault.unsupportedSchema }
        high = maxID
        try recheck()
    }

    func recheck() throws {
        try dir.recheck()
        for (name, pin) in pins {
            _ = try checkFD(pin.fd, owner: geteuid(), group: nil, mode: 0o600, messages: true)
            var info = stat()
            try require(fstatat(dir.fd, name, &info, AT_SYMLINK_NOFOLLOW) == 0 &&
                        fileIdentity(info) == pin.identity, .replacedStore)
        }
    }

    private static func validate(_ db: Database) throws -> (String, Bool) {
        let required = [
            "message": "guid service account_guid handle_id date is_from_me associated_message_type date_edited date_retracted cache_has_attachments item_type is_system_message text attributedbody",
            "chat": "guid chat_identifier service_name style",
            "handle": "id service",
            "chat_handle_join": "chat_id handle_id",
            "chat_message_join": "chat_id message_id",
            "message_attachment_join": "message_id attachment_id"
        ]
        var extra = ""
        var displayName = false
        for (table, list) in required {
            let kind = try db.scalar("SELECT type FROM pragma_table_list WHERE schema='main' AND name=? AND wr=0", [table])
            try require(kind == "table", .unsupportedSchema)
            // Metadata qualification and body extraction must address the same
            // unique row. A user-defined ROWID can shadow SQLite's row key.
            if ["message", "chat", "handle"].contains(table) {
                let shadow = try db.scalar("""
                    SELECT 1 FROM pragma_table_xinfo(?) WHERE lower(name)='rowid' AND
                        (upper(type)<>'INTEGER' OR pk<>1 OR hidden<>0 OR
                         EXISTS(SELECT 1 FROM pragma_index_list(?) WHERE origin='pk'))
                    """, [table, table])
                try require(shadow == nil, .unsupportedSchema)
            }
            var columns = Set<String>()
            try db.rows("SELECT lower(name) FROM pragma_table_xinfo(?) WHERE hidden=0", [table]) { row in
                columns.insert(String(cString: sqlite3_column_text(row, 0)))
            }
            try require(Set(list.components(separatedBy: " ")).isSubset(of: columns), .unsupportedSchema)
            if table == "chat" { displayName = columns.contains("display_name") }
            if table == "message" {
                for flag in ["is_deleted", "is_audio_message", "is_spam", "is_service_message", "is_corrupt"]
                    where columns.contains(flag) { extra += " AND m.\(flag)=0" }
                for field in ["balloon_bundle_id", "associated_message_guid", "payload_data"]
                    where columns.contains(field) { extra += " AND m.\(field) IS NULL" }
            }
        }
        return (extra, displayName)
    }

    // Read only chat and handle metadata. The approved ROWIDs below are valid
    // only in this snapshot, which is also used for sender and body checks.
    func discover(_ policy: Policy, now: Int64) throws -> [String: Candidate] {
        let approved = Dictionary(uniqueKeysWithValues: (policy.groups ?? []).map { ($0.digest, $0) })
        var candidates = [String: Candidate]()
        let name = hasDisplayName ? "c.display_name" : "NULL"
        try db.rows("""
            SELECT c.ROWID, c.guid, c.chat_identifier, \(name)
            FROM chat c WHERE c.style=43 AND c.service_name COLLATE BINARY='iMessage'
              AND EXISTS (SELECT 1 FROM chat_handle_join j JOIN handle h ON h.ROWID=j.handle_id
                          WHERE j.chat_id=c.ROWID AND h.id COLLATE BINARY=?)
            """, [policy.handle]) { row in
            let id = sqlite3_column_int64(row, 0)
            guard let chat = string(row, 1, limit: 265), let identifier = string(row, 2, limit: 254),
                  GroupPolicy.validChat(chat, identifier) else { return }
            var handles = [String]()
            var seen = Set<String>()
            var valid = true
            // A left join preserves dangling links, which must reject the entire chat.
            try db.rows("""
                SELECT CASE WHEN h.service COLLATE BINARY='iMessage' THEN h.id END
                FROM chat_handle_join j LEFT JOIN handle h ON h.ROWID=j.handle_id
                WHERE j.chat_id=CAST(? AS INTEGER)
                """, [String(id)]) { link in
                guard valid, let handle = string(link, 0, limit: 254),
                      seen.insert(handle.lowercased()).inserted else { valid = false; return }
                if handle == policy.account { return }
                guard GroupPolicy.validHandle(handle) else { valid = false; return }
                handles.append(handle)
            }
            guard valid, handles.count >= 2, handles.contains(policy.handle) else { return }
            handles.sort()
            let key = GroupPolicy.key(chat, handles)
            let item = Candidate(digest: key, display_name: string(row, 3, limit: recordLimit),
                                 first_seen_ms: now, guid: chat, identifier: identifier, members: handles)
            candidates[key] = item
            if let group = approved[key], group.chat == chat, group.identifier == identifier,
               group.members.values.sorted() == handles {
                approvedRows[id] = group
            }
        }
        return candidates
    }

    // No body columns participate in the boundary scan or the eligibility query.
    // Both queries and extraction share the same read-only snapshot.
    func batch(after cursor: Int64) throws -> [Int64] {
        var ids: [Int64] = []
        try db.rows("SELECT ROWID FROM message WHERE ROWID > CAST(? AS INTEGER) ORDER BY ROWID LIMIT 64",
                    [String(cursor)]) { ids.append(sqlite3_column_int64($0, 0)) }
        return ids
    }

    func event(row id: Int64, state: Checkpoint, policy: Policy, now: Int64,
               beforeRead: () throws -> Void) throws -> Event? {
        guard id > state.cursor, id <= high else { return nil }
        let arguments = [String(id), policy.account, policy.chat, policy.handle, policy.handle]
        var eligible: (String, Int64, String, String?)?
        try db.rows("""
            SELECT m.guid,m.date,c.style,h.id,c.ROWID FROM message m
            JOIN handle h ON h.ROWID=m.handle_id
            JOIN chat_message_join j ON j.message_id=m.ROWID
            JOIN chat c ON c.ROWID=j.chat_id
            JOIN chat_handle_join k ON k.chat_id=c.ROWID AND k.handle_id=h.ROWID
            WHERE m.ROWID=CAST(? AS INTEGER)
              AND m.service COLLATE BINARY='iMessage' AND m.is_from_me=0
              AND m.account_guid COLLATE BINARY=?
              AND c.service_name COLLATE BINARY='iMessage' AND h.service COLLATE BINARY='iMessage'
              AND (SELECT count(*) FROM chat_message_join WHERE message_id=m.ROWID)=1
              AND ((c.style=45 AND c.guid COLLATE BINARY=?
                    AND c.chat_identifier COLLATE BINARY=? AND h.id COLLATE BINARY=?
                    AND (SELECT count(*) FROM chat_handle_join WHERE chat_id=c.ROWID)=1)
                   OR c.style=43)
              AND m.associated_message_type=0 AND m.date_edited=0 AND m.date_retracted=0
              AND typeof(m.cache_has_attachments)='integer' AND m.item_type=0 AND m.is_system_message=0
              AND typeof(m.guid)='text' AND length(CAST(m.guid AS BLOB))=36 AND typeof(m.date)='integer'
              \(extra)
            """, arguments) { row in
                let ns = sqlite3_column_int64(row, 1)
                let sent = ns / 1_000_000 + epochMS
                guard ns > 0, sent > state.activation, sent > now - retentionMS,
                      let raw = bytes(row, 0, limit: 36), let guid = String(data: raw, encoding: .utf8),
                      validGUID(guid) else { return }
                if sqlite3_column_int(row, 2) == 43 {
                    guard let group = approvedRows[sqlite3_column_int64(row, 4)],
                          let start = state.groups?[group.digest], id > start.boundary, sent > start.activation,
                          let handle = string(row, 3, limit: 254),
                          let sender = group.members.first(where: { handle == $0.value }) else { return }
                    eligible = (guid, sent, group.alias, sender.key)
                } else {
                    eligible = (guid, sent, policy.alias, nil)
                }
                if sent > now {
                    if sent <= now + 5000 { throw Fault.early }
                    eligible = nil
                }
            }
        guard let (guid, sent, alias, sender) = eligible else { return nil }

        try beforeRead()
        var body: String?
        try db.rows("""
            SELECT CAST(m.text AS BLOB), m.attributedBody,
                   m.cache_has_attachments<>0 OR EXISTS (
                       SELECT 1 FROM message_attachment_join WHERE message_id=m.ROWID)
            FROM message m WHERE m.ROWID=CAST(? AS INTEGER)
              AND (m.text IS NULL OR (typeof(m.text)='text' AND length(CAST(m.text AS BLOB))<=\(recordLimit)))
              AND (m.attributedBody IS NULL OR (typeof(m.attributedBody)='blob' AND length(m.attributedBody)<=\(recordLimit)))
            """, [String(id)], skipOversize: true) { row in
                var hasAttachment = sqlite3_column_int(row, 2) != 0
                func caption(_ value: String) -> String {
                    guard value.unicodeScalars.contains("\u{fffc}") else { return value }
                    hasAttachment = true
                    var words = value
                    words.unicodeScalars.removeAll { $0 == "\u{fffc}" }
                    return words
                }

                let hasPlain = sqlite3_column_type(row, 0) != SQLITE_NULL
                var text = ""
                if hasPlain && sqlite3_column_bytes(row, 0) > 0 {
                    guard let raw = bytes(row, 0, limit: recordLimit),
                          let value = String(data: raw, encoding: .utf8) else { return }
                    text = caption(value)
                }
                // Before substituting a placeholder, check for an attributed caption.
                // Validate the original UTF-16 run lengths before removing any objects.
                if text.isEmpty && sqlite3_column_type(row, 1) != SQLITE_NULL {
                    guard let archive = bytes(row, 1, limit: recordLimit),
                          let value = PlainRun.decode(archive) else { return }
                    text = caption(value)
                    if hasPlain && !hasAttachment { return } // Empty plain text without an attachment.
                }
                body = text.isEmpty && hasAttachment ? "[Attachment not shown]" : text
            }
        guard let body, allowedText(body) else { return nil }
        return Event(v: sender == nil ? 1 : 2, guid: guid, alias: alias, from: sender,
                     generation: policy.generation, sent_ms: sent, text: body)
    }
}
