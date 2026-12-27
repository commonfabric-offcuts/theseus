import Darwin
import Foundation
import SQLite3

private let epochMS: Int64 = 978_307_200_000

private func bytes(_ row: OpaquePointer, _ column: Int32, limit: Int) -> Data? {
    let size = Int(sqlite3_column_bytes(row, column))
    guard size > 0, size <= limit, let pointer = sqlite3_column_blob(row, column) else { return nil }
    return Data(bytes: pointer, count: size)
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
        extra = try Self.validate(db)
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

    private static func validate(_ db: Database) throws -> String {
        let required = [
            "message": "guid service account_guid handle_id date is_from_me associated_message_type date_edited date_retracted cache_has_attachments item_type is_system_message text attributedbody",
            "chat": "guid chat_identifier service_name style",
            "handle": "id service",
            "chat_handle_join": "chat_id handle_id",
            "chat_message_join": "chat_id message_id",
            "message_attachment_join": "message_id attachment_id"
        ]
        var extra = ""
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
            if table == "message" {
                for flag in ["is_deleted", "is_audio_message", "is_spam", "is_service_message", "is_corrupt"]
                    where columns.contains(flag) { extra += " AND m.\(flag)=0" }
                for field in ["balloon_bundle_id", "associated_message_guid", "payload_data"]
                    where columns.contains(field) { extra += " AND m.\(field) IS NULL" }
            }
        }
        return extra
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
        var arguments = [String(id), policy.account, policy.chat, policy.handle, policy.handle]
        var groupFilter = "0"
        if let group = policy.group {
            // Count raw joins as well as distinct matches. A dangling third handle,
            // duplicate member or non-iMessage participant must disqualify the chat.
            groupFilter = """
                c.style=43 AND c.guid COLLATE BINARY=? AND c.chat_identifier COLLATE BINARY=?
                AND (SELECT count(*) FROM chat_handle_join WHERE chat_id=c.ROWID)=2
                AND (SELECT count(DISTINCT member.id COLLATE BINARY)
                     FROM chat_handle_join link JOIN handle member ON member.ROWID=link.handle_id
                     WHERE link.chat_id=c.ROWID AND member.service COLLATE BINARY='iMessage'
                       AND member.id COLLATE BINARY IN (?,?))=2
                """
            arguments += [group.chat, group.identifier]
            arguments += group.members.values
        }

        var eligible: (String, Int64, String, String?)?
        try db.rows("""
            SELECT m.guid,m.date,c.style,h.id FROM message m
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
                   OR (\(groupFilter)))
              AND m.associated_message_type=0 AND m.date_edited=0 AND m.date_retracted=0
              AND m.cache_has_attachments=0 AND m.item_type=0 AND m.is_system_message=0
              AND NOT EXISTS (SELECT 1 FROM message_attachment_join WHERE message_id=m.ROWID)
              AND typeof(m.guid)='text' AND length(CAST(m.guid AS BLOB))=36 AND typeof(m.date)='integer'
              \(extra)
            """, arguments) { row in
                let ns = sqlite3_column_int64(row, 1)
                let sent = ns / 1_000_000 + epochMS
                guard ns > 0, sent > state.activation, sent > now - retentionMS,
                      let raw = bytes(row, 0, limit: 36), let guid = String(data: raw, encoding: .utf8),
                      validGUID(guid) else { return }
                if sent > now {
                    if sent <= now + 5000 { throw Fault.early }
                    return
                }
                if sqlite3_column_int(row, 2) == 43 {
                    guard let group = policy.group, let handle = bytes(row, 3, limit: 254),
                          let sender = group.members.first(where: { handle.elementsEqual($0.value.utf8) })
                    else { return }
                    eligible = (guid, sent, group.alias, sender.key)
                } else {
                    eligible = (guid, sent, policy.alias, nil)
                }
            }
        guard let (guid, sent, alias, sender) = eligible else { return nil }

        try beforeRead()
        var body: String?
        try db.rows("""
            SELECT CASE WHEN typeof(text)='text' AND length(CAST(text AS BLOB))<=\(recordLimit)
                        AND (attributedBody IS NULL OR (typeof(attributedBody)='blob'
                            AND length(attributedBody)<=\(recordLimit)
                            AND instr(attributedBody,CAST('__kIMFileTransferGUIDAttributeName' AS BLOB))=0))
                        THEN CAST(text AS BLOB) END,
                   CASE WHEN text IS NULL AND typeof(attributedBody)='blob' AND length(attributedBody)<=\(recordLimit)
                        THEN attributedBody END
            FROM message WHERE ROWID=CAST(? AS INTEGER)
            """, [String(id)], skipOversize: true) { row in
                if let raw = bytes(row, 0, limit: recordLimit) {
                    body = String(data: raw, encoding: .utf8)
                } else if let archive = bytes(row, 1, limit: recordLimit) {
                    body = PlainRun.decode(archive)
                }
            }
        guard let body, allowedText(body) else { return nil }
        return Event(v: sender == nil ? 1 : 2, guid: guid, alias: alias, from: sender,
                     generation: policy.generation, sent_ms: sent, text: body)
    }
}
