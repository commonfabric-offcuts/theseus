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
from publication_lock import work_lock_fd  # noqa: E402
from released_evidence_archive import regular_file  # noqa: E402

LOCKS = ('landing-pending', 'landing-running')
BLOCK = 1024 * 1024
HOUSEKEEPING_WAIT = 30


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
        # First publication still owns cleanup's flock. Only recovery after a
        # lost publisher may need to wait for an independent sweep.
        fd = work_lock_fd(work)
        stack.callback(os.close, fd)
        deadline = time.monotonic() + HOUSEKEEPING_WAIT
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise
                time.sleep(min(0.25, remaining))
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


def verified_cleanup(settings, publication, release):
    folder = publication.parent
    if (publication != publication.resolve(strict=True) or not publication.name.startswith('publish-')
            or folder.parent != Path(settings['work']).resolve(strict=True)):
        raise ValueError('unexpected publication directory')
    spec = read_json(folder / 'SPEC.json')
    if type(release) is not int or release < 1 or spec['release'] != release:
        raise ValueError('different release')
    check_receipt(publication / 'verify.exit', b'0')
    check_receipt(publication / 'cleanup.exit', b'0')
    marker_ms = check_receipt(publication / 'postpublication-complete', str(release).encode())
    verified = read_json(publication / 'RELEASE-VERIFICATION.json')
    start = read_json(folder / 'DEPLOY-START.json')
    if (verified['release'] != release or verified['items'] != spec['items']
            or start['release'] != release or start['merge'] != verified['commit']):
        raise ValueError('different verified release')
    path, instance_id = config.checked_database(settings)
    if not instance_id or verified['instance_id'] != instance_id:
        raise ValueError('different verified instance')
    return verified, path, marker_ms


def completed(settings, folder, release):
    """A retry must not run another sweep after the database was warmed."""
    for marker in sorted(folder.glob('publish-*/postpublication-complete')):
        try:
            verified_cleanup(settings, marker.parent, release)
            return marker.parent
        except (OSError, ValueError, KeyError, TypeError):
            continue  # An incomplete or unrelated receipt cannot replace verification.
    if (folder / f'warm-{release}.started').exists():
        raise ValueError('warm claim without matching verified cleanup')
    return None


def warm(settings, publication, release):
    folder = publication.parent
    work = Path(settings['work']).resolve(strict=True)
    if folder.parent != work:
        raise ValueError('unexpected landing directory')
    spec = read_json(folder / 'SPEC.json')
    with publication_locks(f"{release} {spec['items'][0]}", work):
        verified, path, marker_ms = verified_cleanup(settings, publication, release)
        if verified['runtime']['observed'] != 'live':
            raise ValueError('not the current verified publication')
        head = subprocess.check_output(['git', '-C', settings['live'], 'rev-parse', 'HEAD'],
                                       text=True, timeout=5, stderr=subprocess.PIPE).strip()
        if head != verified['commit']:
            raise ValueError('live checkout changed')
        deployed = read_json(folder / 'deploy' / '10-verify.json')['deployed_at']
        report = dict(instance_id=verified['instance_id'], release=release, commit=head,
                      deployed_at=deployed, cleanup_ms=marker_ms)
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
    if len(argv) != 2 and not (len(argv) == 3 and argv[0] == '--completed'):
        raise SystemExit('usage: warm_database.py [--completed] DIRECTORY RELEASE')
    directory, number = argv[-2:]
    try:
        if argv[:-2] == ['--completed']:
            print(completed(config.load(), Path(directory), int(number)) or '')
            return 0
        report = warm(config.load(), Path(directory), int(number))
    except (OSError, ValueError, KeyError, IndexError, TypeError, subprocess.SubprocessError, SystemExit) as error:
        print(json.dumps(dict(release=number, status='incomplete', reason=str(error))))
        return 2
    print(json.dumps(report))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
