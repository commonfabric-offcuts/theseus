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

private final class Service {
    let reader: Reader
    let timer = DispatchSource.makeTimerSource(queue: .main)
    var watches: [DispatchSourceFileSystemObject] = []
    var scheduled = false

    init(_ paths: Locations) {
        reader = Reader(paths, clock: { Int64(Date().timeIntervalSince1970 * 1000) }) {
            let (group, host) = try members()
            try require(group == paths.group && host == paths.host)
        }
    }

    private func watch(_ path: String) {
        let fd = open(path, O_EVTONLY | O_NOFOLLOW_ANY | O_CLOEXEC)
        guard fd >= 0 else { return }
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
        watches.append(source)
        source.resume()
    }

    func refresh(retry: Bool = true) {
        let result = reader.tick()
        if retry && (result == .busy || result == .early) {
            DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(5)) {
                self.refresh(retry: false)
            }
        }
        for source in watches { source.cancel() }
        watches.removeAll()
        watch(reader.paths.privatePath + "/policy.json")
        if reader.watching {
            watch(reader.paths.dbPath + "-wal")
            watch(reader.paths.home + "/Library/Messages")
        }
    }

    func run() -> Never {
        timer.schedule(deadline: .now(), repeating: .seconds(60), leeway: .seconds(1))
        timer.setEventHandler { self.refresh() }
        timer.resume()
        dispatchMain()
    }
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
Service(Locations(home: home, spool: "/Users/Shared/TheseusMessages", admin: 0, host: host, group: group)).run()
#endif
