import Darwin
import Foundation

let leaseMS: Int64 = 90_000

private struct Lease: Codable {
    let enabled: Bool
    let generation: Int64
    let expires_ms: Int64

    func data() throws -> Data {
        try canonical(["enabled": enabled, "generation": generation, "expires_ms": expires_ms])
    }
}

private func health(_ dir: Directory, _ code: Fault, _ now: Int64) throws {
    _ = try dir.publish("status.json", canonical(["code": code.rawValue, "at_ms": now]), replaceStatus: true)
}

private func lease(_ dir: Directory, _ enabled: Bool, _ generation: Int64, _ now: Int64) throws {
    let record = Lease(enabled: enabled, generation: generation, expires_ms: now + leaseMS)
    _ = try dir.publish("status.json", record.data(), replaceStatus: true)
}

final class Reader {
    let paths: Locations
    let clock: () -> Int64
    let validateGroup: () throws -> Void
    private var blockedGeneration: Int64 = 0
    private(set) var watching = false

    init(_ paths: Locations, clock: @escaping () -> Int64, validateGroup: @escaping () throws -> Void) {
        self.paths = paths
        self.clock = clock
        self.validateGroup = validateGroup
    }

    // One bounded batch. File events and the fallback timer share a serial queue.
    @discardableResult
    func tick() -> Fault {
        watching = false
        var locked: Directory?
        var ledger: Ledger?
        var shared: Directory?
        var generation: Int64 = 0
        let now = clock()
        do {
            let dir = try Directory(paths.privatePath, owner: geteuid(), mode: 0o700)
            guard flock(dir.fd, LOCK_EX | LOCK_NB) == 0 else { return .busy }
            locked = dir
            for name in try dir.names(limit: 16) {
                if try dir.cleanTemporary(name) { continue }
                try require(["policy.json", "status.json", "state.sqlite3", "state.sqlite3-journal",
                             "state.sqlite3-shm", "state.sqlite3-wal"].contains(name))
                if let file = try dir.openFile(name) { close(file) }
            }
            let store = try Ledger(dir)
            ledger = store
            let previous = try store.load()
            generation = previous?.generation ?? 0
            try validateGroup()
            let spool = try Spool(paths, store)
            shared = spool.replies
            let (policy, raw) = try Policy.load(dir, paths.host)
            let fingerprint = digest(raw)
            generation = max(generation, policy.generation)
            let existing = try spool.replies.read("status.json", limit: 256)
            var prior: Lease?
            if let existing {
                guard let parsed = try? JSONDecoder().decode(Lease.self, from: existing),
                      try parsed.data() == existing else { throw Fault.staleConsent }
                prior = parsed
                generation = max(generation, parsed.generation)
            }
            guard policy.enabled else {
                try lease(spool.replies, false, generation, now)
                try store.save(Checkpoint(generation: generation, policy: "", store: "", activation: 0,
                                          boundary: 0, checked: now, cursor: 0, high: 0, active: false))
                try spool.sweep(now: now, discard: true)
                try health(dir, .paused, now)
                return .paused
            }

            var deadline = now + leaseMS
            func verify(_ messages: Messages) throws {
                try dir.recheck()
                try spool.replies.recheck()
                try spool.acks.recheck()
                try messages.recheck()
                try require(try Policy.load(dir, paths.host).1 == raw, .changedIdentity)
                let current = clock()
                try require(current >= now && current < deadline, .staleConsent)
            }

            try require(policy.generation == generation, .staleConsent)
            if generation > max(previous?.generation ?? 0, prior?.generation ?? 0) {
                try lease(spool.replies, false, generation, now)
                try spool.sweep(now: now, discard: true)
                let messages = try Messages(paths)
                try verify(messages)
                let activation = clock()
                let state = Checkpoint(generation: generation, policy: fingerprint, store: messages.identity,
                                       activation: activation, boundary: messages.high, checked: now,
                                       cursor: messages.high, high: messages.high, active: true)
                try store.save(state)
                try health(dir, .activated, now)
                try lease(spool.replies, true, generation, now)
                watching = true
                return .activated
            }

            guard generation > blockedGeneration, var state = previous, state.active, state.generation == generation,
                  let prior, prior.enabled, prior.generation == generation, now >= state.checked,
                  prior.expires_ms == state.checked + leaseMS, now < prior.expires_ms else {
                try spool.sweep(now: now, receive: false)
                if spool.report == .expired { throw Fault.expired }
                throw Fault.staleConsent
            }
            try require(state.policy == fingerprint, .changedIdentity)
            deadline = prior.expires_ms
            let messages = try Messages(paths)
            try require(messages.identity == state.store, .replacedStore)
            try require(messages.high >= state.high && state.high >= state.cursor &&
                        state.cursor >= state.boundary, .cursorRegression)
            try spool.sweep(now: now)
            for id in try messages.batch(after: state.cursor) {
                if let event = try messages.event(row: id, state: state, policy: policy, now: now,
                                                  beforeRead: { try verify(messages) }) {
                    try verify(messages)
                    if try !spool.publish(event) { break }
                }
                state.cursor = id
            }
            try verify(messages)
            state.high = messages.high
            state.checked = now
            try store.save(state)
            try health(dir, spool.report, now)
            try lease(spool.replies, true, generation, now)
            watching = true
            return spool.report
        } catch {
            let failure = error as? Fault ?? .database
            blockedGeneration = max(blockedGeneration, generation)
            if var state = try? ledger?.load() {
                state.active = false
                try? ledger?.save(state)
            }
            if let dir = locked { try? health(dir, failure, now) }
            if let replies = shared ?? (try? paths.repliesDirectory()) {
                try? lease(replies, false, max(1, generation), now)
            }
            return failure
        }
    }
}
