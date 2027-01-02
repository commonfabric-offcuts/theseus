"""Fixed-command receiver for an isolated Node job. There is no installed host profile.

Only an independently approved host supervisor may launch the sandboxed suite.
This process owns the job slot, source verification and final capture. Neither the
SSH client nor the source tree supplies a command, environment, path or policy.
"""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
import fcntl
from hashlib import sha256
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

if not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.landing import backup_space, node_worker as client, node_worker_receipts as evidence

APPROVED_HOST = None
RESERVATION = 2_000_000_000
FIELDS = {"protocol", "job", "side", "head", "tree", "host", "suite", "paths", "node_sha256", "node_version",
          "policy", "pack_size", "pack_sha256"}
# The configured supervisor must check these boundaries for this job before
# allowing its first test and maintain them through descendant teardown.
LIMITS = ("sandbox", "private_loopback", "no_other_services", "home_denied", "private_scratch",
          "protected_captures", "pinned_tools", "disk_quota", "descendant_cleanup")


def request(stream):
    line = stream.readline(evidence.MAX_HEADER + 1)
    evidence.require(len(line) <= evidence.MAX_HEADER and line.endswith(b"\n"), "invalid Node request")
    job = evidence.parse(line)
    evidence.require(isinstance(job, dict) and FIELDS.issubset(job) and job["host"] == "worker"
                     and job["side"] in ("carry", "live") and isinstance(job["suite"], list)
                     and all(isinstance(arg, str) for arg in job["suite"]), "unknown Node job")
    for length, keys in ((32, ("job",)), (40, ("tree", "head")), (64, ("policy", "node_sha256", "pack_sha256"))):
        for key in keys:
            value = job[key]
            evidence.require(isinstance(value, str) and len(value) == length and re.fullmatch("[0-9a-f]+", value),
                             "invalid " + key)
    size = job["pack_size"]
    evidence.require(type(size) is int and 0 < size <= client.MAX_PACK, "invalid pack size")
    data = stream.read(size)
    evidence.require(len(data) == size and not stream.read(1) and sha256(data).hexdigest() == job["pack_sha256"],
                     "wrong or incomplete source pack")
    return job, data


def guard(root, deadline):
    client.remaining(deadline)
    if os.path.lexists(root / "HOLD"):
        raise evidence.Unavailable("held")
    if shutil.disk_usage(root).free < max(15_000_000_000, backup_space.MINIMUM) + RESERVATION:
        raise evidence.Unavailable("disk")
    try:
        data = subprocess.check_output(["/usr/sbin/ioreg", "-r", "-c", "IOHIDSystem", "-d", "1"],
                                       timeout=3, env=client.BASIC)
        values = re.findall(rb'"HIDIdleTime"\s*=\s*([0-9]+)', data)
        if len(values) != 1:
            raise evidence.Unavailable("idle-unknown")
        if int(values[0]) < 600 * 10**9:
            raise evidence.Unavailable("active")
    except (OSError, subprocess.SubprocessError) as exc:
        raise evidence.Unavailable("idle-unknown") from exc


@contextmanager
def reserve(profile, deadline):
    # Provision an existing regular lock shared with the preview runner.
    with profile.slot.open("r+b") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise evidence.Unavailable("busy") from exc
        guard(profile.root, deadline)
        with tempfile.TemporaryDirectory(prefix="node-", dir=profile.root) as job:
            yield Path(job)


def prepare(root, job, data, deadline):
    def git(*args, **options):
        return client.git(root, deadline, *args, **options)

    git("init", "-q", "--template=")
    git("index-pack", "--stdin", input=data)
    (root / ".git" / "shallow").write_text(job["head"] + "\n" + client.HISTORICAL + "\n")
    evidence.require(git("rev-parse", client.HISTORICAL + "^{tree}").decode().strip() == client.HISTORICAL_TREE,
                     "wrong historical fixture")
    for commit in (job["head"], client.HISTORICAL):
        entries = git("ls-tree", "-r", "-z", commit).split(b"\0")
        evidence.require(all(entry.startswith((b"100644 blob ", b"100755 blob ")) for entry in entries if entry),
                         "nonregular file in source")
    git("checkout", "-q", "--detach", job["head"])
    git("read-tree", "--empty")
    git("add", "-f", "-A")
    evidence.require(git("write-tree").decode().strip() == job["tree"], "rebuilt Node tree mismatch")
    client.check_source(root, deadline, job["head"], job["tree"])
    paths = client.test_paths(root)
    evidence.require(paths and paths == job["paths"], "wrong test list")
    return paths


def run(profile, job, data, deadline):
    if profile is None or profile.policy_sha256 != job["policy"]:
        raise evidence.Unavailable("isolation")
    # Validate the envelope and complete pack before replying. Unknown
    # extensions must never authorize a launch or be echoed into a receipt.
    if (set(job) != FIELDS or job["protocol"] != client.PROTOCOL
            or getattr(profile, "protocol", None) != client.PROTOCOL or job["suite"] != client.RELEASE_ARGS):
        raise evidence.Unavailable("tools")
    with ExitStack() as resources, ExitStack() as execution:
        with client.preflight():
            directory = resources.enter_context(reserve(profile, deadline))
            source, protected, scratch = (directory / name for name in ("source", "protected", "scratch"))
            for path in (source, protected, scratch):
                path.mkdir(mode=0o700)
            if (profile.version != job["node_version"] or profile.node_sha256 != job["node_sha256"]
                    or client.digest(profile.node) != profile.node_sha256
                    or any(client.digest(path) != pin for path, pin in profile.tool_pins.items())):
                raise evidence.Unavailable("tools")
            paths = prepare(source, job, data, deadline)
            guard(profile.root, deadline)
            # Keep the supervisor alive through the entire run. Its exit must
            # destroy the isolated job on cancellation, disconnection or error.
            sandbox = execution.enter_context(profile.isolate(job["job"], source, scratch, protected, deadline))
            if sandbox.limits() != {key: True for key in LIMITS}:
                raise evidence.Unavailable("isolation")
            args = ["/usr/bin/nice", "-n", "15", str(profile.node), *client.FLAGS[:-1],
                    "--test-reporter-destination=" + str(protected / "events.jsonl"), *paths]
            env = dict(client.BASIC, HOME=str(scratch), TMPDIR=str(scratch) + "/",
                       PATH=str(profile.node.parent) + ":" + client.BASIC["PATH"])
            guard(profile.root, deadline)
            tap = execution.enter_context((protected / "tap").open("xb"))
        process = sandbox.start(args, cwd=source, env=env, stdin=subprocess.DEVNULL,
                                stdout=tap, stderr=subprocess.STDOUT)
        while process.poll() is None:
            guard(profile.root, deadline)
            time.sleep(0.5)
        guard(profile.root, deadline)
        evidence.require(sandbox.drained(), "test descendants remain")
        execution.close()
        client.check_source(source, deadline, job["head"], job["tree"])
        (protected / "exit").write_text(str(process.returncode) + "\n")
        return evidence.reply(protected, job)


def serve(stream, profile):
    deadline = time.monotonic() + client.TIME_LIMIT
    job, data = request(stream)
    try:
        return run(profile, job, data, deadline)
    except evidence.Unavailable as exc:
        return evidence.canonical(dict(unavailable=str(exc), job=job["job"])) + b"\n"


if __name__ == "__main__":
    evidence.require(len(sys.argv) == 1 and not os.environ.get("SSH_ORIGINAL_COMMAND"), "fixed Node command only")
    sys.stdout.buffer.write(serve(sys.stdin.buffer, APPROVED_HOST))
