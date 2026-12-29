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

    // Retention is independent of consent, receipt access and the Messages
    // store. Only remove an owned, pending file. Never open its body for expiry.
    static func expire(_ ledger: Ledger, replies: Directory, now: Int64, expired: inout Bool) throws {
        var ids: [String] = []
        try ledger.db.rows("SELECT guid FROM events WHERE pending=1 AND sent<=CAST(? AS INTEGER) LIMIT \(capacity)",
                           [String(now - retentionMS)]) { row in
            let id = String(cString: sqlite3_column_text(row, 0))
            try require(validGUID(id), .invalidRecord)
            ids.append(id)
        }
        var failure: Error?
        for id in ids {
            do {
                try replies.remove(id + ".json")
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
            let id = String(name.dropLast(5))
            try require(name.hasSuffix(".json") && validGUID(id))
            files.insert(id)
        }
        var finished: [String] = []
        try db.rows("SELECT guid,hash,sent,prior_receipt,group_alias FROM events WHERE pending=1 LIMIT \(capacity + 1)") { row in
            let id = String(cString: sqlite3_column_text(row, 0))
            let hash = String(cString: sqlite3_column_text(row, 1))
            let sent = sqlite3_column_int64(row, 2)
            let prior = String(cString: sqlite3_column_text(row, 3))
            try require(validGUID(id), .invalidRecord)
            let name = id + ".json"
            let exists = files.remove(id) != nil
            let group = sqlite3_column_text(row, 4).map { String(cString: $0) } ?? ""
            if discard || (!group.isEmpty && !continuing.contains(group)) {
                if exists { try replies.remove(name) }
                finished.append(id)
                return
            }
            if exists {
                guard let data = try replies.read(name, limit: recordLimit) else { throw Fault.invalidRecord }
                let event = try Event.verify(data, id: id)
                try require(hash == digest(data) && event.sent_ms == sent &&
                            (event.v == 1 ? group.isEmpty : group == event.alias), .conflict)
            }
            if let receipt = try acks.snapshot(id, limit: 36) {
                if receipt.identity != prior && receipt.data == Data(id.utf8) {
                    if exists { try replies.remove(name) }
                    finished.append(id)
                    return
                }
                report = .invalidReceipt
            }
            count += 1
        }
        // No orphan payload can become visible under a fresh lease.
        try require(files.isEmpty && count <= capacity, .conflict)
        for id in finished {
            try db.execute("UPDATE events SET pending=0 WHERE guid=?", [id])
        }
    }

    func publish(_ event: Event) throws -> Bool {
        let data: Data
        do { data = try event.encoded() }
        catch Fault.invalidRecord { report = .invalidRecord; return true }
        let hash = digest(data)
        let id = event.guid
        let name = id + ".json"
        if let old = try db.scalar("SELECT hash FROM events WHERE guid=?", [id]) {
            if old != hash {
                try db.execute("UPDATE events SET conflict=1 WHERE guid=?", [id])
                report = .conflict
                return true
            }
            guard try db.scalar("SELECT pending FROM events WHERE guid=?", [id]) == "1" else { return true }
        } else {
            if count >= capacity { report = .full; return false }
            // A pre-existing receipt cannot acknowledge a future event.
            var prior = ""
            if let file = try acks.openFile(id) {
                defer { close(file) }
                prior = try fileIdentity(checkFD(file, owner: acks.owner, group: acks.group, mode: acks.fileMode))
                report = .invalidReceipt
            }
            try db.execute("INSERT INTO events(guid,hash,sent,pending,prior_receipt,group_alias) VALUES(?,?,?,1,?,?)",
                           [id, hash, String(event.sent_ms), prior, event.v == 2 ? event.alias : ""])
            #if OFFLINE
            interruptFixture("after_reservation")
            #endif
            count += 1
        }
        if try !replies.publish(name, data) {
            try require(try replies.read(name, limit: recordLimit) == data, .conflict)
        }
        return true
    }
}
