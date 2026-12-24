import Darwin
import Foundation
import SQLite3

// Test build only. Deny even preparing a body read on a metadata-only pass.
func installSyntheticGuard(_ db: OpaquePointer) throws {
    guard getenv("METADATA_ONLY") != nil else { return }
    let code = sqlite3_set_authorizer(db, { _, action, table, column, _, _ in
        if action == SQLITE_READ, let table, let column, String(cString: table) == "message",
           ["text", "attributedbody"].contains(String(cString: column).lowercased()) {
            return SQLITE_DENY
        }
        return SQLITE_OK
    }, nil)
    try require(code == SQLITE_OK, .database)
}

@main struct Fixture {
    static func main() {
        umask(0o077)
        let cwd = FileManager.default.currentDirectoryPath
        guard CommandLine.arguments.count == 2, let now = Int64(CommandLine.arguments[1]),
              URL(fileURLWithPath: cwd).lastPathComponent.hasPrefix("theseus-synthetic-"),
              now > 1_000_000_000_000, now < 2_000_000_000_000 else { exit(EX_USAGE) }
        let locations = Locations(home: cwd + "/fake-login", spool: cwd + "/fake-share",
                                  admin: getuid(), host: getuid(), group: getgid())
        let reader = Reader(locations, clock: { now }, validateGroup: {})
        print(reader.tick().rawValue)
    }
}
