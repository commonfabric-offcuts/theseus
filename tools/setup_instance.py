#!/usr/bin/python3 -I
from __future__ import annotations

"""Prepare one Dev instance's macOS startup and operator files."""

import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import plistlib
import pwd
import re
import shlex
import stat
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit
import uuid

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from aim_next import sqlite_runtime
from aim_next.contract import Refusal, StoreError
from aim_next.first_start import verify_bootstrap_rules
from aim_next.owner_signal_transport import DEFAULT_RECIPIENT
from aim_next.profile import ProfileError, load_profile, read_binding
from tools import deploy, owner_signal_sender, runner_runtime


LOGIN_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
START_TIMEOUT = 30
require = deploy.require


def _binding(profile):
    return profile.instance_id, str(profile.db_path), profile.binding


def _bound_profiles(config, *, upgrading=False):
    require(config.instance.resolve() == config.instance and config.instance.is_dir(),
            "use a canonical, existing instance directory")
    directory = config.instance.stat()
    require(directory.st_uid == os.getuid() and not directory.st_mode & 0o022,
            "the instance directory must be owned and protected from other writers")
    # The old schema may not be readable until the stopped migration runs.
    read = read_binding if upgrading else load_profile
    server = read(config.server_profile)
    runner = read(config.runner_profile)
    require(server.db_path == config.instance / "data.sqlite3" and _binding(server) == _binding(runner),
            "the deploy profiles must bind the same database in the selected instance")
    return server, runner


def _binding_digest(server, runner):
    pin = (_binding(server), server.actor_id, runner.actor_id)
    return hashlib.sha256(json.dumps(pin, sort_keys=True).encode()).hexdigest()


def _json_bytes(value):
    return (json.dumps(value, indent=2, sort_keys=True) + "\n").encode()


def _existing(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o022,
            "an installed file must be an owned regular file protected from other writers")
    return info


def _exact_file(path, data, mode):
    current = _existing(path)
    return current is not None and stat.S_IMODE(current.st_mode) == mode and path.read_bytes() == data


def _write(path, data, mode, *, wrapper_pin=None):
    current = _existing(path)
    if current:
        old = path.read_bytes()
        require(wrapper_pin is None or old.startswith(wrapper_pin),
                "the existing seat wrapper belongs to another binding")
        if stat.S_IMODE(current.st_mode) == mode and old == data:
            return
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temp = Path(stream.name)
        try:
            stream.write(data)
            stream.flush()
            os.fchmod(stream.fileno(), mode)
            os.fsync(stream.fileno())
            if current is not None:
                os.replace(temp, path)
            else:
                try:
                    os.link(temp, path)
                except FileExistsError:
                    require(_exact_file(path, data, mode), "another operation created an installed file")
        finally:
            temp.unlink(missing_ok=True)


def _login_directory(config):
    folder = config.instance / "login"
    if folder.exists() or folder.is_symlink():
        info = folder.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077,
                "the login directory must be private and owned by the instance operator")
    return folder


@contextmanager
def _login_lock(config):
    folder = _login_directory(config)
    folder.mkdir(mode=0o700, exist_ok=True)
    fd = os.open(folder / "start.lock", os.O_CREAT | os.O_NOFOLLOW | os.O_RDWR | os.O_NONBLOCK, 0o600)
    with os.fdopen(fd, "rb") as lock:
        info = os.fstat(lock.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077,
                "the instance login lock must be a private, owned file")
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield folder


def _signal_files(config, profile, signal_private, origin):
    board_origin = origin or config.tailnet_origin
    url = urlsplit(board_origin or "")
    require(url.scheme == "https" and url.hostname and url.path in ("", "/")
            and not (url.query or url.fragment or url.username is not None)
            and url.geturl() == board_origin and len(board_origin) <= 160, "give Signal the board's HTTPS origin")
    settings = owner_signal_sender.private_settings(signal_private)
    folder = _login_directory(config)
    destination = config.instance / "owner-signal.json"
    old = json.loads(destination.read_text()) if _existing(destination) else {}
    require(isinstance(old, dict) and (not old or old.get("instance_id") == profile.instance_id)
            and set(old) <= {"instance_id", "origin", "script", "recipients"},
            "the existing Signal configuration belongs to a different instance or is invalid")
    recipients = old.get("recipients", {})
    require(isinstance(recipients, dict), "the existing Signal recipient map is invalid")
    entry = {}
    if DEFAULT_RECIPIENT in recipients:
        entry = recipients[DEFAULT_RECIPIENT]
        require(isinstance(entry, dict) and set(entry) == {"script", "ask_text"}
                and type(entry["ask_text"]) is bool, "the existing owner Signal recipient is invalid")
    previous_path = entry.get("script", old.get("script", ""))
    require(isinstance(previous_path, str), "the existing Signal sender path is invalid")
    prior = Path(previous_path)
    template = Path(owner_signal_sender.__file__).read_bytes()
    private = _json_bytes(settings)
    prior_private = prior.with_name(owner_signal_sender.PRIVATE_NAME) if prior.name else None
    if (prior.name == "owner-signal-send" and prior.parent.parent == folder
            and re.fullmatch("signal-[a-f0-9]{32}", prior.parent.name) and prior.parent.resolve() == prior.parent
            and _exact_file(prior, template, 0o700) and _exact_file(prior_private, private, 0o600)):
        script = prior
    else:
        # An older transport may have authorized an invocation of its exact
        # sender already. Keep that sender and destination paired forever.
        version = folder / ("signal-" + uuid.uuid4().hex)
        script = version / "owner-signal-send"
    result = dict(old, instance_id=profile.instance_id, origin=board_origin, script=str(script))
    if DEFAULT_RECIPIENT in recipients:
        result["recipients"][DEFAULT_RECIPIENT] = {"script": str(script), "ask_text": entry["ask_text"]}
    return [(script.with_name(owner_signal_sender.PRIVATE_NAME), private, 0o600),
            (script, template, 0o700), (destination, _json_bytes(result), 0o600)]


def _seat_wrappers(config, server, profiles, folder):
    files, names = [], set()
    for path in profiles:
        require(path.is_absolute(), "use absolute seat profile paths")
        seat = load_profile(path)
        require(_binding(seat) == _binding(server), "a seat profile binds another instance")
        name = "aim-next-" + seat.actor_id
        require(re.fullmatch(r"aim-next-[A-Za-z0-9][A-Za-z0-9_.-]*", name)
                and name.casefold() not in names, "seat wrapper names must be distinct, safe actor names")
        names.add(name.casefold())
        pin = hashlib.sha256(json.dumps([server.instance_id, str(server.db_path), seat.actor_id]).encode()).hexdigest()
        marker = "# Theseus seat " + pin + "\n"
        target = folder / name
        if _existing(target):
            require(target.read_bytes().startswith(("#!/bin/sh\n" + marker).encode()),
                    "the existing seat wrapper belongs to another binding")
        command = shlex.join([config.python, "-I", str(config.live / "bin/aim-next"), "--profile", str(path)])
        script = ("#!/bin/sh\n" + marker +
                  "value=no\n"
                  "for argument in \"$@\"; do\n"
                  "  if [ \"$value\" = yes ]; then value=no; continue; fi\n"
                  "  case \"$argument\" in\n"
                  "    --json|--outbox=*) ;;\n"
                  "    --outbox) value=yes ;;\n"
                  "    -*) printf '%s\\n' 'This wrapper uses its installed seat binding.' >&2; exit 2 ;;\n"
                  "    *) break ;;\n"
                  "  esac\n"
                  "done\n"
                  f"exec {command} \"$@\"\n")
        files.append((target, script.encode(), 0o700))
    return files


def _launch_files(config, config_path, destination, server, runner, *, service_user=None):
    label = "org.commonfabric.theseus." + hashlib.sha256(str(config.instance).encode()).hexdigest()[:20]
    digest = _binding_digest(server, runner)
    for kind in ("server", "runner"):
        job = label + "." + kind
        logfile = config.instance / "login" / (kind + ".log")
        args = [config.python, "-I", str(config.live / "tools/lane_lock.py"), "run",
                "--label", job, "--", config.python, "-I", str(config.live / "tools/setup_instance.py"),
                "--config", str(config_path), "boot", kind, "--binding", digest]
        settings = {
            "Label": job, "ProgramArguments": args, "RunAtLoad": True, "KeepAlive": False,
            "EnvironmentVariables": {"PATH": LOGIN_PATH}, "WorkingDirectory": str(config.live),
            "StandardOutPath": str(logfile), "StandardErrorPath": str(logfile),
        }
        if service_user is not None:
            settings["UserName"] = service_user
        yield destination / (job + ".plist"), plistlib.dumps(settings), 0o600


def install(config_path, launch_agents, signal_private, signal_origin, seat_profiles, wrappers):
    config = deploy.load_config(config_path)
    server, runner = _bound_profiles(config)
    require(all(path.is_absolute() for path in (config_path, launch_agents, signal_private, wrappers)),
            "use absolute setup paths")
    with _login_lock(config):
        signals = _signal_files(config, server, signal_private, signal_origin)
        seat_files = _seat_wrappers(config, server, seat_profiles, wrappers)
        pins = {path: b"".join(data.splitlines(keepends=True)[:2]) for path, data, _ in seat_files}
        files = signals[:-1] + seat_files
        files.extend(_launch_files(config, config_path, launch_agents, server, runner))
        # Publish a new Signal route only after its immutable sender exists.
        files.append(signals[-1])
        for path, _, _ in files:
            _existing(path)
        for path, data, mode in files:
            _write(path, data, mode, wrapper_pin=pins.get(path))
    return [str(path) for path, _, _ in files]



def _check_roster_start(config, runner):
    try:
        verify_bootstrap_rules(config.instance, runner)
    except Refusal as error:
        raise deploy.Refused(error.message) from error


def stage_boot(config_path, output):
    require(os.getuid() != 0, "stage the boot jobs as the non-root instance operator")
    require(config_path.is_absolute() and output.is_absolute() and output.resolve() == output,
            "use an absolute deploy config and a canonical staging directory")
    config = deploy.load_config(config_path)
    server, runner = _bound_profiles(config)
    user = pwd.getpwuid(os.getuid()).pw_name
    with _login_lock(config):
        _check_roster_start(config, runner)
        output.mkdir(mode=0o700, parents=True, exist_ok=True)
        info = output.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077,
                "the staging directory must be private and owned by the instance operator")
        files = list(_launch_files(config, config_path, output, server, runner, service_user=user))
        for path, _, _ in files:
            _existing(path)
        for path, data, mode in files:
            _write(path, data, mode)
    return [str(path) for path, _, _ in files]


def _runs(config, kind):
    return sorted((path for path in config.instance.glob("run-" + kind + "-*")
                   if path.name.rsplit("-", 1)[-1].isdigit()),
                  key=lambda path: int(path.name.rsplit("-", 1)[-1]))


def _recorded_process(config, kind, pids):
    records = _runs(config, kind)
    require(len(pids) == 1 and records, "an unrecorded or duplicate service is running")
    pid = pids[0]
    require(deploy.recorded(config, kind) == pid, "the service PID differs from the deploy record")
    identity = deploy.identity(pid)
    require(identity, "the recorded service is no longer running")
    receipt = records[-1] / "pid.json"
    if receipt.is_file():
        recorded = json.loads(receipt.read_text()).get("identity")
        require(not recorded or recorded == identity, "the service start identity changed")
    return pid


def _await_ready(process, directory, predicate):
    deadline = time.monotonic() + START_TIMEOUT
    with (directory / "stdout.log").open(encoding="utf-8") as stream:
        while time.monotonic() < deadline:
            offset = stream.tell()
            line = stream.readline()
            if line.endswith("\n"):
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                if isinstance(event, dict) and predicate(event) and process.poll() is None:
                    return
            else:
                stream.seek(offset)
            require(process.poll() is None, "service exited before it became ready; inspect its run logs")
            time.sleep(0.1)
    raise deploy.Refused("service did not become ready; inspect its run logs")


def _start(config, revision, kind, argv, ready, *, source=None):
    records = _runs(config, kind)
    number = int(records[-1].name.rsplit("-", 1)[-1]) + 1 if records else 1
    directory = config.instance / ("run-%s-%02d" % (kind, number))
    process = deploy.start(config, revision, argv, directory, {"reason": "macOS login"}, source=source)
    try:
        _await_ready(process, directory, ready)
        # macOS's Python launcher can exec the framework binary before the
        # ready event. Record the stable command once that exec is complete.
        current = deploy.identity(process.pid)
        require(current and process.poll() is None, "the ready service lost its process identity")
        receipt = directory / "pid.json"
        recorded = json.loads(receipt.read_text())
        require(recorded["pid"] == process.pid, "the service PID receipt changed during startup")
        _write(receipt, _json_bytes(dict(recorded, identity=current)), 0o600)
    except BaseException:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=10)
        raise
    return process.pid


def _server_processes():
    # Only this operator can start a server with their private profile.
    result = deploy.run(["/bin/ps", "-axo", "ruid=,pid=,ppid=,command="], timeout=5)
    require(result.returncode == 0, "the local server processes could not be listed")
    owner = str(os.getuid())
    rows = []
    for line in result.stdout.splitlines():
        uid, pid, parent, command = line.split(None, 3)
        if uid == owner:
            rows.append((int(pid), int(parent), command))
    return rows


def _live_server_uses_profile(profile, rows):
    # ps flattens the argument vector. Keep spaces in the profile path and
    # look for the next option, since the profile flag can appear in any order.
    command = re.compile(r"(?:^|[ /])aim-next-server (?:.* )?--profile[ =](.+?)"
                         r"(?= --[a-z][a-z-]*(?:[ =]|$)|$)")
    for pid, _, words in rows:
        match = command.search(words)
        if match is None:
            continue
        path = Path(match.group(1))
        if not path.is_absolute():
            result = deploy.run(["/usr/sbin/lsof", "-a", "-p", str(pid), "-d", "cwd", "-F0n"], timeout=5)
            cwd = next((field[1:] for field in result.stdout.split("\0") if field.startswith("n/")), None)
            require(result.returncode == 0 and cwd, "the running server's profile directory could not be verified")
            path = Path(cwd) / path
        try:
            if path.samefile(profile):
                return True
        except OSError as error:
            raise deploy.Refused("the running server's profile file could not be verified") from error
    return False


def _stale_server_port(config, rows, record):
    try:
        launch = json.loads((record / "launch.json").read_text())
    except (OSError, ValueError):
        return False
    prior = launch.get("argv") if isinstance(launch, dict) else None
    local = deploy.local_server_argv(config)
    if not (isinstance(prior, list) and all(isinstance(part, str) for part in prior)
            and len(prior) >= len(local) and prior[1:len(local) - 1] == local[1:-1]):
        return False
    old_port = prior[len(local) - 1]
    if not (re.fullmatch(r"[0-9]{1,5}", old_port) and 0 < int(old_port) < 65536 and old_port != local[-1]):
        return False
    return not _live_server_uses_profile(config.server_profile, rows)


def _server(config, revision, profile):
    argv = deploy.server_argv(config)
    rows = _server_processes()
    records = _runs(config, "server")
    if records and not _stale_server_port(config, rows, records[-1]):
        pids = deploy.running_servers(config, rows)
    else:
        pids = deploy.find(rows, argv[1:])
    if pids:
        return _recorded_process(config, "server", pids)
    return _start(config, revision, "server", argv, lambda event: event.get("status") == "ready"
                  and event.get("instance_id") == profile.instance_id and event.get("actor") == profile.actor_id)


def _runner_state(profile, pid, rows):
    children = [child for child, parent, _ in rows if parent == pid]
    state = profile.store().runner_status()
    require(state.get("state") == "running" and state.get("lease_expired") is False
            and (state.get("holder") or {}).get("runner_pid") in [pid, *children],
            "the recorded runner does not hold the current lease")


def _runner(config, revision, profile):
    source = runner_runtime.latest(config)
    argv = deploy.supervisor_argv(config, source)
    rows = deploy.processes()
    supervisors = deploy.find(rows, argv[1:])
    children = [pid for pid, parent, _ in rows if parent in supervisors]
    bare = deploy.find(rows, ["/bin/aim-next-runner", *deploy.runner_argv(config, source)[3:]])
    pids = supervisors + [pid for pid in bare if pid not in children]
    store = profile.store()
    if pids:
        pid = _recorded_process(config, "runner", pids)
        _runner_state(profile, pid, rows)
        return pid
    deadline = time.monotonic() + 125
    while True:
        state = store.runner_status()
        require(state.get("state") != "paused", "the runner is paused and needs an operator's recorded resume")
        if state.get("state") != "running" or state.get("lease_expired"):
            break
        require(time.monotonic() < deadline, "the earlier runner lease did not expire")
        time.sleep(0.25)
    if source is None:
        source = runner_runtime.prepare(config, revision)
        argv = deploy.supervisor_argv(config, source)
    return _start(config, revision, "runner", argv, lambda event: event.get("event") == "acquired", source=source)


def boot(config_path, kind, expected_binding):
    config = deploy.load_config(config_path)
    server, runner = _bound_profiles(config)
    require(_binding_digest(server, runner) == expected_binding, "the login job binds a different instance or authority")
    with _login_lock(config) as folder:
        if kind == "runner":
            _check_roster_start(config, runner)
        git = ["git", "-C", str(config.live)]
        status = deploy.run(git + ["status", "--porcelain", "--untracked-files=no"])
        head = deploy.run(git + ["rev-parse", "HEAD"])
        revision = head.stdout.strip()
        require(status.returncode == 0 and not status.stdout and head.returncode == 0
                and re.fullmatch(r"[a-f0-9]{40}", revision), "login needs a clean live checkout")
        server_pid = _server(config, revision, server)
        local = http.client.HTTPConnection("127.0.0.1", config.port, timeout=5)
        try:
            local.request("GET", "/")
            require(local.getresponse().status == 200, "the local listener did not pass its startup probe")
        finally:
            local.close()
        result = {"server_pid": server_pid, "revision": revision}
        if kind == "runner":
            result["runner_pid"] = _runner(config, revision, runner)
            health = deploy.run([config.python, "-I", str(config.live / "bin/aim-next"), "--profile",
                                 str(config.server_profile), "--json", "health"], timeout=20)
            require(health.returncode == 0, "the bound Health read failed")
            value = json.loads(health.stdout)
            require(isinstance(value, dict) and value.get("instance_id") == server.instance_id,
                    "Health reported a different instance")
            _recorded_process(config, "server", [server_pid])
            _recorded_process(config, "runner", [result["runner_pid"]])
            _runner_state(runner, result["runner_pid"], deploy.processes())
            _write(folder / "health.json", _json_bytes(value), 0o600)
            result["health"] = str(folder / "health.json")
        return result


def update(config_path):
    """Verify an already updated standalone checkout before its stopped migration."""
    config = deploy.load_config(config_path)
    require(config.live.resolve() == Path(__file__).resolve().parents[1],
            "run update from the configured checkout")
    server, _ = _bound_profiles(config, upgrading=True)
    require(sqlite_runtime.BINARY is not None, "install the managed SQLite runtime before updating")
    require(not runner_runtime.git(config.live, "status", "--porcelain", "--untracked-files=no"),
            "update needs a clean checkout")
    revision = runner_runtime.git(config.live, "rev-parse", "HEAD").decode("ascii").strip()
    policy = runner_runtime.policy(config, revision)
    require(not policy["source"] or policy["kind"] == "keep",
            "use deployment to replace the retained runner source")
    if not policy["source"]:
        policy["prepared_source"] = runner_runtime.prepare(config, revision)
    deploy.check_sqlite_runtime(config, revision, policy)
    # Preserve the admin command's binding checks, refusal codes and receipt.
    os.execv(config.python, [config.python, "-IB", str(config.live / "bin/aim-next-admin"), "migrate",
                             "--db", str(server.db_path), "--instance", server.instance_id,
                             "--binding", str(config.server_profile)])


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True, type=Path)
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("update", help="verify SQLite and migrate a stopped standalone instance")
    setup = commands.add_parser("install")
    setup.add_argument("--launch-agents", type=Path, default=Path.home() / "Library/LaunchAgents")
    setup.add_argument("--signal-private", required=True, type=Path)
    setup.add_argument("--signal-origin")
    setup.add_argument("--seat", action="append", default=[], type=Path)
    setup.add_argument("--wrappers", type=Path, default=Path.home() / ".local/bin")
    system = commands.add_parser("stage-boot")
    system.add_argument("--output", required=True, type=Path)
    start = commands.add_parser("boot")
    start.add_argument("kind", choices=("server", "runner"))
    start.add_argument("--binding", required=True)
    args = parser.parse_args(argv)
    try:
        if args.action == "update":
            return update(args.config)
        if args.action == "install":
            result = {"installed": install(args.config, args.launch_agents, args.signal_private,
                                           args.signal_origin, args.seat, args.wrappers)}
        elif args.action == "stage-boot":
            result = {"staged": stage_boot(args.config, args.output)}
        else:
            result = boot(args.config, args.kind, args.binding)
    except (OSError, ValueError, ProfileError, StoreError, deploy.Refused, runner_runtime.Refused,
            subprocess.TimeoutExpired, http.client.HTTPException) as error:
        print("Instance login setup: %s" % error, file=sys.stderr)
        return 2
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
