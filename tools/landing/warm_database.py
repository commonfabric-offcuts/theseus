from __future__ import annotations

"""Read the current database once after this publication verified and cleaned up."""

from contextlib import ExitStack, contextmanager
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import time

KIT = Path(__file__).resolve().parent
sys.path.insert(0, str(KIT))
# Load only the standalone file-lock utility. Importing the Core package
# would initialize the SQLite runtime in the reader.
sys.path.append(str(KIT.parents[1] / 'aim_next'))
import host_work  # noqa: E402
sys.path.pop()
import config  # noqa: E402
from released_evidence_archive import regular_file  # noqa: E402

LOCKS = ('landing-pending', 'landing-running')
BLOCK = 1024 * 1024


def inherited_locks():
    """Only forward the pair owned by the landing wrapper, never unrelated fds."""
    try:
        directory = host_work.lock_dir()
        targets = [(directory / name).lstat() for name in LOCKS]
        descriptors = os.listdir('/dev/fd')
    except OSError:
        return ()
    found = {}
    for name in descriptors:
        if not name.isdecimal() or int(name) < 3:
            continue
        fd = int(name)
        try:
            info = os.fstat(fd)
        except OSError:
            continue  # /dev/fd includes the already closed directory itself.
        for index, target in enumerate(targets):
            if os.path.samestat(info, target):
                found[index] = fd
    return (found[0], found[1]) if len(found) == 2 else ()


@contextmanager
def publication_locks(label, work):
    # In-line publication already owns both exclusive locks. Reassert on
    # the inherited open file descriptions without unlocking or downgrading.
    # A standalone retry must exclude a new landing for the whole read.
    with ExitStack() as stack:
        inherited = inherited_locks()
        if inherited:
            for fd in inherited:
                if json.loads(os.pread(fd, 4096, 0))['label'] != label:
                    raise ValueError('different landing')
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        else:
            for name in LOCKS:
                stack.enter_context(host_work.lock(name, fcntl.LOCK_SH | fcntl.LOCK_NB))
        # Other releases and direct housekeeping use this same cleanup lock.
        fd = os.open(work / '.released-work.lock', os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
        stack.callback(os.close, fd)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def pressure():
    return subprocess.check_output(
        ['/usr/sbin/sysctl', '-n', 'kern.memorystatus_vm_pressure_level'],
        timeout=3, stderr=subprocess.PIPE).strip()


def read_json(path):
    with regular_file(path) as source:
        return json.load(source)


def check_receipt(path, expected):
    with regular_file(path) as source:
        if source.read(64).strip() != expected or source.read(1):
            raise ValueError('invalid ' + path.name)
        return os.fstat(source.fileno()).st_mtime_ns // 1_000_000


def warm(settings, publication, release):
    folder = publication.parent
    if (publication != publication.resolve(strict=True) or not publication.name.startswith('publish-')
            or folder.parent != Path(settings['work']).resolve(strict=True)):
        raise ValueError('unexpected publication directory')
    spec = read_json(folder / 'SPEC.json')
    if type(release) is not int or release < 1 or spec['release'] != release:
        raise ValueError('different release')
    with publication_locks(f"{release} {spec['items'][0]}", folder.parent):
        check_receipt(publication / 'verify.exit', b'0')
        check_receipt(publication / 'cleanup.exit', b'0')
        marker_ms = check_receipt(publication / 'postpublication-complete', str(release).encode())
        verified = read_json(publication / 'RELEASE-VERIFICATION.json')
        if (verified['release'] != release or verified['runtime']['observed'] != 'live'
                or verified['items'] != spec['items']):
            raise ValueError('not the current verified publication')
        path, instance_id = config.checked_database(settings)
        if not instance_id or verified['instance_id'] != instance_id:
            raise ValueError('different verified instance')
        head = subprocess.check_output(['git', '-C', settings['live'], 'rev-parse', 'HEAD'],
                                       text=True, timeout=5, stderr=subprocess.PIPE).strip()
        if head != verified['commit']:
            raise ValueError('live checkout changed')
        deployed = read_json(folder / 'deploy' / '10-verify.json')['deployed_at']
        report = dict(instance_id=instance_id, release=release, commit=head, deployed_at=deployed, cleanup_ms=marker_ms)
        claim = folder / f'warm-{release}.started'
        if pressure() != b'1':
            raise ValueError('memory pressure is not normal')
        with regular_file(path) as database:
            size = os.fstat(database.fileno()).st_size
            if not size:
                raise ValueError('empty database')
            # An interrupted or concurrent publication must not start a second scan.
            try:
                with claim.open('x') as receipt:
                    receipt.write(publication.name + '\n')
            except FileExistsError:
                return dict(report, status='already started')
            start = time.monotonic()
            remaining = size
            while remaining:
                block = database.read(min(remaining, BLOCK))
                if not block:
                    raise OSError('database shrank during warm pass')
                remaining -= len(block)
            return dict(report, status='read', bytes=size, elapsed_ms=round((time.monotonic() - start) * 1000),
                        completed_ms=time.time_ns() // 1_000_000)


def main(argv):
    directory, number = argv
    try:
        report = warm(config.load(), Path(directory), int(number))
    except (OSError, ValueError, KeyError, IndexError, TypeError, subprocess.SubprocessError, SystemExit) as error:
        print(json.dumps(dict(release=number, status='incomplete', reason=str(error))))
        return 2
    print(json.dumps(report))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
