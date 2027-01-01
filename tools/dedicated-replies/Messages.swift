import Darwin
import Foundation
import SQLite3
import os

private let epochMS: Int64 = 978_307_200_000

private func bytes(_ row: OpaquePointer, _ column: Int32, limit: Int) -> Data? {
    let size = Int(sqlite3_column_bytes(row, column))
    guard size > 0, size <= limit, let pointer = sqlite3_column_blob(row, column) else { return nil }
    return Data(bytes: pointer, count: size)
}

func string(_ row: OpaquePointer, _ column: Int32, limit: Int) -> String? {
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
    private let association: String
    private let emoji: String
    private let receipts: Bool
    private var candidateCounts = [[String]: Int]()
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
        (extra, hasDisplayName, association, emoji, receipts) = try Self.validate(db)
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

    private static func validate(_ db: Database) throws -> (String, Bool, String, String, Bool) {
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
        var association = "NULL", emoji = "NULL"
        var dateRead = false, messageDate = false
        for (table, list) in required {
            let kind = try db.scalar("SELECT type FROM pragma_table_list WHERE schema='main' AND name=? AND wr=0", [table])
            try require(kind == "table", .unsupportedSchema)
            // Metadata qualification and body extraction must address the same
            // unique row. A user-defined ROWID can shadow SQLite's row key.
            if ["message", "chat", "handle", "chat_message_join"].contains(table) {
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
            if table == "chat_message_join" { messageDate = columns.contains("message_date") }
            if table == "message" {
                dateRead = columns.contains("date_read")
                if columns.contains("associated_message_guid") { association = "m.associated_message_guid" }
                if columns.contains("associated_message_emoji") { emoji = "m.associated_message_emoji" }
                for flag in ["is_deleted", "is_audio_message", "is_spam", "is_service_message", "is_corrupt"]
                    where columns.contains(flag) { extra += " AND m.\(flag)=0" }
                for field in ["balloon_bundle_id", "payload_data"]
                    where columns.contains(field) { extra += " AND m.\(field) IS NULL" }
            }
        }
        #if !OFFLINE
        if !messageDate || !dateRead { _ = missingReadColumns }
        #endif
        return (extra, displayName, association, emoji, dateRead && messageDate)
    }

    private static let missingReadColumns: Void = {
        Logger(subsystem: "local.theseus.replies", category: "schema")
            .notice("Read receipts unavailable: missing chat_message_join.message_date or message.date_read")
    }()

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
            candidateCounts[handles, default: 0] += 1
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
        var eligible: (String, Int64, String, String?, Int64, Int64, String?, String?)?
        let feedback = state.read_ns != nil && association != "NULL"
        let additional = feedback ? """
            OR ((m.associated_message_type BETWEEN 2000 AND 2006 OR m.associated_message_type BETWEEN 3000 AND 3006)
                AND typeof(m.associated_message_type)='integer' AND \(association) IS NOT NULL)
            """ : ""
        try db.rows("""
            SELECT m.guid,m.date,c.style,h.id,c.ROWID,m.associated_message_type,
                   \(association),\(emoji) FROM message m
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
              AND ((m.associated_message_type=0 AND \(association) IS NULL) \(additional))
              AND m.date_edited=0 AND m.date_retracted=0
              AND typeof(m.cache_has_attachments)='integer' AND m.item_type=0 AND m.is_system_message=0
              AND typeof(m.guid)='text' AND length(CAST(m.guid AS BLOB))=36 AND typeof(m.date)='integer'
              \(extra)
            """, arguments, skipOversize: true) { row in
                let ns = sqlite3_column_int64(row, 1)
                let sent = ns / 1_000_000 + epochMS
                guard ns > 0, sent > state.activation, sent > now - retentionMS,
                      let raw = bytes(row, 0, limit: 36), let guid = String(data: raw, encoding: .utf8),
                      validGUID(guid) else { return }
                let chat = sqlite3_column_int64(row, 4)
                let alias: String, sender: String?
                if sqlite3_column_int(row, 2) == 43 {
                    guard let group = approvedRows[chat],
                          let start = state.groups?[group.digest], id > start.boundary, sent > start.activation,
                          let handle = string(row, 3, limit: 254),
                          let member = group.members.first(where: { handle == $0.value }) else { return }
                    alias = group.alias
                    sender = member.key
                } else {
                    alias = policy.alias
                    sender = nil
                }
                if sent > now {
                    if sent <= now + 5000 { throw Fault.early }
                    return
                }
                eligible = (guid, sent, alias, sender, chat, sqlite3_column_int64(row, 5),
                            string(row, 6, limit: 256), string(row, 7, limit: 16))
            }
        guard let (guid, sent, alias, sender, chat, code, reference, symbol) = eligible else { return nil }

        if code != 0 {
            guard let reference, reference.range(of: #"\A(?:p:[0-9]+/|bp:)"#, options: .regularExpression)
                .map({ reference[$0.upperBound...].utf8.count == 36 }) == true else { return nil }
            let target = String(reference.suffix(36))
            let index = Int(code % 1000)
            guard validGUID(target), target != guid, reactions.indices.contains(index) else { return nil }
            let custom = index == 6
            if custom && symbol?.count != 1 { return nil }
            let start = approvedRows[chat].flatMap { state.groups?[$0.digest] }
            var targets = [(Int64, Bool, Int64)]()
            try db.rows("""
                SELECT m.ROWID, m.is_from_me, m.date FROM message m
                JOIN chat_message_join j ON j.message_id=m.ROWID
                WHERE m.guid COLLATE BINARY=? AND j.chat_id=CAST(? AS INTEGER)
                  AND m.account_guid COLLATE BINARY=? AND m.is_from_me IN (0,1)
                  AND \(textConditions) LIMIT 2
                """, [target, String(chat), policy.account]) { row in
                targets.append((sqlite3_column_int64(row, 0), sqlite3_column_int(row, 1) == 1,
                                sqlite3_column_int64(row, 2) / 1_000_000 + epochMS))
            }
            guard targets.count == 1, let (row, mine, time) = targets.first,
                  row > max(state.boundary, start?.boundary ?? 0),
                  time > max(state.activation, start?.activation ?? 0), time <= now else { return nil }
            var hash: String?
            if mine {
                try beforeRead()
                guard let words = try body(row, placeholder: false) else { return nil }
                hash = hexHash(words)
            }
            return Event(v: 3, guid: guid, alias: alias, from: sender, generation: policy.generation,
                         sent_ms: sent, kind: "tapback", target_guid: target, target_from_me: mine,
                         target_sent_ms: time, target_digest: hash, reaction: reactions[index],
                         emoji: custom ? symbol : nil, removed: code >= 3000)
        }
        try beforeRead()
        guard let words = try body(id, placeholder: true) else { return nil }
        return Event(v: sender == nil ? 1 : 2, guid: guid, alias: alias, from: sender,
                     generation: policy.generation, sent_ms: sent, text: words)
    }

    // Discovery covers unapproved twins too. Once the observed chat or
    // membership lapses, returning with the old policy cannot restore images.
    func reconcileImages(_ policy: Policy, _ state: inout Checkpoint) -> Set<String> {
        var active = Set<String>()
        for group in policy.groups ?? [] {
            guard approvedRows.values.contains(where: { $0.digest == group.digest }),
                  candidateCounts[group.members.values.sorted()] == 1,
                  state.groups?[group.digest]?.imagesStopped != true else {
                state.groups?[group.digest]?.imagesStopped = true
                continue
            }
            active.insert(group.alias)
        }
        return active
    }

    func stageImages(_ channel: ImageChannel, _ event: Event, row: Int64, policy: Policy,
                     file: stat, data: Data, verify: () throws -> Void) throws {
        try channel.stage(event, row, policy, db, dir, file, data, verify: verify)
    }

    private var textConditions: String {
        """
        m.service COLLATE BINARY='iMessage' AND m.associated_message_type=0 AND \(association) IS NULL
        AND m.date_edited=0 AND m.date_retracted=0 AND m.item_type=0 AND m.is_system_message=0
        AND typeof(m.cache_has_attachments)='integer' AND typeof(m.date)='integer' AND m.date>0
        AND typeof(m.guid)='text' AND length(CAST(m.guid AS BLOB))=36
        AND (SELECT count(*) FROM chat_message_join membership WHERE membership.message_id=m.ROWID)=1 \(extra)
        """
    }

    private func body(_ id: Int64, placeholder: Bool) throws -> String? {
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
                body = placeholder && text.isEmpty && hasAttachment ? "[Attachment not shown]" : text
            }
        guard let body, allowedText(body) else { return nil }
        return body
    }

    // Read state changes in place, independently of the ROWID batch. Pick
    // just the newest eligible advance, then open only its body by ROWID.
    func latestRead(state: inout Checkpoint, policy: Policy, now: Int64,
                    beforeRead: () throws -> Void) throws -> (Int64, Event)? {
        guard receipts, let cursor = state.read_ns else { return nil }
        let since = max(state.activation, now - 7 * retentionMS)
        let cutoff = (since - epochMS) * 1_000_000
        let arguments = [policy.chat, policy.handle, policy.handle, String(cutoff), policy.account,
                         String(state.boundary), String(cutoff), String(cursor),
                         String((now - retentionMS - epochMS) * 1_000_000),
                         String((now - epochMS + 1) * 1_000_000)]
        let query = """
            SELECT m.ROWID,m.guid,m.date,m.date_read FROM chat c
            CROSS JOIN chat_message_join j ON j.chat_id=c.ROWID
            CROSS JOIN message m ON m.ROWID=j.message_id
            WHERE c.style=45 AND c.service_name COLLATE BINARY='iMessage'
              AND c.guid COLLATE BINARY=? AND c.chat_identifier COLLATE BINARY=?
              AND (SELECT count(*) FROM chat_handle_join WHERE chat_id=c.ROWID)=1
              AND EXISTS (SELECT 1 FROM chat_handle_join k JOIN handle h ON h.ROWID=k.handle_id
                          WHERE k.chat_id=c.ROWID AND h.id COLLATE BINARY=? AND h.service COLLATE BINARY='iMessage')
              AND j.message_date>CAST(? AS INTEGER) AND typeof(j.message_date)='integer'
              AND m.account_guid COLLATE BINARY=? AND m.is_from_me=1 AND m.ROWID>CAST(? AS INTEGER)
              AND m.date>CAST(? AS INTEGER) AND typeof(m.date_read)='integer' AND m.date_read>=m.date
              AND m.date_read>CAST(? AS INTEGER) AND m.date_read>CAST(? AS INTEGER)
              AND m.date_read<CAST(? AS INTEGER) AND \(textConditions)
            """
        let resume = state.readSearch
        let below = resume.map {
            " AND (m.date_read,m.date,m.ROWID)<(\($0.read),\($0.sent),\($0.row))"
        } ?? ""
        let order = " ORDER BY m.date_read DESC,m.date DESC,m.ROWID DESC LIMIT 1"
        func plan(_ sql: String) throws -> [String] {
            var steps = [String]()
            try db.rows("EXPLAIN QUERY PLAN " + sql, arguments) { row in
                steps.append(String(cString: sqlite3_column_text(row, 3)).lowercased())
            }
            return steps
        }

        var sql = query + below + order
        var steps = try plan(sql)
        if !steps.contains(where: { $0.hasPrefix("search j ") && $0.contains("message_date>") }) {
            // An index on chat_id alone can still walk the entire conversation.
            // Force the recent row-key window, then check the final ordered plan.
            sql = query.replacingOccurrences(of: "join j ON", with: "join j NOT INDEXED ON") + "\n" + """
                 AND j.ROWID > (SELECT max(ROWID) FROM chat_message_join) - 4096
                 AND m.ROWID > \(max(0, high - 4096))
                """ + below + order
            steps = try plan(sql)
        }
        guard steps.contains(where: { $0.hasPrefix("search j ") }),
              steps.contains(where: { $0.hasPrefix("search m ") && $0.contains("rowid=") }) else { return nil }
        // An automatic index still scans every join row to build the lookup.
        // Require a direct seek on a persistent index, or bound the whole table.
        let reverseLookup = steps.contains { step in
            (step.hasPrefix("search membership using covering index ") ||
             step.hasPrefix("search membership using index ")) && step.hasSuffix(" (message_id=?)")
        }
        if !reverseLookup {
            guard try db.scalar("SELECT 1 FROM chat_message_join LIMIT 1 OFFSET 4096") == nil
                else { return nil }
        }
        var latest: (Int64, Event)?
        var skipped: ReadSearch?
        try db.rows(sql, arguments) { row in
            let ns = sqlite3_column_int64(row, 3)
            let sentNS = sqlite3_column_int64(row, 2)
            let id = sqlite3_column_int64(row, 0)
            let highest = resume?.highest ?? ns
            skipped = ReadSearch(highest: highest, read: ns, sent: sentNS, row: id)
            let sent = sentNS / 1_000_000 + epochMS
            let read = ns / 1_000_000 + epochMS
            guard sent > since, read > now - retentionMS, let key = string(row, 1, limit: 36),
                  validGUID(key) else { return }
            try beforeRead()
            guard let words = try body(id, placeholder: false) else { return }
            latest = (highest, Event(v: 4, guid: key, alias: policy.alias, from: nil,
                                     generation: policy.generation, sent_ms: sent, kind: "read",
                                     digest: hexHash(words), read_ms: read))
        }
        if latest == nil {
            state.readSearch = skipped
            if skipped == nil, let resume { state.read_ns = resume.highest }
        }
        return latest
    }
}
