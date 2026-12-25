from __future__ import annotations

"""One replaceable, verified release-speed seed on an operator-provided SSD."""

from contextlib import contextmanager
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import shutil
import stat
import tarfile
from tempfile import mkdtemp

FILES = ("instance.sqlite3", "ledger.json", "owned-scale-fixture.json")
MANIFEST = "manifest.json"
LATEST = "pristine-speed.tar"


def digest(path):
    sha = hashlib.sha256()
    with path.open("rb") as stream:
        for data in iter(lambda: stream.read(1024 * 1024), b""):
            sha.update(data)
    return sha.hexdigest()


def read_manifest(bundle):
    member = bundle.next()
    if member is None or member.name != MANIFEST or not member.isreg() or not 0 < member.size <= 4096:
        raise ValueError("The speed seed bundle has no manifest")
    with bundle.extractfile(member) as stream:
        manifest = json.load(stream)
    if not isinstance(manifest, dict):
        raise ValueError("The speed seed manifest is invalid")
    return manifest


class Seeds:
    def __init__(self, staging):
        self.staging = staging
        self.latest = staging.parent / LATEST
        self.base = staging / "base.tar"
        self.candidate = staging / "candidate.tar"

    def save(self, seed, key, seeded_ms, *, capture=None):
        """Save seed-only output before any browser can connect to the board."""
        if any((seed / ("instance.sqlite3" + suffix)).exists() for suffix in ("-journal", "-wal", "-shm")):
            raise ValueError("The pristine fixture has SQLite sidecars")
        files = []
        for name in FILES:
            path = seed / name
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError("The pristine fixture must own its seed files")
            files.append({"name": name, "bytes": info.st_size, "digest": digest(path)})
        manifest = {"key": key, "seeded_ms": seeded_ms, "files": files}
        with tarfile.open(self.candidate if capture is None else capture, "w") as bundle:
            payload = json.dumps(manifest, sort_keys=True).encode()
            member = tarfile.TarInfo(MANIFEST)
            member.size = len(payload)
            bundle.addfile(member, BytesIO(payload))
            for row in files:
                bundle.add(seed / row["name"], row["name"], recursive=False)

    def unpack(self, bundle_path, directory, key):
        """Read only the three seed files. Verify the result before handing it to Core."""
        if not stat.S_ISREG(bundle_path.lstat().st_mode):
            raise ValueError("Expected a regular speed seed bundle")
        with tarfile.open(bundle_path, "r:") as bundle:
            manifest = read_manifest(bundle)
            seeded_ms = manifest["seeded_ms"]
            saved = manifest["key"]
            if (set(saved) != {"commit", "seed_archive", "recipe"}
                    or key["seed_archive"] != saved["seed_archive"] or key["recipe"] != saved["recipe"]
                    or type(seeded_ms) is not int or seeded_ms < 0):
                raise ValueError("The speed seed has different seed inputs or recipe")
            files = manifest["files"]
            if [row["name"] for row in files] != list(FILES):
                raise ValueError("The speed seed does not name the expected files")
            for row in files:
                member = bundle.next()
                if member is None or member.name != row["name"] or not member.isreg() or member.size != row["bytes"]:
                    raise ValueError("The speed seed bundle has unexpected members")
                target = directory / row["name"]
                with bundle.extractfile(member) as source, target.open("xb") as destination:
                    for data in iter(lambda: source.read(1024 * 1024), b""):
                        destination.write(data)
                if digest(target) != row["digest"]:
                    raise ValueError("The speed seed bundle contents changed")
            if bundle.next() is not None:
                raise ValueError("The speed seed bundle has extra members")
        return seeded_ms

    def publish(self, release_commit, key, proof):
        """Called after the exact candidate is verified and its release is recorded."""
        if key["commit"] != release_commit:
            raise ValueError("The verified release differs from the staged seed")
        staged_proof = None
        if proof is not None:
            staged_proof = self.staging / "qualification.json"
            staged_proof.write_text(json.dumps(proof, sort_keys=True) + "\n")
        try:
            with tarfile.open(self.candidate, "r:") as bundle:
                if read_manifest(bundle)["key"] != key:
                    raise ValueError("The staged seed names different source evidence")
        except (KeyError, tarfile.TarError) as error:
            raise ValueError("The staged seed has no usable provenance") from error
        with self.candidate.open("rb") as file:
            os.fsync(file.fileno())
        os.replace(self.candidate, self.latest)
        if staged_proof is not None:
            os.replace(staged_proof, self.latest.parent / staged_proof.name)

    def proof(self):
        path = self.latest.parent / "qualification.json"
        try:
            info = path.lstat()
            if stat.S_ISREG(info.st_mode) and info.st_size <= 4096:
                return json.loads(path.read_text())
        except (OSError, ValueError):
            pass
        return None


@contextmanager
def for_deploy(directory):
    # A missing mount leaves the ordinary fresh check usable.
    staging = None
    if directory is not None:
        try:
            path = Path(directory).resolve(strict=True)
            staging = Path(mkdtemp(prefix="speed-seed-", dir=path))
        except OSError as error:
            print("Speed seed cache unavailable: %s" % error)
    try:
        yield Seeds(staging) if staging is not None else None
    finally:
        if staging is not None:
            try:
                shutil.rmtree(staging)
            except FileNotFoundError:
                pass
            except OSError as error:
                print("Speed seed staging could not be removed: %s" % error)
