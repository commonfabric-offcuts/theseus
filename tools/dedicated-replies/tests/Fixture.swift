import Darwin
import Foundation
import SQLite3

// Test build only. Deny even preparing a body read on a metadata-only pass.
func installSyntheticGuard(_ db: OpaquePointer) throws {
    let code = sqlite3_set_authorizer(db, { _, action, table, column, _, _ in
        guard action == SQLITE_READ, let table, let column else { return SQLITE_OK }
        let name = String(cString: table).lowercased(), field = String(cString: column).lowercased()
        // Only existence by message_id is needed, never a file or its identifier.
        if name == "attachment" || (name == "message_attachment_join" && field == "attachment_id") {
            return getenv("FIXTURE_IMAGES") == nil || getenv("METADATA_ONLY") != nil ? SQLITE_DENY : SQLITE_OK
        }
        if name == "message", ["text", "attributedbody"].contains(field), getenv("METADATA_ONLY") != nil {
            return SQLITE_DENY
        }
        return SQLITE_OK
    }, nil)
    try require(code == SQLITE_OK, .database)
}

// A real process exit at a durable boundary, without Swift cleanup.
func interruptFixture(_ point: String) {
    if ProcessInfo.processInfo.environment["STOP_AT"] == point { _exit(75) }
}

@main struct Fixture {
    static func main() {
        umask(0o077)
        let cwd = FileManager.default.currentDirectoryPath
        guard CommandLine.arguments.count == 2,
              URL(fileURLWithPath: cwd).lastPathComponent.hasPrefix("theseus-synthetic-") else { exit(EX_USAGE) }
        let locations = Locations(home: cwd + "/fake-login", spool: cwd + "/fake-share",
                                  admin: getuid(), host: getuid(), group: getgid())
        let argument = CommandLine.arguments[1]
        if argument == "decode" {
            // No access to the test store, grant or private output descriptor.
            let env = ProcessInfo.processInfo.environment
            guard let mime = env["MIME"], let micros = Int(env["MICROS"] ?? ""),
                  (1...5_000_000).contains(micros) else { exit(EX_CONFIG) }
            // macOS does not enforce RLIMIT_DATA. Bound input and bitmap sizes
            // independently and abandon this one-use worker on peak RSS or time.
            func checkBudget() {
                var usage = rusage()
                guard getrusage(RUSAGE_SELF, &usage) == 0, usage.ru_maxrss <= 256 << 20 else { _exit(EX_TEMPFAIL) }
            }
            let timer = DispatchSource.makeTimerSource(queue: .global())
            timer.schedule(deadline: .now(), repeating: .milliseconds(5))
            timer.setEventHandler(handler: checkBudget)
            timer.resume()
            DispatchQueue.global().asyncAfter(deadline: .now() + .microseconds(micros)) { _exit(EX_TEMPFAIL) }
            let data = FileHandle.standardInput.readDataToEndOfFile()
            guard let result = try? normalizedImage(data, mime) else { exit(EX_DATAERR) }
            checkBudget()
            FileHandle.standardOutput.write(result)
            exit(0)
        }
        if validGUID(argument) {
            // Hold the first tick just after publication. The next WAL write
            // must wake the reader even though its serial queue is occupied.
            let first = locations.spool + "/replies/" + argument + ".json"
            var held = false
            Service(Reader(locations, clock: {
                if !held && FileManager.default.fileExists(atPath: first) {
                    held = true
                    guard readLine() == "resume" else { exit(EX_USAGE) }
                }
                return Int64(Date().timeIntervalSince1970 * 1000)
            }, validateGroup: {})).run()
        }
        guard let now = Int64(argument), now > 1_000_000_000_000, now < 2_000_000_000_000 else { exit(EX_USAGE) }
        let env = ProcessInfo.processInfo.environment
        let finish = Int64(env["FINISH_MS"] ?? "") ?? now
        var first = true
        let reader = Reader(locations, clock: {
            defer { first = false }
            return first ? now : finish
        }, validateGroup: {})
        if let raw = env["FIXTURE_IMAGES"], let fd = Int32(env["IMAGE_FD"] ?? ""), fd > 2,
           let grants = try? JSONDecoder().decode([String: ImageGrant].self, from: Data(raw.utf8)) {
            let out = FileHandle(fileDescriptor: fd)
            guard fcntl(fd, F_SETFD, FD_CLOEXEC) == 0 else { exit(EX_CONFIG) }
            signal(SIGPIPE, SIG_IGN)
            reader.imageChannel = ImageChannel(approval: { alias, guid in
                env["EXCLUDED_GUID"] == guid ? nil : grants[alias]
            }, decode: { data, mime, remaining in
                let worker = Process(), input = Pipe(), output = Pipe()
                worker.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
                worker.arguments = ["decode"]
                worker.environment = ["MIME": mime, "MICROS": String(Int(remaining * 1_000_000))]
                worker.standardInput = input
                worker.standardOutput = output
                worker.standardError = FileHandle.nullDevice
                try worker.run()
                try? input.fileHandleForWriting.write(contentsOf: data)
                try? input.fileHandleForWriting.close()
                let result = output.fileHandleForReading.readDataToEndOfFile()
                worker.waitUntilExit()
                try require(worker.terminationReason == .exit && worker.terminationStatus == 0, .invalidRecord)
                return result
            }, send: { data in
                try out.write(contentsOf: data + Data([10]))
            })
        }
        if env["RETRY_SERVICE"] == "1" {
            // No file event or 60-second timer can trigger the second retry.
            Service(reader).run()
        }
        print(reader.tick().rawValue)
    }
}
