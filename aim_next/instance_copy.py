from __future__ import annotations

"""Private Dev and rehearsal copies with fresh authority and fenced sign-in."""

import os
from pathlib import Path
import re
import time

from . import recovery_io as io
from .authority import prepare_authority, publish_initial
from .backup import inspect, reading_bundle
from .migrations import STEPS
from .passkey_records import PASSKEY_RECORDS_UP
from .passkey_recovery import fence_people_access
from .recovery_io import require


def _legacy_schema(version):
    for before, _, up, *_ in STEPS:
        if before == version:
            return True
        if up is PASSKEY_RECORDS_UP:
            break
    return False


def bind_copied_database(db_path, instance_id, authority_path):
    """Bind a database just copied into a new private directory by the caller."""
    db_path, authority_path = io.canonical(db_path), io.canonical(authority_path)
    with io.connection(db_path, write=True) as db:
        db.execute("BEGIN IMMEDIATE")
        current = dict(db.execute("SELECT key,value FROM metadata WHERE key IN "
                                  "('instance_id','authority_path','authority_id','authority_epoch','schema_version')"))
        require(current.get("instance_id") == instance_id and str(authority_path) != current.get("authority_path"),
                "CANDIDATE_INVALID")
        source_anchor = io.canonical(current.get("authority_path"))
        if os.path.lexists(source_anchor):
            original, _ = io.read_record(source_anchor)
            require(io.identity(io.checked(db_path)) != [original["db_device"], original["db_inode"]], "CANDIDATE_INVALID")
        binding, authority = prepare_authority(authority_path, db_path, instance_id)
        counts = fence_people_access(db, int(time.time() * 1000), "database-copy",
                                    allow_absent=_legacy_schema(current.get("schema_version")))
        for name, value in binding.items():
            require(db.execute("UPDATE metadata SET value=? WHERE key=?", (value, name)).rowcount == 1, "CANDIDATE_INVALID")
        db.commit()
    io.flush_path(db_path)
    publish_initial(binding, authority)
    for path in (authority_path, Path(str(authority_path) + '.lock'), Path(str(authority_path) + '.runner.lock')):
        io.flush_path(path)
    io.flush_path(authority_path.parent, True)
    io.flush_path(authority_path.parent.parent, True)
    return {"binding": binding, "people_fence": counts}


def create_dev_copy(bundle_path, bundle_digest, destination):
    """Copy a pinned backup to a new private instance beside independent control."""
    bundle, target = io.canonical(bundle_path), io.canonical(destination)
    require(isinstance(bundle_digest, str) and re.fullmatch(r"[0-9a-f]{64}", bundle_digest), "INVALID_REQUEST")
    require(not target.is_relative_to(bundle) and not bundle.is_relative_to(target), "INVALID_REQUEST")
    io.checked(target.parent, True, "INVALID_REQUEST")
    with reading_bundle(bundle):
        manifest = inspect(str(bundle), expected_digest=bundle_digest)
        target.mkdir(mode=0o700)
        database = target / "data.sqlite3"
        media = target / "data.sqlite3.media"
        media.mkdir(mode=0o700)
        io.copy_file(bundle / "data.sqlite3", database, manifest["database"])
        for item in manifest["media"]:
            io.copy_file(bundle / "media" / item["name"], media / item["name"], {key: item[key] for key in ("size", "sha256")})
    io.flush_path(media, True)
    io.flush_path(target, True)
    io.flush_path(target.parent, True)
    instance = manifest["metadata"]["instance_id"]
    result = bind_copied_database(str(database), instance, str(target / "control" / "authority.json"))
    return {"instance_id": instance, "db_path": str(database), **result}
