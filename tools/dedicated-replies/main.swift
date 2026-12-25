import Darwin
import Foundation

#if FIXTURE_APP
// Signing and packaging test only. No serving interface in this build.
exit(EX_USAGE)
#else
private func members() throws -> (gid_t, uid_t) {
    guard let group = getgrnam("theseusmessages")?.pointee, let names = group.gr_mem,
          let a = names[0], let b = names[1], names[2] == nil else { throw Fault.unsafePath }
    let users = [String(cString: a), String(cString: b)]
    let ids = users.compactMap { getpwnam($0)?.pointee.pw_uid }
    guard ids.count == 2, ids.contains(getuid()), !ids.contains(0),
          let host = ids.first(where: { $0 != getuid() }) else { throw Fault.unsafePath }
    return (group.gr_gid, host)
}

private let executable = "/Applications/Theseus Replies.app/Contents/MacOS/TheseusReplies"
guard CommandLine.arguments == [executable, "--serve"], Bundle.main.executablePath == executable,
      Bundle.main.bundleIdentifier == "local.theseus.replies", getppid() == 1,
      getuid() != 0, getuid() == geteuid(), let user = getpwuid(getuid())?.pointee else { exit(EX_USAGE) }
umask(0o077)
private let home = String(cString: user.pw_dir)
guard let (group, host) = try? members() else {
    if let dir = try? Directory(home + "/.theseus-replies", owner: getuid(), mode: 0o700) {
        _ = try? dir.publish("status.json", canonical(["code": Fault.unsafePath.rawValue,
            "at_ms": Int64(Date().timeIntervalSince1970 * 1000)]), replaceStatus: true)
    }
    exit(EX_CONFIG)
}
private let paths = Locations(home: home, spool: "/Users/Shared/TheseusMessages", admin: 0, host: host, group: group)
private let reader = Reader(paths, clock: { Int64(Date().timeIntervalSince1970 * 1000) }) {
    let (group, host) = try members()
    try require(group == paths.group && host == paths.host)
}
Service(reader).run()
#endif
