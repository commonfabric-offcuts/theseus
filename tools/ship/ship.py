#!/usr/bin/python3 -I
"""ship.py LABEL -- COMMAND...: run a release's deploy as its train, so the deploy's start, end
and outcome are timestamped on the train without anyone writing them.

The release sequence: flight.py train-begin LABEL, then focused-run.py / release-run.py LABEL ...,
then ship.py LABEL -- /usr/bin/python3 tools/deploy.py ... . COMMAND runs exactly as given, with
this process's stdin, stdout and stderr; ship.py adds nothing to it and lifts none of its checks.

It refuses (exit 1, one line why) unless `flight.py check --for train:LABEL` finds the train
live, and exits 2 when Theseus could not be read, before COMMAND starts. A real deploy (no --dry-run) also needs
`flight.py deploy-check LABEL`: a stacked train (flight.py train-begin LABEL --on PRODUCER, warp #7374) is refused
(exit 1, its reason) until its producer has deployed, so no stacked train reaches live before the train it was cut
on; a dry run of it goes ahead, and does not count as its producer's deploy. Then it marks
deploy-start on the train, runs COMMAND and waits on the PID it started, and marks deploy-end
with the exit code. From just before it starts COMMAND, ship.py ignores SIGINT, SIGTERM and
SIGHUP; COMMAND gets the default dispositions back, so a ^C still stops the deploy, and ship.py
always outlives it and marks deploy-end. On exit 0 it runs flight.py train-end LABEL, which
frees the slot and names the pieces the next train takes; a failed deploy keeps the train, so
the fix ships on it, and so does a dry run (COMMAND holds --dry-run): it shipped nothing, and
release 70's dry run once freed the slot the real deploy then needed. It exits with COMMAND's code (128 + N when signal N ended it).
When COMMAND holds --accepted-red FILE (in any spelling argparse takes: =FILE, or an abbreviation) it reads
FILE first: an acceptance holding "only", or two acceptances, are refused (exit 1), and one it cannot read
exits 2, all before anything is marked or run. deploy-start's note names the deploy program that ran: its
path, sha256, and its checkout's HEAD and whether the file differs from it.

Every attempt's output is kept: what COMMAND writes on stdout and stderr is shown on ship.py's own stdout and
stderr as before and written, as it comes, to one new file, deploys/attempts/LABEL-<UTC YYYYmmddTHHMMSSZ>-dry.log
(-real.log without --dry-run; -2, -3 ... for another attempt in the same second, never over an earlier one), which
deploy-start's note names first ("output PATH; ..."). An attempt at 2:30 AM on 13 Nov was refused, and nothing kept
what the deploy said, so the refusal could not be explained afterwards. Where ship.py's stdout or stderr is a
terminal, COMMAND's is a terminal of ship.py's own, so a deploy sees a terminal where it saw one before (a Python
deploy writes each line to a terminal at once, and holds output for a pipe in a buffer, where a stopped attempt
loses it); otherwise a pipe. ship.py stops copying once COMMAND has exited and nothing it wrote is left unread.
Set THESEUS_FLIGHT to the absolute path of the installed flight.py. Its sibling modules stay
with that installation. THESEUS_ATTEMPTS overrides its deploys/attempts directory."""
from __future__ import annotations

import datetime
import hashlib
import importlib.util
import json
import os
import pty
import re
import select
import signal
import subprocess
import sys
import termios
import threading
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "landing"))
from shipping_instance import configured_instance, select_instance

LANDING_FD = None

# The preceding landing kit reads this attribute after setting THESEUS_INSTANCE.
INSTANCE = Path(os.environ["THESEUS_INSTANCE"]) if os.environ.get("THESEUS_INSTANCE") else None
STOPS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)


def default_stops() -> None:
    """In the deploy's process, between fork and exec: the stop signals ship.py ignores act again."""
    for number in STOPS:
        signal.signal(number, signal.SIG_DFL)


def say(text: str) -> None:
    sys.stderr.write("ship: %s\n" % text)
    sys.stderr.flush()


def shipping_instance(command=()):
    selected = []
    if os.environ.get("THESEUS_LANDING_CONFIG"):
        selected.append(configured_instance(os.environ["THESEUS_LANDING_CONFIG"], required=False))
    for index, word in enumerate(command):
        if Path(word).name == "deploy.py":
            options = command[index + 1:]
            break
    else:
        options = ()
    seen = False
    for index, word in enumerate(options):
        flag, equals, value = word.partition("=")
        if flag == "--":
            break
        if len(flag) > 2 and "--config".startswith(flag):
            if seen:
                raise ValueError("Use one --config option on the deploy command")
            seen = True
            if not equals and index + 1 < len(options):
                value = options[index + 1]
            if not value or value.startswith("-"):
                raise ValueError("Name the deploy configuration after --config")
            selected.append(configured_instance(value))
    return select_instance(*selected)


def open_turns(instance=None) -> tuple[int, str]:
    """Hosted turns the live runner started and has not ended, read from its latest run's log: each
    "start" dispatch begins a turn and each host_turn_end ends one (a "steer" joins a running turn).
    A deploy stops the runner, which interrupts any such turn (release 65 cut a Codex turn off at
    5:01 PM on 12 Nov). Returns (count, the thread last seen), or (-1, why) when the log cannot be read."""
    try:
        instance = select_instance(str(instance)) if instance is not None else shipping_instance()
    except ValueError as error:
        return -1, str(error)
    runs = sorted(instance.glob("run-runner-*"), key=lambda p: int(p.name.rsplit("-", 1)[1]) if p.name.rsplit("-", 1)[1].isdigit() else -1)
    if not runs:
        return -1, "no run-runner-NN under %s" % instance
    try:
        lines = (runs[-1] / "stdout.log").read_text().splitlines()
    except OSError as exc:
        return -1, str(exc)
    count, thread = 0, ""
    for line in lines:
        try:
            event = json.loads(line) if line.startswith("{") else {}
        except ValueError:
            continue
        if event.get("event") == "host_dispatch" and event.get("mode") == "start" and event.get("outcome") == "handed":
            count += 1
        elif event.get("event") == "host_turn_end":
            count = max(0, count - 1)
        thread = event.get("thread") or thread
    return count, thread


def acceptances(command: list[str]) -> list:
    """The file each --accepted-red names, in every spelling argparse takes: --accepted-red FILE, --accepted-red=FILE,
    and any abbreviation of it (--accepted FILE, --acc=FILE). None when no file follows the option."""
    found = []
    for i, word in enumerate(command):
        name, eq, value = word.partition("=")
        if len(name) > 2 and "--accepted-red".startswith(name):
            found.append(value if eq else (command[i + 1] if i + 1 < len(command) else None))
    return found


def program(command: list[str]) -> str:
    """Which deploy program runs (the auditor, 11-13: it was a patched copy in a temporary checkout, not the shipped
    commit's tools/deploy.py): its path, sha256, and its checkout's HEAD and whether the file differs from it."""
    for word in command:
        path = Path(word)
        if path.name != "deploy.py":
            continue
        try:
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
        except OSError as error:
            return "deploy.py unreadable (%s); " % error
        top = subprocess.run(["git", "-C", str(path.resolve().parent), "rev-parse", "--show-toplevel", "HEAD"],
                             capture_output=True, text=True, stdin=subprocess.DEVNULL)
        if top.returncode:
            where = "not in a git checkout"
        else:
            root, head = top.stdout.split()
            dirty = subprocess.run(["git", "-C", root, "status", "--porcelain", "--", str(path.resolve())],
                                   capture_output=True, text=True, stdin=subprocess.DEVNULL).stdout.strip()
            where = "checkout %s HEAD %s, file %s" % (root, head[:12], "MODIFIED from HEAD" if dirty else "as committed")
        return "deploy.py sha256 %s at %s (%s); " % (digest[:16], path, where)
    return ""


def attempt_log(label: str, dry: bool, at: datetime.datetime, directory: Path) -> tuple[Path, int]:
    """(a new file for one attempt's output, an fd open to write it): LABEL-<at in UTC, to the second>-dry|real.log
    in directory, or -2, -3 ... when an attempt in the same second already has that name. Created
    exclusively, so a later attempt never writes over an earlier one's output."""
    directory.mkdir(parents=True, exist_ok=True)
    stem = "%s-%s-%s" % (label, at.astimezone(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ"), "dry" if dry else "real")
    n = 1
    while True:
        path = directory / ("%s%s.log" % (stem, "-%d" % n if n > 1 else ""))
        try:
            return path, os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
        except FileExistsError:
            n += 1


def channel(shown: int) -> tuple[int, int]:
    """(the deploy's end, ship.py's end) of one of the deploy's output streams, which ship.py shows on its fd shown: a
    terminal of its own when shown is one, so the deploy sees a terminal where it did before, and a pipe otherwise."""
    if os.isatty(shown):
        ours, theirs = pty.openpty()
        mode = termios.tcgetattr(theirs)
        # The deploy's "\n" reaches the log as "\n"; the terminal shown adds its own "\r".
        mode[1] &= ~termios.OPOST
        termios.tcsetattr(theirs, termios.TCSANOW, mode)
        return theirs, ours
    ours, theirs = os.pipe()
    return theirs, ours


def write_all(fd: int, data: bytes) -> None:
    while data:
        data = data[os.write(fd, data):]


def copy(source: int, shown: int, log: int, lock: threading.Lock, exited: int, failed: list) -> None:
    """Shows what the deploy writes on source on ship.py's fd shown and writes it to the attempt's log, as it comes,
    until the deploy has exited (exited is readable) and nothing it wrote is left in source: all it wrote is readable
    by then, so source is ready beside exited until it is read. It does not wait for source to close: a process the
    deploy left behind could hold it open, and ship.py would never mark deploy-end."""
    while True:
        ready = select.select([source, exited], [], [])[0]
        if source not in ready:
            return
        try:
            chunk = os.read(source, 65536)
        except OSError:
            # A terminal reads EIO once nothing holds its other end.
            return
        if not chunk:
            return
        if shown >= 0:
            try:
                write_all(shown, chunk)
            except OSError:
                # Whoever read ship.py's output has gone; the log still keeps it.
                shown = -1
        with lock:
            if not failed:
                try:
                    write_all(log, chunk)
                except OSError as error:
                    failed.append(error)


def run_kept(command: list[str], log: int) -> int:
    """Runs command as ship.py always has (stdin its own, the stop signals back to their defaults), with its stdout and
    stderr shown on ship.py's and written to log; waits on the PID it started. Its exit status, 128 + N for signal N,
    127 when it could not start."""
    streams = [channel(1), channel(2)]
    exited, ended = os.pipe()
    lock, failed = threading.Lock(), []
    try:
        try:
            child = subprocess.Popen(command, stdout=streams[0][0], stderr=streams[1][0], preexec_fn=default_stops,
                                     pass_fds=(LANDING_FD,) if LANDING_FD is not None else ())
        except OSError as exc:
            say("could not start %s: %s" % (command[0], exc))
            write_all(log, ("ship: could not start %s: %s\n" % (command[0], exc)).encode())
            return 127
        copies = [threading.Thread(target=copy, args=(ours, shown, log, lock, exited, failed), daemon=True)
                  for (_, ours), shown in zip(streams, (1, 2))]
        for thread in copies:
            thread.start()
        child.wait()
        os.write(ended, b"x")
        for thread in copies:
            thread.join()
        if failed:
            say("could not keep all of the deploy's output: %s" % failed[0])
        return child.returncode if child.returncode >= 0 else 128 - child.returncode
    finally:
        for fd in [fd for pair in streams for fd in pair] + [exited, ended]:
            os.close(fd)


def run_main(argv: list[str]) -> int:
    global LANDING_FD
    if len(argv) < 3 or argv[1] != "--" or not re.fullmatch(r"[A-Za-z0-9._-]+", argv[0]):
        say("usage: ship.py LABEL -- COMMAND...")
        return 1
    label, command = argv[0], argv[2:]
    instance = shipping_instance(command)
    flight_path = Path(os.environ.get("THESEUS_FLIGHT") or Path(__file__).resolve().with_name("flight.py"))
    if not flight_path.is_absolute() or not flight_path.is_file():
        raise ValueError("Set THESEUS_FLIGHT to the absolute path of the installed flight.py")
    flight_path = flight_path.resolve()

    # The landing kit can import the hosted-turn reader without the legacy train tools.
    sys.path.insert(0, str(flight_path.parent))
    try:
        for name in ("train_coordination", "sibling_guard"):
            expected = flight_path.with_name(name + ".py")
            spec = importlib.util.find_spec(name)
            if spec is None or spec.origin != str(expected):
                raise ValueError("The selected flight.py needs %s beside it" % expected.name)
        import sibling_guard
        from train_coordination import TRAIN, LANDING_ENV, lock as train_lock, python_command
    except ImportError as error:
        raise ValueError("Cannot load the installed flight.py companion modules: %s" % error) from error
    finally:
        sys.path.pop(0)

    # Once selection is settled, serialize the guard's reads and effects.
    LANDING_FD = train_lock(".landing.lock")
    env = dict(os.environ, **{LANDING_ENV: str(LANDING_FD)})

    def flight(*args: str) -> tuple[int, str]:
        out = subprocess.run(python_command() + [str(flight_path), *args], stdin=subprocess.DEVNULL,
                             capture_output=True, text=True, env=env, pass_fds=(LANDING_FD,))
        return out.returncode, " ".join((out.stdout + out.stderr).split())

    code, said = flight("check", "--for", "train:" + label)
    if code == 2:
        say("refused: could not read Theseus to check train %s: %s" % (label, said))
        return 2
    if code:
        say("refused: train %s has not begun (%s); begin it with flight.py train-begin %s" % (label, said, label))
        return 1
    dry = "--dry-run" in command
    sibling = TRAIN.with_name(TRAIN.name + ".sibling-" + label).exists()
    if sibling:
        try:
            context = sibling_guard.command_context(command)
        except sibling_guard.Refused as error:
            say("refused: %s" % error)
            return 1
        code, said = flight("deploy-check", label, "--config", context.config, "--train", context.train,
                            "--commit", context.sha)
        if code:
            say(said)
            return code
    elif not dry:
        code, said = flight("deploy-check", label)
        if code:
            say(said if code == 1 else "refused: could not read whether train %s may deploy: %s" % (label, said))
            return code
    paths = acceptances(command)
    if len(paths) > 1:
        say("refused: %d acceptances on the deploy's command line; which one counts is argparse's choice. Give one." % len(paths))
        return 1
    for path in paths:
        # Release 45's one-time "only": true rode on every acceptance through release 71 and waived the steps the
        # check never ran (deploy-refusals, wake-replay); an acceptance names failed steps, never unrun ones.
        try:
            if path is None:
                raise ValueError("no file follows it")
            accepted = json.loads(Path(path).read_text())
        except (OSError, ValueError) as error:
            say("refused: could not read the acceptance: %s" % error)
            return 2
        if not isinstance(accepted, dict):
            say("refused: could not read the acceptance: not an object")
            return 2
        if "only" in accepted:
            say('refused: the acceptance holds "only", which waives every step the check did not run; '
                'run the full release check and accept failed steps by name')
            return 1
    if any(Path(word).name == "deploy.py" for word in command) and not dry:
        turns, said = open_turns(instance)
        if turns < 0:
            say("refused: could not read the live runner's log to see whether a hosted turn is running: %s" % said)
            return 2
        if turns:
            say("refused: %d hosted turn%s running (thread %s); the deploy would interrupt it. Deploy once it ends."
                % (turns, " is" if turns == 1 else "s are", said or "unknown"))
            return 1
    attempts = Path(os.environ.get("THESEUS_ATTEMPTS") or flight_path.parent / "deploys" / "attempts")
    path, log = attempt_log(label, dry, datetime.datetime.now(datetime.timezone.utc), attempts)
    code, said = flight("mark", "train:" + label, "deploy-start", "--note",
                        "output %s; %s" % (path, (program(command) + " ".join(command))[:600]))
    if code:
        # Nothing ran, so there is no output to keep.
        os.close(log)
        path.unlink()
        say("refused: could not mark deploy-start on train %s: %s" % (label, said))
        return 2
    # From here this process outlives the deploy: it ignores ^C, TERM and a closed terminal, the
    # deploy gets the default dispositions back before it execs, and this process lives to mark
    # how it ended. Ignoring only after Popen returned left a window where a ^C killed ship.py
    # while the deploy ran on with no deploy-end mark.
    for number in STOPS:
        signal.signal(number, signal.SIG_IGN)
    try:
        status = run_kept(command, log)
    finally:
        os.close(log)
    code, said = flight("mark", "train:" + label, "deploy-end", "--note", "exit %d" % status)
    if code:
        say("could not mark deploy-end (exit %d) on train %s: %s" % (status, label, said))
    if status:
        say("the deploy exited %d; train %s keeps the slot" % (status, label))
        return status
    if dry:
        say("a dry run passed; train %s keeps the slot for the deploy itself" % label)
        return status
    ended = subprocess.run(python_command() + [str(flight_path), "train-end", label], stdin=subprocess.DEVNULL,
                           env=env, pass_fds=(LANDING_FD,))
    if ended.returncode:
        say("the deploy succeeded, but flight.py train-end %s exited %d" % (label, ended.returncode))
    return status


def main(argv: list[str]) -> int:
    global LANDING_FD
    try:
        return run_main(argv)
    except BlockingIOError:
        say("refused: another serialized landing holds the lock")
        return 1
    except (OSError, ValueError) as exc:
        say(f"refused: could not validate landing: {exc}")
        return 2
    finally:
        if LANDING_FD is not None:
            os.close(LANDING_FD)
            LANDING_FD = None


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
