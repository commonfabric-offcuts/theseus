from __future__ import annotations

"""One offline-capable approval pass. The launcher uses only the isolated stdlib."""

import fcntl
import grp
import json
import os
from pathlib import Path
import pwd
import re
import selectors
import stat
import subprocess
import sys
import time


LIBRARY = Path('/Library/TheseusMessages')
PROGRAM = LIBRARY / 'apply_groups.py'
CANDIDATES = Path('/Users/Shared/TheseusMessages/candidates')
PYTHON = ['/usr/bin/python3', '-I', '-B', '-S']
LIMIT = 1024 * 1024
FAILURES = {'failed:' + code for code in ('candidate_gone', 'digest_mismatch', 'not_enrolled',
                                           'too_many_members', 'reader_not_ready', 'write_failed')}


def check(ok):
    if not ok:
        raise ValueError()


def run_pass(core, worker):
    """Reread after every settle, including stale ones. Bound even a constantly changing queue."""
    for _ in range(32):
        records = core('pending')
        check(isinstance(records, list))
        if not records:
            return
        pending = {}
        for record in records:
            alias, seq, state = record['alias'], record['seq'], record['state']
            check(re.fullmatch('g-[a-f0-9]{12}', alias) and type(seq) is int and 0 < seq < 2**63)
            check(state in ('approved', 'stopping') and alias not in pending)
            pending[alias] = (seq, state)
        # The reader alone can see which interrupted change needs recovery.
        # Only Core's original snapshot supplies the settlement arguments.
        reply = worker(records)
        check(isinstance(reply, dict) and reply.keys() == {'alias', 'result'})
        alias, result = reply['alias'], reply['result']
        check(isinstance(alias, str) and alias in pending)
        seq, state = pending[alias]
        if isinstance(result, list):
            check(state == 'approved' and len(result) == 2 and result[0] == 'applied')
            check(type(result[1]) is int and 0 < result[1] < 2**63)
            reply = core('settle', alias, str(seq), 'applied', str(result[1]))
        else:
            check(result in FAILURES or (result == 'stopped' and state == 'stopping'))
            reply = core('settle', alias, str(seq), result)
        check(isinstance(reply, dict) and reply.keys() == {'settled'} and type(reply['settled']) is bool)


def invoke(user, shared_gid, argv, data=b''):
    """Both child accounts are unprivileged. Bound JSON and time on both pipes."""
    check(user.pw_uid > 0 and user.pw_gid > 0 and shared_gid > 0)
    env = {'PATH': '/usr/bin:/bin', 'HOME': user.pw_dir, 'LANG': 'en_US.UTF-8'}
    with subprocess.Popen(PYTHON + argv, user=user.pw_uid, group=user.pw_gid, extra_groups=[shared_gid],
                          cwd='/', env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0,
                          stderr=subprocess.DEVNULL, umask=0o077) as proc, selectors.DefaultSelector() as events:
        try:
            deadline = time.monotonic() + 20
            result = bytearray()
            if data:
                events.register(proc.stdin, selectors.EVENT_WRITE)
            else:
                proc.stdin.close()
            events.register(proc.stdout, selectors.EVENT_READ)
            while events.get_map():
                ready = events.select(deadline - time.monotonic())
                check(ready and time.monotonic() < deadline)
                for key, _ in ready:
                    if key.fileobj is proc.stdin:
                        data = data[os.write(key.fd, data[:512]):]
                        if not data:
                            events.unregister(key.fd)
                            proc.stdin.close()
                    else:
                        chunk = os.read(key.fd, 16384)
                        if not chunk:
                            events.unregister(key.fd)
                        result.extend(chunk)
                        check(len(result) <= LIMIT)
            check(proc.wait(timeout=deadline - time.monotonic()) == 0)
            return json.loads(result)
        finally:
            if proc.poll() is None:
                proc.kill()


def once(host, reader, gid, cli, profile):
    check(Path(cli).is_absolute() and Path(cli).name == 'imessage_replies.py' and Path(profile).is_absolute())

    def core(*args):
        return invoke(host, gid, [cli, '--profile', profile, 'chats', *args])

    def worker(records):
        data = json.dumps(records, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        check(len(data) <= LIMIT)
        return invoke(reader, gid, [str(PROGRAM), '--worker', host.pw_name], data)

    run_pass(core, worker)


def main(args):
    check(sys.platform == 'darwin' and sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode)
    check(Path(__file__) == PROGRAM and os.getuid() == os.geteuid())
    check((len(args) == 4 and args[0] == '--once' and os.getuid() == 0) or
          (len(args) == 2 and args[0] == '--worker' and os.getuid() != 0))
    group = grp.getgrnam('theseusmessages')
    check(len(group.gr_mem) == 2 and args[1] in group.gr_mem)
    host = pwd.getpwnam(args[1])
    reader = pwd.getpwnam((set(group.gr_mem) - {host.pw_name}).pop())
    check(host.pw_uid != reader.pw_uid and min(host.pw_uid, reader.pw_uid) > 0)
    if args[0] == '--worker':
        check(reader.pw_uid == os.getuid())
        # Only the dedicated login imports the installed file worker.
        sys.path.insert(0, str(LIBRARY))
        from group_policy import apply
        raw = sys.stdin.buffer.read(LIMIT + 1)
        check(len(raw) <= LIMIT)
        print(json.dumps(apply(Path(reader.pw_dir), CANDIDATES, host.pw_uid, group.gr_gid, json.loads(raw))))
        return
    lock = os.open(LIBRARY, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for path in (LIBRARY, PROGRAM, LIBRARY / 'group_policy.py', LIBRARY / 'imessage_helper.py',
                     LIBRARY / 'imessage_spool.py'):
            info = path.lstat()
            check(info.st_uid == 0 and not info.st_mode & 0o022)
            check(stat.S_ISDIR(info.st_mode) if path == LIBRARY else stat.S_ISREG(info.st_mode))
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        once(host, reader, group.gr_gid, *args[2:])
    finally:
        os.close(lock)


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except Exception:
        sys.exit('Group approval pass unavailable.')
