#!/usr/bin/python3 -I
"""Install a reviewed checkout and its deploy settings for a bootstrapped instance."""
from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from aim_next.authority import Authority, AuthorityError
from aim_next.judgment import DEPLOY_TOOL, SHA
from aim_next.profile import ProfileError, read_binding
from tools import deploy, runner_runtime


ROOT = Path(__file__).resolve().parents[1]
SETTINGS = "deploy-trains.json"
GUARD_CHECKOUT = "guard-checkout"
LIVE_ENTRIES = ("bin/aim-next", "bin/aim-next-server", "bin/aim-next-runner")
# These runtime inputs accompany the guarded paths in the installed guard.
GUARD_INPUTS = (
    "aim_next/check_reading.py", "aim_next/outcome_rules.py", "aim_next/passkey_helper.py",
    "aim_next/profile.py", "aim_next/recovery_io.py", "aim_next/serve.py",
    "aim_next/server.py", "aim_next/tailnet_route.py", "bin/aim-next-server",
)
SITE_SETTINGS = {
    "python", "tailnet_origin", "people_port", "outcome", "reporter_profile",
    "pipeline_profile", "seat_template", "speed_seed_dir",
}
require = deploy.require


def _git(root, *args):
    environment = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    environment.update(GIT_NO_LAZY_FETCH="1", GIT_NO_REPLACE_OBJECTS="1", GIT_OPTIONAL_LOCKS="0")
    return ["git", "-C", str(root), *args], environment


def _git_bytes(root, *args):
    command, environment = _git(root, *args)
    result = subprocess.run(command, capture_output=True, env=environment)
    require(result.returncode == 0, "Git could not read " + " ".join(args))
    return result.stdout


def _source_tree(root, commit, paths=()):
    files = {}
    for row in _git_bytes(root, "ls-tree", "-rz", commit, "--", *paths).split(b"\0"):
        if not row:
            continue
        metadata, name = row.split(b"\t", 1)
        mode, kind, oid = metadata.decode("ascii").split()
        require(kind == "blob" and mode in ("100644", "100755") and SHA.fullmatch(oid),
                "The selected Git tree contains an unsupported file")
        files[name.decode("utf-8")] = (mode == "100755", oid)
    return files


def _protected(info, mode_test, label):
    require(mode_test(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o022,
            label + " must be owned by this user and protected from other writers")


def _directory(path, label):
    require(path.is_absolute() and path.resolve() == path, label + " must be a canonical absolute path")
    _protected(path.lstat(), stat.S_ISDIR, label)
    return path


def _read(path, label):
    fd = os.open(path, os.O_NOFOLLOW | os.O_NONBLOCK | os.O_RDONLY)
    with os.fdopen(fd, "rb") as stream:
        _protected(os.fstat(stream.fileno()), stat.S_ISREG, label)
        return stream.read()


def _object(path, label):
    def unique(pairs):
        value = dict(pairs)
        require(len(value) == len(pairs), label + " contains a duplicate field")
        return value

    value = json.loads(_read(path, label), object_pairs_hook=unique)
    require(isinstance(value, dict), label + " must be a JSON object")
    return value


def _profile(path, instance, instance_id):
    require(path.is_absolute() and path.resolve() == path and instance in path.parents,
            "A deploy profile must be a canonical path inside the selected instance")
    binding = read_binding(path)
    require(binding.instance_id == instance_id and binding.db_path == instance / "data.sqlite3"
            and binding.authority_path == instance / "authority.json",
            "A deploy profile does not name the selected bootstrap instance and authority")
    return binding


def _deploy_settings(args):
    instance = _directory(args.instance, "The instance")
    bootstrap = _object(instance / "bootstrap.json", "The bootstrap record")
    owner_path = instance / "owner.profile.json"
    routes_path = instance / "routes.json"
    require(bootstrap.get("owner_profile") == str(owner_path) and bootstrap.get("routes") == str(routes_path),
            "The bootstrap must name its own owner profile and routes")
    owner = _profile(owner_path, instance, bootstrap.get("instance_id"))
    routes = _object(routes_path, "The bootstrap routes")
    require(type(routes.get("v")) is int and routes["v"] == 1 and isinstance(routes.get("routes"), dict),
            "The bootstrap routes are invalid")

    for route in routes["routes"].values():
        require(isinstance(route, str), "A bootstrap route must name its configuration file")
        path = Path(route)
        require(path.is_absolute() and path.resolve() == path and instance in path.parents,
                "A bootstrap route must be a canonical path inside the selected instance")

    settings = dict(live=str(args.live), instance=str(instance), server_profile=owner_path.name,
                    runner_profile=owner_path.name, runner_id=bootstrap.get("runner_id"),
                    routes=routes_path.name, port=args.port, repository=args.repository,
                    release_branch=args.release_branch, pipeline_outcome=bootstrap.get("pipeline"),
                    pipeline_instance=owner.instance_id, pipeline_profile=str(owner_path))
    if args.settings:
        require(args.settings.is_absolute(), "The site settings path must be absolute")
        options = _object(args.settings, "The site settings")
        unknown = sorted(set(options) - SITE_SETTINGS)
        require(not unknown, "Unknown or bootstrap-owned site settings: " + ", ".join(unknown))
        settings.update(options)

    readers = [Path(settings["pipeline_profile"])] if isinstance(settings["pipeline_profile"], str) else []
    if "reporter_profile" in settings and isinstance(settings["reporter_profile"], str):
        relative = Path(settings["reporter_profile"])
        require(not relative.is_absolute(), "The reporter profile must be relative to the instance")
        readers.append(instance / relative)
    for path in readers:
        profile = _profile(path, instance, owner.instance_id)
        require(profile.binding == owner.binding, "A deploy reader binds a different authority")
    return settings, Authority(owner.db_path, owner.instance_id, owner.binding)


def _export(commit, destination):
    command, environment = _git(ROOT, "archive", "--format=tar", commit)
    destination.mkdir(mode=0o700)
    with subprocess.Popen(command, stdout=subprocess.PIPE, env=environment) as git:
        try:
            with tarfile.open(fileobj=git.stdout, mode="r|") as archive:
                for entry in archive:
                    name = PurePosixPath(entry.name)
                    require(not name.is_absolute() and name.parts and
                            not {"..", ".git"}.intersection(name.parts),
                            "The guard archive contains an unsafe path")
                    target = destination.joinpath(*name.parts)
                    if entry.isdir():
                        target.mkdir()
                    else:
                        require(entry.isfile(), "The guard archive may contain only regular files and directories")
                        with archive.extractfile(entry) as source, target.open("xb") as output:
                            shutil.copyfileobj(source, output)
                        target.chmod(0o500 if entry.mode & 0o111 else 0o400)
        finally:
            git.stdout.close()
        require(git.wait() == 0, "Git could not export the reviewed commit")


def _json_bytes(value):
    return (json.dumps(value, indent=2, sort_keys=True) + "\n").encode("utf-8")


def _write(path, data):
    with path.open("xb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def _sync(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _seal(checkout):
    # The existing landing readers can write bytecode by default. With no
    # writable directories in the snapshot, their imports read the source.
    for folder, _, _ in os.walk(checkout, topdown=False):
        Path(folder).chmod(0o500)


def _verify(checkout, files, digests):
    _directory(checkout, "The installed guard checkout")
    require(not checkout.stat().st_mode & 0o222, "The installed guard checkout must be read-only")
    for name, (executable, oid) in files.items():
        path = checkout / name
        require(path.resolve() == path and path.is_file(), "Missing or linked guard file: " + name)
        data = _read(path, name)
        blob = hashlib.sha1(b"blob " + str(len(data)).encode("ascii") + b"\0")
        blob.update(data)
        mode = path.stat().st_mode
        require(blob.hexdigest() == oid and not mode & 0o222 and bool(mode & 0o111) == executable and
                (name not in digests or hashlib.sha256(data).hexdigest() == digests[name]),
                "Installed guard bytes differ for " + name)
    for path in checkout.rglob("*"):
        if path.relative_to(checkout).as_posix() in files:
            continue
        require(not path.is_symlink() and path.is_dir() and not path.stat().st_mode & 0o222,
                "Unexpected file or writable directory in the installed guard: " + path.name)


def _check_settings(path):
    config = deploy.load_config(path)
    require(config.routes.is_file(), "The bootstrap routes are missing")
    runner_runtime.hosted_routes(config)


def _install(output, settings, commit, tree):
    checkout = output / GUARD_CHECKOUT
    files = _source_tree(ROOT, commit)
    paths = sorted(set(DEPLOY_TOOL) | set(GUARD_INPUTS))
    digests = {path: hashlib.sha256(_git_bytes(ROOT, "show", commit + ":" + path)).hexdigest()
               for path in paths}
    tool = "tools/deploy.py"
    record = dict(head=commit, tree=tree, checkout=str(checkout), tool=str(checkout / tool),
                  tool_sha256=digests[tool], verified_file_sha256=digests)
    manifest = "deploy-tool-" + commit + "-installed.json"
    manifest_data = _json_bytes(record)
    settings_data = _json_bytes(settings)
    lock = output.parent / ("." + output.name + ".lock")
    fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    with os.fdopen(fd, "wb") as handle:
        _protected(os.fstat(handle.fileno()), stat.S_ISREG, "The install lock")
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        if os.path.lexists(output):
            _directory(output, "The installation")
            require(_read(output / manifest, "The guard manifest") == manifest_data and
                    _read(output / SETTINGS, "The deploy settings") == settings_data,
                    "Existing installation differs from the selected inputs")
            _verify(checkout, files, digests)
            _check_settings(output / SETTINGS)
            state = "verified"
        else:
            with tempfile.TemporaryDirectory(dir=output.parent, prefix="." + output.name + ".") as temp:
                staging = Path(temp)
                _write(staging / SETTINGS, settings_data)
                _check_settings(staging / SETTINGS)
                _export(commit, staging / GUARD_CHECKOUT)
                _seal(staging / GUARD_CHECKOUT)
                _verify(staging / GUARD_CHECKOUT, files, digests)
                _write(staging / manifest, manifest_data)
                _sync(staging)
                require(not os.path.lexists(output), "The installation destination was created during setup")
                staging.rename(output)
                _sync(output.parent)
            state = "installed"
    return dict(status=state, head=commit, tree=tree, coordinator=str(output), guard=manifest,
                deploy_settings=str(output / SETTINGS))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--commit", required=True, help="the full reviewed commit checked out here")
    parser.add_argument("--live", required=True, type=Path)
    parser.add_argument("--instance", required=True, type=Path)
    parser.add_argument("--port", required=True, type=int)
    parser.add_argument("--repository", required=True)
    parser.add_argument("--release-branch", required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--settings", type=Path, help="optional site settings JSON")
    args = parser.parse_args(argv)
    os.umask(0o077)
    try:
        commit = args.commit
        require(SHA.fullmatch(commit) and _git_bytes(ROOT, "rev-parse", "HEAD").decode().strip() == commit,
                "Run the installer from the checkout of the full reviewed commit")
        require(not _git_bytes(ROOT, "status", "--porcelain", "--untracked-files=no"),
                "The installer requires a clean release checkout")
        tree = _git_bytes(ROOT, "rev-parse", commit + "^{tree}").decode().strip()
        _directory(args.live, "The live checkout")
        require(_git_bytes(args.live, "rev-parse", "--show-toplevel").decode().rstrip("\n") == str(args.live),
                "Select the root of the live checkout")
        entries = _source_tree(args.live, "HEAD", LIVE_ENTRIES)
        require(all(entries.get(name, (False,))[0] and (args.live / name).is_file()
                    and os.access(args.live / name, os.X_OK) for name in LIVE_ENTRIES),
                "The live checkout lacks the executable Theseus CLI, server or runner")
        command, environment = _git(args.live, "check-ref-format", "refs/heads/" + args.release_branch)
        require(subprocess.run(command, capture_output=True, env=environment).returncode == 0,
                "The release branch is not a valid Git branch name")
        _directory(args.output.parent, "The output parent")
        require(args.output.is_absolute() and args.output.resolve() == args.output,
                "The output must be a canonical absolute path")
        require(all(path not in args.output.parents and args.output != path for path in (ROOT, args.live, args.instance)),
                "Choose an installation directory outside the release checkout, live checkout and instance")
        settings, authority = _deploy_settings(args)
        with authority.shared():
            result = _install(args.output, settings, commit, tree)
    except (deploy.Refused, runner_runtime.Refused, AuthorityError, ProfileError, OSError, ValueError, tarfile.TarError) as error:
        print("refused: " + str(error), file=sys.stderr)
        return 1
    print(_json_bytes(result).decode(), end="")
    return 0


if __name__ == "__main__":
    sys.exit(main())
