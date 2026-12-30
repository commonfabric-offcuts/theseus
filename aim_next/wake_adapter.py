from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import errno
import json
import os
from pathlib import Path
import re
import select
import signal
import stat
import subprocess
import time

from .authority import AuthorityError, RunnerGuard
from .contract import PIPELINE_ITEM_TITLE_BYTES, StoreError
from .profile import ProfileError, load_profile


MAX_ROUTE_BYTES = 65536
MAX_ARG_BYTES = 16384
MAX_STDIN_BYTES = 8192
BINDING_FIELDS = {"instance_id", "actor_id", "db_path", "authority_id", "authority_epoch"}
CLAIM_FIELDS = {"attempt_id", "claim_token", "recipient_id", "wake_generation",
                "captured_seq", "lease_until_ms", "route_binding"}


class RouteUnavailable(Exception):
    """A selected route cannot be used; the reason contains no local data."""

    def __init__(self, code):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class PreparedRoute:
    # Internal, ephemeral data, not a receipt or authorization to dispatch later.
    argv: tuple
    stdin: bytes
    executable: str


# A broker's exit when the notice it would add is already waiting unread in
# the agent's chat: nothing new reached the agent, so it is not an unanswered wake.
QUEUED_EXIT = 10

# A broker that refuses may say why: its whole standard output is one line,
# {"refused": CODE, ...}, at most REFUSAL_BYTES. CODE is a fixed code, and a
# Codex version refusal carries the version found and the version reviewed
# ("codex_version:0.167.0-alpha.3.2:0.163.0-alpha.10.2"). Fields it does not
# know are ignored; any other output, or none (an older broker), is the
# anonymous "broker_exit" as before (docs/codex-broker.md).
REFUSAL_BYTES = 1024
REFUSAL = re.compile(r"(?:codex|broker)_[a-z_]{1,24}(?::[0-9A-Za-z][0-9A-Za-z.+-]{0,39}:[0-9A-Za-z][0-9A-Za-z.+-]{0,39})?")
# Output is read as it comes, so a broker never blocks on a full pipe; past
# REFUSAL_BYTES it is no refusal line and the rest is discarded unread.
_OUTPUT_BLOCK = 65536


def refusal_reason(output):
    """The reason in a broker's standard output, or None when it is not exactly one refusal line."""
    if not isinstance(output, (bytes, bytearray)) or len(output) > REFUSAL_BYTES or output.count(b"\n") != 1 \
            or not output.endswith(b"\n"):
        return None
    try:
        value = json.loads(bytes(output).decode("utf-8"), object_pairs_hook=_unique, parse_constant=_constant)
    except (RouteUnavailable, ValueError, UnicodeError, RecursionError):
        return None
    reason = value.get("refused") if isinstance(value, dict) else None
    return reason if isinstance(reason, str) and REFUSAL.fullmatch(reason) else None


class _Output:
    """A broker's standard output, read without blocking, keeping only what could be a refusal line."""

    def __init__(self, fd):
        self.fd = fd
        self.kept = bytearray()
        self.over = False
        self.ended = False

    def drain(self, limit=None):
        """Read what is there now (at most limit blocks); True once the output has ended.

        A read that fails is no refusal line and ends the reading: what the
        broker printed never decides more than its reason."""
        count = 0
        while not self.ended and (limit is None or count < limit):
            try:
                block = os.read(self.fd, _OUTPUT_BLOCK)
            except (BlockingIOError, InterruptedError):
                return False
            except OSError:
                self.over = self.ended = True
                break
            count += 1
            if not block:
                self.ended = True
                break
            if not self.over:
                self.kept.extend(block)
                if len(self.kept) > REFUSAL_BYTES:
                    self.over = True
                    self.kept.clear()
        return self.ended

    def reason(self):
        return None if self.over else refusal_reason(self.kept)


@dataclass(frozen=True)
class RouteResult:
    outcome: str
    exit_code: int | None
    reason: str


class AdapterFault(Exception):
    """The caller must persist a pause; only fixed nonsecret codes escape.

    cleanup_unconfirmed names the child it could not confirm, as (pid,
    started_at), so the pause can record exactly which group it waits on."""

    def __init__(self, code, child=None):
        super().__init__(code)
        self.child = child


# Preserve ownership if cleanup cannot be confirmed. The dedicated runner must
# pause and exit; an invocation in the same process first confirms these again.
# Inherited guards independently fence children.
_UNCONFIRMED_CHILDREN = []
_PS_LIMIT = 1048576
# Cleanup always has at least this long, however little of the runner's lease
# is left (a wall-clock jump can end a lease at once); otherwise it has until
# the lease ends. Escalation from TERM to KILL comes after ESCALATE_NS.
CLEANUP_FLOOR_NS = 1000000000
ESCALATE_NS = 400000000
# A member ps lists live whose exit event the kernel will not arm (ESRCH: it is
# part-way through exiting) has no event to say when it is gone. It is listed
# again after a pause that starts at EXITING_FIRST_NS and doubles up to
# EXITING_MOST_NS, so one stuck in its exit costs at most a listing a second.
EXITING_FIRST_NS = 10000000
EXITING_MOST_NS = 1000000000


def _ticks():
    return time.clock_gettime_ns(time.CLOCK_MONOTONIC_RAW)


def _remaining(deadline):
    return max(0.0, (deadline - _ticks()) / 1000000000)


def _lease_bound(owner_lease_until_ms):
    """The runner's lease end as a monotonic deadline, fixed now so a later
    wall-clock change cannot move it."""
    if type(owner_lease_until_ms) is not int:
        return _ticks()
    left_ms = owner_lease_until_ms - int(time.time() * 1000)
    return _ticks() + max(0, left_ms) * 1000000


def _process_group(pid, deadline, *, leader=True):
    """One full process listing, never a killpg(0) existence test or broker reap.

    Bounded by the caller's deadline alone (None: no bound), which keeps the
    invocation inside the runner's lease: ps is waited on for as long as the
    caller may act, so a ps slowed by load is not a failed observation. With
    leader, the retained leader must appear; without, an absent leader is
    simply not a member."""
    if deadline is not None and not _remaining(deadline):
        raise AdapterFault("process_observation_failed")
    helper = subprocess.Popen(["/bin/ps", "-A", "-o", "pid=,pgid=,stat="],
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, shell=False,
                              env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"})
    raw = bytearray()
    try:
        os.set_blocking(helper.stdout.fileno(), False)
        while True:
            left = None if deadline is None else _remaining(deadline)
            if left is not None and not left:
                raise AdapterFault("process_observation_failed")
            if not select.select([helper.stdout], [], [], left)[0]:
                raise AdapterFault("process_observation_failed")
            block = os.read(helper.stdout.fileno(), min(16384, _PS_LIMIT + 1 - len(raw)))
            if not block:
                break
            raw.extend(block)
            if len(raw) > _PS_LIMIT:
                raise AdapterFault("process_observation_failed")
        # Its output ended, so it is ending: it is waited on itself.
        if helper.wait() != 0:
            raise AdapterFault("process_observation_failed")
        members = {}
        seen = set()
        for line in raw.decode("ascii").splitlines():
            parts = line.split()
            if (len(parts) != 3 or not parts[0].isdigit() or not parts[1].isdigit()
                    or not parts[2] or parts[2][0] not in "RSDITZUX?"):
                raise AdapterFault("process_observation_failed")
            row_pid, pgid = int(parts[0]), int(parts[1])
            if row_pid in seen:
                raise AdapterFault("process_observation_failed")
            seen.add(row_pid)
            if pgid == pid:
                members[row_pid] = parts[2]
        # A live or zombie direct child reserves this identity. An absent leader
        # is ambiguous (possibly an unrelated reaper), never permission to signal.
        if leader and pid not in members:
            raise AdapterFault("leader_identity_unconfirmed")
        return members
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        raise AdapterFault("process_observation_failed") from error
    finally:
        helper.stdout.close()
        # This is our separate, direct ps child. It has no descendants. Reaping
        # it has no bearing on the retained broker leader's process group; once
        # killed it ends, so it is waited on itself, past the deadline if need be.
        if helper.poll() is None:
            helper.kill()
            helper.wait()


class _GroupWatch:
    """The live members of one process group, each with its exit event armed.

    A process listing is the truth; the exit events only say when to look
    again. Every member a listing shows live is armed before the wait that
    follows it, so its exit, before or after arming, always ends that wait:
    an armed member's exit fires its event, and one already gone cannot be
    armed (ESRCH) and is looked at again after a short pause instead."""

    def __init__(self, pgid, *, leader):
        self.pgid, self.leader = pgid, leader
        self.armed = set()
        self.queue = select.kqueue()

    def close(self):
        self.queue.close()

    def live(self, deadline):
        """(live members, those of them whose exit event the kernel would not arm)."""
        members = _process_group(self.pgid, deadline, leader=self.leader)
        live = {pid for pid, state in members.items() if not state.startswith("Z")}
        unwatched = set()
        for pid in live - self.armed:
            try:
                self.queue.control([select.kevent(pid, filter=select.KQ_FILTER_PROC,
                    flags=select.KQ_EV_ADD | select.KQ_EV_ENABLE | select.KQ_EV_ONESHOT,
                    fflags=select.KQ_NOTE_EXIT)], 0, 0)
            except OSError as error:
                # Gone since the listing, or part-way through exiting: no event
                # will come for it.
                if error.errno != errno.ESRCH:
                    raise AdapterFault("exit_observation_failed") from error
                unwatched.add(pid)
            else:
                self.armed.add(pid)
        return live, unwatched

    def wait(self, until):
        """Until an armed member exits or until (None: for as long as that takes)."""
        timeout = None if until is None else _remaining(until)
        if timeout is None and not self.armed:
            # Nothing could ever end this wait.
            raise AdapterFault("exit_observation_failed")
        events = self.queue.control(None, max(1, len(self.armed)), timeout)
        for event in events:
            if event.flags & select.KQ_EV_ERROR:
                raise AdapterFault("exit_observation_failed")
            self.armed.discard(event.ident)
        return bool(events)


def _empty_twice(watch, deadline, on_live=None):
    """Return once two listings in a row find no live member.

    Between listings it waits on armed members' exits, on on_live's own
    deadline (its next escalation), and, while a live member cannot be
    watched, on a pause that doubles. Past deadline it is unconfirmed."""
    empty = 0
    pause = EXITING_FIRST_NS
    while True:
        live, unwatched = watch.live(deadline)
        if not live:
            empty += 1
            if empty >= 2:
                return
            continue
        empty = 0
        until = on_live(live) if on_live is not None else deadline
        if unwatched:
            again = _ticks() + pause
            until = again if until is None else min(until, again)
            pause = min(2 * pause, EXITING_MOST_NS)
        if not watch.wait(until) and deadline is not None and not _remaining(deadline):
            raise AdapterFault("cleanup_unconfirmed")


def wait_group_gone(pgid):
    """Block until no live process is left in process group pgid, with no bound.

    For an observer that does not own the group: it never signals, and it
    never needs the group's leader, which may long since have been reaped.
    It wakes on members' exit events and confirms with two listings in a row.
    Returns None once gone, or the fixed code of the observation that failed,
    when gone is not known."""
    try:
        watch = _GroupWatch(pgid, leader=False)
    except OSError:
        return "exit_observation_failed"
    try:
        _empty_twice(watch, None)
    except AdapterFault as fault:
        return str(fault)
    finally:
        watch.close()
    return None


def _cleanup_child(child, deadline):
    """Confirm no live group members, then and only then reap its leader.

    Waits on members' exits, never on a fixed budget: only deadline (the
    runner's lease end) bounds it. TERM on the first live member, KILL
    ESCALATE_NS later."""
    escalate = _ticks() + ESCALATE_NS
    sent = []
    saw_descendant = []

    def on_live(live):
        if any(pid != child.pid for pid in live):
            saw_descendant.append(True)
        next_signal = None
        if not sent:
            next_signal = signal.SIGTERM
        elif len(sent) == 1 and _ticks() >= escalate:
            next_signal = signal.SIGKILL
        if next_signal is not None:
            sent.append(next_signal)
            try:
                os.killpg(child.pid, next_signal)
            except OSError as error:
                # The retained leader still reserves this group. A member
                # can exit between observation and signal; only a later
                # observation may confirm cleanup. Do not reset escalation.
                if error.errno not in (errno.EPERM, errno.ESRCH):
                    raise
        return deadline if len(sent) == 2 else min(escalate, deadline)

    watch = _GroupWatch(child.pid, leader=True)
    try:
        _empty_twice(watch, deadline, on_live)
    finally:
        watch.close()
    # Two listings found its leader a zombie and nothing else live: reaping it is immediate.
    return child.wait(), bool(saw_descendant)


def _watch_exit(queue, child, deadline):
    try:
        events = queue.control([select.kevent(child.pid, filter=select.KQ_FILTER_PROC,
            flags=select.KQ_EV_ADD | select.KQ_EV_ENABLE | select.KQ_EV_ONESHOT,
            fflags=select.KQ_NOTE_EXIT)], 1, 0)
        for event in events:
            if event.flags & select.KQ_EV_ERROR:
                if event.data != errno.ESRCH:
                    raise AdapterFault("exit_observation_failed")
            elif event.ident == child.pid and event.fflags & select.KQ_NOTE_EXIT:
                return True
    except OSError as error:
        if error.errno != errno.ESRCH:
            raise AdapterFault("exit_observation_failed") from error
    # Includes exit before registration and a missing event for a zombie. A
    # process-list snapshot alone does not authorize signalling an absent PID.
    return _process_group(child.pid, deadline)[child.pid].startswith("Z")


def run_route(route_path, claim, guard, *, owner_lease_until_ms, record_child):
    """Invoke one trusted broker under the caller's actual held runner guard.

    This neither acknowledges work nor schedules another wake. Fixed faults
    require a durable pause by the caller. No generic child reaper may coexist.
    """
    # A child an earlier invocation could not confirm cleaned up is observed
    # again first: this invocation goes ahead only once a fresh observation
    # confirms it, so one failed observation does not refuse every later one.
    for child in list(_UNCONFIRMED_CHILDREN):
        try:
            _cleanup_child(child, max(_lease_bound(owner_lease_until_ms), _ticks() + CLEANUP_FLOOR_NS))
        except BaseException as error:
            raise AdapterFault("cleanup_unconfirmed", child=(child.pid, child.aim_started_at)) from error
        _UNCONFIRMED_CHILDREN.remove(child)
    try:
        prepared = prepare_route(route_path, claim, guard)
        pass_fds = guard.pass_fds
        if (signal.getsignal(signal.SIGCHLD) != signal.SIG_DFL
                or not hasattr(select, "kqueue")):
            return RouteResult("unavailable", None, "exit_observer_unavailable")
        _ticks()
        if (type(owner_lease_until_ms) is not int
                or owner_lease_until_ms > 9223372036854775807
                or owner_lease_until_ms < claim["lease_until_ms"]):
            return RouteResult("unavailable", None, "insufficient_lease")
        environment = {key: os.environ[key] for key in ("HOME", "LANG", "TMPDIR") if key in os.environ}
        environment["PATH"] = "/usr/bin:/bin"
        guard.verify()
        now = int(time.time() * 1000)
        if min(owner_lease_until_ms, claim["lease_until_ms"]) - now < 7000:
            return RouteResult("unavailable", None, "insufficient_lease")
        started_at = datetime.now(timezone.utc).isoformat()
        deadline = _ticks() + 5000000000
        # Observing and cleaning up the child may take until the runner's
        # lease ends: past it the runner cannot go on in any case.
        bound = _lease_bound(owner_lease_until_ms)
    except RouteUnavailable as error:
        if error.code in ("binding_mismatch", "guard_mismatch"):
            raise
        return RouteResult("unavailable", None, error.code)
    except (OSError, AttributeError, ValueError):
        return RouteResult("unavailable", None, "invocation_unavailable")

    child = queue = output = None
    fault = None
    timed_out = False
    unavailable = False
    launch_error = None
    originals = {}
    installed = []
    pending_signals = {}

    def defer_signal(number, frame):
        pending_signals.setdefault(number, frame)

    def restore_signals():
        for number in list(installed):
            signal.signal(number, originals[number])
            installed.remove(number)

    def drain_signals():
        restore_signals()
        first_error = None
        for number in (signal.SIGINT, signal.SIGTERM):
            if number not in pending_signals:
                continue
            frame = pending_signals.pop(number)
            handler = originals[number]
            try:
                if callable(handler):
                    handler(number, frame)
                elif handler != signal.SIG_IGN:
                    raise AdapterFault("invocation_interrupted")
            except BaseException as error:
                if first_error is None:
                    first_error = error
        if first_error is not None:
            raise first_error

    try:
        # Custom caught dispositions reset on child exec. Unlike blocking the
        # parent's signal mask, this leaves the child's TERM deliverable. The
        # dedicated caller already uses graceful stop flags after launch.
        originals = {number: signal.getsignal(number) for number in (signal.SIGINT, signal.SIGTERM)}
        for number, handler in originals.items():
            if handler != signal.SIG_IGN:
                signal.signal(number, defer_signal)
                installed.append(number)
        child = subprocess.Popen(prepared.argv, executable=prepared.executable,
            shell=False, start_new_session=True, pass_fds=pass_fds, env=environment,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        child.aim_started_at = started_at
        os.set_blocking(child.stdout.fileno(), False)
        output = _Output(child.stdout.fileno())
        # Deliver only after ownership and restoration, within the managed try.
        drain_signals()
        registered = record_child(child.pid, started_at)
        if (not isinstance(registered, dict) or registered.get("status") != "recorded"
                or registered.get("instance_id") != claim["route_binding"]["instance_id"]
                or not _remaining(deadline)):
            raise AdapterFault("child_registration_failed")
        queue = select.kqueue()
        exited = _watch_exit(queue, child, bound)
        # Its output wakes the loop as it comes, so the broker never blocks writing it.
        queue.control([select.kevent(output.fd, filter=select.KQ_FILTER_READ,
                                     flags=select.KQ_EV_ADD | select.KQ_EV_ENABLE)], 0, 0)
        os.set_blocking(child.stdin.fileno(), False)
        pending = memoryview(prepared.stdin)
        while not exited:
            left = _remaining(deadline)
            if (not left or int(time.time() * 1000) >= min(owner_lease_until_ms, claim["lease_until_ms"])):
                timed_out = True
                break
            if pending:
                try:
                    count = os.write(child.stdin.fileno(), pending)
                    if count <= 0:
                        raise AdapterFault("stdin_write_failed")
                    pending = pending[count:]
                except (BlockingIOError, InterruptedError):
                    pass
                except BrokenPipeError:
                    pending = pending[len(pending):]
            if not pending and not child.stdin.closed:
                child.stdin.close()
            events = queue.control(None, 2, min(left, 0.025))
            for event in events:
                if event.flags & select.KQ_EV_ERROR:
                    raise AdapterFault("exit_observation_failed")
                if event.filter == select.KQ_FILTER_READ:
                    if output.drain():
                        # Ended: a read filter at end of file would fire on every wait.
                        queue.control([select.kevent(output.fd, filter=select.KQ_FILTER_READ,
                                                     flags=select.KQ_EV_DELETE)], 0, 0)
                    continue
                elif event.ident == child.pid and event.fflags & select.KQ_NOTE_EXIT:
                    exited = True
    except BaseException as error:
        if child is None:
            launch_error = error
        if child is None and isinstance(error, (OSError, AttributeError, ValueError)):
            unavailable = True
        else:
            fault = error if isinstance(error, AdapterFault) else AdapterFault("invocation_fault")
    finally:
        try:
            drain_signals()
        except BaseException as error:
            fault = error if isinstance(error, AdapterFault) else AdapterFault("invocation_fault")
        for resource in (child.stdin if child is not None else None, queue):
            if resource is not None:
                try:
                    resource.close()
                except BaseException:
                    fault = AdapterFault("invocation_fault")

    if child is None:
        if unavailable and fault is None:
            return RouteResult("unavailable", None, "invocation_unavailable")
        raise (fault or AdapterFault("invocation_fault")) from launch_error
    try:
        exit_code, descendants = _cleanup_child(child, max(bound, _ticks() + CLEANUP_FLOOR_NS))
    except BaseException as error:
        _UNCONFIRMED_CHILDREN.append(child)
        raise AdapterFault("cleanup_unconfirmed", child=(child.pid, started_at)) from error
    finally:
        # Its group is gone (or never confirmed so): read what it left, without
        # waiting on any writer outside the group, then close the pipe.
        if output is not None:
            output.drain(limit=64)
        try:
            child.stdout.close()
        except OSError:
            pass
    if fault is not None:
        raise fault from None
    if timed_out:
        return RouteResult("error", exit_code, "deadline")
    if descendants:
        return RouteResult("error", exit_code, "surviving_descendant")
    if exit_code == 0:
        return RouteResult("accepted", 0, "accepted")
    if exit_code == QUEUED_EXIT:
        return RouteResult("queued", QUEUED_EXIT, "already_queued")
    if exit_code == 75:
        return RouteResult("busy", 75, "busy")
    return RouteResult("error", exit_code, output.reason() or "broker_exit")


def _identity(value):
    return isinstance(value, str) and 0 < len(value) <= 200 and all(ord(c) >= 32 for c in value)


def _absolute(value):
    return isinstance(value, str) and "\x00" not in value and Path(value).is_absolute()


def _unique(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise RouteUnavailable("invalid_route")
        value[key] = item
    return value


def _constant(unused):
    raise RouteUnavailable("invalid_route")


def _read_route(path):
    fd = None
    try:
        if path is None or not _absolute(os.fspath(path)):
            raise RouteUnavailable("missing_route")
        fd = os.open(os.fspath(path), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
                or info.st_mode & 0o077 or info.st_size > MAX_ROUTE_BYTES):
            raise RouteUnavailable("invalid_route")
        with os.fdopen(fd, "rb") as source:
            fd = None
            raw = source.read(MAX_ROUTE_BYTES + 1)
        if len(raw) > MAX_ROUTE_BYTES:
            raise RouteUnavailable("invalid_route")
        return json.loads(raw.decode("utf-8"), object_pairs_hook=_unique, parse_constant=_constant)
    except (OSError, ValueError, UnicodeError, RecursionError) as error:
        raise RouteUnavailable("invalid_route") from error
    finally:
        if fd is not None:
            os.close(fd)


def _executable(value):
    try:
        executable = Path(value).resolve(strict=True)
        info = executable.stat()
        if (not stat.S_ISREG(info.st_mode) or not os.access(str(executable), os.X_OK)
                or info.st_uid not in (0, os.getuid()) or info.st_mode & 0o022):
            raise RouteUnavailable("invalid_executable")
        for parent in executable.parents:
            info = parent.stat()
            if (not stat.S_ISDIR(info.st_mode) or info.st_uid not in (0, os.getuid())
                    or info.st_mode & 0o022):
                raise RouteUnavailable("invalid_executable")
        return str(executable)
    except (OSError, ValueError, RuntimeError) as error:
        raise RouteUnavailable("invalid_executable") from error


def _check_fields(wake):
    from .checks_watch import CONCLUSIONS, MAX_ACTIVE, RESULT_FIELDS, valid_identity

    fields = set()
    primary = wake["kind"] == "checks"
    extra = wake.get("additional_checks", [])
    if "additional_checks" in wake:
        if (type(extra) is not list or not 1 <= len(extra) <= MAX_ACTIVE - int(primary)
                or any(type(row) is not dict or set(row) != set(RESULT_FIELDS) for row in extra)):
            raise RouteUnavailable("invalid_claim")
        fields.add("additional_checks")
    if primary:
        if wake.get("item") is not None:
            raise RouteUnavailable("invalid_claim")
        fields.update(RESULT_FIELDS)
        if not extra and "run_attempt" not in wake:
            # Older single-result claims predate the attempt in the notice.
            fields.remove("run_attempt")
    seen = set()
    for check in ([wake] if primary else []) + extra:
        attempt = check.get("run_attempt", 1)
        if (not valid_identity(check.get("run_id"), check.get("head"))
                or check["run_id"] in seen or check.get("conclusion") not in CONCLUSIONS
                or type(attempt) is not int or not 1 <= attempt < 2**31):
            raise RouteUnavailable("invalid_claim")
        seen.add(check["run_id"])
    return fields


def _claim(value):
    # Core's claims also carry handed_seq, which only a hosted route reads.
    if not isinstance(value, dict) or set(value) - {"handed_seq", "queue_item", "builder_wake"} != CLAIM_FIELDS:
        raise RouteUnavailable("invalid_claim")
    if "queue_item" in value and (type(value["queue_item"]) is not int or not 1 <= value["queue_item"] <= 99999):
        raise RouteUnavailable("invalid_claim")
    if "builder_wake" in value:
        wake = value["builder_wake"]
        fields = {"kind", "item", "topic", "release", "with_deliveries"}
        if type(wake) is dict and wake.get("kind") in ("checks", "restart"):
            fields.update(_check_fields(wake))
        if type(wake) is dict and wake.get("kind") == "restart":
            fields.add("source")
        if type(wake) is dict and wake.get("kind") == "idle" and "reason" in wake:
            if wake["reason"] != "unblocked":
                raise RouteUnavailable("invalid_claim")
            fields.add("reason")
        if type(wake) is dict and wake.get("kind") in ("ship", "handoff"):
            fields.add("workspace")
            if wake.get("kind") == "handoff" and "reason" in wake:
                if wake["reason"] != "blocked":
                    raise RouteUnavailable("invalid_claim")
                fields.add("reason")
            if "next_item" in wake:
                item = wake["next_item"]
                if (not isinstance(item, dict) or set(item) != {"number", "title"}
                        or type(item["number"]) is not int or item["number"] < 1
                        or not isinstance(item["title"], str)
                        or not 0 < len(item["title"].encode("utf-8")) <= PIPELINE_ITEM_TITLE_BYTES):
                    raise RouteUnavailable("invalid_claim")
                fields.add("next_item")
        if ("queue_item" in value or type(wake) is not dict
                or set(wake) != fields
                or wake["kind"] not in ("idle", "restart", "ship", "handoff", "checks") or type(wake["with_deliveries"]) is not bool
                or "source" in wake and not _identity(wake["source"])
                or "workspace" in wake and (not _identity(wake["workspace"]) or wake["item"] is not None
                                             or wake["kind"] == "ship" and wake["release"] is None)
                or wake["item"] is None and (wake["kind"] == "idle" or wake["topic"] is not None)
                or wake["item"] is not None and
                   (type(wake["item"]) is not int or wake["item"] < 1 or not _identity(wake["topic"]))
                or wake["release"] is not None and
                   (wake["kind"] not in ("restart", "ship") or type(wake["release"]) is not int or wake["release"] < 1)):
            raise RouteUnavailable("invalid_claim")
    handed = value.get("handed_seq")
    if handed is not None and (type(handed) is not int or not 0 <= handed <= 9223372036854775807):
        raise RouteUnavailable("invalid_claim")
    if any(not _identity(value[key]) for key in ("attempt_id", "claim_token", "recipient_id")):
        raise RouteUnavailable("invalid_claim")
    if any(type(value[key]) is not int or not 0 <= value[key] <= 9223372036854775807
           for key in ("wake_generation", "captured_seq", "lease_until_ms")):
        raise RouteUnavailable("invalid_claim")
    binding = value["route_binding"]
    if (not isinstance(binding, dict) or set(binding) != BINDING_FIELDS
            or any(not _identity(binding[key]) for key in BINDING_FIELDS - {"db_path"})
            or not _absolute(binding["db_path"]) or binding["actor_id"] != value["recipient_id"]):
        raise RouteUnavailable("invalid_claim")
    return binding


def prepare_route(route_path, claim, guard):
    """Validate one explicit route against a captured claim and a real held guard.

    This reads only; it neither starts a child nor proves a durable runner lease.
    The invocation layer must revalidate ownership, remaining time and this guard
    immediately before spawning. A PreparedRoute must never be kept as authority.
    """
    binding = _claim(claim)
    if not isinstance(guard, RunnerGuard):
        raise RouteUnavailable("invalid_guard")
    try:
        guard.verify()
        value = _read_route(route_path)
        if (not isinstance(value, dict) or set(value) != {"v", "profile", "argv"}
                or type(value["v"]) is not int or value["v"] != 1
                or not _absolute(value["profile"])):
            raise RouteUnavailable("invalid_route")
        argv = value["argv"]
        if (not isinstance(argv, list) or not 1 <= len(argv) <= 32
                or any(not isinstance(arg, str) or "\x00" in arg for arg in argv)
                or not _absolute(argv[0])):
            raise RouteUnavailable("invalid_route")
        if sum(len(arg.encode("utf-8")) + 1 for arg in argv) > MAX_ARG_BYTES:
            raise RouteUnavailable("invalid_route")
        profile = load_profile(value["profile"])
        actual = {"instance_id": profile.instance_id, "actor_id": profile.actor_id,
                  "db_path": str(profile.db_path), "authority_id": profile.authority_id,
                  "authority_epoch": profile.authority_epoch}
        if actual != binding:
            raise RouteUnavailable("binding_mismatch")
        if guard.binding != dict(profile.binding, instance_id=profile.instance_id, db_path=str(profile.db_path)):
            raise RouteUnavailable("guard_mismatch")
        executable = _executable(argv[0])
        payload = {"v": 1, "binding": dict(binding), "wake_generation": claim["wake_generation"],
                   "attempt_id": claim["attempt_id"]}
        encoded = (json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        if len(encoded) > MAX_STDIN_BYTES:
            raise RouteUnavailable("invalid_claim")
        guard.verify()
        return PreparedRoute(tuple(argv), encoded, executable)
    except ProfileError as error:
        # Storage and authority verdicts after a claim belong to the caller's
        # pause path, never an unavailable settlement or retry decision here.
        if error.code is not None or isinstance(error.__cause__, StoreError):
            raise
        raise RouteUnavailable("profile_unavailable") from error
    except UnicodeError as error:
        raise RouteUnavailable("invalid_route") from error
