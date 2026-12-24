from __future__ import annotations

"""Offline build and installation of the guarded Mac SQLite binding."""

import argparse
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import zipfile

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from aim_next import sqlite_runtime as runtime

PYTHON = "Python-3.9.6.tar.xz"
SQLITE = "sqlite-amalgamation-3530400.zip"
ARCHIVES = {
    PYTHON: "397920af33efc5b97f2e0b57e91923512ef89fc5b3c1d21dbfc8c4828ce0108a",
    SQLITE: "1e71ddf93849c6a6ecf58b827c0692073d2dd7ee40196158068f7b29f422e87d",
}
AMALGAMATION = "67f423e9ebbbdc473cbc4772c872ee6b89f31fde4ed0279a5c25d5f65c043a16"


def archive(sources, name):
    data = (sources / name).read_bytes()
    if hashlib.sha256(data).hexdigest() != ARCHIVES[name]:
        raise ValueError(f"Unrecognized archive: {name}")
    return BytesIO(data)


def compile_binding(sources, work):
    wrapper = Path("Python-3.9.6/Modules/_sqlite")
    engine = Path("sqlite-amalgamation-3530400")
    (work / wrapper).mkdir(parents=True)
    (work / engine).mkdir()
    with tarfile.open(fileobj=archive(sources, PYTHON), mode="r:xz") as python:
        for member in python:
            name = Path(member.name)
            if name.parent == wrapper and name.suffix in (".c", ".h") and member.isfile():
                (work / name).write_bytes(python.extractfile(member).read())
    with zipfile.ZipFile(archive(sources, SQLITE)) as sqlite:
        for name in ("sqlite3.c", "sqlite3.h"):
            data = sqlite.read(str(engine / name))
            if name == "sqlite3.c" and hashlib.sha3_256(data).hexdigest() != AMALGAMATION:
                raise ValueError("Unrecognized SQLite amalgamation")
            (work / engine / name).write_bytes(data)
    headers = Path(sys.base_prefix) / "Headers"
    sources_c = sorted(str(p.relative_to(work)) for p in (work / wrapper).glob("*.c"))
    env = {"PATH": "/usr/bin:/bin", "TMPDIR": str(work)}
    command = ["/usr/bin/clang", "-O2", "-bundle", "-undefined", "dynamic_lookup",
               "-DSQLITE_ENABLE_FTS5", "-DSQLITE_ENABLE_RTREE", "-DSQLITE_ENABLE_COLUMN_METADATA",
               "-DSQLITE_OMIT_LOAD_EXTENSION", "-DSQLITE_DQS=0", '-DMODULE_NAME="sqlite3"',
               "-I" + str(headers), "-I" + str(engine), *sources_c, str(engine / "sqlite3.c"),
               "-o", runtime.FILENAME]
    subprocess.run(command, cwd=work, env=env, check=True)
    runtime.check_binary(work / runtime.FILENAME)
    return {"archives": ARCHIVES, "sqlite3.c_sha3_256": AMALGAMATION, "command": command,
            "compiler": subprocess.check_output([command[0], "--version"], env=env, text=True).strip()}


def publish(parent, name, *, sources=None, output=None):
    runtime.check_owned(parent, stat.S_ISDIR)
    target = parent / name
    if os.path.lexists(target):
        raise ValueError(f"Refusing to replace {target}")
    with tempfile.TemporaryDirectory(dir=parent) as tmp:
        work = Path(tmp)
        result = {}
        if sources is not None:
            result = compile_binding(sources, work)
            output = work
        binary = output / runtime.FILENAME
        runtime.check_binary(binary)
        ready = work / "ready"
        ready.mkdir(mode=0o700)
        shutil.copyfile(binary, ready / runtime.FILENAME)
        (ready / runtime.FILENAME).chmod(0o500)
        runtime.check_binary(ready / runtime.FILENAME)
        ready.rename(target)
    return dict(result, directory=str(target), sha256=runtime.SHA256)


def verify(root):
    # A fresh process must select the binding through the requested source
    # root, even if this tool itself ran from another checkout.
    code = """
import json, sys
sys.path.insert(0, sys.argv[1])
from aim_next import store
import _sqlite3
db = store.sqlite3.connect(':memory:')
print(json.dumps(dict(binary=_sqlite3.__file__, python=sys.executable,
                      version=store.sqlite3.sqlite_version,
                      source_id=db.execute('select sqlite_source_id()').fetchone()[0])))
db.close()
"""
    binary = runtime.installed(root.parent)
    if binary is None:
        raise ValueError("No guarded installation for this source root")
    facts = json.loads(subprocess.check_output([sys.executable, "-IB", "-c", code, str(root)], text=True))
    if facts["binary"] != str(binary) or facts["source_id"] != runtime.SOURCE_ID:
        raise ValueError("Source root selected another SQLite runtime")
    return dict(facts, root=str(root), sha256=runtime.SHA256)


def main():
    parser = argparse.ArgumentParser(description="Build, install or verify the pinned SQLite extension")
    commands = parser.add_subparsers(dest="action", required=True)
    build = commands.add_parser("build")
    build.add_argument("sources", type=Path)
    build.add_argument("output", type=Path)
    install = commands.add_parser("install")
    install.add_argument("output", type=Path)
    install.add_argument("parent", type=Path)
    commands.add_parser("verify").add_argument("root", type=Path)
    args = parser.parse_args()
    try:
        if args.action == "build":
            output = args.output.absolute()
            result = publish(output.parent, output.name, sources=args.sources)
        elif args.action == "install":
            result = publish(args.parent.absolute(), runtime.DIRECTORY, output=args.output)
        else:
            result = verify(args.root.resolve(strict=True))
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        parser.error(str(error))
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
