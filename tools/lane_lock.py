"""Lane test runs and landings on one Mac share locks instead of hold and FREE posts (1195).

A lane wraps each test run:   python3 tools/lane_lock.py run --label "1174 green" -- node --test ...
A landing wraps its suite:    python3 tools/lane_lock.py landing --label "398 1160" -- bash land-ordinary.sh ...
Anyone reads who holds what:  python3 tools/lane_lock.py status

Use run --background for discretionary builder tests while Live is active.
The command and its descendants run at nice 15 or inherit a lower CPU priority.
Normal runs inherit the wrapper priority. The active slot and
run-priorities.jsonl in the lock directory record the command priority.

Run admissions are spaced 25 seconds apart across all seats and the landing kit.
The lock directory may contain run-admission.json with integer spacing_ms (0 disables
spacing) and optional max_runnable (maximum number of runnable processes).
Waits for either condition hold no slot or landing locks. Landings and service boot jobs are exempt.
A run waits while a landing is pending or running, then takes one of the run slots.
A landing first marks itself pending, so no new run starts, then waits for the runs
already started to end. Every lock is a kernel flock on an open file, and the wrapped command
inherits that file, so the lock is held until both the wrapper and its command have exited,
for any reason: a wrapper killed with kill -9 leaves the lock with its still-running command.

Slot waits are appended to run-slot-waits.jsonl in the lock directory. Each row records
the seat, first UTC epoch start in milliseconds, and total monotonic slot wait in
milliseconds. Interrupted admissions are marked abandoned. Use THESEUS_LANE_SEAT
to identify a seat outside its hosted work directory.
"""
from __future__ import annotations

import argparse
import fcntl
import json
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import time
from contextlib import ExitStack, contextmanager, nullcontext
from functools import partial

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from aim_next.host_work import lock_dir, test_environment  # noqa: E402

SLOTS = 3
SPACING_MS = 25_000
WAIT_LOG = 'run-slot-waits.jsonl'
PRIORITY_LOG = 'run-priorities.jsonl'
BACKGROUND_NICE = 15
RUN_SIGNALS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)


class Held:
    """An open file whose flock is held; the label written into it names the holder."""

    def __init__(self, path, mode, blocking=True):
        self.path = path
        self.named = False
        self.fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o644)
        try:
            fcntl.flock(self.fd, mode | (0 if blocking else fcntl.LOCK_NB))
        except BlockingIOError:
            os.close(self.fd)
            raise

    def name(self, label, *, nice=None):
        record = {'label': label, 'pid': os.getpid(), 'since': time.strftime('%Y-%m-%dT%H:%M:%S%z')}
        if nice is not None:
            record['nice'] = nice
        os.ftruncate(self.fd, 0)
        os.pwrite(self.fd, json.dumps(record).encode(), 0)
        self.named = True

    def release(self):
        if self.fd is not None:
            if self.named:
                try:
                    os.ftruncate(self.fd, 0)
                except OSError:
                    pass
            os.close(self.fd)
            self.fd = None


def holder(path):
    """The label in a lock file, or None when nobody holds it."""
    try:
        fd = os.open(path, os.O_RDWR)
    except FileNotFoundError:
        return None
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except BlockingIOError:
            data = os.pread(fd, 4096, 0).decode(errors='replace')
            try:
                return json.loads(data)
            except ValueError:
                return {'label': 'unnamed', 'pid': None, 'since': None}
        fcntl.flock(fd, fcntl.LOCK_UN)
        return None
    finally:
        os.close(fd)


def inside_admission():
    """Recognize the running lock inherited from either lane wrapper."""
    try:
        running = (lock_dir() / "landing-running").stat()
    except FileNotFoundError:
        return False
    for fd in os.listdir("/dev/fd"):
        try:
            opened = os.fstat(int(fd))
        except OSError:
            continue
        if (opened.st_dev, opened.st_ino) == (running.st_dev, running.st_ino):
            return True
    return False


def say(text):
    print('lane-lock: ' + text, file=sys.stderr, flush=True)


def wait_notice(text):
    # An undrained pipe must not stop a silent command from being admitted.
    # Changing O_NONBLOCK would also change the parent's and child's stderr.
    try:
        if sys.stderr is not None and select.select([], [sys.stderr], [], 0)[1]:
            os.write(sys.stderr.fileno(), ('lane-lock: ' + text[:100] + '\n').encode())
    except (OSError, ValueError):
        pass


def run_seat():
    explicit = os.environ.get('THESEUS_LANE_SEAT')
    if explicit:
        return explicit
    cwd = Path.cwd()
    for folder in (cwd, *cwd.parents):
        if (folder.name == 'work' and folder.parent.name.startswith('seat-')
                and folder.parent.parent.name == 'seats'
                and folder.parent.parent.parent.name == 'hosted-runner'):
            profiles = list(folder.parent.glob('*.profile.json'))
            if len(profiles) == 1:
                return profiles[0].name[:-len('.profile.json')]
            return folder.parent.name
    return 'unknown'


def record_slot_wait(directory, waits, *, abandoned):
    if not waits:
        return
    try:
        record = {'seat': run_seat(), 'started_ms': waits[0][0],
                  'duration_ms': sum(duration for _, duration in waits) // 1000000,
                  'abandoned': abandoned}
        data = (json.dumps(record) + '\n').encode('utf-8')
        fd = os.open(directory / WAIT_LOG, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        try:
            if os.write(fd, data) != len(data):
                say('slot wait measurement was only partly written')
        finally:
            os.close(fd)
    except OSError as error:
        say('could not record the slot wait: {}'.format(error))


def record_run_priority(directory, label, nice, background):
    try:
        record = {'label': label, 'seat': run_seat(), 'pid': os.getpid(), 'nice': nice,
                  'background': background, 'admitted_ms': time.time_ns() // 1000000}
        data = (json.dumps(record) + '\n').encode('utf-8')
        fd = os.open(directory / PRIORITY_LOG, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NONBLOCK, 0o600)
        try:
            os.write(fd, data)
        finally:
            os.close(fd)
    except OSError:
        # The active slot still carries the priority when its log is unavailable.
        pass


def admission_policy(directory):
    try:
        settings = json.loads((directory / 'run-admission.json').read_text())
    except FileNotFoundError:
        return SPACING_MS, None
    if not isinstance(settings, dict) or settings.keys() - {'spacing_ms', 'max_runnable'}:
        raise ValueError('run-admission.json accepts only spacing_ms and max_runnable')
    spacing = settings.get('spacing_ms', SPACING_MS)
    limit = settings.get('max_runnable')
    if type(spacing) is not int or spacing < 0:
        raise ValueError('spacing_ms must be a nonnegative integer')
    if 'max_runnable' in settings and (type(limit) is not int or limit < 1):
        raise ValueError('max_runnable must be a positive integer')
    return spacing, limit


def runnable_count():
    # ps includes flags after the process state (for example, R+).
    states = subprocess.check_output(['/bin/ps', '-A', '-o', 'state='], timeout=2).split()
    if not states:
        raise ValueError('no process states returned by ps')
    return sum(state.startswith(b'R') for state in states)


def host_time_ns():
    # On this Mac, Python 3.9's monotonic_ns() is relative to each process.
    return time.clock_gettime_ns(time.CLOCK_MONOTONIC)


@contextmanager
def admission_window(directory):
    """Serialize the eligibility check through the successful reservation, never a wait."""
    reported = None
    while True:
        clock = Held(directory / 'run-last-admission', fcntl.LOCK_EX)
        try:
            spacing, limit = admission_policy(directory)
            previous = os.pread(clock.fd, 32, 0)
            elapsed = host_time_ns() - int(previous) if previous else -1
            # A later timestamp belongs to the previous boot.
            if 0 <= elapsed < spacing * 1_000_000:
                delay = min(1_000_000_000, spacing * 1_000_000 - elapsed) / 1_000_000_000
                reason = 'waiting for run spacing'
            elif limit is not None and runnable_count() > limit:
                delay = 1.0
                reason = f'waiting for at most {limit} runnable processes'
            else:
                yield clock
                return
        finally:
            clock.release()
        if reason != reported:
            wait_notice(reason)
            reported = reason
        time.sleep(delay)


def available_slot(directory, slots):
    for index in range(slots):
        try:
            return Held(directory / f'run-slot-{index}', fcntl.LOCK_EX, blocking=False)
        except BlockingIOError:
            pass
    return None


def run_child(command, held, *, env=None, descriptors=(), set_nice=None):
    # The single-threaded CLI sets priority in the child before exec. The command
    # keeps the open locks so they can outlive a killed wrapper.
    prepare = partial(os.setpriority, os.PRIO_PROCESS, 0, set_nice) if set_nice is not None else None
    child = subprocess.Popen(command, env=env, pass_fds=[*(h.fd for h in held), *descriptors],
                             preexec_fn=prepare)

    def forward(signum, _frame):
        child.send_signal(signum)
    for signum in RUN_SIGNALS:
        signal.signal(signum, forward)
    return child.wait()


def claim_run(directory, label, slot, clock):
    """Keep both locks and advance the shared clock only if no landing is pending."""
    with ExitStack() as cleanup:
        cleanup.callback(slot.release)
        try:
            gate = Held(directory / 'landing-pending', fcntl.LOCK_SH, blocking=False)
        except BlockingIOError:
            return None
        try:
            running = Held(directory / 'landing-running', fcntl.LOCK_SH)
            cleanup.callback(running.release)
            slot.name(label)
            # Fixed width allows one write on the same flock inode, even after reboot.
            if clock is not None:
                stamp = f'{host_time_ns():020d}\n'.encode()
                if os.pwrite(clock.fd, stamp, 0) != len(stamp):
                    raise OSError('incomplete run admission timestamp')
            cleanup.pop_all()
            return slot, running
        finally:
            gate.release()


def admit(directory, label, slots, waits, *, boot=False):
    # Bisect probes also enter here directly, without the CLI signal handler.
    try:
        return _wait_for_run(directory, label, slots, waits, boot)
    except Exception:
        # A policy or sampler error can follow one or more full-slot waits.
        record_slot_wait(directory, waits, abandoned=True)
        raise


def _wait_for_run(directory, label, slots, waits, boot):
    """Check again after any wait. Only time with all slots busy is a slot wait."""
    full = False
    while True:
        with (nullcontext() if boot else admission_window(directory)) as clock:
            slot = available_slot(directory, slots)
            if slot is not None:
                admitted = claim_run(directory, label, slot, clock)
                if admitted is not None:
                    return admitted
        if slot is None:
            started_ms, started_ns = time.time_ns() // 1_000_000, time.monotonic_ns()
            try:
                if not full:
                    wait_notice('all {} run slots are in use; waiting'.format(slots))
                time.sleep(1.0)
            finally:
                waits.append((started_ms, time.monotonic_ns() - started_ns))
            full = True
        else:
            full = False
            pending = holder(directory / 'landing-pending')
            wait_notice('a landing is pending ({}); waiting for it to end'.format((pending or {}).get('label')))
            Held(directory / 'landing-pending', fcntl.LOCK_SH).release()


class AdmissionInterrupted(BaseException):
    def __init__(self, signum):
        self.signum = signum


def service_boot(command):
    """Match the installed setup_instance login and boot jobs, independent of labels."""
    return (len(command) == 9 and command[1] == '-I' and command[3] == '--config'
            and command[5] == 'boot' and command[6] in ('server', 'runner')
            and command[7] == '--binding'
            and Path(command[2]).resolve() == Path(__file__).resolve().with_name('setup_instance.py'))


def run(label, command, slots=SLOTS, *, background=False):
    directory = lock_dir()
    waits = []

    def interrupt(signum, _frame):
        raise AdmissionInterrupted(signum)

    previous = {}
    for signum in RUN_SIGNALS:
        if signal.getsignal(signum) != signal.SIG_IGN:
            previous[signum] = signal.signal(signum, interrupt)
    try:
        try:
            slot, running = admit(directory, label, slots, waits, boot=service_boot(command))
        finally:
            for signum, handler in previous.items():
                signal.signal(signum, handler)
    except AdmissionInterrupted as error:
        record_slot_wait(directory, waits, abandoned=True)
        # Preserve the signal exit status after recording the abandoned wait.
        signal.signal(error.signum, signal.SIG_DFL)
        signal.raise_signal(error.signum)
        return 128 + error.signum
    try:
        record_slot_wait(directory, waits, abandoned=False)
        with test_environment() as (env, descriptors):
            inherited_nice = os.getpriority(os.PRIO_PROCESS, 0)
            nice = max(inherited_nice, BACKGROUND_NICE) if background else inherited_nice
            slot.name(label, nice=nice)
            record_run_priority(directory, label, nice, background)
            return run_child(command, [running, slot], env=env, descriptors=descriptors,
                             set_nice=nice if nice != inherited_nice else None)
    finally:
        slot.release()
        running.release()


@contextmanager
def landing_lock(label):
    directory = lock_dir()
    pending = Held(directory / 'landing-pending', fcntl.LOCK_EX)
    pending.name(label)
    try:
        open_runs = [h for h in (holder(directory / 'run-slot-{}'.format(i)) for i in range(SLOTS)) if h]
        if open_runs:
            say('waiting for {} open run(s): {}'.format(len(open_runs), ', '.join(h.get('label', '?') for h in open_runs)))
        running = Held(directory / 'landing-running', fcntl.LOCK_EX)
        running.name(label)
        try:
            say('landing {} holds the lock; no lane run starts until it ends'.format(label))
            yield [pending, running]
        finally:
            running.release()
    finally:
        pending.release()


def landing(label, command):
    with landing_lock(label) as held:
        return run_child(command, held)


def status():
    directory = lock_dir()
    lines = []
    for name in ('landing-pending', 'landing-running'):
        h = holder(directory / name)
        lines.append('{}: {}'.format(name, '{} (pid {}, since {})'.format(h.get('label'), h.get('pid'), h.get('since')) if h else 'free'))
    for index in range(SLOTS):
        h = holder(directory / 'run-slot-{}'.format(index))
        lines.append('run-slot-{}: {}'.format(index, '{} (pid {}, since {})'.format(h.get('label'), h.get('pid'), h.get('since')) if h else 'free'))
    return '\n'.join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    sub = parser.add_subparsers(dest='action', required=True)
    for action in ('run', 'landing'):
        p = sub.add_parser(action)
        p.add_argument('--label', required=True)
        if action == 'run':
            p.add_argument('--background', action='store_true',
                           help='lower the command to nice 15 when its inherited priority is higher')
        p.add_argument('command', nargs=argparse.REMAINDER)
    sub.add_parser('status')
    args = parser.parse_args(argv)
    if args.action == 'status':
        print(status())
        return 0
    command = args.command[1:] if args.command[:1] == ['--'] else args.command
    if not command:
        parser.error('a command follows --')
    if args.action == 'run':
        # Locks are passed to the command. Keep an absent stderr from
        # becoming a lock descriptor that either process could write to.
        if sys.stderr is None:
            sink = os.open(os.devnull, os.O_WRONLY)
            if sink == 2:
                os.set_inheritable(sink, True)
            else:
                try:
                    os.dup2(sink, 2)
                finally:
                    os.close(sink)
        return run(args.label, command, background=args.background)
    return landing(args.label, command)


if __name__ == '__main__':
    sys.exit(main())
