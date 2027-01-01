import Foundation
import SQLite3

let retentionMS: Int64 = 24 * 60 * 60 * 1000
let capacity = 128

// This ledger holds no message bodies. A reservation precedes the atomic
// publication. Cursor advancement is last, so a crash can replay the row.
final class Spool {
    let replies: Directory
    let acks: Directory
    let db: Database
    private var count = 0
    private(set) var report: Fault = .ready

    init(_ paths: Locations, _ ledger: Ledger, replies: Directory, expired: Bool) throws {
        self.replies = replies
        acks = try paths.receiptsDirectory()
        db = ledger.db
        if expired { report = .expired }
    }

    // A quiet file must be recognizable before opening it. Preserve the
    // ROWID across a crash using a prefix on the existing ledger hash.
    private static func filename(_ id: String, _ hash: String) throws -> String {
        guard let colon = hash.firstIndex(of: ":") else { return id + ".json" }
        let prefix = hash[..<colon]
        guard let order = Int64(prefix), order >= 0, String(order) == prefix else { throw Fault.conflict }
        return id + "." + prefix + ".quiet"
    }

    // Retention is independent of consent, receipt access and the Messages
    // store. Only remove an owned, pending file. Never open its body for expiry.
    static func expire(_ ledger: Ledger, replies: Directory, now: Int64, expired: inout Bool) throws {
        var ids: [(String, String)] = []
        try ledger.db.rows("SELECT guid,hash FROM events WHERE pending=1 AND sent<=CAST(? AS INTEGER) LIMIT \(capacity)",
                           [String(now - retentionMS)]) { row in
            let id = String(cString: sqlite3_column_text(row, 0))
            try require(validGUID(id), .invalidRecord)
            ids.append((id, try filename(id, String(cString: sqlite3_column_text(row, 1)))))
        }
        var failure: Error?
        for (id, name) in ids {
            do {
                try replies.remove(name)
            } catch {
                // Leave unsafe files pending. They must not preserve other text.
                failure = error
                continue
            }
            expired = true
            try ledger.db.execute("UPDATE events SET pending=0 WHERE guid=?", [id])
        }
        // A crash before rename can leave private text outside the GUID list.
        for name in try replies.names(limit: capacity + 16) where name.hasPrefix(".writing-") {
            _ = try replies.cleanTemporary(name)
        }
        if let failure { throw failure }
    }

    func sweep(discard: Bool = false, continuing: Set<String> = []) throws {
        var files = Set<String>()
        for name in try replies.names(limit: capacity + 16) where name != "status.json" {
            files.insert(name)
        }
        var finished: [String] = []
        var unpublished: [String] = []
        try db.rows("SELECT guid,hash,sent,prior_receipt,group_alias FROM events WHERE pending=1 LIMIT \(capacity + 1)") { row in
            let id = String(cString: sqlite3_column_text(row, 0))
            let hash = String(cString: sqlite3_column_text(row, 1))
            let sent = sqlite3_column_int64(row, 2)
            let prior = String(cString: sqlite3_column_text(row, 3))
            try require(validGUID(id), .invalidRecord)
            let name = try Self.filename(id, hash)
            let exists = files.remove(name) != nil
            let group = sqlite3_column_text(row, 4).map { String(cString: $0) } ?? ""
            if discard || (!group.isEmpty && !continuing.contains(group)) {
                if exists { try replies.remove(name) }
                finished.append(id)
                return
            }
            if exists {
                guard let data = try replies.read(name, limit: recordLimit) else { throw Fault.invalidRecord }
                let event = try Event.verify(data, id: id)
                let prefix = String(hash.prefix { $0 != ":" })
                let expected = event.v < 3 ? digest(data) : prefix + ":" + digest(data)
                try require(hash == expected && event.expiryAnchor == sent && event.groupAlias == group &&
                            (event.v != 4 || prefix == "0") && (event.v != 3 || prefix != "0"), .conflict)
            }
            if let receipt = try acks.snapshot(id, limit: 36) {
                if receipt.identity != prior && receipt.data == Data(id.utf8) {
                    if exists { try replies.remove(name) }
                    finished.append(id)
                    return
                }
                report = .invalidReceipt
            }
            if !exists && hash.hasPrefix("0:") {
                // A crash before rename leaves a reservation with no file
                // and no new receipt. The cumulative query can now select
                // a different GUID. Let it reserve the same slot again.
                unpublished.append(id)
                return
            }
            count += 1
        }
        // No orphan payload can become visible under a fresh lease.
        try require(files.isEmpty && count <= capacity, .conflict)
        for id in unpublished {
            // 2 keeps the original fingerprint without occupying a queue
            // slot. Unlike 0 (settled), this reservation may be replayed.
            try db.execute("UPDATE events SET pending=2 WHERE guid=?", [id])
        }
        for id in finished {
            try db.execute("UPDATE events SET pending=0 WHERE guid=?", [id])
        }
    }

    func publish(_ event: Event, row: Int64 = 0,
                 stageImages: ((stat, Data) throws -> Void)? = nil) throws -> Bool {
        let data: Data
        do { data = try event.encoded() }
        catch Fault.invalidRecord { report = .invalidRecord; return true }
        let id = event.guid
        let hash = event.v < 3 ? digest(data) : String(row) + ":" + digest(data)
        let name = try Self.filename(id, hash)
        let old = try db.scalar("SELECT hash FROM events WHERE guid=?", [id])
        if let old, old == hash {
            switch try db.scalar("SELECT pending FROM events WHERE guid=?", [id]) {
            case "0": return true
            case "1": break
            case "2" where event.v == 4:
                if count >= capacity { report = .full; return false }
                try db.execute("UPDATE events SET pending=1 WHERE guid=?", [id])
                count += 1
            default: throw Fault.conflict
            }
        } else {
            if let old {
                // A later read of the same sent GUID reuses its bare receipt
                // only after the prior publication is gone. No other field
                // may change, even during recovery from a lost publication.
                var priorEvent = event
                if event.v == 4, let time = try db.scalar("SELECT sent FROM events WHERE guid=?", [id]) {
                    priorEvent.read_ms = Int64(time)
                }
                guard event.v == 4, old.hasPrefix("0:"), let priorTime = priorEvent.read_ms,
                      priorTime >= event.sent_ms, priorTime < event.expiryAnchor,
                      old == "0:" + digest(try priorEvent.encoded()) else {
                    try db.execute("UPDATE events SET conflict=1 WHERE guid=?", [id])
                    report = .conflict
                    return true
                }
                if try replies.read(name, limit: recordLimit) != nil { return false }
            }
            if count >= capacity { report = .full; return false }
            // A pre-existing receipt cannot acknowledge a future event.
            var prior = ""
            if let file = try acks.openFile(id) {
                defer { close(file) }
                prior = try fileIdentity(checkFD(file, owner: acks.owner, group: acks.group, mode: acks.fileMode))
                if old == nil { report = .invalidReceipt }
            }
            try db.execute("INSERT OR REPLACE INTO events(guid,hash,sent,pending,prior_receipt,group_alias) VALUES(?,?,?,1,?,?)",
                           [id, hash, String(event.expiryAnchor), prior, event.groupAlias])
            #if OFFLINE
            interruptFixture("after_reservation")
            #endif
            count += 1
        }
        // Never add media to an existing reservation on replay.
        let staged: (stat) throws -> Void = { info in
            if old == nil && event.v <= 2 { try stageImages?(info, data) }
        }
        if try !replies.publish(name, data, beforeRename: staged) {
            try require(try replies.read(name, limit: recordLimit) == data, .conflict)
        }
        return true
    }
}
