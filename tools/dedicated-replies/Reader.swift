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

private func health(_ dir: Directory, _ code: Fault, _ now: Int64, expired: Bool = false) throws {
    var fields: [String: Any] = ["code": code.rawValue, "at_ms": now]
    if expired && code != .expired { fields["expired_ms"] = now }
    _ = try dir.publish("status.json", canonical(fields), replaceStatus: true)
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
        var deadline = now + leaseMS
        var retryPolicy: Data?
        var expired = false
        do {
            let dir = try Directory(paths.privatePath, owner: geteuid(), mode: 0o700)
            guard flock(dir.fd, LOCK_EX | LOCK_NB) == 0 else { return .busy }
            locked = dir
            let store = try Ledger(dir)
            ledger = store
            let replies = try paths.repliesDirectory()
            shared = replies
            try Spool.expire(store, replies: replies, now: now, expired: &expired)
            let previous = try store.load()
            generation = previous?.generation ?? 0
            for name in try dir.names(limit: 16) {
                if try dir.cleanTemporary(name) { continue }
                try require(["policy.json", "status.json", "state.sqlite3", "state.sqlite3-journal",
                             "state.sqlite3-shm", "state.sqlite3-wal"].contains(name))
                if name != "state.sqlite3", let file = try dir.openFile(name) { close(file) }
            }
            try validateGroup()
            let spool = try Spool(paths, store, replies: replies, expired: expired)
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
                try spool.sweep(discard: true)
                try health(dir, .paused, now, expired: expired)
                return .paused
            }

            retryPolicy = raw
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
                // Revoke the old grant before cleanup. Consume the new generation
                // only once a read-only snapshot can establish its boundary.
                if let prior { try lease(spool.replies, false, prior.generation, now) }
                try spool.sweep(discard: true)
                let messages = try Messages(paths)
                try verify(messages)
                let activation = clock()
                let state = Checkpoint(generation: generation, policy: fingerprint, store: messages.identity,
                                       activation: activation, boundary: messages.high, checked: now,
                                       cursor: messages.high, high: messages.high, active: true)
                try store.save(state)
                try health(dir, .activated, now, expired: expired)
                try lease(spool.replies, true, generation, now)
                watching = true
                return .activated
            }

            guard generation > blockedGeneration, var state = previous, state.active, state.generation == generation,
                  let prior, prior.enabled, prior.generation == generation, now >= state.checked,
                  prior.expires_ms == state.checked + leaseMS, now < prior.expires_ms else {
                if expired { throw Fault.expired }
                throw Fault.staleConsent
            }
            try require(state.policy == fingerprint, .changedIdentity)
            deadline = prior.expires_ms
            let messages = try Messages(paths)
            let snapshotTime = clock()
            try require(messages.identity == state.store, .replacedStore)
            try require(messages.high >= state.high && state.high >= state.cursor &&
                        state.cursor >= state.boundary, .cursorRegression)
            try spool.sweep()
            var deferred = false
            for id in try messages.batch(after: state.cursor) {
                let candidate: Event?
                do {
                    candidate = try messages.event(row: id, state: state, policy: policy, now: snapshotTime,
                                                   beforeRead: { try verify(messages) })
                } catch Fault.early {
                    deferred = true
                    break
                }
                if let event = candidate {
                    try verify(messages)
                    if try !spool.publish(event) { break }
                }
                state.cursor = id
            }
            try verify(messages)
            state.high = messages.high
            state.checked = now
            try store.save(state)
            let result = deferred ? Fault.early : spool.report
            try health(dir, result, now, expired: expired)
            try lease(spool.replies, true, generation, now)
            watching = true
            return result
        } catch {
            let failure = error as? Fault ?? .database
            if failure == .busy, let dir = locked, let retryPolicy, clock() < deadline,
               (try? Policy.load(dir, paths.host).1) == retryPolicy {
                // Do not extend the public lease or move the cursor on contention.
                try? health(dir, .busy, now, expired: expired)
                return .busy
            }
            blockedGeneration = max(blockedGeneration, generation)
            if var state = try? ledger?.load() {
                state.active = false
                try? ledger?.save(state)
            }
            if let dir = locked { try? health(dir, failure, now, expired: expired) }
            if let replies = shared ?? (try? paths.repliesDirectory()) {
                try? lease(replies, false, max(1, generation), now)
            }
            return failure
        }
    }
}

final class Service {
    let reader: Reader
    let timer = DispatchSource.makeTimerSource(queue: .main)
    private var watches: [String: (identity: String, source: DispatchSourceFileSystemObject)] = [:]
    var scheduled = false

    init(_ reader: Reader) { self.reader = reader }

    private func watch(_ path: String) {
        let fd = open(path, O_EVTONLY | O_NOFOLLOW_ANY | O_CLOEXEC)
        var info = stat()
        guard fd >= 0, fstat(fd, &info) == 0 else {
            if fd >= 0 { close(fd) }
            watches.removeValue(forKey: path)?.source.cancel()
            return
        }
        // Cancelling the same watch after each snapshot loses events already
        // queued on the main thread while that snapshot was being processed.
        let identity = fileIdentity(info)
        if watches[path]?.identity == identity {
            close(fd)
            return
        }
        watches.removeValue(forKey: path)?.source.cancel()
        let source = DispatchSource.makeFileSystemObjectSource(
            fileDescriptor: fd, eventMask: [.write, .delete, .rename, .attrib, .revoke], queue: .main)
        source.setCancelHandler { close(fd) }
        source.setEventHandler { [weak self] in
            guard let self, !self.scheduled else { return }
            self.scheduled = true
            DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(1)) {
                self.scheduled = false
                self.refresh()
            }
        }
        watches[path] = (identity, source)
        source.resume()
    }

    func refresh(retry: Bool = true) {
        let result = reader.tick()
        if retry && (result == .busy || result == .early) {
            DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(5)) {
                self.refresh(retry: false)
            }
        }
        watch(reader.paths.privatePath + "/policy.json")
        for path in [reader.paths.dbPath + "-wal", reader.paths.home + "/Library/Messages"] {
            if reader.watching { watch(path) }
            else { watches.removeValue(forKey: path)?.source.cancel() }
        }
    }

    func run() -> Never {
        timer.schedule(deadline: .now(), repeating: .seconds(60), leeway: .seconds(1))
        timer.setEventHandler { self.refresh() }
        timer.resume()
        dispatchMain()
    }
}
