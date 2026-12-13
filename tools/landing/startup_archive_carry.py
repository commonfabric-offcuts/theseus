from __future__ import annotations

"""Build and verify a carry whose only conflict is the generated startup archive."""

from contextlib import contextmanager
import gzip
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory

ARCHIVE = "web/startup-modules.json.gz"
BUNDLER = "tools/web-bundle"
SHA = re.compile(r"[0-9a-f]{40}")


class Refused(ValueError):
    pass


def require(condition, reason):
    if not condition:
        raise Refused(reason)


def run(argv, *, env=None, cwd=None, input=None, exits=(0,)):
    result = subprocess.run(argv, cwd=cwd, env=env, input=input, capture_output=True, timeout=120)
    if result.returncode not in exits:
        message = (result.stderr or result.stdout).decode("utf-8", errors="replace").strip()
        raise Refused(f"{argv[0]} exited {result.returncode}: {message[-1200:]}")
    return result


def git(repo, *args, **options):
    return run(["git", "-C", str(repo), *args], **options).stdout


@contextmanager
def merge_tree(repo, parents):
    """Read Git's merge in an isolated object directory."""
    require(all(isinstance(value, str) and SHA.fullmatch(value) for value in parents),
            "An archive carry needs two exact parent commits")
    objects = git(repo, "rev-parse", "--path-format=absolute", "--git-path", "objects").decode().strip()
    with TemporaryDirectory(prefix="archive-carry-objects-") as scratch:
        env = dict(os.environ, GIT_OBJECT_DIRECTORY=scratch, GIT_ALTERNATE_OBJECT_DIRECTORIES=objects)
        result = run(["git", "-C", str(repo), "merge-tree", "--write-tree", "--name-only", "--no-messages", "-z",
                      *parents], env=env, exits=(0, 1))
        tree, *paths = result.stdout.split(b"\0")
        require(paths and paths[-1] == b"" and bool(paths[:-1]) == (result.returncode == 1)
                and SHA.fullmatch(tree.decode("ascii")), "Git did not report an exact merge tree and conflict list")
        yield tree.decode("ascii"), paths[:-1], env


def archive_conflict(repo, parents, paths, env):
    require(paths == [os.fsencode(ARCHIVE)], "The startup archive is not the sole conflict in the approved merge")
    for parent in parents:
        item = git(repo, "ls-tree", parent, "--", ARCHIVE, env=env)
        require(item.startswith(b"100644 blob "), "Both parents need a regular startup archive")


@contextmanager
def expected_tree(repo, parents):
    with merge_tree(repo, parents) as (tree, paths, env):
        archive_conflict(repo, parents, paths, env)
        yield tree, env


def same_sources(repo, expected, compared, env):
    # A tree comparison includes mode, renames, deletions and additions.
    found = git(repo, "diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--ignore-submodules=none",
                *compared, expected,
                "--", ".", ":(exclude,literal)" + ARCHIVE, env=env)
    require(not found, "The carry changes source outside the generated startup archive")


def materialize(repo, commit, destination, env):
    """Copy exact blob bytes. Worktree files, filters and symlinks are outside this build."""
    entries = []
    for row in git(repo, "ls-tree", "-r", "-z", commit, "--", "web", BUNDLER, env=env).split(b"\0"):
        if not row:
            continue
        entry, path = row.split(b"\t", 1)
        mode, kind, oid = entry.split()
        require(mode in (b"100644", b"100755") and kind == b"blob", "The bundle inputs need regular files")
        entries.append((os.fsdecode(path), oid))
    data = BytesIO(git(repo, "cat-file", "--batch", env=env,
                       input=b"".join(oid + b"\n" for _, oid in entries)))
    for name, oid in entries:
        found, kind, size = data.readline().split()
        require(found == oid and kind == b"blob", "Git returned different bundle inputs")
        raw = data.read(int(size))
        require(data.read(1) == b"\n", "An input blob was incomplete")
        target = destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(raw)


def bundle(repo, tree, base, env, *, build):
    pin = git(repo, "rev-parse", base + ":" + BUNDLER, env=env).decode().strip()
    require(git(repo, "rev-parse", tree + ":" + BUNDLER, env=env).decode().strip() == pin,
            "The carry changes the bundler pinned by the live base")
    with TemporaryDirectory(prefix="startup-archive-carry-") as scratch:
        folder = Path(scratch)
        materialize(repo, tree, folder, env)
        tools = folder / BUNDLER
        run(["npm", "ci", "--ignore-scripts", "--include=dev", "--no-audit", "--no-fund", "--prefer-offline"], cwd=tools)
        if build:
            run(["node", "bundle.mjs"], cwd=tools)
        run(["node", "bundle.mjs", "--check"], cwd=tools)
        data = (folder / ARCHIVE).read_bytes()
    return data, archive_identity(data, pin)


def write_tree_with_archive(repo, tree, data, env):
    """Return a new tree OID identical to `tree` except `ARCHIVE` holds `data` (no worktree writes)."""
    require(isinstance(tree, str) and SHA.fullmatch(tree) is not None,
            "Writing a startup archive needs a full 40-character tree hash")
    blob = git(repo, "hash-object", "-w", "--stdin", env=env, input=data).decode().strip()
    require(SHA.fullmatch(blob) is not None, "Git did not return a blob id for the startup archive")
    with TemporaryDirectory(prefix="archive-tree-index-") as scratch:
        idx_env = dict(env, GIT_INDEX_FILE=str(Path(scratch) / "index"))
        git(repo, "read-tree", tree, env=idx_env)
        git(repo, "update-index", "--cacheinfo", f"100644,{blob},{ARCHIVE}", env=idx_env)
        new_tree = git(repo, "write-tree", env=idx_env).decode().strip()
    require(SHA.fullmatch(new_tree) is not None, "Git did not write a tree for the startup archive")
    return new_tree


def archive_identity(data, pin):
    modules = json.loads(gzip.decompress(data))["source"]
    require(isinstance(modules, str) and re.fullmatch(r"[0-9a-f]{64}", modules), "The archive has no module digest")
    return {"archive_sha256": sha256(data).hexdigest(), "modules_sha256": modules, "bundler_tree": pin}


def prepare_merge(repo, parents, base):
    require(isinstance(base, str) and SHA.fullmatch(base), "The bundler needs the exact live base")
    require(git(repo, "rev-parse", "HEAD", "MERGE_HEAD").decode().splitlines() == list(parents)
            and git(repo, "diff", "--name-only", "--diff-filter=U", "-z") == os.fsencode(ARCHIVE) + b"\0",
            "The worktree must have exactly this approved archive conflict")
    with expected_tree(repo, parents) as (expected, env):
        same_sources(repo, expected, ("--cached",), env)
        data, proof = bundle(repo, expected, base, env, build=True)
    archive = repo / ARCHIVE
    require(archive.is_file() and not archive.is_symlink() and not archive.parent.is_symlink(),
            "The worktree needs a regular startup archive")
    with NamedTemporaryFile(dir=archive.parent, prefix="startup-carry-", delete=False) as output:
        draft = Path(output.name)
        try:
            output.write(data)
            output.flush()
            draft.chmod(0o644)
            draft.replace(archive)
        finally:
            draft.unlink(missing_ok=True)
    git(repo, "add", "--", ARCHIVE)
    return proof


def prepare(repo, approved, base):
    return dict(prepare_merge(repo, (approved, base), base), approved_head=approved, base=base)


def require_archive_blob(repo, carry, env):
    item = git(repo, "ls-tree", carry, "--", ARCHIVE, env=env)
    require(item.startswith(b"100644 blob "), "The carry needs a regular startup archive")


def inspect(repo, approved, base, carry, *, check_bundle):
    require(isinstance(carry, str) and SHA.fullmatch(carry)
            and git(repo, "rev-parse", carry + "^@").decode().splitlines() == [approved, base],
            "The archive carry must have the approved head and live base as its parents")
    with expected_tree(repo, (approved, base)) as (expected, env):
        same_sources(repo, expected, (carry,), env)
        require_archive_blob(repo, carry, env)
        if check_bundle:
            _, identity = bundle(repo, carry, base, env, build=False)
        else:
            archive = git(repo, "cat-file", "blob", carry + ":" + ARCHIVE, env=env)
            pin = git(repo, "rev-parse", base + ":" + BUNDLER, env=env).decode().strip()
            identity = archive_identity(archive, pin)
    return dict(identity, approved_head=approved, base=base, carry=carry)


def verify(repo, approved, base, carry, receipt):
    checked = inspect(repo, approved, base, carry, check_bundle=True)
    require(checked == receipt, "The checked startup archive differs from the carry receipt")
    return checked


def keep_pending(path, branch, receipt):
    with NamedTemporaryFile(mode="w", dir=path.parent, prefix="archive-proof-", delete=False) as stream:
        draft = Path(stream.name)
        try:
            json.dump({"branch": branch, "receipt": receipt}, stream, sort_keys=True)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
            draft.replace(path)
        finally:
            draft.unlink(missing_ok=True)


def pending(repo, approved, base, path, branch):
    try:
        saved = json.loads(path.read_text())
    except FileNotFoundError:
        return None
    receipt = saved["receipt"]
    if (saved["branch"], receipt["approved_head"], receipt["base"]) != (branch, approved, base):
        return None
    checked = inspect(repo, approved, base, receipt["carry"], check_bundle=False)
    require(checked == receipt, "The staged archive carry differs from its saved receipt")
    return receipt


def main(argv):
    try:
        mode, approved, base, *rest = argv
        repo = Path.cwd()
        if mode == "prepare" and not rest:
            receipt = prepare(repo, approved, base)
        elif mode == "prepare-group" and len(rest) == 1:
            parents, live = (approved, base), rest[0]
            require(all(SHA.fullmatch(commit) for commit in (*parents, live)) and parents[0] != parents[1],
                    "The group needs distinct exact carries and an exact live base")
            for carry in parents:
                git(repo, "merge-base", "--is-ancestor", live, carry)
            receipt = dict(prepare_merge(repo, parents, live), carries=list(parents), base=live)
        elif mode == "seal" and len(rest) == 4:
            carry, prepared, path, branch = rest
            receipt = inspect(repo, approved, base, carry, check_bundle=False)
            require(receipt == dict(json.loads(prepared), carry=carry),
                    "The committed archive differs from the checked regeneration")
            keep_pending(Path(path), branch, receipt)
        elif mode == "resume" and len(rest) == 2:
            path, branch = rest
            receipt = pending(repo, approved, base, Path(path), branch)
        else:
            raise Refused("Expected prepare, prepare-group, seal or resume for an archive carry")
        if receipt is not None:
            print(json.dumps(receipt, sort_keys=True))
        return 0
    except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print("Startup archive carry needs review: %s" % error, file=sys.stderr)
        return 3


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
