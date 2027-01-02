from __future__ import annotations

"""Durable removal records for named attachments."""

import codecs
from contextlib import contextmanager
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat

from .delegation import future_id_taken
from .operation_records import record_operation
from .authority import AuthorityError
from .contract import Refusal, _identifier, _json
from .delivery import _now_ms
from . import image_dimensions


REMOVAL_SCHEMA = [
    """CREATE TABLE attachment_removals (
           media_id TEXT PRIMARY KEY REFERENCES media_intents(id),
           removed_by TEXT NOT NULL REFERENCES actors(id),
           removed_at_ms INTEGER NOT NULL,
           operation_id TEXT NOT NULL
       )""",
    """CREATE TRIGGER attachment_removals_keep_update BEFORE UPDATE ON attachment_removals
       BEGIN SELECT RAISE(ABORT, 'immutable attachment removal'); END""",
    """CREATE TRIGGER attachment_removals_keep_delete BEFORE DELETE ON attachment_removals
       BEGIN SELECT RAISE(ABORT, 'immutable attachment removal'); END""",
    """CREATE TABLE attachment_sources (
           media_id TEXT NOT NULL REFERENCES media_intents(id),
           source_kind TEXT NOT NULL CHECK(source_kind IN ('message','page')),
           source_id TEXT NOT NULL,
           PRIMARY KEY (media_id,source_kind,source_id)
       ) WITHOUT ROWID""",
]


def _indexed_sources(kind, table, field):
    record = f"""SELECT media.id,'{kind}',source.{field}
                 FROM {table} source CROSS JOIN json_each(source.attachments) attachment
                 JOIN media_intents media ON media.id=json_extract(attachment.value,'$.id')"""
    trigger = f"""CREATE TRIGGER index_{kind}_attachment_sources AFTER INSERT ON {table}
                 BEGIN
                   INSERT OR IGNORE INTO attachment_sources
                   SELECT media.id,'{kind}',NEW.{field}
                   FROM json_each(NEW.attachments) attachment
                   JOIN media_intents media ON media.id=json_extract(attachment.value,'$.id');
                 END"""
    return trigger, "INSERT OR IGNORE INTO attachment_sources " + record


_MESSAGE, _PAST_MESSAGES = _indexed_sources("message", "messages", "id")
_PAGE, _PAST_PAGES = _indexed_sources("page", "memory_revisions", "item_id")
REMOVAL_SCHEMA += [_MESSAGE, _PAGE]
REMOVAL_UP = REMOVAL_SCHEMA + [_PAST_MESSAGES, _PAST_PAGES]
REMOVAL_DOWN = ("DROP TRIGGER index_message_attachment_sources", "DROP TRIGGER index_page_attachment_sources",
                "DROP TABLE attachment_sources", "DROP TABLE attachment_removals")
REMOVAL_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM attachment_removals)"

MAX_REMOVALS = 5000
DOCUMENT_TYPES = {
    ".json": {"application/json", "text/plain"},
    ".jsonl": {"application/json", "application/x-ndjson", "text/plain"},
    ".tar": {"application/x-tar"},
    ".gz": {"application/gzip", "application/x-gzip"},
    ".tgz": {"application/gzip", "application/x-gzip", "application/x-compressed-tar"},
    ".zip": {"application/zip", "application/x-zip-compressed"},
    ".diff": {"text/plain", "text/x-diff", "application/x-diff"},
    ".patch": {"text/plain", "text/x-diff", "application/x-patch"},
    ".txt": {"text/plain"},
    ".md": {"text/plain", "text/markdown"},
    ".log": {"text/plain"},
}


@contextmanager
def blob_lock(authority, *, exclusive=False):
    """Fence removal against backup copies and final upload links."""
    path = str(authority.path) + ".blob-lifecycle.lock"
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    try:
        held = os.fstat(fd)
        if not stat.S_ISREG(held.st_mode) or held.st_uid != os.getuid() or held.st_mode & 0o077:
            raise AuthorityError("MEDIA_UNAVAILABLE", "The attachment storage lock is unavailable")
        try:
            fcntl.flock(fd, (fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH) | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise AuthorityError("MEDIA_BUSY", "An attachment operation is using the storage", retryable=True) from error
        if not os.path.samestat(held, os.stat(path, follow_symlinks=False)):
            raise AuthorityError("MEDIA_UNAVAILABLE", "The attachment storage lock changed")
        yield
    finally:
        os.close(fd)


def _ids(values, name):
    if not isinstance(values, list) or not 1 <= len(values) <= MAX_REMOVALS:
        raise Refusal("INVALID_ARGUMENT", "Supply between 1 and %d %s" % (MAX_REMOVALS, name))
    ids = [_identifier(value, name) for value in values]
    if len(ids) != len(set(ids)):
        raise Refusal("INVALID_ARGUMENT", "The approved list must contain unique identities")
    return ids


def _authority_pair(store):
    return {key: store.binding[key] for key in ("authority_id", "authority_epoch")}


def _check_list(store, db, actor, ids):
    if store._actor(db, actor)["kind"] != "human":
        raise Refusal("FORBIDDEN", "Only a human outcome owner may authorize attachment removal")
    named = _json(ids)
    rows = db.execute(
        "SELECT m.* FROM json_each(?) selected CROSS JOIN media_intents m ON m.id=selected.value",
        (named,),
    ).fetchall()
    if len(rows) != len(ids) or any(
        row["state"] != "ready" or row["inline"]
        or row["content_type"] not in DOCUMENT_TYPES.get(Path(row["name"]).suffix.lower(), ())
        for row in rows
    ):
        raise Refusal("ATTACHMENT_INELIGIBLE", "Every listed ID must name an eligible published attachment")
    refs = db.execute(
        """SELECT DISTINCT s.media_id,w.id,w.owner_id FROM json_each(?) selected
           CROSS JOIN attachment_sources s ON s.media_id=selected.value
           LEFT JOIN messages m ON s.source_kind='message' AND m.id=s.source_id
           LEFT JOIN memory_items p ON s.source_kind='page' AND p.id=s.source_id
           LEFT JOIN topics t ON t.id=CASE WHEN s.source_kind='message' THEN m.topic_id
                                          WHEN p.scope_kind='topic' THEN p.scope_id END
           LEFT JOIN workspaces w ON w.id=CASE WHEN p.scope_kind='workspace' THEN p.scope_id ELSE t.workspace_id END""",
        (named,),
    ).fetchall()
    if {row[0] for row in refs} != set(ids):
        raise Refusal("ATTACHMENT_INELIGIBLE", "Every listed file must have a published source")
    if any(outcome is None or owner != actor for _, outcome, owner in refs):
        raise Refusal("FORBIDDEN", "The approving human must own every outcome affected by this list")
    return rows, sorted({outcome for _, outcome, _ in refs})


def plan(store, actor, record):
    from .store import _connect
    from .validation import _valid_json

    if store.person_actor is not None:
        raise Refusal("FORBIDDEN", "This action requires the local operator")
    _valid_json(record)
    if not isinstance(record, dict) or set(record) != {"media_ids"}:
        raise Refusal("INVALID_ARGUMENT", "The proposed list must contain only media_ids")
    ids = _ids(record["media_ids"], "attachment IDs")
    with store._authority.shared() as fence:
        db, _ = _connect(store.path, fence=fence)
        try:
            db.execute("BEGIN")
            fence.verify()
            store._check_instance(db)
            _, affected = _check_list(store, db, actor, ids)
        finally:
            db.close()
    return {"instance_id": store.instance_id, "authority": _authority_pair(store),
            "media_ids": ids, "affected_outcomes": affected}


def _blob_stat(root_fd, row):
    key = row["blob_key"]
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,200}", key):
        raise Refusal("MEDIA_UNAVAILABLE", "The stored attachment path is invalid")
    info = os.stat(key, dir_fd=root_fd, follow_symlinks=False)
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077
            or info.st_size != row["size_bytes"] or info.st_nlink != 1):
        raise Refusal("MEDIA_UNAVAILABLE", "The stored attachment has unexpected file metadata")
    return info


def _check_blob(root_fd, row):
    """Check the approved file type against its bounded header before recording removal."""
    info = _blob_stat(root_fd, row)
    fd = os.open(row["blob_key"], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=root_fd)
    try:
        if not os.path.samestat(info, os.fstat(fd)):
            raise Refusal("MEDIA_UNAVAILABLE", "The stored attachment changed")
        header = os.read(fd, 1024)
    finally:
        os.close(fd)
    suffix = Path(row["name"]).suffix.lower()
    if suffix == ".zip":
        eligible = header.startswith((b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08"))
    elif suffix == ".tar":
        eligible = header[257:262] == b"ustar"
    elif suffix in (".gz", ".tgz"):
        eligible = header.startswith(b"\x1f\x8b\x08")
    else:
        # Reject common media signatures that could survive the text check,
        # including a PDF header after a short prefix, and XML/SVG images.
        eligible = not (re.search(rb"%PDF-|<svg[\s/>]", header, re.I)
                        or header.startswith((b"GIF87a", b"GIF89a", b"ID3", b"OggS", b"RIFF", b"fLaC"))
                        or any(byte < 32 and byte not in (9, 10, 13) for byte in header))
        if eligible:
            try:
                codecs.getincrementaldecoder("utf-8")().decode(header, final=False)
            except UnicodeDecodeError:
                eligible = False
    if not eligible:
        raise Refusal("ATTACHMENT_INELIGIBLE", "A listed attachment does not match a supported document or archive")


def _unlink(root_fd, rows):
    for row in rows:
        try:
            _blob_stat(root_fd, row)
            os.unlink(row["blob_key"], dir_fd=root_fd)
        except FileNotFoundError:
            # A committed removal may have already unlinked this file.
            continue
    os.fsync(root_fd)


def remove(store, actor, record):
    """Commit the exact owner-approved list, then resume its filesystem cleanup."""
    from .validation import _valid_json

    encoded = _valid_json(record)
    if not isinstance(record, dict) or set(record) != {
        "instance_id", "authority", "media_ids", "affected_outcomes", "operation_id",
    }:
        raise Refusal("INVALID_ARGUMENT", "Supply the complete approved attachment removal record")
    if record["instance_id"] != store.instance_id or record["authority"] != _authority_pair(store):
        raise AuthorityError("BINDING_MISMATCH", "The approval binds another instance or authority")
    ids = _ids(record["media_ids"], "attachment IDs")
    outcomes = _ids(record["affected_outcomes"], "affected outcomes")
    operation = _identifier(record["operation_id"], "operation_id")
    fingerprint = sha256(encoded).hexdigest()
    result, cleanup = None, ()

    with store._authority.shared() as fence, blob_lock(store._authority, exclusive=True), store._media_root() as (_, root_fd):
        def write(db):
            nonlocal result, cleanup
            store._actor(db, actor)
            previous = db.execute("SELECT kind,fingerprint,outcome FROM operations WHERE actor_id=? AND id=?",
                                  (actor, operation)).fetchone()
            if previous is not None:
                if previous["kind"] != "media.remove" or previous["fingerprint"] != fingerprint:
                    raise Refusal("OPERATION_PAYLOAD_MISMATCH", "This operation already names a different act")
                result = json.loads(previous["outcome"])["result"]
                cleanup = db.execute(
                    "SELECT m.blob_key,m.size_bytes FROM json_each(?) selected "
                    "CROSS JOIN attachment_removals r ON r.media_id=selected.value "
                    "JOIN media_intents m ON m.id=r.media_id WHERE r.removed_by=? AND r.operation_id=?",
                    (_json(ids), actor, operation),
                ).fetchall()
                if len(cleanup) != len(ids):
                    raise Refusal("MEDIA_UNAVAILABLE", "The removal's recorded file list cannot be confirmed")
                return False
            if future_id_taken(db, actor, operation):
                raise Refusal("OPERATION_PAYLOAD_MISMATCH", "This operation ID is reserved for another act")
            rows, affected = _check_list(store, db, actor, ids)
            if affected != sorted(outcomes):
                raise Refusal("ATTACHMENT_SCOPE_CHANGED", "The current affected outcomes differ from the approved list")
            if db.execute(
                "SELECT 1 FROM json_each(?) selected CROSS JOIN attachment_removals r ON r.media_id=selected.value LIMIT 1",
                (_json(ids),),
            ).fetchone():
                raise Refusal("MEDIA_REMOVED", "A listed attachment has already been removed")
            for row in rows:
                try:
                    _check_blob(root_fd, row)
                except FileNotFoundError as error:
                    raise Refusal("MEDIA_UNAVAILABLE", "A listed attachment file is missing") from error
            removed_at = _now_ms()
            db.executemany("INSERT INTO attachment_removals VALUES (?,?,?,?)",
                           [(media_id, actor, removed_at, operation) for media_id in ids])
            store._refresh_file_tags(db, ids, removed=True)
            store._announce_removed_files(db, ids)
            result = {"media_ids": ids, "affected_outcomes": affected, "removed_by": actor, "removed_at_ms": removed_at}
            receipt = store._receipt(dict(record, kind="media.remove"), "committed", True, result)
            record_operation(db, actor, operation, fingerprint, "media.remove", receipt, removed_at)
            cleanup = rows
            return True

        store._operator_write(write, "removed", "attachment removal")
        fence.verify()
        try:
            _unlink(root_fd, cleanup)
        except OSError as error:
            raise AuthorityError(
                "MEDIA_CLEANUP_PENDING",
                "The removal was recorded. Retry the same approved record and operation ID to finish deleting the files",
                retryable=True,
            ) from error
    return result


def details(db, media_id):
    row = db.execute(
        "SELECT removed_by AS by, removed_at_ms AS at_ms FROM attachment_removals WHERE media_id=?",
        (media_id,),
    ).fetchone()
    return dict(row) if row is not None else None


def project(db, answer):
    """Annotate only attachments already selected for this reader's returned page."""
    by_id = {}
    pictures = []

    def collect(value):
        if isinstance(value, dict):
            attachments = value.get("attachments")
            if isinstance(attachments, list):
                for attachment in attachments:
                    if isinstance(attachment, dict) and isinstance(attachment.get("id"), str):
                        by_id.setdefault(attachment["id"], []).append(attachment)
                        # Prepared submissions are recovery snapshots. Their
                        # attachment fields are compared exactly by upload cleanup.
                        if attachment.get("inline") and "prepare_operation_id" not in value:
                            pictures.append(attachment)
            for key in ("attachment", "latest_attachment"):
                single = value.get(key)
                if isinstance(single, dict) and single.get("inline"):
                    pictures.append(single)
            for part in value.values():
                collect(part)
        elif isinstance(value, list):
            for part in value:
                collect(part)

    collect(answer)
    if pictures:
        image_dimensions.project(db, pictures)
    if by_id:
        rows = db.execute(
            "SELECT r.media_id,r.removed_by,r.removed_at_ms FROM json_each(?) ids "
            "CROSS JOIN attachment_removals r ON r.media_id=ids.value",
            (json.dumps(list(by_id)),),
        )
        for media_id, by, at_ms in rows:
            for attachment in by_id[media_id]:
                attachment["removal"] = {"by": by, "at_ms": at_ms}
