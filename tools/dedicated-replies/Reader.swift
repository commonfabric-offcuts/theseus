import Darwin
import Foundation

let leaseMS: Int64 = 90_000

private struct Lease: Codable {
    let enabled: Bool
    let generation: Int64
    let expires_ms: Int64

    static func parse(_ data: Data) throws -> Lease {
        guard let parsed = try? JSONDecoder().decode(Self.self, from: data),
              parsed.generation > 0, parsed.generation <= 9_007_199_254_740_991,
              parsed.expires_ms > 0, try parsed.data() == data else { throw Fault.staleConsent }
        return parsed
    }

    func data() throws -> Data {
        try canonical(["enabled": enabled, "generation": generation, "expires_ms": expires_ms])
    }
}

// A checkpoint can advance before private health or the public lease does.
// Carry the scope atomically with the diagnostic, never infer it from time.
private struct SavedFault: Decodable {
    let fault_generation: Int64
    let first_fault: FirstFault

    static func load(_ dir: Directory) -> SavedFault? {
        guard let data = try? dir.read("status.json", limit: 512),
              let saved = try? JSONDecoder().decode(Self.self, from: data),
              (0...9_007_199_254_740_991).contains(saved.fault_generation),
              saved.first_fault.at_ms > 0 else { return nil }
        return saved
    }

    func first(for generation: Int64) -> FirstFault? {
        fault_generation == generation ? first_fault : nil
    }
}

private extension Checkpoint {
    var diagnostic: SavedFault? {
        first_fault.map { SavedFault(fault_generation: generation, first_fault: $0) }
    }

    // A newer revocation also fences a restored older ledger. Zero means
    // every source of a generation was unavailable. Stop without guessing
    // which generation owns that diagnostic.
    mutating func reconcile(_ saved: SavedFault?, at now: Int64) -> Bool {
        guard let saved else { return false }
        if saved.fault_generation > generation {
            self = .stopped(generation: saved.fault_generation, at: now, first: saved.first_fault)
        } else if first_fault == nil, let first = saved.first(for: generation) {
            disable(first)
        } else if first_fault == nil, saved.fault_generation == 0 {
            disable(FirstFault(code: .staleConsent, at_ms: now))
        } else {
            return false
        }
        return true
    }
}

private func health(_ dir: Directory, _ code: Fault, _ now: Int64, expired: Bool = false,
                    diagnostic: SavedFault? = nil, recovered: Bool = false) throws {
    var fields: [String: Any] = ["code": code.rawValue, "at_ms": now]
    if recovered {
        fields["code"] = Fault.lapsed.rawValue
        if code != .ready && code != .expired { fields["report"] = code.rawValue }
    }
    if let diagnostic {
        fields["fault_generation"] = diagnostic.fault_generation
        let first = diagnostic.first_fault
        fields["first_fault"] = ["code": first.code.rawValue, "at_ms": first.at_ms] as [String: Any]
    }
    if expired && (code != .expired || recovered) { fields["expired_ms"] = now }
    _ = try dir.publish("status.json", canonical(fields), replaceStatus: true)
}

@discardableResult
private func lease(_ dir: Directory, _ enabled: Bool, _ generation: Int64, _ now: Int64) throws -> Data {
    let data = try Lease(enabled: enabled, generation: generation, expires_ms: now + leaseMS).data()
    _ = try dir.publish("status.json", data, replaceStatus: true)
    return data
}

final class Reader {
    var imageChannel: ImageChannel?
    let paths: Locations
    let clock: () -> Int64
    let validateGroup: () throws -> Void
    private var blockedGeneration: Int64 = 0
    private(set) var watching = false
    private(set) var busyUntil: Int64?

    init(_ paths: Locations, clock: @escaping () -> Int64, validateGroup: @escaping () throws -> Void) {
        self.paths = paths
        self.clock = clock
        self.validateGroup = validateGroup
    }

    // One bounded batch. File events and the fallback timer share a serial queue.
    @discardableResult
    func tick() -> Fault {
        watching = false
        busyUntil = nil
        var locked: Directory?
        var savedFault: SavedFault?
        var ledger: Ledger?
        var shared: Directory?
        var pending: Spool?
        var candidates: Directory?
        var generation: Int64 = 0
        let now = clock()
        let deadline = now + leaseMS
        var publicExpiry: Int64?
        var retryPolicy: Data?
        var expired = false
        do {
            let dir = try Directory(paths.privatePath, owner: geteuid(), mode: 0o700)
            guard flock(dir.fd, LOCK_EX | LOCK_NB) == 0 else { return .busy }
            locked = dir
            savedFault = SavedFault.load(dir)
            generation = savedFault?.fault_generation ?? 0
            let store = try Ledger(dir)
            ledger = store
            let replies = try paths.repliesDirectory()
            shared = replies
            try Spool.expire(store, replies: replies, now: now, expired: &expired)
            var previous = try store.load()
            generation = max(generation, previous?.generation ?? 0)
            // A previous pass may have been unable both to open the ledger
            // and to revoke the public lease. Stop before testing that grant.
            if var state = previous, state.reconcile(savedFault, at: now) {
                try store.save(state)
                previous = state
            }
            // A stale report must not reappear during a later busy pass.
            if let previous { savedFault = previous.diagnostic }
            for name in try dir.names(limit: 16) {
                if try dir.cleanTemporary(name) { continue }
                try require(["policy.json", "status.json", "state.sqlite3", "state.sqlite3-journal",
                             "state.sqlite3-shm", "state.sqlite3-wal"].contains(name))
                if name != "state.sqlite3", let file = try dir.openFile(name) { close(file) }
            }
            try validateGroup()
            let spool = try Spool(paths, store, replies: replies, expired: expired)
            pending = spool
            let (policy, raw) = try Policy.load(dir, paths.host)
            let fingerprint = try policy.consentFingerprint()
            generation = max(generation, policy.generation)
            let existing = try spool.replies.read("status.json", limit: 256)
            let prior = try existing.map(Lease.parse)
            generation = max(generation, prior?.generation ?? 0)
            if previous == nil, savedFault != nil || prior != nil {
                // Enrollment saves the new checkpoint before publishing the grant.
                // A surviving lease can lag that lost checkpoint by a generation.
                let first = savedFault?.first(for: generation)
                    ?? FirstFault(code: policy.enabled ? .staleConsent : .paused, at_ms: now)
                let stopped = Checkpoint.stopped(generation: generation, at: now, first: first)
                try store.save(stopped)
                previous = stopped
            }
            candidates = try paths.candidatesDirectory(required: policy.enabled && policy.groups != nil)
            guard policy.enabled else {
                try lease(spool.replies, false, generation, now)
                let first = previous?.generation == generation ? previous?.first_fault : nil
                let paused = Checkpoint.stopped(generation: generation, at: now,
                                                first: first ?? FirstFault(code: .paused, at_ms: now))
                try store.save(paused)
                try spool.sweep(discard: true)
                if let candidates { try Candidate.sync(candidates, [:]) }
                try health(dir, .paused, now, expired: expired, diagnostic: paused.diagnostic)
                return .paused
            }

            retryPolicy = raw
            var expectedLease: Data?
            func verify(_ messages: Messages) throws {
                try dir.recheck()
                try spool.replies.recheck()
                try spool.acks.recheck()
                try candidates?.recheck()
                try messages.recheck()
                try require(try Policy.read(dir) == raw, .changedIdentity)
                if let expectedLease {
                    try require(try replies.read("status.json", limit: 256) == expectedLease, .staleConsent)
                }
                let current = clock()
                try require(current >= now && current < deadline, .staleConsent)
            }

            func discover(_ messages: Messages) throws {
                guard let candidates else { return }
                let current = try messages.discover(policy, now: now)
                try verify(messages)
                try Candidate.sync(candidates, current)
            }

            try require(policy.generation == generation, .staleConsent)
            if generation > max(previous?.generation ?? 0, prior?.generation ?? 0) {
                // Revoke the old grant before cleanup. Consume the new generation
                // only once a read-only snapshot can establish its boundary.
                if let prior { try lease(spool.replies, false, prior.generation, now) }
                try spool.sweep(discard: true)
                if let candidates { try Candidate.sync(candidates, [:]) }
                let messages = try Messages(paths)
                try discover(messages)
                try verify(messages)
                let activation = clock()
                var state = Checkpoint(generation: generation, policy: fingerprint, store: messages.identity,
                                       activation: activation, boundary: messages.high, checked: now,
                                       cursor: messages.high, high: messages.high, active: true, read_ns: 0)
                state.reconcileGroups(policy)
                _ = messages.reconcileImages(policy, &state)
                try store.save(state)
                #if OFFLINE
                interruptFixture("after_activation_save")
                #endif
                savedFault = nil
                try health(dir, .activated, now, expired: expired)
                try lease(spool.replies, true, generation, now)
                watching = true
                return .activated
            }

            guard generation > blockedGeneration, var state = previous, state.active, state.generation == generation,
                  let prior, prior.enabled, prior.generation == generation,
                  state.accepts(prior.expires_ms, at: now) else {
                if expired { throw Fault.expired }
                throw Fault.staleConsent
            }
            try require(state.policy == fingerprint, .changedIdentity)
            publicExpiry = prior.expires_ms
            expectedLease = existing
            let messages = try Messages(paths)
            let snapshotTime = clock()
            try require(messages.identity == state.store, .replacedStore)
            try require(messages.high >= state.high && state.high >= state.cursor &&
                        state.cursor >= state.boundary, .cursorRegression)
            // Establish the same store, policy, cursor and safe spool before
            // making a fresh grant visible. Contention here cannot renew it.
            let lapsed = now >= prior.expires_ms
            let skip = lapsed && policy.lapse == .skip
            try verify(messages)
            let continuing = state.reconcileGroups(policy)
            try spool.sweep(discard: skip, continuing: continuing)
            try discover(messages)
            // A lapse seen during text-only rollback also retires image consent.
            let imageGroups = messages.reconcileImages(policy, &state)
            if skip {
                state.activation = snapshotTime
                state.boundary = messages.high
                state.cursor = messages.high
            }
            state.high = messages.high
            let recovered = lapsed || state.renewal?.lapsed == true
            state.renewal = Renewal(observed: prior.expires_ms, pending: deadline, lapsed: recovered)
            // Commit the skip boundary with both expiries. A second stop
            // replaces the pair using the lease actually observed on disk.
            try store.save(state)
            #if OFFLINE
            interruptFixture("before_publish")
            #endif
            try verify(messages)
            expectedLease = try lease(replies, true, generation, now)
            publicExpiry = deadline
            #if OFFLINE
            interruptFixture("after_publish")
            #endif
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
                    let published = try spool.publish(event, row: id) { [imageChannel] file, data in
                        if let imageChannel, event.v == 1 || imageGroups.contains(event.alias) {
                            try verify(messages)
                            try messages.stageImages(imageChannel, event, row: id, policy: policy,
                                                     file: file, data: data, verify: { try verify(messages) })
                            // Optional media failures must not skip the publication check.
                            try verify(messages)
                        }
                    }
                    if !published { break }
                    #if OFFLINE
                    interruptFixture("after_event")
                    #endif
                }
                state.cursor = id
            }
            if let (ns, receipt) = try messages.latestRead(state: &state, policy: policy, now: snapshotTime,
                                                           beforeRead: { try verify(messages) }) {
                try verify(messages)
                if try spool.publish(receipt) {
                    #if OFFLINE
                    interruptFixture("after_read")
                    #endif
                    state.read_ns = ns
                    state.readSearch = nil
                }
            }
            try verify(messages)
            let result = deferred ? Fault.early : spool.report
            // Record recovery before dropping its durable marker. A crash after
            // checkpointing must not leave the previous pass's health on disk.
            if recovered { try health(dir, result, now, expired: expired, recovered: true) }
            state.checked = now
            state.renewal = nil
            try store.save(state)
            #if OFFLINE
            interruptFixture("after_checkpoint")
            #endif
            if !recovered { try health(dir, result, now, expired: expired) }
            watching = true
            return recovered && result == .ready ? .lapsed : result
        } catch {
            let failure = error as? Fault ?? .database
            if failure == .busy, let dir = locked, let retryPolicy,
               (try? Policy.read(dir)) == retryPolicy {
                // An expired grant remains expired while the snapshot is busy.
                // The regular timer can try recovery even after fast retries end.
                busyUntil = publicExpiry
                try? health(dir, .busy, now, expired: expired, diagnostic: savedFault)
                return .busy
            }
            // Determine the scope before consulting a fallback. The private
            // ledger can fail before we have read either policy or lease.
            if let dir = locked, retryPolicy == nil, let (policy, _) = try? Policy.load(dir, paths.host) {
                generation = max(generation, policy.generation)
            }
            let replies = shared ?? (try? paths.repliesDirectory())
            if let data = try? replies?.read("status.json", limit: 256), let prior = try? Lease.parse(data) {
                generation = max(generation, prior.generation)
            }
            let fault = FirstFault(code: failure, at_ms: now)
            let first = savedFault?.first(for: generation) ?? fault
            var diagnostic: SavedFault? = SavedFault(fault_generation: generation, first_fault: first)
            if let ledger {
                do {
                    if var state = try ledger.load(), state.generation >= generation {
                        generation = state.generation
                        _ = state.reconcile(savedFault, at: now)
                        state.disable(fault)
                        diagnostic = state.diagnostic
                        try ledger.save(state)
                    } else if generation > 0 {
                        // An empty or restored ledger can predate this revocation.
                        // Keep its full scope in health even if the write fails.
                        try ledger.save(.stopped(generation: generation, at: now, first: first))
                    } else {
                        // No evidence of an enrollment yet.
                        diagnostic = savedFault
                    }
                } catch {
                    // Retain the scoped fault even when the write fails.
                }
            }
            if let dir = locked {
                try? health(dir, failure, now, expired: expired, diagnostic: diagnostic)
            }
            if let replies {
                _ = try? lease(replies, false, max(1, generation), now)
            }
            if failure == .changedIdentity {
                try? pending?.sweep(discard: true)
                if let candidates { try? Candidate.sync(candidates, [:]) }
            }
            blockedGeneration = max(blockedGeneration, generation)
            return failure
        }
    }
}

final class Service {
    let reader: Reader
    let timer = DispatchSource.makeTimerSource(queue: .main)
    private var watches: [String: (identity: String, source: DispatchSourceFileSystemObject)] = [:]
    var scheduled = false
    private var pendingRetry: DispatchWorkItem?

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
        pendingRetry?.cancel()
        pendingRetry = nil
        let result = reader.tick()
        let retryBusy = reader.busyUntil.map { reader.clock() + 5_000 <= $0 } ?? retry
        if (result == .busy && retryBusy) || (result == .early && retry) {
            let work = DispatchWorkItem { [weak self] in self?.refresh(retry: false) }
            pendingRetry = work
            DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(5), execute: work)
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
