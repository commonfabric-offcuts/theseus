#!/usr/bin/python3 -I
from __future__ import annotations

"""Deploy a reviewed Theseus commit to a live instance with a pre-deploy backup.

Usage: tools/deploy.py --config CONFIG.json (--release-check SUMMARY.json | --train TRAIN.json) SHA EVIDENCE_DIR
                       [--release N] [--live-since TIME] [--no-items] [--known-reds FILE] [--dry-run]

SHA is the full commit, and SUMMARY.json is tools/release_check.py's summary
for exactly that commit, or for a commit whose tree, read from the live
checkout's git, is SHA's (item 588: a pull request's run judges GitHub's merge
of it, not the merged head); unless it passed, nothing is stopped or changed.
--train TRAIN.json takes, in place of a summary, the record of a train merged
into the config's release branch (tools/train.py): SHA is its merge commit, and
each of its facts is read again from git and GitHub before anything stops.
--known-reds FILE takes a summary whose only failures are browser cases the
live commit's own release check failed too (tools/known_reds.py); the release
record keeps them as known reds, never as passes.
With an outcome in the config, deploy measures its checks before anything stops.
Train deploys can run the paired release speed checks without a local summary.
In the existing outcome gate (docs/targets.md, "What got worse"), anything worse than the
live release opens or posts in a fix topic and the run is recorded, so the
outcome page shows the stopped candidate, before the deploy refuses.
Every step writes its result to EVIDENCE_DIR; the first failure stops the run
(exit 1). --dry-run reads the live processes, checkout, checks and release
records, stops before changing or writing anything, and still exits 1 when the
release check has not passed or a check got worse. Once the new release is
verified, the deploy writes its release record into the instance (docs/releases.md), after any record the instance
lacks that the system can know; a deploy of the live commit is a restart and
writes no record of its own. docs/tools.md describes the config.
"""

import collections
from contextlib import nullcontext
import datetime
import json
import os
from pathlib import Path
import re
import select
import subprocess
import sys
from tempfile import NamedTemporaryFile, mkdtemp
import time
import urllib.error
import urllib.request
import uuid

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from aim_next.contract import Refusal
from aim_next import backup, passkey_helper, recovery_io, speed_checks
from aim_next.profile import ProfileError, read_binding
from aim_next.releases import release_row
from aim_next.server import tailnet_authority
from aim_next.tailnet_route import verify_tailnet_route
from tools import backup_retention, release_speed, release_speed_seed
from tools import codex_transition
from tools.landing import backup_space, config as landing_config
from tools import checks as outcome_checks, known_reds as known_reds_check, release_check, releases, train as train_check, runner_runtime, gauntlet_admission

PYTHON = "/usr/bin/python3"
Config = collections.namedtuple(
    "Config", "live instance python server_profile port tailnet_origin runner_profile runner_id routes outcome reporter_profile "
    "release_branch repository pipeline_outcome pipeline_instance pipeline_broker pipeline_profile seat_template people_port speed_seed_dir backup_root",
    defaults=(None, None, None, None, None, None, None, None))
REQUIRED_KEYS = ("live", "instance", "server_profile", "port", "runner_profile", "runner_id", "routes")
# outcome: the outcome whose checks this deploy measures (docs/targets.md); reporter_profile: the profile of a member, not
# its coordinator, that reads them, opens fix topics, writes the candidate's run and moves the release piece (D27).
# release_branch, repository: the branch a merged train lands on and the GitHub repository that branch and its runs are
# read from (owner/name), which --train needs (tools/train.py). After recording a verified new release,
# release_branch is also fast-forwarded on the live checkout's origin and read back from that remote.
OPTIONAL_KEYS = ("python", "tailnet_origin", "outcome", "reporter_profile", "release_branch", "repository",
                 "pipeline_outcome", "pipeline_instance", "pipeline_broker", "pipeline_profile", "seat_template", "people_port",
                 "speed_seed_dir", "backup_root")


class Refused(Exception):
    """A step's result does not allow the next step."""


def require(condition, reason):
    if not condition:
        raise Refused(reason)


def check_passkey_helper(config, sha, evidence):
    git = ["git", "-C", str(config.live)]
    paths = [str(path) for path in (passkey_helper.HELPER_RELATIVE, passkey_helper.LOCK_RELATIVE)]
    if not any(os.path.lexists(config.live / path) for path in paths):
        changes = run(git + ["diff", "--quiet", "--no-ext-diff", "--no-textconv", "--no-renames",
                             "HEAD", sha, "--", *paths])
        require(changes.returncode in (0, 1), "the candidate passkey changes could not be read")
        if changes.returncode == 0:
            return  # Neither the live tree nor the candidate introduces a helper.
    tree = run(git + ["ls-tree", sha, "--", *paths])
    require(tree.returncode == 0, "the candidate passkey files could not be read")
    files = {line.split("\t", 1)[1] for line in tree.stdout.splitlines() if line.startswith(("100644 blob ", "100755 blob "))}
    require(files == set(paths), "the candidate passkey helper or pin is missing")
    lock = run(git + ["show", f"{sha}:{passkey_helper.LOCK_RELATIVE}"])
    require(lock.returncode == 0, "the candidate passkey pin could not be read")
    try:
        interpreter = passkey_helper.helper_python(read_binding(config.server_profile).db_path)
    except ProfileError:
        raise Refused("the passkey helper needs a readable server profile") from None
    status = passkey_helper.probe_environment(interpreter, lock.stdout)
    record(evidence, "02-passkey-helper", status)
    require(status["status"] == "ready", "the passkey helper is %s; install its pinned environment first" % status["status"])


def load_config(path):
    """The instance this deploy acts on, from a JSON object; refuses a missing, unknown or malformed key."""
    try:
        raw = json.loads(Path(path).read_text())
    except (OSError, ValueError) as error:
        raise Refused("no readable deploy config at %s: %s" % (path, error))
    require(isinstance(raw, dict), "the deploy config is not a JSON object")
    unknown = sorted(set(raw) - set(REQUIRED_KEYS) - set(OPTIONAL_KEYS))
    missing = [key for key in REQUIRED_KEYS if key not in raw]
    require(not unknown and not missing, "deploy config: unknown keys %s, missing keys %s" % (unknown, missing))
    strings = [key for key in REQUIRED_KEYS + OPTIONAL_KEYS if key in raw and key not in ("port", "people_port")]
    require(all(isinstance(raw[key], str) and raw[key] for key in strings), "deploy config values must be non-empty strings")
    require(type(raw["port"]) is int and 0 < raw["port"] < 65536, "deploy config: port must be a TCP port number")
    require("people_port" not in raw or "tailnet_origin" in raw, "deploy config: people_port requires tailnet_origin")
    require("tailnet_origin" not in raw or "people_port" in raw, "deploy config: tailnet_origin requires people_port")
    if "people_port" in raw:
        people_port = raw["people_port"]
        require(type(people_port) is int and 0 < people_port < 65536 and people_port != raw["port"],
                "deploy config: people_port must be a separate TCP port")
    if "tailnet_origin" in raw:
        try:
            tailnet_authority(raw["tailnet_origin"])
        except ValueError as error:
            raise Refused("deploy config: use a canonical HTTPS tailnet origin") from error
    require('seat_template' not in raw or re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,127}', raw['seat_template']),
            'deploy config: seat_template must name an existing actor')
    for key in ("live", "instance", "python", "speed_seed_dir", "backup_root"):
        if key not in raw:
            continue
        require(os.path.isabs(raw[key]), "deploy config: %s must be an absolute path" % key)
    instance = Path(raw["instance"])
    require(("outcome" in raw) == ("reporter_profile" in raw), "deploy config: outcome and reporter_profile go together")
    require("release_branch" not in raw or (re.fullmatch(r"[A-Za-z0-9._/-]+", raw["release_branch"])
                                            and not raw["release_branch"].startswith(("-", "/")) and ".." not in raw["release_branch"]),
            "deploy config: release_branch is a branch name, such as release/live73")
    require("repository" not in raw or re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", raw["repository"]),
            "deploy config: repository is GitHub's owner/name")
    admission = {key for key in raw if key.startswith("pipeline_")}
    if admission:
        require({"pipeline_outcome", "pipeline_instance"} <= admission and
                (("pipeline_broker" in admission) != ("pipeline_profile" in admission)),
                "deploy config: admission needs outcome, instance and exactly one broker or profile")
        for key in ("pipeline_broker", "pipeline_profile"):
            require(key not in raw or os.path.isabs(raw[key]), "deploy config: %s must be absolute" % key)
    return Config(live=Path(raw["live"]), instance=instance, python=raw.get("python", PYTHON),
                  outcome=raw.get("outcome"), reporter_profile=instance / raw["reporter_profile"] if "reporter_profile" in raw else None,
                  server_profile=instance / raw["server_profile"], port=raw["port"],
                  tailnet_origin=raw.get("tailnet_origin"), runner_profile=instance / raw["runner_profile"],
                  runner_id=raw["runner_id"], routes=instance / raw["routes"],
                  release_branch=raw.get("release_branch"), repository=raw.get("repository"),
                  pipeline_outcome=raw.get('pipeline_outcome'), pipeline_instance=raw.get('pipeline_instance'),
                  pipeline_broker=Path(raw['pipeline_broker']) if raw.get('pipeline_broker') else None,
                  pipeline_profile=Path(raw['pipeline_profile']) if raw.get('pipeline_profile') else None,
                  seat_template=raw.get('seat_template'), people_port=raw.get('people_port'),
                  speed_seed_dir=raw.get("speed_seed_dir"), backup_root=raw.get("backup_root"))


def server_argv(config):
    argv = local_server_argv(config)
    if config.people_port is not None:
        argv.extend(["--people-port", str(config.people_port)])
    if config.tailnet_origin is not None:
        argv.extend(["--tailnet-origin", config.tailnet_origin])
    return argv


def local_server_argv(config):
    return [config.python, "-I", str(config.live / "bin/aim-next-server"), "--profile", str(config.server_profile),
            "--port", str(config.port)]


def check_people_route(config, sha):
    if config.people_port is None:
        return
    command = ["git", "-C", str(config.live), "grep", "-q", "-F", "-e", "--people-port", sha, "--", "aim_next/serve.py"]
    require(run(command).returncode == 0, "the candidate does not support a separate people listener")
    try:
        verify_tailnet_route(config.tailnet_origin, config.port, config.people_port)
    except ValueError as error:
        raise Refused(str(error)) from error


def runner_policy(config, candidate):
    """Preflight before an outer seat boundary; only restart policies need it."""
    try:
        policy = runner_runtime.policy(config, candidate)
        if policy['kind'] == 'keep':
            rows = processes()
            runner_args = runner_argv(config, policy['source'])
            supervisors = find(rows, supervisor_argv(config, policy['source'])[1:])
            children = [pid for pid, parent, _ in rows if parent in supervisors]
            bare = [pid for pid in find(rows, ['/bin/aim-next-runner'] + runner_args[3:]) if pid not in children]
            if children or bare:
                kept_runner(config, policy, pids=children + bare + supervisors)
            else:
                policy = dict(policy, kind='restart', reason='host_absent')
        if policy['kind'] == 'restart':
            # Export and verify now: a bad candidate, path, route or existing
            # snapshot must refuse while the old server/runner still run.
            policy['prepared_source'] = runner_runtime.prepare(config, candidate)
        return policy
    except (runner_runtime.Refused, OSError, ValueError, KeyError, TypeError) as error:
        raise Refused(str(error)) from error


_CURRENT_SOURCE = object()


def runner_argv(config, source=_CURRENT_SOURCE):
    try:
        source = runner_runtime.latest(config) if source is _CURRENT_SOURCE else source
    except runner_runtime.Refused as error:
        raise Refused(str(error)) from error
    root = Path(source['root']) if source else config.live
    argv = [config.python, "-I", str(root / "bin/aim-next-runner"), "--profile", str(config.runner_profile),
            "--runner-id", config.runner_id, "--routes", str(config.routes)]
    if source:
        argv += ['--broker-executable', str(config.live / 'bin/aim-next-codex-broker')]
    if getattr(config, 'seat_template', None):
        argv += ['--seat-template', config.seat_template]
    return argv


def supervisor_argv(config, source=_CURRENT_SOURCE):
    """The runner's supervisor, which runs the runner with the same arguments and starts it again when that is safe."""
    argv = runner_argv(config, source)
    return argv[:3] + ["supervise"] + argv[3:]


def now():
    return datetime.datetime.now().astimezone().isoformat()


def record(evidence, name, data):
    (evidence / (name + ".json")).write_text(json.dumps(data, indent=1, default=str) + "\n")
    print(name, json.dumps(data, default=str)[:400])


def run(argv, **kw):
    return subprocess.run(argv, capture_output=True, text=True, **kw)


def identity(pid):
    r = run(["ps", "-o", "lstart=,command=", "-p", str(pid)])
    return r.stdout.strip() if r.returncode == 0 else None


def processes():
    """(pid, parent pid, command line) of every process, from one listing."""
    rows = []
    for line in run(["ps", "-axo", "pid=,ppid=,command="]).stdout.splitlines():
        pid, parent, command = line.split(None, 2)
        rows.append((int(pid), int(parent), command))
    return rows


def find(rows, argv_tail):
    """PIDs whose command line ends with exactly this argv (after the interpreter)."""
    return [pid for pid, _, command in rows if command.endswith(" ".join(argv_tail)) and "deploy.py" not in command]


def running_servers(config, rows):
    """Find the same bound local listener even when the desired people route changes."""
    base = local_server_argv(config)[1:]
    recorded_launch = run_dirs(config, "server")[-1] / "launch.json"
    if recorded_launch.is_file():
        try:
            launch = json.loads(recorded_launch.read_text())
        except (OSError, ValueError) as error:
            if config.people_port is not None:
                raise Refused("the recorded server launch could not be read") from error
            return find(rows, server_argv(config)[1:])
        if isinstance(launch, dict) and "argv" in launch:
            argv = launch["argv"]
            require(isinstance(argv, list) and all(isinstance(part, str) for part in argv)
                    and argv[1:1 + len(base)] == base, "the recorded server launch belongs to a different local listener")
            return find(rows, argv[1:])
        require(isinstance(launch, dict) or config.people_port is None, "the recorded server launch could not be read")
    if config.people_port is None:
        return find(rows, server_argv(config)[1:])
    # Older runs may record a PID without argv. Only known launch forms
    # qualify, and the caller verifies the observed PID against the record.
    tail = r"(?: (?:--people-port [0-9]+ )?--tailnet-origin https://[a-z0-9.-]+(?::[0-9]+)?)?"
    expected = re.compile(re.escape(" ".join(base)) + tail + r"\Z")
    return [pid for pid, _, command in rows if "deploy.py" not in command and expected.search(command)]


def live_processes(config, supervisor_args, runner_args):
    rows = processes()
    servers, supervisors = running_servers(config, rows), find(rows, supervisor_args[1:])
    # A supervisor's child can use a different interpreter or checkout spelling.
    children = [pid for pid, parent, _ in rows if parent in supervisors]
    bare = [pid for pid in find(rows, ["/bin/aim-next-runner"] + runner_args[3:]) if pid not in children]
    runners = children if supervisors else bare
    return {"server": [(p, identity(p)) for p in servers],
            "supervisor": [(p, identity(p)) for p in supervisors],
            "runner": [(p, identity(p)) for p in runners]}, bare


def wait_exit(pid):
    """Wait on the kernel's exit event for a process we did not start."""
    kq = select.kqueue()
    try:
        kq.control([select.kevent(pid, select.KQ_FILTER_PROC, select.KQ_EV_ADD | select.KQ_EV_ONESHOT,
                                  select.KQ_NOTE_EXIT)], 0)
    except ProcessLookupError:
        return "already-gone"
    kq.control(None, 1, None)
    kq.close()
    return "exited"


def wait_line(path, proc, timeout=None):
    """Wait for the first complete line in a file the child writes, by vnode events."""
    fd = os.open(str(path), os.O_RDONLY)
    kq = select.kqueue()
    events = [select.kevent(fd, select.KQ_FILTER_VNODE, select.KQ_EV_ADD | select.KQ_EV_CLEAR,
                            select.KQ_NOTE_WRITE | select.KQ_NOTE_EXTEND),
              select.kevent(proc.pid, select.KQ_FILTER_PROC, select.KQ_EV_ADD | select.KQ_EV_ONESHOT,
                            select.KQ_NOTE_EXIT)]
    kq.control(events, 0)
    deadline = time.monotonic() + timeout if timeout is not None else None
    try:
        while True:
            text = path.read_text()
            if "\n" in text:
                return text.splitlines()[0]
            if proc.poll() is not None:
                return None
            remaining = max(0, deadline - time.monotonic()) if deadline is not None else None
            if remaining == 0:
                return None
            kq.control(None, 1, remaining)
    finally:
        kq.close()
        os.close(fd)


def start(config, sha, argv, run_dir, previous, source=None, *, transition=None, transition_server=None):
    if source is not None:
        try:
            startup = runner_runtime.inputs(config)
        except (runner_runtime.Refused, OSError, ValueError, KeyError, TypeError) as error:
            raise Refused('hosted startup inputs cannot be verified: %s' % error) from error
    run_dir.mkdir(mode=0o700)
    launch = {"at": now(), "revision": sha, "argv": argv, "cwd": str(config.live), "previous": previous}
    selection = transition or transition_server
    if selection is not None:
        from aim_next.codex_transition import write_receipt
        launch['codex_transition'] = codex_transition.digest(recovery_io.encode(selection.request(sha)))
        write_receipt(run_dir / 'launch.json', launch)
    else:
        (run_dir / "launch.json").write_text(json.dumps(launch, indent=1) + "\n")
    if source is not None:
        (run_dir / 'source.json').write_text(json.dumps(source, sort_keys=True) + '\n')
        (run_dir / 'host-inputs.json').write_text(json.dumps(startup, sort_keys=True) + '\n')
    process_env = None
    if transition is not None:
        from aim_next.codex_transition import PROOF_ENV
        from aim_next.recovery_io import write_record
        proof = run_dir / 'codex-transition-proof.json'
        write_record(proof, transition.request(sha), limit=codex_transition.RECORD_LIMIT)
        process_env = dict(os.environ, **{PROOF_ENV: str(proof)})
    with (run_dir / 'stdout.log').open('wb') as out, (run_dir / 'stderr.log').open('wb') as err:
        options = dict(cwd=str(config.live), stdin=subprocess.DEVNULL, stdout=out, stderr=err,
                       start_new_session=True, close_fds=True, env=process_env)
        if selection is not None:
            return start_after_pid_record(config, argv, run_dir, options)
        proc = subprocess.Popen(argv, **options)
    (run_dir / "pid.json").write_text(json.dumps({"pid": proc.pid, "at": now(), "identity": identity(proc.pid)}, indent=1) + "\n")
    return proc


def process_birth(pid):
    result = run(['ps', '-o', 'lstart=', '-p', str(pid)])
    return result.stdout.strip() if result.returncode == 0 else None


def start_after_pid_record(config, argv, run_dir, options):
    """A child which has no durable identity receipt never runs a server or supervisor."""
    from aim_next.codex_transition import flush_directory, write_receipt
    gate, release = os.pipe()
    program = ("import os,sys\nfd=int(sys.argv[1])\nopen_gate=os.read(fd,1)\nos.close(fd)\n"
               "if open_gate != b'1': sys.exit(1)\nos.execv(sys.argv[2],sys.argv[2:])")
    try:
        process = subprocess.Popen([config.python, '-I', '-c', program, str(gate), *argv],
                                   pass_fds=(gate,), **options)
        birth = process_birth(process.pid)
        require(bool(birth), 'the transition launch could not capture its child identity')
        write_receipt(run_dir / 'pid.json', {'pid': process.pid, 'at': now(), 'birth': birth})
        flush_directory(config.instance)
        os.write(release, b'1')
        return process
    finally:
        os.close(gate)
        os.close(release)


def run_dirs(config, kind):
    """The instance's run-<kind>-NN records, oldest first by number."""
    found = sorted(config.instance.glob("run-%s-*" % kind), key=lambda d: int(d.name.rsplit("-", 1)[1]))
    require(found, "no run-%s-* record in %s" % (kind, config.instance))
    return found


def recorded(config, kind):
    """The PID the latest run record of this kind captured at start."""
    latest = run_dirs(config, kind)[-1]
    for name in ("pid.json", "observed.json"):
        if (latest / name).exists():
            return json.loads((latest / name).read_text())["pid"]


def kept_runner(config, policy, captured=None, pids=None):
    """Verify the surviving Core owner and exact process, without taking its guard."""
    try:
        require(runner_runtime.latest(config) == policy['source'], 'runner source record moved')
        require(runner_runtime.inputs(config) == policy['inputs'], 'hosted startup inputs moved during deploy')
    except (runner_runtime.Refused, OSError, ValueError, KeyError, TypeError) as error:
        raise Refused(str(error)) from error
    root = policy['source']['root']
    probe = run([config.python, '-I', '-B', '-c', (
        'import sys,json; sys.path.insert(0, %r)\n'
        'from aim_next.profile import load_profile\n'
        'print(json.dumps(load_profile(%r).store().runner_status()))') % (root, str(config.runner_profile))])
    require(probe.returncode == 0, 'the surviving runner state cannot be read')
    try:
        state = json.loads(probe.stdout)
        holder = state['holder']
        pid = holder['runner_pid']
        watched = captured['processes'] if captured is not None else dict.fromkeys(pids or [pid])
        identities = {process: identity(process) for process in watched}
        current = {'version': state['version'], 'pid': pid, 'started_ms': holder['runner_started_ms'],
                   'identity': identity(pid), 'processes': identities}
    except (ValueError, KeyError, TypeError) as error:
        raise Refused('the surviving runner owner cannot be confirmed') from error
    require(state.get('state') == 'running' and state.get('lease_expired') is False and current['identity'] and
            all(identities.values()) and
            (pids is None or pid in pids), 'the surviving runner has lost its lease or process')
    require(captured is None or current == captured, 'the surviving runner owner changed during deploy')
    return current


def live_records(config):
    """Every release record the live instance keeps, newest first; [] when its code keeps none.

    Code without release records (aim_next/releases.py) keeps none, so its
    instance gets an empty table from the migration. A read that fails stops
    the deploy: it is not the same as no records."""
    # ls-tree lists a path HEAD has and nothing for one it lacks; only a failed read exits non-zero.
    keeps = run(["git", "-C", str(config.live), "ls-tree", "--name-only", "HEAD", "aim_next/releases.py"])
    require(keeps.returncode == 0, "whether the live code keeps release records could not be read (exit %s): %s"
            % (keeps.returncode, keeps.stderr.strip()[:300]))
    if not keeps.stdout.strip():
        return []
    read = run([config.python, "-I", "-B", str(config.live / "bin/aim-next"), "--profile", str(config.server_profile),
                "--json", "releases"])
    unreadable = "the live release records could not be read (exit %s): %s%s" % (
        read.returncode, read.stdout[:300], read.stderr[:300])
    require(read.returncode == 0, unreadable)
    records = []
    try:
        # One page per line; a refused read prints an error, not a page of items.
        for line in read.stdout.splitlines() or [""]:
            records.extend(json.loads(line)["items"])
    except (ValueError, KeyError, TypeError):
        raise Refused(unreadable)
    require(all(isinstance(record, dict) and type(record.get("release")) is int and isinstance(record.get("commit"), str)
                and isinstance(record.get("items"), list) for record in records), unreadable)
    return sorted(records, key=lambda record: -record["release"])


def repo_records(config, sha):
    """The release records the repository keeps at SHA (tools/pipeline/releases), oldest first."""
    listed = run(["git", "-C", str(config.live), "ls-tree", "--name-only", sha, releases.KEPT + "/"])
    require(listed.returncode == 0, "the release records kept at %s could not be listed: %s" % (sha[:12], listed.stderr))
    kept = []
    for path in listed.stdout.split():
        shown = run(["git", "-C", str(config.live), "show", "%s:%s" % (sha, path)])
        try:
            record = json.loads(shown.stdout)
            release_row(record)
        except (ValueError, Refusal) as error:
            raise Refused("the kept release record %s is not one: %s" % (path, getattr(error, "message", error)))
        require(record.get("release"), "the kept release record %s names no release number" % path)
        kept.append(record)
    return sorted(kept, key=lambda record: record["release"])


def follows(config, commit, head):
    """Whether commit is head or one of its ancestors in the live checkout; a commit git cannot read stops the deploy."""
    asked = run(["git", "-C", str(config.live), "merge-base", "--is-ancestor", commit, head])
    require(asked.returncode in (0, 1), "whether %s comes before %s could not be read (exit %s): %s"
            % (commit[:12], head[:12], asked.returncode, asked.stderr.strip()[:300]))
    return asked.returncode == 0


def kept_lacked(config, sha, known, head):
    """The records the repository keeps for this instance that it lacks, oldest first.

    They are this instance's when it records one of them, or, while it records
    none, when the newest is the live HEAD or one of its ancestors; otherwise
    they are another instance's. Together with its own they must be one line:
    consecutive numbers, each commit after the one before, one commit per number."""
    kept = repo_records(config, sha)
    recorded = {record["release"]: record for record in known}
    if known:
        if not any(recorded.get(record["release"], {}).get("commit") == record["commit"] for record in kept):
            return []
    elif not kept or not follows(config, kept[-1]["commit"], head):
        return []
    line, lacked = dict(recorded), []
    for record in kept:
        held = line.setdefault(record["release"], record)
        require(held["commit"] == record["commit"], "the repository keeps release %d at %s, but the instance records it "
                "at %s" % (record["release"], record["commit"][:12], held["commit"][:12]))
        if record["release"] not in recorded:
            lacked.append(record)
    numbers = sorted(line)
    require(numbers == list(range(numbers[0], numbers[-1] + 1)), "the releases the instance and the repository record are "
            "numbered %s, not one after another" % ", ".join(str(number) for number in numbers))
    for record in lacked:
        for older, newer in ((line.get(record["release"] - 1), record), (record, line.get(record["release"] + 1))):
            if older is not None and newer is not None:
                require(follows(config, older["commit"], newer["commit"]),
                        "release %d at %s does not come after release %d at %s" % (
                            newer["release"], newer["commit"][:12], older["release"], older["commit"][:12]))
    return lacked


def server_starts(config, require_ready_for=None):
    """[(commit, time)]: each commit a server run record started, at the first time one did, in the order they started.

    The deploy writes launch.json when it starts a server; a run record without one predates that."""
    first = collections.OrderedDict()
    pending = set()
    for run_dir in run_dirs(config, "server"):
        launch = run_dir / "launch.json"
        if not launch.exists():
            continue
        try:
            started = json.loads(launch.read_text())
        except (OSError, ValueError) as error:
            raise Refused("the run record %s could not be read: %s" % (launch, error))
        require(isinstance(started, dict) and isinstance(started.get("revision"), str) and isinstance(started.get("at"), str),
                "the run record %s does not say which commit it started and when" % launch)
        revision = started['revision']
        at = started['at']
        if 'codex_transition' in started:
            receipt = run_dir / 'codex-transition-verified.json'
            if not os.path.lexists(receipt):
                pending.add(revision)
                continue
            verified, _ = recovery_io.read_record(receipt)
            require(verified.get('revision') == revision and
                    verified.get('request_sha256') == started['codex_transition'] and
                    isinstance(verified.get('deployed_at'), str),
                    'the Codex transition verification does not match the server launch')
            at = verified['deployed_at']
        first.setdefault(revision, at)
    require(require_ready_for is None or require_ready_for not in pending or require_ready_for in first,
            'the live checkout has an unverified Codex transition')
    return list(first.items())


def went_live(config, latest, head, live_since):
    """[(commit, time)]: the releases that went live after the latest record without one, oldest first.

    Each commit a server run record started after the latest record's commit is
    one (a restart at the same commit is not another), at the first time one
    started it; the live HEAD is the last, at live_since when no run record
    started it."""
    if latest["commit"] == head:
        require(live_since is None, "--live-since names when an unrecorded live commit went live; %s is release %d"
                % (head[:12], latest["release"]))
        return []
    require(follows(config, latest["commit"], head), "the live commit %s does not follow %s, the commit of release %d, "
            "the latest recorded" % (head[:12], latest["commit"][:12], latest["release"]))
    found = []
    for commit, at in server_starts(config, require_ready_for=head):
        if follows(config, commit, latest["commit"]):
            continue
        require(follows(config, latest["commit"], commit) and follows(config, commit, head),
                "a server run record started %s, which is neither before release %d at %s nor on the way to the live "
                "commit %s; record the releases since %d by hand (docs/releases.md)"
                % (commit[:12], latest["release"], latest["commit"][:12], head[:12], latest["release"]))
        require(not found or follows(config, found[-1][0], commit), "the server run records start %s after %s, which it "
                "comes before; record the releases since %d by hand (docs/releases.md)"
                % (commit[:12], found[-1][0][:12] if found else "", latest["release"]))
        found.append((commit, at))
    if found and found[-1][0] == head:
        require(live_since is None, "--live-since is not needed: the live server's run record says %s went live at %s"
                % (head[:12], found[-1][1]))
        return found
    require(live_since, "the live commit %s has no release record (release %d at %s is the latest) and no server run "
            "record says when it went live; name that time with --live-since, and the deploy records it as release %d "
            "before this one" % (head[:12], latest["release"], latest["commit"][:12], latest["release"] + len(found) + 1))
    return found + [(head, live_since)]


def shipped_between(config, older, newer, *, group=None):
    """(items, commits) the Pipeline trailers name from older to newer."""
    def read_log(tip, *, topo_order=False):
        log = run(releases.log_argv(config.live, older, tip, topo_order=topo_order))
        require(log.returncode == 0, "the commits from %s to %s could not be read: %s" % (older, tip, log.stderr))
        return log.stdout

    log = read_log(newer)
    try:
        if group is not None:
            group_head, carries, approved_items = group
            carry_logs = [read_log(carry, topo_order=True) for carry in carries]
            return releases.shipped_group(log, newer, group_head, approved_items, carry_logs)
        return releases.shipped(log)
    except releases.Malformed as error:
        raise Refused(str(error))


def skip_basis(config, sha):
    """For a summary that skipped the browser modes and the wake replay (item 166): the live commit, and the paths
    changed since it that they could see at SHA, read here from the live checkout and never taken from the summary."""
    if config.outcome:
        raise release_check.Refused("measuring %s reads every step, so run the release check without --live" % config.outcome)
    head = run(["git", "-C", str(config.live), "rev-parse", "HEAD"])
    if head.returncode != 0:
        raise release_check.Refused("the live commit cannot be read: %s" % head.stderr.strip())
    live, git = head.stdout.strip(), (lambda root, *args: run(["git", "-C", str(root)] + list(args)))
    return live, release_check.seen(config.live, sha, release_check.changed_paths(config.live, live, sha, git), git)


def scope_basis(config, sha):
    """For a scoped summary (item 608): the live commit, the paths changed since it, and the native steps those changes
    touch at SHA, chosen again here by tools/steps_for.py from the live checkout's git, never taken from the summary."""
    if config.outcome:
        raise release_check.Refused("measuring %s reads every step, so run the whole release check" % config.outcome)
    head = run(["git", "-C", str(config.live), "rev-parse", "HEAD"])
    if head.returncode != 0:
        raise release_check.Refused("the live commit cannot be read: %s" % head.stderr.strip())
    live, git = head.stdout.strip(), (lambda root, *args: run(["git", "-C", str(root)] + list(args)))
    changed, chosen, _ = release_check.scope(config.live, live, sha, git)
    return live, changed, chosen


def live_policy(config, base):
    """.github/check-baseline.json at BASE, the live commit, read from the live checkout's git (never the candidate's
    copy); None when BASE keeps none. A read that fails is refused, not taken as no policy."""
    listed = run(["git", "-C", str(config.live), "ls-tree", "--name-only", base, "--", known_reds_check.POLICY])
    if listed.returncode != 0:
        raise known_reds_check.Refused("whether %s keeps %s could not be read (exit %s): %s" % (
            base[:12], known_reds_check.POLICY, listed.returncode, listed.stderr.strip()[:300]))
    if not listed.stdout.strip():
        return None
    shown = run(["git", "-C", str(config.live), "show", "%s:%s" % (base, known_reds_check.POLICY)])
    try:
        policy = json.loads(shown.stdout) if shown.returncode == 0 else None
    except ValueError:
        policy = None
    if policy is None:
        raise known_reds_check.Refused("%s at %s could not be read (exit %s): %s" % (
            known_reds_check.POLICY, base[:12], shown.returncode, (shown.stderr or shown.stdout).strip()[:300]))
    return policy


def policy_reds(config, base, sha):
    """Item 481: the reds the policy at the event base (live_policy at BASE) admits for SHA, matched as GitHub's
    classifier matches them (known_reds.Admissions); None when BASE keeps no policy. The candidate's own copy is never
    read, so its own admissions never count for it. A read that fails, or a policy that classifier would not load, is
    refused, not taken as no policy."""
    policy = live_policy(config, base)
    return None if policy is None else known_reds_check.Admissions(policy, config.live, sha, base)


def steps_beyond_policy(config, live):
    """Item 553: the record's word on the required steps this release check runs that the policy at LIVE, the live
    commit, does not review, for the next policy to cover, whatever the deploy takes (a merged train, a summary that
    passed, or known reds): {"steps_beyond_policy": [names]}, {} when there are none or LIVE keeps no policy, or
    {"steps_beyond_policy_unread": why} when the policy cannot be read, which is not "none". Each is said on one line.
    Never a refusal: a deploy that needs no policy is not stopped by one broken at the live commit."""
    try:
        policy = live_policy(config, live)
        beyond = [] if policy is None else known_reds_check.steps_beyond(policy, live)
    except known_reds_check.Refused as refusal:
        print("the steps beyond %s could not be read: %s" % (known_reds_check.POLICY, refusal))
        return {"steps_beyond_policy_unread": str(refusal)}
    if not beyond:
        return {}
    print("the release check runs %s, which %s at %s did not review; the next policy covers %s"
          % (", ".join(beyond), known_reds_check.POLICY, live[:12], "it" if len(beyond) == 1 else "them"))
    return {"steps_beyond_policy": beyond}


def live_head(config):
    """The live checkout's HEAD, which the known reds must have been read beside."""
    head = run(["git", "-C", str(config.live), "rev-parse", "HEAD"])
    if head.returncode != 0:
        raise known_reds_check.Refused("the live commit cannot be read: %s" % head.stderr.strip())
    return head.stdout.strip()


def release_plan(config, head, sha, measured, number, no_items, live_since=None, flagged=(), evidence=None,
                 *, group=None):
    """The records this deploy writes once the release is verified: (this release's, those before it, its commits, latest).

    Everything is read now, before anything stops, and each record is checked
    with this commit's own rules, so the record step cannot refuse it. Those
    before it are what the system knows and the instance lacks: the records the
    repository keeps for it (kept_lacked), then one for each commit a server run
    record started after the latest record (went_live). A deploy of the live
    commit is a restart: it ships nothing, and has no record of its own (None).
    measured: this release's measurements, from its release check's summary with the known reds the deploy took
    (item 178), or from its merged train (items 481, 482); each revert in the range is added to them.
    flagged: items --revert names, each reverted in the range by a commit made before a revert carried its
    `Train-Item: Revert N` trailer; like a trailer's revert, the release does not ship them and the record says so."""
    restart = sha == head
    require(group is None or not flagged, "a verified group cannot change its approved items with --revert")
    items, commits = shipped_between(config, head, sha, group=group) if not restart else ([], [])
    require(not set(flagged) - set(items), "--revert names %s, which no commit from %s to %s ships (a Pipeline trailer it "
            "has not reverted by trailer)" % (sorted(set(flagged) - set(items)), head[:12], sha[:12]))
    items = [item for item in items if item not in flagged]
    require(items or no_items or restart, "no commit from %s to %s names a pipeline item in a 'Pipeline: N, M' "
            "trailer; name the items the changes deliver, or pass --no-items for a release that ships none"
            % (head[:12], sha[:12]))
    known = live_records(config)
    before = kept_lacked(config, sha, known, head)
    line = sorted(known + before, key=lambda each: each["release"])
    latest = line[-1] if line else None
    if latest is None:
        require(live_since is None, "--live-since names when an unrecorded live commit went live; no record places %s"
                % head[:12])
    else:
        for commit, at in went_live(config, latest, head, live_since):
            missed, _ = shipped_between(config, latest["commit"], commit)
            latest = {"release": latest["release"] + 1, "commit": commit, "previous": latest["commit"], "items": missed,
                      "deployed_at": at, "measurements": None, "source": "backfill", "evidence": None}
            before.append(latest)
            line.append(latest)
    if restart:
        require(number is None, "a deploy of the live commit restarts %s and writes no record of its own; --release "
                "is not for a restart" % ("release %d" % latest["release"] if latest else "it"))
        record = None
    else:
        if number is None:
            require(latest is not None, "neither the live instance nor the repository records a release %s follows; "
                    "name this one's number with --release" % head[:12])
            number = latest["release"] + 1
        require(latest is None or number == latest["release"] + 1,
                "release %d would not follow the latest, %s" % (number, latest and latest["release"]))
        # A revert in the range, by trailer or by --revert, with the commit that made it when the trailer says.
        reverts = releases.reverted(commits, flagged)
        record = {"release": number, "commit": sha, "previous": head, "items": items,
                  "measurements": dict(measured, **({"reverts": reverts} if reverts else {})), "source": "deploy"}
    planned = line + ([record] if record else [])
    # A commit is one release, and an item ships in one (the store refuses either again); say so now, before anything stops.
    release_of = {}
    for named in planned:
        require(release_of.setdefault(named["commit"], named["release"]) == named["release"],
                "%s is release %d and release %d; a commit is one release"
                % (named["commit"][:12], release_of[named["commit"]], named["release"]))
    shipped_in = {}
    for named in planned:
        for item in named["items"]:
            require(shipped_in.setdefault(item, named["release"]) == named["release"],
                    "pipeline item %d shipped in release %d; release %d names it again"
                    % (item, shipped_in[item], named["release"]))
    if record is not None and evidence is not None:
        try:
            record = releases.prepare_record(record, evidence)
        except (train_check.Refused, Refusal, OSError, ValueError, KeyError, TypeError, RecursionError) as error:
            raise Refused("the release record could not be prepared: %s; nothing was stopped" % error)
    for checked in before + ([dict(record, deployed_at=now(), evidence="/checked")] if record else []):
        try:
            release_row(checked)
        except Refusal as refusal:
            raise Refused("the release record would be refused: %s" % refusal.message)
    return record, before, commits, latest


def record_commands(config, evidence, records):
    """Each record written to EVIDENCE as release-N.json, and the admin command that records it."""
    try:
        commands = []
        for written in records:
            release_row(written)  # The actual row, with its actual deploy time, may still refuse.
            if isinstance(written.get("measurements"), dict) and "full_measurements" in written["measurements"]:
                releases.verify_record(written, evidence)
            path = evidence / ("release-%d.json" % written["release"])
            releases.publish_once(path, (json.dumps(written, indent=1) + "\n").encode("utf-8"))
            commands.append([config.python, "-I", "-B", str(config.live / "bin/aim-next-admin"), "record-release",
                             "--profile", str(config.server_profile), "--record", str(path)])
        return commands
    except (train_check.Refused, Refusal, OSError, ValueError, KeyError, TypeError, RecursionError) as error:
        raise Refused("release record commands were not prepared: %s; no record command was run" % error)


def live_checks(config, sha):
    """The outcome's checks, live baseline, allowances and fix topics for SHA, read through the live CLI as the
    reporter; None when the live code keeps none.

    Code without outcome checks (aim_next/checks.py) keeps none, so there is
    nothing to compare against yet. A read that fails stops the deploy: it is
    not the same as no checks."""
    # ls-tree lists a path HEAD has and nothing for one it lacks; only a failed read exits non-zero.
    keeps = run(["git", "-C", str(config.live), "ls-tree", "--name-only", "HEAD", "aim_next/checks.py"])
    require(keeps.returncode == 0, "whether the live code keeps outcome checks could not be read (exit %s): %s"
            % (keeps.returncode, keeps.stderr.strip()[:300]))
    if not keeps.stdout.strip():
        return None
    answer = run([config.python, "-I", "-B", str(config.live / "bin/aim-next"), "--profile", str(config.reporter_profile), "--json",
                  "checks", config.outcome, "--live", sha])
    lines = [line for line in answer.stdout.splitlines() if line.startswith("{")]
    try:
        view = json.loads(lines[0]) if lines else {}
    except ValueError:
        view = {}
    require(answer.returncode == 0 and isinstance(view.get("checks"), list),
            "the live outcome's checks could not be read (exit %s, %s): %s" % (
                answer.returncode, (view.get("error") or {}).get("code"), (answer.stderr or answer.stdout).strip()[:300]))
    return view


def as_reporter(config, *argv):
    """One write by the reporter through the live CLI; its last receipt's result, or a refusal naming what was asked."""
    answer = run([config.python, "-I", "-B", str(config.live / "bin/aim-next"), "--profile", str(config.reporter_profile), "--json"]
                 + list(argv))
    receipts = []
    for line in answer.stdout.splitlines():
        try:
            receipts.append(json.loads(line))
        except ValueError:
            pass
    result = receipts[-1].get("result") if receipts and isinstance(receipts[-1], dict) else None
    require(answer.returncode == 0 and isinstance(result, dict), "%s was not written (exit %s): %s" % (
        argv[0], answer.returncode, (answer.stdout + answer.stderr).strip()[:300]))
    return result


def names(items):
    """The checks' names as words: A; A and B; A, B and C."""
    named = [item["name"] for item in items]
    return named[0] if len(named) == 1 else "%s and %s" % (", ".join(named[:-1]), named[-1])


def tell_worse(config, sha, view, found, summary):
    """02-worse (D15): each worse check told to the coordinator in its open fix topic, or in one the reporter starts,
    each write named from (check, SHA) so a deploy run again for SHA finds the same topic and post. Returns
    {check_id: topic_id}."""
    told, release = {}, view["candidate_release"]
    speed_ids = {check["check_id"] for check in view["checks"] if check["source"] in speed_checks.SOURCES}
    for item in found:
        check_id = item["check_id"]
        operation = "fix-%s-%s" % (check_id, sha[:12])
        known = view["fix_topics"].get(check_id)
        if known and known["commit"] == sha:
            # Its reading at SHA already names the topic: this deploy was run again after its run was written.
            told[check_id] = known["topic_id"]
            continue
        if check_id in speed_ids:
            # If the Tell committed and record-checks failed, a fresh browser run
            # can differ. Keep the operation's words stable across the retry.
            title = "%s held at the release %d candidate" % (item["name"], release)
            body = ("The paired speed check held the release %d candidate at `%s`. "
                    "See [Measurements](?measurements=%s) for the readings and the live comparison."
                    % (release, sha, config.outcome))
            if not known:
                body += "\n\n" + outcome_checks.RENAME
        else:
            title = outcome_checks.fix_title(item, release)
            body = outcome_checks.fix_body(item, release, summary, not known)
        if known:
            as_reporter(config, "post", known["topic_id"], "--tells", view["coordinator"], "--subject", "check:" + check_id,
                        "--operation", "fix-post-%s-%s" % (check_id, sha[:12]), body)
            told[check_id] = known["topic_id"]
        else:
            result = as_reporter(config, "start", config.outcome, "--title", title, "--with",
                                 view["coordinator"], "--operation", operation, body)
            told[check_id] = result["topic"]["id"]
    return told


def record_run(config, evidence, view, measured, found, told):
    """02-run: the candidate's run, written by the server as the reporter, each worse reading naming its fix topic, and
    so read by Core as the open release piece's; that piece, held, says why."""
    measured = dict(measured, readings=[dict(reading, fix_topic_id=told[reading["check_id"]]) if reading["check_id"] in told else reading
                                        for reading in measured["readings"]])
    path = (evidence / "checks-run.json").resolve()
    path.write_text(json.dumps(measured, indent=1) + "\n")
    argv = [config.python, "-I", "-B", str(config.live / "bin/aim-next-admin"), "record-checks", "--profile",
            str(config.server_profile), "--run", str(path), "--as", view["reader"]]
    wrote = run(argv)
    result = {"run": str(path), "exit": wrote.returncode, "stdout": wrote.stdout, "stderr": wrote.stderr, "held": None}
    piece = view["release_piece"]
    if wrote.returncode == 0 and found and piece:
        words = "Held: %s got worse." % names(found)
        as_reporter(config, "stage-note", piece["id"], words)
        result["held"] = {"piece": piece["id"], "note": words}
    record(evidence, "02-run", result)
    require(wrote.returncode == 0, "the candidate's run of the outcome's checks was not written (%s); nothing was stopped"
            % (wrote.stdout or wrote.stderr).strip()[:300])


def enter_deploy(config, evidence, view, planned):
    """03-stage: the outcome's release, as 02-checks read it (Core's one rule, docs/pipeline.md), leaves checks for deploy;
    its gate holds on the readings 02-run wrote for it."""
    piece = view["release_piece"]
    if not planned or not piece or piece["stage"] != "checks":
        record(evidence, "03-stage", {"entered": None, "piece": piece, "why": "a restart ships nothing" if not planned else
                                      "no release is being put together" if not piece else "the release is in %s, not checks" % piece["stage"]})
        return
    if not view.get("has_deploy_stage", True):
        record(evidence, "03-stage", {"entered": None, "piece": piece, "why": "this pipeline verifies deployment in Checks"})
        return
    result = as_reporter(config, "enter-stage", piece["id"], "deploy", "--left", "passed")
    record(evidence, "03-stage", {"entered": "deploy", "piece": piece, "result": result})


def judged_tree(config, sha, judged):
    """Item 588: for a summary of judged, another full commit: {judged_commit, commit, tree}, the tree it shares with
    SHA read from the live checkout's git; or release_check.Refused when the trees differ or git cannot read either. A
    deploy that measures an outcome records its run at the summary's own commit, so it takes no other commit's."""
    if config.outcome:
        raise release_check.Refused("measuring %s records its run at the summary's own commit, so it takes only a summary "
                                    "of exactly %s" % (config.outcome, sha))
    tree = release_check.same_tree(lambda *args: run(["git", "-C", str(config.live)] + list(args)), judged, sha)
    return {"judged_commit": judged, "commit": sha, "tree": tree}


def scoped_live_records(config, live):
    records = live_records(config)
    latest = max(records, key=lambda r: r['release']) if records else None
    require(latest is not None and latest.get('commit') == live,
            'scoped deployment needs the actual recorded live release')
    return records


def recheck_scoped_live(config, trained):
    """Last read before stopping; long evidence/planning work cannot move base."""
    current = run(['git', '-C', str(config.live), 'rev-parse', 'HEAD'])
    dirty = run(['git', '-C', str(config.live), 'status', '--porcelain', '--untracked-files=all'])
    require(current.returncode == 0 and current.stdout.strip() == trained['live']
            and dirty.returncode == 0 and not dirty.stdout.strip(), 'scoped live checkout moved or became dirty before stop')
    require(scoped_live_records(config, trained['live']) == trained['scoped_live_records'],
            'scoped release record moved before stop')


def recheck_before_stop(config, head, live, bare, supervisor_args, runner_args, stop):
    current = run(['git', '-C', str(config.live), 'rev-parse', 'HEAD'])
    dirty = run(['git', '-C', str(config.live), 'status', '--porcelain', '--untracked-files=no'])
    require(current.returncode == 0 and current.stdout.strip() == head
            and dirty.returncode == 0 and not dirty.stdout.strip(),
            'the live checkout moved or became dirty before stop')
    require(live_processes(config, supervisor_args, runner_args) == (live, bare)
            and all(value for entries in live.values() for _, value in entries)
            and live['server'][0][0] == recorded(config, 'server')
            and stop in ([], [recorded(config, 'runner')]),
            'the live processes or their run records changed before stop')


def backup_database(config):
    try:
        return read_binding(config.server_profile).db_path
    except ProfileError as error:
        raise Refused('the server profile database binding could not be read: %s' % error) from error


def take_backup(config, destination, verify, candidate=None, *, database=None):
    # Always use the deployed checkout, which understands the source DB.
    if candidate is None:
        script = "from aim_next import recovery\n"
    else:
        script = (
            "import aim_next.recovery as recovery\n"
            "if not hasattr(recovery, 'SQLITE_COPY_TIMEOUT_SECONDS'):\n"
            "    print(json.dumps({'skip': 'online_backup_unavailable'}))\n"
            "    sys.exit(0)\n"
            "from aim_next import backup\n"
            "from aim_next.contract import StoreError\n"
            "from aim_next.store import SCHEMA_VERSION\n"
            "from tools.runner_runtime import schema\n"
            "if schema(%r, %r) != SCHEMA_VERSION:\n"
            "    print(json.dumps({'skip': 'schema_change'}))\n"
            "    sys.exit(0)\n"
        ) % (str(config.live), candidate)
    bounded_copy = ", bounded_copy=True" if candidate is not None else ""
    copy = "p = load_profile(%r)\n" % str(config.server_profile)
    if database is not None:
        copy += ("if str(p.db_path) != %r:\n"
                 "    raise ProfileError('the server profile database changed after backup admission')\n" % str(database))
    copy += ("r = recovery.backup(str(p.db_path), p.instance_id, expected_binding=p.binding, bundle_path=%r%s)\n"
             % (str(destination), bounded_copy))
    if verify:
        copy += "recovery.inspect(r['bundle_path'], expected_digest=r['bundle_digest'])\n"
    if candidate is None:
        script += copy
    else:
        # Loading the profile verifies the live schema and binding, and the
        # snapshot checks both before publishing a complete bundle.
        script += (
            "r = None\n"
            "try:\n"
            + ''.join('    ' + line for line in copy.splitlines(keepends=True)) +
            "except (ProfileError, StoreError) as error:\n"
            "    if r is not None:\n"
            "        backup.discard(r['bundle_path'], r['bundle_identity'])\n"
            "    if getattr(error, 'code', None) == 'DATABASE_BUSY' and getattr(error, 'retryable', False):\n"
            "        print(json.dumps({'skip': 'DATABASE_BUSY'}))\n"
            "        sys.exit(0)\n"
            "    raise\n")
    script += "print(json.dumps(r, default=str))"
    return run([config.python, '-I', '-B', '-c',
                "import sys,json\nsys.path.insert(0, %r)\nfrom aim_next.profile import ProfileError, load_profile\n%s"
                % (str(config.live), script)])


def backup_evidence(destination, probe, mode, fallback_reason, **observations):
    return dict(path=str(destination), exit=probe.returncode, stdout=probe.stdout, stderr=probe.stderr,
                mode=mode, fallback_reason=fallback_reason, **observations)


def online_backup_receipt(destination, probe):
    if probe.returncode == 0:
        try:
            receipt = json.loads(probe.stdout)
            if set(receipt) == {'skip'} and receipt['skip'] in (
                    'schema_change', 'online_backup_unavailable', 'DATABASE_BUSY'):
                return receipt
            dest = destination.lstat()
            if (receipt['bundle_path'] == str(destination)
                    and receipt['bundle_identity'] == [dest.st_dev, dest.st_ino]
                    and type(receipt['snapshot_at_ms']) is int
                    and re.fullmatch(r'[0-9a-f]{64}', receipt['bundle_digest'])):
                return receipt
        except (OSError, KeyError, ValueError, TypeError):
            pass
    raise Refused('the online backup failed or could not be confirmed; nothing was stopped')


def take_train(config, sha, evidence, train, known_reds, github):
    """00-train (items 481, 482): the merged train, each of its facts read again from the live checkout's git and from
    GitHub, or Refused before anything else is read. A record never claims a local check that did not run."""
    try:
        if known_reds is not None:
            raise train_check.Refused("--known-reds stands for cases of a local release check's summary, not a merged train")
        if not config.release_branch or not config.repository:
            raise train_check.Refused("the deploy config names no release_branch and repository, which a merged train is "
                                      "read against")
        head = run(["git", "-C", str(config.live), "rev-parse", "HEAD"])
        if head.returncode != 0:
            raise train_check.Refused("the live commit cannot be read: %s" % head.stderr.strip())
        trained = train_check.judge(train, sha, head.stdout.strip(), config.release_branch, config.repository,
                                    lambda *args: run(["git", "-C", str(config.live)] + list(args)), github)
    except train_check.Refused as refusal:
        record(evidence, "00-train", {"train": str(train), "commit": sha, "refused": str(refusal)})
        raise Refused("train: %s; nothing was stopped" % refusal)
    if 'scoped' in trained:
        trained['scoped_live_records'] = scoped_live_records(config, trained['live'])
    record(evidence, "00-train", trained)
    print(train_check.said(trained))
    return trained


def admit(config, candidate, *, started_landing=False, trained=None, producer=None, github=None, judgment=None):
    """987: callable before a launcher boundary/merge or a human hosted dispatch."""
    try:
        producer = gauntlet_admission.producer_selectors(producer)
        if trained is not None and trained.get('kind') == 'judged-first':
            require(judgment is None, 'The merged train supplies its own judgment')
            judgment = trained.get('judgment')
            retained = gauntlet_admission.judgment_ids(judgment)
            producer = {'pr': trained['pr'], 'run': max(retained['producer_runs']),
                        'check': max(retained['verdict_checks'])}
            if 'lookahead' in trained:
                producer['lookahead'] = trained['lookahead']
        return gauntlet_admission.admit(config, candidate, run, started_landing=started_landing,
                                       producer=producer, github=github, judgment=judgment)
    except (gauntlet_admission.Refused, train_check.Refused, OSError, ValueError, TypeError, KeyError) as error:
        raise Refused(str(error))


def outcome_summary(config, sha, head, evidence, summary, view, *, seeds=None):
    """Return the summary, its evidence path and the times of any fresh speed pair."""
    if view is None:
        if config.outcome:
            raise train_check.Refused(
                "the live release cannot read outcome checks for this train; nothing was stopped")
        return None, None, None
    active = [check for check in view["checks"] if not check.get("retired_why")]
    if summary is None:
        needs_summary = [check["name"] for check in active if check["source"].startswith("release-check:")
                         and check["source"] not in speed_checks.SOURCES]
        require(not needs_summary, "the merged train has no release check summary for %s; nothing was stopped"
                % ", ".join(needs_summary))
    written = json.loads(Path(summary).read_text()) if summary is not None else None
    if isinstance(written, dict):
        written.pop("speed_seed", None)
    paired = [check for check in active if check["source"] in speed_checks.SOURCES]
    if not paired:
        return written, (Path(summary).resolve() if summary is not None else None), None
    held = view.get("speed_holds", [])
    if held:
        record(evidence, "02-speed", {"live": head, "candidate": sha, "held": held})
        raise Refused("%s remains held on this commit pending owner acceptance; nothing was stopped" % names(held))
    directory = evidence / "release-speed"
    directory.mkdir(exist_ok=True)
    place = Path(mkdtemp(prefix="run-", dir=directory))
    try:
        speed = release_speed.confirm(config.live, head, sha, place, paired, instance=config.instance, seeds=seeds)
        written = speed if written is None else release_speed.append(written, speed)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError, release_check.Refused) as error:
        record(evidence, "02-speed", {"live": head, "candidate": sha, "evidence": str(place), "refused": str(error)})
        raise Refused("the release speed check could not compare the candidate: %s; nothing was stopped" % error) from None
    current = run(["git", "-C", str(config.live), "rev-parse", "HEAD"])
    require(current.returncode == 0 and current.stdout.strip() == head,
            "the live checkout changed during the release speed check; nothing was stopped")
    record(evidence, "02-speed", {"live": head, "candidate": sha, "evidence": str(place),
                                  "tools": speed["tools"], "gate": speed["speed_gate"],
                                  **({"seed": speed["speed_seed"]} if "speed_seed" in speed else {})})
    return written, (place / "speed.json").resolve(), (speed["started_at"], speed["finished_at"])


MAIL_WATCHER_SCRIPT = "tools/mail_watcher.py"
MAIL_WATCHER_LABEL = "com.theseus.mail-watcher"


def deploy_git(root, *args):
    return run(["git", "-C", str(root), *args])


def restart_mail_watcher(live, before_kick):
    target = "gui/%d/%s" % (os.getuid(), MAIL_WATCHER_LABEL)
    script = live.resolve() / MAIL_WATCHER_SCRIPT
    if not script.is_file():
        return {"status": "script-unavailable"}
    launchctl = ["/bin/launchctl"]
    try:
        loaded = run(launchctl + ["print", target], timeout=10)
        if loaded.returncode == 113 and "Could not find service" in loaded.stderr:
            return {"status": "not-loaded"}
        if loaded.returncode != 0:
            return {"status": "lookup-failed", "exit": loaded.returncode}
        arguments = re.search(r"^\s+arguments = \{\n(.*?)^\s+\}", loaded.stdout, re.MULTILINE | re.DOTALL)
        if arguments is None:
            return {"status": "arguments-unavailable"}
        # Only the script argument can identify this watcher. Other arguments
        # and all launchctl output stay out of deployment evidence.
        argv = arguments.group(1).strip().splitlines()
        if len(argv) < 3 or argv[2].strip() != str(script):
            return {"status": "different-checkout"}
        before_kick()
        kicked = run(launchctl + ["kickstart", "-k", target], timeout=10)
        return {"status": "restarted" if kicked.returncode == 0 else "kickstart-failed", "exit": kicked.returncode}
    except FileNotFoundError:
        return {"status": "launchctl-unavailable"}
    except (OSError, subprocess.TimeoutExpired):
        return {"status": "launchctl-unconfirmed"}


def mail_watcher_plan(config, head, sha):
    path = config.instance / "mail-watcher-deploy.json"
    try:
        saved = json.loads(path.read_text())
        if not isinstance(saved, dict) or not all(re.fullmatch(r"[0-9a-f]{40}", saved[key]) for key in ("commit", "previous")):
            raise ValueError("missing release commits")
        if not isinstance(saved["status"], str):
            raise ValueError("missing restart status")
    except FileNotFoundError:
        saved = None
    except (OSError, ValueError, KeyError, TypeError, RecursionError) as error:
        raise Refused("the mail watcher restart receipt could not be read") from error
    if saved is not None and saved["commit"] == sha:
        return saved
    if head != sha:
        try:
            changed = release_check.changed_paths(config.live, head, sha, deploy_git)
        except release_check.Refused as error:
            raise Refused(str(error)) from None
        if MAIL_WATCHER_SCRIPT in changed:
            return {"commit": sha, "previous": head, "status": "pending"}
    return None


def save_mail_watcher_plan(config, result):
    # The intent lives beside the instance, across different deploy evidence
    # directories. Persist it before the checkout move and before launchctl.
    path = config.instance / "mail-watcher-deploy.json"
    temporary = None
    try:
        with NamedTemporaryFile(mode="w", dir=path.parent, delete=False, encoding="utf-8") as stream:
            temporary = Path(stream.name)
            json.dump(result, stream)
            stream.flush()
            os.fsync(stream.fileno())
        temporary.replace(path)
        directory = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    except OSError as error:
        raise Refused("the mail watcher restart receipt could not be saved") from error
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def settle_mail_watcher(config, watcher):
    if watcher["status"] == "pending":
        def mark_attempted():
            save_mail_watcher_plan(config, dict(watcher, status="attempted"))

        result = dict(watcher, **restart_mail_watcher(config.live, mark_attempted))
    elif watcher["status"] == "attempted":
        # The earlier kickstart may have succeeded before the deploy stopped.
        result = dict(watcher, status="kickstart-unconfirmed")
    else:
        return watcher
    save_mail_watcher_plan(config, result)
    return result


def deploy(config, sha, evidence, summary, dry, number=None, no_items=False, live_since=None, known_reds=None,
           train=None, github=None, revert=(), executable_review=None):
    seed_directory = None if dry else getattr(config, "speed_seed_dir", None)
    lock = codex_transition.operation(config, exclusive=executable_review is not None) if not dry else nullcontext()
    with lock, release_speed_seed.for_deploy(seed_directory) as seeds:
        return _deploy(config, sha, evidence, summary, dry, number, no_items, live_since, known_reds,
                       train, github, revert, seeds, executable_review=executable_review)


def prepare_executable_transition(config, head, candidate, review):
    try:
        return codex_transition.prepare(config, head, candidate, review)
    except (codex_transition.Refused, runner_runtime.Refused, Refusal, ProfileError,
            OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        raise Refused(str(error)) from error


def current_transition_owner(transition):
    from aim_next.codex_transition import current_runner
    return current_runner(transition.store)


def confirm_transition_activation(transition, run_dir, admitted):
    owner = admitted['owner']
    ready = run_dir / ('codex-transition-active-%d.json' % owner['version'])
    deadline = time.monotonic() + 8
    while current_transition_owner(transition) == owner and time.monotonic() < deadline:
        if (os.path.lexists(ready) and
                transition.store.hosted_executable_activation(admitted['request_sha256']) == owner):
            proof, _ = recovery_io.read_record(ready)
            require(proof == admitted and current_transition_owner(transition) == owner,
                    'the transitioned runner changed during readiness publication')
            return
        time.sleep(0.1)
    raise Refused('the transitioned runner did not confirm activation')


def saved_transition_activation(transition, run_dir):
    request = run_dir / 'codex-transition-admitted.json'
    if not os.path.lexists(request):
        return None
    admitted, _ = recovery_io.read_record(request)
    owner = transition.store.hosted_executable_activation(admitted['request_sha256'])
    if owner is None:
        return None
    active = run_dir / ('codex-transition-active-%d.json' % owner['version'])
    receipt, _ = recovery_io.read_record(active)
    require(receipt == dict(admitted, owner=owner), 'the saved runner activation differs from the request')
    return receipt


def verify_executable_transition(config, transition, runner, run_dir, supervisor_args, runner_args, started):
    from aim_next.codex_transition import current_runner
    from aim_next.recovery_io import flush_path, read_record
    request, digest = read_record(run_dir / 'codex-transition-proof.json', 256 * 1024)
    expected = {'v': 1, 'instance_id': transition.store.instance_id, 'revision': request['revision'],
                'request_sha256': digest}
    deadline = time.monotonic() + 60
    while runner.poll() is None and time.monotonic() < deadline:
        owner = current_runner(transition.store)
        if owner is not None:
            path = run_dir / ('codex-transition-ready-%d.json' % owner['version'])
            if path.exists():
                receipt, _ = read_record(path)
                require(receipt == dict(expected, owner=owner), 'the transitioned runner readiness receipt does not match')
                flush_path(path)
                flush_path(run_dir, directory=True)
                live, bare = live_processes(config, supervisor_args, runner_args)
                if current_runner(transition.store) == owner:
                    require(not bare and [entry[0] for entry in live['supervisor']] == [runner.pid] and
                            [entry[0] for entry in live['runner']] == [owner['pid']] and
                            all(entry[1] for key in ('supervisor', 'runner') for entry in live[key]),
                            'the executable transition must leave one supervisor and its verified runner')
                    return dict(receipt, seconds_until_ready=time.monotonic() - started if started is not None else None)
        time.sleep(0.1)
    raise Refused('the transitioned runner did not verify its existing threads and connectors')


def _deploy(config, sha, evidence, summary, dry, number, no_items, live_since, known_reds, train, github, revert, seeds,
            *, executable_review=None):
    require(re.fullmatch(r"[0-9a-f]{40}", sha or ""), "give the full 40-character commit, not %r" % sha)
    require((summary is None) != (train is None), "the deploy takes a release check's summary or a merged train, one of them")
    require(codex_transition.load_pending(config) is None,
            'resume the pending Codex transition before starting another deploy')
    evidence.mkdir(parents=True, exist_ok=True)
    # 0. A merged train (items 481, 482), or a summary of exactly this commit; otherwise nothing is touched.
    trained = take_train(config, sha, evidence, train, known_reds, github) if train is not None else None
    # A summary whose steps failed is still measured (7.2 step 1). One that skipped steps is taken only when what
    # changed since the live commit, read here, lets them be skipped; one scoped to a small fix only when the steps
    # that change touches, chosen again here, all ran (item 608).
    # Item 588: a summary of another commit is taken when its tree, read here, is SHA's; the deploy records both.
    if trained is None:
        try:
            doc = json.loads(Path(summary).read_text())
            local_scope = doc.get('scoped') if isinstance(doc, dict) else None
        except (OSError, ValueError):
            local_scope = None  # the existing summary judge reports this refusal
        require(not isinstance(local_scope, dict) or local_scope.get('version') != 2,
                'input-scoped deployment requires authenticated train evidence')
    judged = []
    foreign, unpassed = (release_check.judge_summary(summary, sha, lambda: skip_basis(config, sha), lambda: scope_basis(config, sha),
                                                     lambda commit: judged.append(judged_tree(config, sha, commit)))
                         if trained is None else ([], []))
    judged = judged[0] if judged and not foreign else None
    reasons = foreign + unpassed
    # Item 178: failed browser cases the live commit fails too, each listed, are known reds; they stay failures.
    known = None
    if known_reds is not None and not foreign:
        try:
            known = known_reds_check.judge(known_reds, summary, unpassed, lambda: live_head(config),
                                           lambda base: policy_reds(config, base, sha))
        except known_reds_check.Refused as refusal:
            known = {"file": str(known_reds), "refused": str(refusal)}
    if trained is None:
        record(evidence, "00-release-check", dict({"summary": str(summary), "commit": sha, "passed": not reasons,
                                                   "reasons": reasons, "skipped": release_check.skipped_of(summary),
                                                   "scoped": release_check.skipped_of(summary, "scoped")},
                                                  **({"judged": judged} if judged else {}),
                                                  **({"known_reds": known} if known_reds is not None else {})))
    unchecked = "the release check has not passed for %s: %s" % (sha, "; ".join(reasons))
    require(not foreign, unchecked)
    if known is not None and "refused" in known:
        raise Refused("known reds: %s; nothing was stopped" % known["refused"])
    accepted = known["accepted"] if known is not None else []
    # Each red is recorded with the line the operator reads (known_reds.SAID), and that line is what is printed.
    for line in known_reds_check.said(known or {}):
        print(line)
    if not unpassed or accepted:
        admission = admit(config, sha, started_landing=trained is not None, trained=trained, github=github)
        if admission.get('judged'):
            record(evidence, '00-admission', admission)
            if trained is not None:
                trained['admission'] = admission
    host_policy = runner_policy(config, sha)
    keep_host = host_policy['kind'] == 'keep'
    server_args, runner_args, supervisor_args = server_argv(config), runner_argv(config), supervisor_argv(config)
    record(evidence, "00-plan", {"commit": sha, "dry_run": dry, "live": config.live, "instance": config.instance,
                                 "server": server_args, "runner": supervisor_args, "runner_policy": host_policy})

    # 1. The live processes, by exact command line, and nothing else matching. The runner runs
    # under its supervisor, or bare as one started before supervision did.
    live, bare = live_processes(config, supervisor_args, runner_args)
    server_pids, supervisors, runner_pids = ([p for p, _ in live[kind]] for kind in ("server", "supervisor", "runner"))
    record(evidence, "01-live", live)
    require(len(server_pids) == 1 and len(supervisors) <= 1 and len(runner_pids) <= 1,
            "expected one server and at most one runner: %s" % live)
    # A supervisor starts one process, the runner; a runner beside it is not its own.
    require(not (supervisors and bare), "a runner is not its supervisor's own child: %s %s %s" % (supervisors, runner_pids, bare))
    stop = supervisors or bare
    # Each must be the PID its own run record captured at start.
    require(server_pids == [recorded(config, "server")] and stop in ([], [recorded(config, "runner")]),
            "live processes are not the ones their run records started: %s %s" % (server_pids, stop))
    held_owner = kept_runner(config, host_policy, pids=runner_pids + supervisors) if keep_host else None
    head = run(["git", "-C", str(config.live), "rev-parse", "HEAD"]).stdout.strip()
    dirty = run(["git", "-C", str(config.live), "status", "--porcelain", "--untracked-files=no"]).stdout
    ff = run(["git", "-C", str(config.live), "merge-base", "--is-ancestor", head, sha]).returncode == 0
    record(evidence, "02-checkout", {"head": head, "target": sha, "tracked_changes": dirty, "fast_forward": ff})
    require(not dirty and ff, "the live checkout has tracked changes or %s is not a fast-forward of %s" % (sha, head))
    require(not accepted or head == known["live_commit"], "the live checkout is at %s now, not %s, which the known reds "
            "were read beside; nothing was stopped" % (head, known and known["live_commit"]))
    require(trained is None or head == trained["live"], "the live checkout is at %s now, not %s, which the train's changes "
            "were read from; nothing was stopped" % (head, trained and trained["live"]))
    installed_source = (host_policy.get('source') or {}).get('revision', head)
    transition = prepare_executable_transition(config, installed_source, sha, executable_review)
    if transition is not None:
        require(trained is not None and trained['kind'] == 'judged-first',
                'an executable transition requires a judged-first train')
        require(not keep_host and bool(stop) and len(runner_pids) == 1,
                'an executable transition requires an exactly captured working runner to stop')
        record(evidence, '02-codex-transition', transition.evidence())
        if not dry:
            transition.stage(evidence)

    # Re-read an eligible head before its candidate/report/stop effects; an
    # earlier empty pipeline snapshot is not an authorization to proceed now.
    if not unpassed or accepted:
        admission = admit(config, sha, started_landing=trained is not None, trained=trained, github=github)
        if admission.get('judged'):
            record(evidence, '02-admission', admission)
            if trained is not None:
                trained['admission'] = admission
    # 02-checks (12, 104): the candidate's readings beside the live release's, read as the reporter.
    view = live_checks(config, sha) if config.outcome else None
    written, record_times, found = None, None, []
    if view is None and summary is not None:
        if config.outcome:
            # The live code keeps no checks yet. The import can recover this run from its release record.
            record(evidence, "02-checks", {"outcome": config.outcome, "checks": "the live release keeps no outcome checks yet",
                                           "run": outcome_checks.run_from_summary(json.loads(Path(summary).read_text()), [], config.outcome)})
    else:
        if view is not None:
            # D27: Core never delivers a message to its author, so a coordinator telling itself of a fix wakes nobody.
            require(view["reader"] in view["members"] and view["reader"] != view["coordinator"],
                    "the reporter, %s, must be a member of %s and not its coordinator (%s); nothing was stopped"
                    % (view["reader"], config.outcome, view["coordinator"]))
        try:
            written, reading_evidence, record_times = outcome_summary(config, sha, head, evidence, summary, view,
                                                                     seeds=seeds if sha != head else None)
        except train_check.Refused as error:
            raise Refused(str(error)) from None
    if written is not None:
        measured = outcome_checks.run_from_summary(written, view["checks"], config.outcome, record_times=record_times)
        # A replayed measure compares with its rerun beside the candidate, so that rerun must be of the code now live.
        replayed = [check["check_id"] for check in view["checks"] if not check.get("retired_why")
                    and set(release_check.SOURCE_STEPS.get(check["source"], ())) & set(release_check.REPLAYED)]
        beside = (written.get("base") or {}).get("commit") if isinstance(written.get("base"), dict) else None
        if replayed and beside != head:
            raise Refused("the replay was measured beside %s, but release %d (%s) is live; run the release check again; nothing was stopped" % (
                beside[:12] if beside else "nothing (the summary has no base)", view["candidate_release"] - 1, head[:12]))
        # A replayed measure that asks for more runs than the replay made would be told as worse; say so before anything is told.
        asked = max([check.get("repeats") or 1 for check in view["checks"] if check["check_id"] in replayed] or [1])
        made = release_check.replay_runs(written)
        if made is not None and made < asked:
            raise Refused("the wake replay ran %d time%s and %s asks for %d; run the release check with --repeats %d; nothing was stopped" % (
                made, "" if made == 1 else "s", ", ".join(replayed), asked, asked))
        found = outcome_checks.worse(measured, view)
        record(evidence, "02-checks", {"outcome": config.outcome, "live": view["live"], "candidate_release": view["candidate_release"],
                                       "checks": len(view["checks"]), "allowances": view["allowances"], "fix_topics": view["fix_topics"],
                                       "release_piece": view["release_piece"], "run": measured, "worse": found,
                                       "titles": [outcome_checks.fix_title(item, view["candidate_release"]) for item in found]})
        if not dry:
            # 02-worse, then 02-run: told before the run is written, since a reading never changes and a worse one names its fix topic.
            told = tell_worse(config, sha, view, found, reading_evidence)
            record(evidence, "02-worse", {"told": told})
            record_run(config, evidence, view, measured, found, told)
    # The verdict: anything worse first, then a summary that did not pass. Nothing has stopped.
    if found:
        raise Refused("%s got worse: %s" % (names(found), "; ".join(item["why"] for item in found)))
    require(not unpassed or accepted, unchecked)
    measured = (releases.train_measurements(trained) if trained is not None
                else releases.measurements(json.loads(Path(summary).read_text()), accepted, judged))
    if trained is not None and 'admission' in trained:
        measured['train']['admission'] = trained['admission']
    if record_times is not None:
        measured["speed_gate"] = {key: written["speed_gate"][key] for key in ("rule", "replayed")}
        if "speed_seed" in written:
            measured["speed_seed"] = written["speed_seed"]
    measured = dict(measured, **steps_beyond_policy(config, head))
    group = ((trained["group_head"], trained["group_carries"], [item["item"] for item in trained["items"]])
             if trained and "group_head" in trained else None)
    planned, before, commits, latest = release_plan(config, head, sha, measured, number, no_items, live_since, revert,
                                                   evidence=evidence.resolve(), group=group)
    if trained is not None and "base_move" in trained:
        require(latest is not None and latest["commit"] == head
                and latest["release"] == trained["base_move"]["live_release"],
                "base move: live release does not match the reviewed base; nothing was stopped")
    # A restart (planned is None) is of the latest release, when one places the live commit.
    restart_of = latest["release"] if planned is None and latest else None
    record(evidence, "02-release", {"record": planned, "before": before, "commits": commits,
                                    "latest_recorded": latest and latest["release"], "restart_of": restart_of})
    this = "release %d" % planned["release"] if planned else "the restart of %s" % (
        "release %d" % restart_of if restart_of else sha[:12])
    check_passkey_helper(config, sha, evidence)
    check_people_route(config, sha)
    if dry:
        return
    watcher = mail_watcher_plan(config, head, sha)
    if watcher is not None and watcher["status"] == "pending" and head != sha:
        save_mail_watcher_plan(config, watcher)
    if view is not None:
        enter_deploy(config, evidence, view, planned)

    if trained is not None and 'scoped' in trained:
        recheck_scoped_live(config, trained)

    if keep_host:
        kept_runner(config, host_policy, held_owner, runner_pids)

    # 2. Take the last slow step while HTTP still serves a compatible schema.
    verify_backup = planned is not None and config.release_branch
    try:
        database = backup_database(config)
        disk = backup_space.guard(config.instance, database=database, backup_root=config.backup_root, create=True)
    except backup_space.InsufficientSpace as error:
        record(evidence, '04-backup-admission', error.reading)
        raise Refused(str(error)) from error
    except (OSError, ValueError) as error:
        raise Refused('the backup volume could not be checked: %s' % error) from error
    record(evidence, '04-backup-admission', disk)
    backup_root = recheck_backup_volume(config, disk)
    backup_dir = backup_root / ("pre-deploy-" + datetime.datetime.now().strftime("%Y%m%dT%H%M%S"))
    require(not os.path.lexists(backup_dir), "the backup destination already exists; nothing was stopped")
    attempt = take_backup(config, backup_dir, verify_backup, candidate=sha, database=database)
    online_evidence = backup_evidence(backup_dir, attempt, "online", None, snapshot_to_stop_seconds=None)
    try:
        receipt = online_backup_receipt(backup_dir, attempt)
    except Refused:
        record(evidence, "04-backup", online_evidence)
        raise
    skip_online = receipt.get('skip')
    fallback_reason = None if skip_online == 'schema_change' else skip_online
    online = skip_online is None
    # 3. Re-read after the backup, then stop by captured PID. A supervisor
    # passes the stop to its runner and exits only after the runner has.
    stopped = {}
    captured = dict(entry for entries in live.values() for entry in entries)
    server_signaled = False
    transition_journalled = False
    try:
        if online:
            record(evidence, "04-backup", online_evidence)
        else:
            if fallback_reason:
                record(evidence, "04-backup", dict(online_evidence, fallback_reason=fallback_reason))
            require(not os.path.lexists(backup_dir), 'the stopped backup destination is occupied; nothing was stopped')
        require(backup_database(config) == database, 'the server profile database changed after backup admission; nothing was stopped')
        recheck_before_stop(config, head, live, bare, supervisor_args, runner_args, stop)
        if trained is not None and 'scoped' in trained:
            recheck_scoped_live(config, trained)
        if keep_host:
            kept_runner(config, host_policy, held_owner, runner_pids)
        if transition is not None:
            transition.recheck(binaries=True)
        recheck_backup_volume(config, disk)
        if transition is not None:
            transition.journal(
                evidence, base=head, target=sha, verified_base=head, installed_source=installed_source, host_policy=host_policy,
                live=live, stop=stop, backup_dir=str(backup_dir), backup_admission=disk,
                backup_digest=receipt['bundle_digest'] if online else None, train=str(Path(train).resolve()),
                planned=planned, before=before, this=this, watcher=watcher,
                original_argv={'runner': runner_args, 'supervisor': supervisor_args})
            transition_journalled = True
        for name, pids in (("server", server_pids),) if keep_host else (("runner", stop), ("server", server_pids)):
            for pid in pids:
                require(identity(pid) == captured[pid], 'the live %s changed before stop' % name)
                if name == 'runner':
                    runner_stop = time.monotonic()
                if name == 'server':
                    server_stop_ms = time.time_ns() // 1_000_000
                    server_stop = time.monotonic()
                os.kill(pid, 15)
                if name == 'server':
                    server_signaled = True
                stopped[name] = (pid, wait_exit(pid))
    except BaseException:
        journal_present = transition is not None and os.path.lexists(config.instance / codex_transition.PENDING)
        if online and not server_signaled and not transition_journalled and not journal_present:
            try:
                backup.discard(backup_dir, receipt['bundle_identity'])
            except (OSError, backup.RecoveryError) as error:
                record(evidence, "04-backup", dict(online_evidence, discard_error=str(error)))
            else:
                record(evidence, "04-backup", dict(online_evidence, discarded=True))
        raise
    if online:
        online_evidence['snapshot_to_stop_seconds'] = max(0, server_stop_ms - receipt['snapshot_at_ms']) / 1000
        record(evidence, "04-backup", online_evidence)
    old_runner_dir = run_dirs(config, "runner")[-1]
    final = (old_runner_dir / "stdout.log").read_text().splitlines()[-1:] if runner_pids else []
    stopped["runner_final"] = final
    record(evidence, "03-stopped", stopped)
    # A paused runner needs a deliberate --resume-version; stop here rather than guess.
    require(keep_host or not runner_pids or (final and json.loads(final[0]).get("status") == "stopped"),
            "the runner did not stop cleanly; its last line: %s" % final)

    if not online:
        recheck_backup_volume(config, disk)
        probe = take_backup(config, backup_dir, verify_backup, database=database)
        record(evidence, "04-backup", backup_evidence(backup_dir, probe, "stopped", fallback_reason,
                                                      snapshot_to_stop_seconds=None))
        require(probe.returncode == 0, "the backup failed")
        if transition is not None:
            transition.save_backup(backup_dir, json.loads(probe.stdout)['bundle_digest'])
    if keep_host:
        kept_runner(config, host_policy, held_owner, runner_pids)

    seed = written.get("speed_seed") if record_times is not None else None
    return finish_deploy(config, sha, evidence, host_policy=host_policy, live=live, held_owner=held_owner,
                         stop=stop, server_stop=server_stop, runner_stop=runner_stop if transition is not None else None,
                         planned=planned, before=before, this=this, watcher=watcher, backup_dir=backup_dir, train=train,
                         transition=transition, seeds=seeds, seed=seed)


def finish_deploy(config, sha, evidence, *, host_policy, live, held_owner, stop, server_stop, runner_stop,
                  planned, before, this, watcher, backup_dir, train, transition=None, seeds=None, seed=None):
    keep_host = host_policy['kind'] == 'keep'
    runner_pids = [pid for pid, _ in live['runner']]
    server_args = server_argv(config)
    # 4. Fast-forward the live checkout.
    merge = run(["git", "-C", str(config.live), "merge", "--ff-only", sha])
    record(evidence, "05-fast-forward", {"exit": merge.returncode, "stdout": merge.stdout, "stderr": merge.stderr,
                                         "head": run(["git", "-C", str(config.live), "rev-parse", "HEAD"]).stdout.strip()})
    require(merge.returncode == 0, "the fast-forward failed")

    # 5. Migrate with the new code; the runner guard is free because the runner is stopped.
    db = str(config.instance / "data.sqlite3")
    binding = json.loads(config.server_profile.read_text())["instance_id"]
    if keep_host:
        kept_runner(config, host_policy, held_owner, runner_pids)
        record(evidence, '06-migrate', {'skipped': True, 'schema': host_policy['source']['schema'], 'why': 'compatible hosted source'})
    else:
        mig = run([config.python, "-I", "-B", str(config.live / "bin/aim-next-admin"), "migrate", "--db", db,
                   "--instance", binding, "--binding", str(config.server_profile)])
        record(evidence, "06-migrate", {"exit": mig.returncode, "stdout": mig.stdout, "stderr": mig.stderr})
        require(mig.returncode == 0, "the migration failed")

    if transition is not None:
        try:
            record(evidence, '06-codex-transition', transition.apply())
        except Exception as error:
            raise Refused('the executable transition could not be confirmed; keep the runner stopped: %s' % error) from error

    # 6. Restart the server, wait for its ready line, then the runner.
    numbers = [int(p.name.rsplit("-", 1)[1]) for p in run_dirs(config, "server")]
    server_dir = config.instance / ("run-server-%02d" % (numbers[-1] + 1))
    runs = [int(p.name.rsplit("-", 1)[1]) for p in run_dirs(config, "runner")]
    runner_dir = config.instance / ("run-runner-%02d" % (runs[-1] + 1))
    old_server = dict(zip(('pid', 'identity'), live['server'][0]))
    server = (start(config, sha, server_args, server_dir, old_server, transition_server=transition)
              if transition is not None else start(config, sha, server_args, server_dir, old_server))
    ready = wait_line(server_dir / "stdout.log", server)
    server_ready = time.monotonic()
    try:
        ready_reported = ready and json.loads(ready).get("status") == "ready"
    except (ValueError, AttributeError):
        ready_reported = False
    record(evidence, "07-server", {"pid": server.pid, "run": str(server_dir), "ready": ready,
                                  "unreachable_seconds": server_ready - server_stop if ready_reported and server_stop is not None else None})
    require(ready_reported, "the server did not report ready: %s" % ready)
    # The team is already in place; its setup matches topics by title, which a rename can change, so it does not run again.
    runner = None
    if keep_host:
        kept_runner(config, host_policy, held_owner, runner_pids)
        record(evidence, '09-runner', {'kept': True, 'owner': held_owner, 'source': host_policy['source']['revision']})
    else:
        try:
            source = host_policy['prepared_source']
            if source is not None:
                runner_runtime.verify(config.live, config.instance, source)
        except (runner_runtime.Refused, OSError, ValueError, KeyError, TypeError) as error:
            raise Refused(str(error)) from error
        argv = supervisor_argv(config, source)
        previous = {"pid": stop[0] if stop else None}
        if transition is not None:
            runner = start(config, sha, argv, runner_dir, previous, source=source, transition=transition)
        else:
            runner = start(config, sha, argv, runner_dir, previous, source=source) if source else start(config, sha, argv, runner_dir, previous)
        first = (wait_line(runner_dir / "stdout.log", runner, timeout=60) if transition is not None
                 else wait_line(runner_dir / "stdout.log", runner))
        record(evidence, "09-runner", {"pid": runner.pid, "run": str(runner_dir), "identity": identity(runner.pid), "first": first})
        require(first and json.loads(first).get("event") == "acquired", "the runner did not acquire its guard: %s" % first)

    # 7. Verify over HTTP and the CLI.
    base = "http://127.0.0.1:%d" % config.port
    try:
        boot = urllib.request.urlopen(base + "/api/bootstrap").read().decode()
    except urllib.error.HTTPError as error:
        boot = "%s %s" % (error.code, error.read().decode()[:300])
    try:
        root = urllib.request.urlopen(base + "/").status
    except urllib.error.HTTPError as error:
        root = error.code
    cli = run([config.python, "-I", "-B", str(config.live / "bin/aim-next"), "--profile", str(config.server_profile), "binding"])
    runner_alive = bool(kept_runner(config, host_policy, held_owner, runner_pids)) if keep_host else runner.poll() is None
    verified = {"root_status": root, "bootstrap_head": boot[:600], "cli_exit": cli.returncode,
                "cli": cli.stdout[:600], "cli_err": cli.stderr[:600],
                "server_alive": server.poll() is None, "runner_alive": runner_alive}
    passed_verify = root == 200 and cli.returncode == 0 and verified["server_alive"] and verified["runner_alive"]
    if passed_verify and transition is not None:
        from aim_next.codex_transition import write_receipt
        proof = verify_executable_transition(config, transition, runner, runner_dir, argv, runner_argv(config, source), runner_stop)
        admitted = {key: value for key, value in proof.items() if key != 'seconds_until_ready'}
        write_receipt(runner_dir / 'codex-transition-admitted.json', admitted)
        confirm_transition_activation(transition, runner_dir, admitted)
        require(server.poll() is None and current_transition_owner(transition) == admitted['owner'],
                'the transitioned server or runner exited before verification was recorded')
        proof['seconds_until_ready'] = time.monotonic() - runner_stop if runner_stop is not None else None
        record(evidence, '09-codex-transition-ready', proof)
        deployed_at = now()
        write_receipt(server_dir / 'codex-transition-verified.json',
                      {'revision': sha, 'request_sha256': proof['request_sha256'], 'deployed_at': deployed_at})
    else:
        deployed_at = now() if passed_verify else None
    verified["deployed_at"] = deployed_at
    try:
        record(evidence, "10-verify", verified)
    except OSError as error:
        raise Refused("%s is live but verification evidence was not saved: %s; coordinator recovery required" % (this, error))
    require(passed_verify, "%s did not verify, so no release record was written: %s. %s is live; coordinator recovery required"
            % (this, verified, sha[:12]))
    return publish_deployment(config, sha, evidence, deployed_at=deployed_at, this=this, planned=planned, before=before,
                              watcher=watcher, backup_dir=backup_dir, train=train, seeds=seeds, seed=seed,
                              transition=transition)


def publish_deployment(config, sha, evidence, *, deployed_at, this, planned, before, watcher,
                       backup_dir, train, seeds=None, seed=None, transition=None):
    if watcher is not None:
        watcher = settle_mail_watcher(config, watcher)
        record(evidence, "10-mail-watcher", watcher)
    # The records keep verification time even if evidence or Core writing takes much longer.
    records = before + ([dict(planned, deployed_at=deployed_at, evidence=str(evidence.resolve()))] if planned else [])
    try:
        commands = record_commands(config, evidence.resolve(), records)
    except Refused as error:
        raise Refused("%s is live but unrecorded; %s; coordinator recovery required" % (this, error))

    # 8. Record the release in the instance, now that it is verified live; the evidence keeps the same records.
    writes = []
    for index, argv in enumerate(commands):
        wrote = run(argv)
        writes.append({"release": records[index]["release"], "exit": wrote.returncode, "stdout": wrote.stdout,
                       "stderr": wrote.stderr})
        if wrote.returncode != 0:
            break
    receipt = {"records": records, "writes": writes}
    if watcher is not None:
        receipt["mail_watcher"] = watcher
    record(evidence, "11-release", receipt)
    if writes and writes[-1]["exit"] != 0:
        failed = writes[-1]
        raise Refused("%s is live but the record of release %d was not written (%s); write it, and those after it, "
                      "with: %s" % (this, failed["release"], (failed["stdout"] or failed["stderr"]).strip()[:300],
                                    " && ".join(" ".join(argv) for argv in commands[len(writes) - 1:])))

    # Retain only the seed of a verified, recorded new release. Remote publication can
    # fail independently of what is already live, so it does not decide which seed to keep.
    if planned is not None and seeds is not None and seed is not None and "capture_ms" in seed["boards"]["candidate"]:
        try:
            seeds.publish(planned["commit"], seed["candidate_key"], seed.get("qualification_proof"))
            record(evidence, "12-speed-seed", {"commit": planned["commit"], "retained": True})
        except (OSError, ValueError) as error:
            print("The verified release could not complete speed seed publication: %s" % error)

    # 9. Publish only a verified, recorded NEW release; a restart never moves the remote branch.
    if planned is not None:
        publish_release_branch(config, sha, evidence)
        if config.release_branch:
            keep_deploy_backups(config, backup_dir, train, evidence)
    if transition is not None:
        transition.complete()


def resume_codex_transition(config, evidence, *, revert=None, train=None, review=None, github=None):
    """Resume only the exact accepted train whose verified stopped backup was saved."""
    with codex_transition.operation(config):
        pending = codex_transition.load_pending(config, durable=True)
        require(pending is not None and pending['evidence'] == str(evidence.resolve()),
                'give the evidence directory of the pending Codex transition')
        transition = codex_transition.recover(config, pending)
        sha = pending['target']
        head = live_head(config)
        require(head in (pending['base'], sha) and
                not run(['git', '-C', str(config.live), 'status', '--porcelain', '--untracked-files=no']).stdout,
                'the interrupted transition checkout changed')
        require(follows(config, pending['base'], sha), 'the interrupted transition is not a fast-forward')
        if revert is not None:
            return reverse_unverified_transition(config, evidence, pending, transition, head, revert, train, review, github)
        host_policy = pending['host_policy']
        source = host_policy['prepared_source']
        runner_runtime.verify(config.live, config.instance, source)
        require(source['revision'] == sha, 'the interrupted transition runner source changed')
        deployed_at = resume_verified_transition(config, pending, transition, source)
        if deployed_at is not None:
            require(head == sha, 'the verified transition checkout changed')
            return publish_deployment(config, sha, evidence, deployed_at=deployed_at, this=pending['this'],
                                      planned=pending['planned'], before=pending['before'], watcher=pending['watcher'],
                                      backup_dir=Path(pending['backup_dir']), train=pending['train'], transition=transition)
        resume_stopped_host(config, pending, transition, source)
        backup_dir = resume_transition_backup(config, pending, transition, evidence)
        record(evidence, '06-codex-transition-recovery', {'base': pending['base'], 'target': sha, 'observed': head})
        return finish_deploy(config, sha, evidence, host_policy=host_policy, live=pending['live'],
                             held_owner=None, stop=pending['stop'], server_stop=None, runner_stop=None,
                             planned=pending['planned'], before=pending['before'], this=pending['this'],
                             watcher=pending['watcher'], backup_dir=backup_dir,
                             train=pending['train'], transition=transition)


def reverse_unverified_transition(config, evidence, pending, transition, head, revert, train, review, github):
    require(head == pending['target'] and re.fullmatch('[0-9a-f]{40}', revert) and
            revert != head and follows(config, head, revert),
            'the reviewed reversal must be a fast-forward from the interrupted executable switch')
    runner_dir = run_dirs(config, 'runner')[-1]
    require(saved_transition_activation(transition, runner_dir) is None,
            'finish recording the admitted executable transition before deploying its reversal')
    reversal = evidence / 'reversal'
    reversal.mkdir(mode=0o700, exist_ok=True)
    trained = take_train(config, revert, reversal, train, None, github)
    require(trained['kind'] == 'judged-first' and trained['live'] == head,
            'the reversal requires a judged-first train of the interrupted checkout')
    admission = admit(config, revert, started_landing=True, trained=trained, github=github)
    require(admission.get('judged'), 'the executable reversal did not pass judged admission')
    measured = releases.train_measurements(trained)
    measured['train']['admission'] = admission
    record(reversal, '02-admission', admission)
    reverse = codex_transition.reversal(transition, head, revert, review)
    # Plan history from the verified predecessor. The failed candidate never
    # passed its hosted readiness gate or earned a separate release.
    verified_base = pending['verified_base']
    remaining, _ = shipped_between(config, verified_base, revert)
    require(not set(remaining).intersection(pending['planned']['items']),
            'the reversal still records an item from the unverified transition as shipped')
    planned, before, _, _ = release_plan(config, verified_base, revert, measured, pending['planned']['release'], True,
                                         evidence=reversal.resolve())
    host_policy = runner_policy(config, revert)
    require(host_policy['kind'] == 'restart' and host_policy['prepared_source'] is not None,
            'the reversal requires a prepared replacement runner')
    backup_dir = resume_transition_backup(config, pending, transition, evidence)
    forward_source = pending['host_policy']['prepared_source']
    original = {'runner': runner_argv(config, forward_source), 'supervisor': supervisor_argv(config, forward_source)}
    live, bare = live_processes(config, original['supervisor'], original['runner'])
    require(not bare and all(len(live[kind]) <= 1 for kind in live),
            'the reversal did not capture a unique server and supervisor')
    reverse.stage(reversal)
    reverse.recheck(binaries=True)
    resume_stopped_host(config, pending, transition, forward_source)
    # Re-read after stopping because backup recovery may have added its digest.
    pending = codex_transition.load_pending(config)
    stop = [pid for pid, _ in live['supervisor']]
    capture = live if live['server'] else dict(live, server=pending['live']['server'])
    this = 'release %d' % planned['release']
    reverse.journal(reversal, supersedes=pending, base=head, target=revert, verified_base=verified_base,
                    installed_source=head, host_policy=host_policy, live=capture, stop=stop,
                    backup_dir=str(backup_dir), backup_admission=pending['backup_admission'],
                    backup_digest=pending['backup_digest'], train=str(Path(train).resolve()),
                    planned=planned, before=before, this=this, watcher=None, original_argv=original)
    record(reversal, '06-codex-transition-reversal', {'failed': head, 'verified_base': verified_base, 'target': revert})
    return finish_deploy(config, revert, reversal, host_policy=host_policy, live=capture, held_owner=None,
                         stop=stop, server_stop=None, runner_stop=None, planned=planned, before=before, this=this,
                         watcher=None, backup_dir=backup_dir, train=train, transition=reverse)


def resume_verified_transition(config, pending, transition, source):
    from aim_next.codex_transition import write_receipt
    runner_dir = run_dirs(config, 'runner')[-1]
    launch_path = runner_dir / 'launch.json'
    launch = json.loads(launch_path.read_text()) if launch_path.exists() else {}
    if launch.get('codex_transition') != pending['request_sha256']:
        return None
    admitted = saved_transition_activation(transition, runner_dir)
    if admitted is None:
        return None
    require(admitted.get('revision') == pending['target'] and admitted.get('instance_id') == pending['instance_id'] and
            admitted.get('request_sha256') == pending['request_sha256'],
            'saved transition admission names another request')
    args = supervisor_argv(config, source)
    live, bare = live_processes(config, args, runner_argv(config, source))
    owner = current_transition_owner(transition)
    require(not bare and owner is not None and
            [pid for pid, _ in live['runner']] == [owner['pid']] and
            [pid for pid, _ in live['supervisor']] == [recorded(config, 'runner')],
            'the admitted transition runner is no longer current')
    pid, _ = recovery_io.read_record(runner_dir / 'pid.json')
    require(pid['birth'] == process_birth(live['supervisor'][0][0]), 'the admitted transition supervisor changed')
    if owner != admitted['owner']:
        latest = runner_dir / ('codex-transition-ready-%d.json' % owner['version'])
        require(os.path.lexists(latest), 'the replacement runner has not confirmed the saved transition')
        receipt, _ = recovery_io.read_record(latest)
        admitted = dict(admitted, owner=owner)
        require(receipt == admitted and current_transition_owner(transition) == owner,
                'the replacement runner proof does not match the saved transition request')
        write_receipt(runner_dir / 'codex-transition-admitted.json', admitted)
    confirm_transition_activation(transition, runner_dir, admitted)
    server_dir, deployed_at = resume_transition_server(config, pending, transition, live['server'])
    status = urllib.request.urlopen('http://127.0.0.1:%d/' % config.port, timeout=5).status
    cli = run([config.python, '-I', '-B', str(config.live / 'bin/aim-next'),
               '--profile', str(config.server_profile), 'binding'])
    server, _ = recovery_io.read_record(server_dir / 'pid.json')
    require(status == 200 and cli.returncode == 0 and current_transition_owner(transition) == owner and
            running_servers(config, processes()) == [server['pid']] and
            process_birth(server['pid']) == server['birth'],
            'the admitted transition did not pass verification again')
    deployed_at = deployed_at or now()
    verified = {'revision': pending['target'], 'request_sha256': pending['request_sha256']}
    write_receipt(server_dir / 'codex-transition-verified.json', dict(verified, deployed_at=deployed_at))
    return deployed_at


def resume_transition_server(config, pending, transition, observed):
    directories = run_dirs(config, 'server')
    last = directories[-1]
    target, request = pending['target'], pending['request_sha256']
    captured = None
    for directory in reversed(directories):
        launch_path = directory / 'launch.json'
        pid_path = directory / 'pid.json'
        if not os.path.lexists(launch_path) and not os.path.lexists(pid_path):
            continue
        launch, _ = recovery_io.read_record(launch_path)
        require(launch.get('revision') == target and launch.get('codex_transition') == request,
                'the last recorded server belongs to another deploy')
        # The startup gate cannot exec without a PID receipt. An interrupted
        # launch before that receipt cannot replace the previous server.
        if os.path.lexists(pid_path):
            captured, _ = recovery_io.read_record(pid_path)
            captured_dir = directory
            break
    require(captured is not None, 'the admitted transition has no recorded server launch')
    deployed_at = None
    for directory in directories:
        path = directory / 'codex-transition-verified.json'
        if os.path.lexists(path):
            receipt, _ = recovery_io.read_record(path)
            if receipt.get('request_sha256') == request:
                require(receipt.get('revision') == target and isinstance(receipt.get('deployed_at'), str),
                        'the saved server verification differs from this transition')
                deployed_at = receipt['deployed_at']
                break
    if observed:
        require([pid for pid, _ in observed] == [captured['pid']] and
                captured['birth'] == process_birth(captured['pid']), 'the admitted transition server changed')
        return captured_dir, deployed_at
    number = int(last.name.rsplit('-', 1)[1]) + 1
    server_dir = config.instance / ('run-server-%02d' % number)
    server = start(config, target, server_argv(config), server_dir, captured, transition_server=transition)
    ready = wait_line(server_dir / 'stdout.log', server, timeout=45)
    status = json.loads(ready or '{}')
    require(status.get('status') == 'ready' and status.get('instance_id') == pending['instance_id'] and
            server.poll() is None, 'the recovered server did not report ready')
    record(Path(pending['evidence']), '07-server-recovery', {'pid': server.pid, 'run': str(server_dir), 'ready': status})
    return server_dir, deployed_at


def resume_transition_backup(config, pending, transition, evidence):
    directory = Path(pending['backup_dir'])
    checksum = pending['backup_digest']
    if checksum is not None:
        manifest = backup.inspect(str(directory), expected_digest=checksum)
    else:
        root = recheck_backup_volume(config, pending['backup_admission'])
        require(root == directory.parent, 'the interrupted transition backup has moved')
        if os.path.lexists(directory / 'manifest.json'):
            manifest = backup.inspect(str(directory))
        else:
            if os.path.lexists(directory):
                original = directory.name.split('-transition-retry-', 1)[0]
                directory = directory.with_name(original + '-transition-retry-' + uuid.uuid4().hex)
                transition.save_backup(directory, None)
            if not os.path.lexists(directory):
                probe = take_backup(config, directory, True, database=backup_database(config))
                record(evidence, '04-backup-recovery', backup_evidence(directory, probe, 'stopped', None))
                require(probe.returncode == 0, 'the resumed stopped backup failed')
            manifest = backup.inspect(str(directory))
        checksum = recovery_io.digest_record(manifest)
    require(manifest['metadata']['instance_id'] == transition.store.instance_id and
            all(manifest['metadata'].get(key) == value for key, value in transition.store.binding.items()),
            'the interrupted transition backup binds another instance')
    if pending['backup_digest'] is None:
        transition.save_backup(directory, checksum)
    return directory


def resume_stopped_host(config, pending, transition, source):
    runner_dir = run_dirs(config, 'runner')[-1]
    launch_path = runner_dir / 'launch.json'
    launch = json.loads(launch_path.read_text()) if launch_path.exists() else {}
    new_runner = launch.get('codex_transition') == pending['request_sha256']
    argv = (supervisor_argv(config, source) if new_runner else pending['original_argv']['supervisor'])
    runner_args = runner_argv(config, source) if new_runner else pending['original_argv']['runner']
    live, bare = live_processes(config, argv, runner_args)
    require(all(len(live[kind]) <= 1 for kind in live) and not (bare and live['supervisor']) and
            (not bare or (not new_runner and bare == pending['stop'])),
            'recovery found a process outside the interrupted transition')
    captured = {}
    # Check every identity before stopping any of them.
    runner_kind = 'runner' if bare else 'supervisor'
    for kind, key in (('runner', runner_kind), ('server', 'server')):
        if not live[key]:
            continue
        pid, process_identity = live[key][0]
        if [pid, process_identity] in pending['live'][key]:
            require(pid == recorded(config, kind) and process_identity,
                    'the original stopped-transition process is no longer recorded')
            captured[kind] = (pid, process_identity)
            continue
        directory = run_dirs(config, kind)[-1]
        launch = json.loads((directory / 'launch.json').read_text())
        previous = json.loads((directory / 'pid.json').read_text())
        require(launch.get('revision') == pending['target'] and
                launch.get('codex_transition') == pending['request_sha256'] and
                pid == previous['pid'] and process_identity and process_birth(pid) == previous['birth'],
                'recovery cannot stop a process it did not start')
        require(saved_transition_activation(transition, directory) is None and
                not os.path.lexists(directory / 'codex-transition-verified.json'),
                'the pending transition already admitted a runner; confirm the saved readiness and release before restarting')
        captured[kind] = (pid, process_identity)
    for pid, process_identity in captured.values():
        require(identity(pid) == process_identity, 'the interrupted transition process changed before stop')
        os.kill(pid, 15)
        wait_exit(pid)
    if new_runner:
        require(saved_transition_activation(transition, runner_dir) is None,
                'the pending transition confirmed activation while stopping')
    require(transition.store.runner_status()['state'] == 'stopped',
            'the interrupted transition runner did not stop cleanly')


def recheck_backup_volume(config, reading):
    try:
        folder = landing_config.backup_directory(config.instance, config.backup_root)
        require(folder == Path(reading['backup_directory']) and folder.stat().st_dev == reading['backup_device'],
                'the backup volume changed after admission')
    except (OSError, ValueError) as error:
        raise Refused(str(error)) from error
    return folder


def keep_deploy_backups(config, fresh, train, evidence):
    work = None
    if train is not None:
        landing = Path(train).resolve().parent
        if backup_retention.LANDING_NAME.fullmatch(landing.name) and (landing / 'SPEC.json').is_file():
            record(evidence, '13-backup-retention', {'deferred': 'verified landing publication', 'removed': []})
            return
    if config.backup_root is not None:
        # Only the publication records can establish replacement order and
        # prove that replacement bundles still match their saved digests.
        record(evidence, '13-backup-retention', {
            'deferred': 'verified publication receipts are required for SSD backup retirement', 'removed': [],
        })
        return
    try:
        settings = os.environ.get('THESEUS_LANDING_CONFIG')
        if work is None and settings:
            landing = json.loads(Path(settings).read_text())
            if Path(landing['instance']).resolve() == config.instance.resolve():
                work = Path(landing['work']).resolve()
        result = backup_retention.prune(fresh.parent, fresh, work)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        result = {'removed': [], 'reason': str(error)}
    record(evidence, '13-backup-retention', result)


def publish_release_branch(config, sha, evidence):
    """12-release-branch (667): fast-forward origin's configured branch, then attest its remote head.

    The release is already live and recorded. Any refusal leaves that record alone. Fetching the exact branch
    reads its old head and brings its history here for the ancestry check; no cached remote-tracking ref is trusted.
    The ancestry check permits only a fast-forward, and an explicit lease makes the remote compare the fetched
    head atomically. A normal push alone could recreate a branch deleted since fetch, or overwrite a rewind.
    """
    result = {"branch": config.release_branch, "remote": "origin", "old_head": None, "new_head": sha,
              "read_back": None, "moved": False, "success": False}
    if not config.release_branch:
        result["why"] = "no release_branch configured; the branch was not moved"
        record(evidence, "12-release-branch", result)
        return
    ref = "refs/heads/" + config.release_branch

    def git(step, *args):
        answer = run(["git", "-C", str(config.live)] + list(args))
        result[step] = {"exit": answer.returncode, "stdout": answer.stdout, "stderr": answer.stderr}
        require(answer.returncode == 0, "release branch %s %s failed (exit %s): %s" % (
            config.release_branch, step, answer.returncode, (answer.stderr or answer.stdout).strip()[:300]))
        return answer.stdout.strip()

    try:
        git("fetch", "fetch", "--no-tags", "origin", ref)
        old = git("fetched_head", "rev-parse", "--verify", "FETCH_HEAD")
        result["old_head"] = old
        require(re.fullmatch(r"[0-9a-f]{40}", old), "the fetched release branch names no full commit")
        require(follows(config, old, sha), "release branch %s at %s is not an ancestor of shipped head %s; "
                "the branch was not moved (never forced)" % (config.release_branch, old, sha))
        if old != sha:
            git("push", "push", "--porcelain", "--force-with-lease=" + ref + ":" + old, "origin", sha + ":" + ref)
            result["moved"] = True
        read = git("read-back", "ls-remote", "--exit-code", "--refs", "origin", ref)
        rows = [line.split() for line in read.splitlines()]
        require(len(rows) == 1 and len(rows[0]) == 2 and rows[0][1] == ref,
                "release branch %s read-back did not name the exact remote branch" % config.release_branch)
        result["read_back"] = rows[0][0]
        require(result["read_back"] == sha, "release branch %s read-back is %s, not shipped head %s" % (
            config.release_branch, result["read_back"], sha))
        result["success"] = True
    except (Refused, OSError) as error:
        result["refused"] = str(error)
        raise Refused("%s; %s is live and its release record is kept" % (error, sha[:12]))
    finally:
        record(evidence, "12-release-branch", result)


def main(argv=None):
    import argparse
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] == 'resume-codex-transition':
        parser = argparse.ArgumentParser(description='Resume the accepted Codex transition or deploy its reviewed reversal.')
        parser.add_argument('--config', required=True)
        parser.add_argument('evidence', type=Path)
        parser.add_argument('--revert', help='exact merged fast-forward reversal of the unverified checkout')
        parser.add_argument('--train', type=Path, help='judged-first train of the reversal')
        parser.add_argument('--codex-transition', type=Path, help='reviewed reversal executable selections')
        parser.add_argument('--codex-transition-sha256', help='reviewed SHA-256 of the reversal selections')
        args = parser.parse_args(argv[1:])
        try:
            reversing = (args.revert, args.train, args.codex_transition, args.codex_transition_sha256)
            require(all(reversing) or not any(reversing),
                    'reversal requires its commit, judged train, reviewed executable file and digest')
            review = {'path': str(args.codex_transition), 'sha256': args.codex_transition_sha256} if args.revert else None
            resume_codex_transition(load_config(args.config), args.evidence.resolve(), revert=args.revert,
                                    train=args.train, review=review, github=train_check.GhCli() if args.revert else None)
        except (Refused, codex_transition.Refused, runner_runtime.Refused, recovery_io.RecoveryError,
                ProfileError, Refusal, OSError, ValueError, KeyError, TypeError) as refusal:
            print('refused: %s' % refusal, file=sys.stderr)
            return 1
        return 0
    if argv and argv[0] == "admit":
        parser = argparse.ArgumentParser(description="Read judged admission before a hosted run or landing; no effects.")
        parser.add_argument("candidate")
        parser.add_argument("--config", required=True)
        parser.add_argument("--producer-run", type=int)
        parser.add_argument("--verdict-check", type=int)
        parser.add_argument("--pr", type=int)
        parser.add_argument("--lookahead-artifact", type=Path, help="a protected Verdict archive reference for Dev")
        options = parser.parse_args(argv[1:])
        try:
            selectors = {'run': options.producer_run, 'check': options.verdict_check, 'pr': options.pr}
            if options.lookahead_artifact is not None:
                selectors['lookahead'] = json.loads(options.lookahead_artifact.read_text())
            answer = admit(load_config(options.config), options.candidate,
                           producer=selectors if any(v is not None for v in selectors.values()) else None)
        except (Refused, OSError, ValueError) as error:
            print("refused: %s" % error, file=sys.stderr)
            return 1
        print(json.dumps(answer, sort_keys=True))
        return 0
    parser = argparse.ArgumentParser(description="Deploy a reviewed Theseus commit to a live instance.")
    parser.add_argument("--config", required=True)
    checked = parser.add_mutually_exclusive_group(required=True)
    checked.add_argument("--release-check", type=Path, help="the release check's summary.json")
    checked.add_argument("--train", type=Path, help="an absolute JSON file: the train merged into the config's release "
                         "branch, whose merge commit is SHA (docs/tools.md, A merged train)")
    parser.add_argument("sha")
    parser.add_argument("evidence", type=Path)
    parser.add_argument("--release", type=int, help="this release's number; needed only when neither the instance nor "
                        "the repository records a release the live commit follows")
    parser.add_argument("--live-since", help="when the unrecorded live commit went live (ISO 8601 with its offset); "
                        "needed only when its server's run record does not say")
    parser.add_argument("--no-items", action="store_true", help="the release ships no pipeline item, and says so")
    parser.add_argument("--known-reds", type=Path, help="an absolute JSON file of the browser cases this release fails "
                        "that the live commit's release check failed too (docs/tools.md, Known reds)")
    parser.add_argument("--revert", type=int, action="append", default=[], metavar="N",
                        help="an item a commit in the range reverts without a 'Train-Item: Revert N' trailer (one made "
                        "before the trailer rule); the release does not ship it, and its record says by flag")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument('--codex-transition', type=Path, help='absolute reviewed executable transition JSON')
    parser.add_argument('--codex-transition-sha256', help='reviewed SHA-256 of the executable transition JSON')
    args = parser.parse_args(argv)
    try:
        require(bool(args.codex_transition) == bool(args.codex_transition_sha256),
                'the reviewed transition file and SHA-256 must be supplied together')
        deploy(load_config(args.config), args.sha, args.evidence, args.release_check, args.dry_run, args.release,
               args.no_items, args.live_since, args.known_reds, revert=args.revert, train=args.train,
               github=train_check.GhCli() if args.train else None, executable_review={
                   'path': str(args.codex_transition), 'sha256': args.codex_transition_sha256
               } if args.codex_transition else None)
    except (Refused, codex_transition.Refused, recovery_io.RecoveryError) as refusal:
        print("refused: %s" % refusal, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
