"""Build-side interface for one release Node comparison side.

The guarded kit has no activated worker. A caller, checkout, SPEC or environment
variable cannot choose an endpoint or enable it. Keep diagnostics local.
"""
from __future__ import annotations

from contextlib import contextmanager
from hashlib import sha256
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import time

if not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.landing import node_worker_receipts as evidence

# A future judged change must pin an isolated host and its approved execution
# policy after operator trials and independent comparison of multiple releases.
APPROVED_WORKER = None
# Bump for any incompatible change to the request or reply format. The
# approved profile pins the independently installed receiver's version.
PROTOCOL = "node-worker-v1"
HISTORICAL = "c1ac9d303d07e305ce421a503681127a9382a9e3"
HISTORICAL_TREE = "1066edcc588668cb49993be3310144000b3ae96a"
TIME_LIMIT = 120
MAX_PACK = 256 * 1024 * 1024
FLAGS = evidence.FLAGS
RELEASE_ARGS = evidence.RELEASE_ARGS
BASIC = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "en_US.UTF-8", "GIT_CONFIG_NOSYSTEM": "1",
         "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_NO_REPLACE_OBJECTS": "1", "GIT_NO_LAZY_FETCH": "1"}


def remaining(deadline):
    left = deadline - time.monotonic()
    if left <= 0:
        raise evidence.Unavailable("deadline")
    return left


@contextmanager
def preflight():
    """Only operational failures during preparation permit a local run.

    Source, protocol and integrity errors remain hard failures. Never wrap
    test execution, transport or verification of returned evidence here.
    """
    try:
        yield
    except subprocess.TimeoutExpired as exc:
        raise evidence.Unavailable("deadline") from exc
    except (OSError, subprocess.CalledProcessError) as exc:
        raise evidence.Unavailable("preflight") from exc


def digest(path):
    result = sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def git(root, deadline, *args, **kwargs):
    return subprocess.check_output(["/usr/bin/git", *args], cwd=root, env=BASIC,
                                   timeout=remaining(deadline), **kwargs)


def check_source(root, deadline, head, tree):
    evidence.require(all(re.fullmatch("[0-9a-f]{40}", value) for value in (head, tree)), "invalid source identity")
    ids = git(root, deadline, "rev-parse", "HEAD", "HEAD^{tree}").decode().splitlines()
    evidence.require(ids == [head, tree], "Node source changed")
    evidence.require(not git(root, deadline, "--no-optional-locks", "status", "--porcelain",
                             "--untracked-files=all"), "dirty Node source")


def pack_source(root, deadline, head, tree, out):
    # Explicit object IDs only. No reachability walk, index, config, remotes,
    # ignored files, notes, refs or other history go into this pack.
    check_source(root, deadline, head, tree)
    ids = set()
    for commit, tree_id in ((head, tree), (HISTORICAL, HISTORICAL_TREE)):
        evidence.require(git(root, deadline, "rev-parse", commit + "^{tree}").decode().strip() == tree_id,
                         "wrong Node source tree")
        ids.update((commit, tree_id))
        for row in git(root, deadline, "ls-tree", "-r", "-t", "-z", commit).split(b"\0"):
            if not row:
                continue
            mode, kind, oid = row.split(b"\t", 1)[0].split()
            if mode == b"120000" and kind == b"blob":
                raise evidence.Unavailable("symlink")
            evidence.require(kind in (b"tree", b"blob") and mode in (b"040000", b"100644", b"100755"),
                             "unsupported entry in Node source")
            ids.add(oid.decode())
    # Check the size before loading the result into memory.
    with tempfile.TemporaryFile(dir=out) as pack:
        subprocess.run(["/usr/bin/git", "pack-objects", "--stdout", "--no-reuse-delta", "--threads=1"],
                       input=("\n".join(sorted(ids)) + "\n").encode(), stdout=pack, check=True,
                       cwd=root, env=BASIC, timeout=remaining(deadline))
        evidence.require(pack.tell() > 0, "empty Node pack")
        if pack.tell() > MAX_PACK:
            raise evidence.Unavailable("size")
        pack.seek(0)
        return pack.read()


def exchange(profile, request, output, deadline):
    # No remote arguments. The key is restricted to the one installed command.
    argv = ["/usr/bin/ssh", "-F", "/dev/null", "-T", "-a", "-x", "-oBatchMode=yes", "-oConnectTimeout=5",
            "-oServerAliveInterval=5", "-oServerAliveCountMax=3",
            "-oIdentitiesOnly=yes", "-oIdentityAgent=none", "-oClearAllForwardings=yes", "-oStrictHostKeyChecking=yes",
            "-oGlobalKnownHostsFile=/dev/null", "-oUserKnownHostsFile=" + str(profile.known_hosts),
            "-i", str(profile.key), "commonfabric@" + profile.host]
    with output.open("xb", buffering=0) as target:
        try:
            result = subprocess.run(argv, input=request, env=BASIC, timeout=remaining(deadline),
                                    stdout=target, stderr=subprocess.DEVNULL)
        except (OSError, subprocess.TimeoutExpired) as exc:
            if output.stat().st_size:
                raise ValueError("interrupted worker evidence") from exc
            raise evidence.Unavailable("transport") from exc
    if result.returncode == 255 and not output.stat().st_size:
        raise evidence.Unavailable("unreachable")
    evidence.require(result.returncode == 0, "worker rejected the job or returned partial evidence")


def test_paths(root):
    return sorted(str(p.relative_to(root)) for p in (root / "tests").glob("*.test.mjs") if not p.name.startswith("."))


def compare_side(root, out, tag, head, tree, node, version, command, profile):
    evidence.require(tag in ("carry", "live"), "invalid comparison side")
    if profile is None:
        raise evidence.Unavailable("disabled")
    with preflight():
        if (getattr(profile, "protocol", None) != PROTOCOL or command != RELEASE_ARGS
                or version != profile.version or digest(node) != profile.node_sha256):
            raise evidence.Unavailable("tools")
        deadline = time.monotonic() + TIME_LIMIT
        pack = pack_source(root, deadline, head, tree, out)
        paths = test_paths(root)
        evidence.require(paths, "empty Node suite")
        binding = dict(job=secrets.token_hex(16), protocol=PROTOCOL, host="worker", head=head, tree=tree,
                       suite=command, side=tag, node_sha256=profile.node_sha256, node_version=version,
                       policy=profile.policy_sha256, paths=paths, pack_sha256=sha256(pack).hexdigest(),
                       pack_size=len(pack))
        header = evidence.canonical(binding) + b"\n"
        if len(header) > evidence.MAX_HEADER - 4096:  # Keep space for the receipt around the binding.
            raise evidence.Unavailable("size")
        work = Path(tempfile.mkdtemp(dir=out, prefix=tag + "-worker-"))
        (work / "request.json").write_bytes(header)
        response = work / "reply"
    exchange(profile, header + pack, response, deadline)
    with response.open("rb") as stream:
        receipt = evidence.receive(stream, work, binding)
    # Once a receipt arrives, failure to confirm the source must stop the
    # comparison, even if the original deadline expired during verification.
    try:
        check_source(root, deadline, head, tree)
    except evidence.Unavailable as exc:
        raise ValueError("cannot confirm Node source after execution") from exc
    for name in evidence.FILES:
        os.replace(work / name, out / (tag + "." + name))
    (out / (tag + ".worker.json")).write_bytes(evidence.canonical(receipt) + b"\n")
    response.unlink()


def main(args):
    root, out, tag, head, tree, node, version, *command = args
    try:
        compare_side(Path(root), Path(out), tag, head, tree, Path(node), version, command, APPROVED_WORKER)
    except evidence.Unavailable as exc:
        print(exc)
        return 75
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as exc:
        print("Rejected Node worker comparison:", str(exc)[:300], file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
