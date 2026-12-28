"""Closed recovery seed -> one private, disposable rehearsal. No input DB option."""
from __future__ import annotations

from contextlib import closing, contextmanager
import ctypes
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile
from time import perf_counter_ns

from aim_next import Store, initialize, instance_copy
from aim_next.whispers import VISIBLE
from tools.lane_lock import inside_admission
from tools.walkthrough_history import project

SSD = Path("/Volumes/secretsky/theseus-overflow")
SEAT = SSD / "seats/coder-3"
SEED = SEAT / "1740/private/seed/data.sqlite3"
SCRATCH = SEAT / "1832/evidence/tmp"
ROOM, WRITER = "walkthrough-room", "walkthrough-writer"
# Ordinary navigation skips label resolution only for canonical topic IDs.
HOME, AWAY, FILED = (f"t-{i:032x}" for i in (0x1831, 0x1832, 0x1833))
OPTIONS = ["First route", "Second route"]


class Incomplete(ValueError):
    """A known checkpoint failed. Contains only phase codes and counts."""


def require(ok):
    if not ok:
        raise ValueError("Walkthrough precondition failed")


def _closed_seed():
    require(SEED.resolve(strict=True) == SEED and SEED.is_file() and SEED.stat().st_nlink == 1)
    require(not any(os.path.lexists(str(SEED) + extra) for extra in ("-shm", "-wal", "-journal")))
    info = SEED.stat()
    return info.st_dev, info.st_ino, info.st_mtime_ns, info.st_size


def _copy(source, target, *, allow_byte_copy=False):
    """Never let a failed same-volume Mac clone turn into a byte copy."""
    require(source.resolve(strict=True) == source and target.resolve() == target and not os.path.lexists(target))
    if sys.platform == "darwin" and source.stat().st_dev == target.parent.stat().st_dev:
        clonefile = ctypes.CDLL(None, use_errno=True).clonefile
        clonefile.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
        clonefile.restype = ctypes.c_int
        start = perf_counter_ns()
        if clonefile(os.fsencode(source), os.fsencode(target), 0) != 0:
            raise OSError(ctypes.get_errno(), "clonefile failed")
    else:
        require(allow_byte_copy)
        start = perf_counter_ns()
        if source.is_dir():
            shutil.copytree(source, target, symlinks=True)
        else:
            shutil.copyfile(source, target)
    elapsed = perf_counter_ns() - start
    require(not target.is_symlink() and not target.samefile(source))
    return elapsed / 1e6


def _digest(path):
    """Bypass the page cache on this one scanner, never on a SQLite handle."""
    digest = sha256()
    with path.open("rb", buffering=0) as copied:
        length = os.fstat(copied.fileno()).st_size
        require(fcntl.fcntl(copied.fileno(), fcntl.F_NOCACHE, 1) == 0)
        for block in iter(lambda: copied.read(2**20), b""):
            digest.update(block)
        require(copied.tell() == length)
    return digest


def clone(path, pruned, *, receipt=None):
    source = _closed_seed()
    manifest = SEED.parent.parent / "seed.json"
    require(manifest.resolve(strict=True) == manifest and manifest.is_file())
    pin = json.loads(manifest.read_bytes())
    require(pin["db_path"] == str(SEED))
    require(Path(pin["binding"]["authority_path"]).resolve(strict=True).is_relative_to(manifest.parent))
    require(path.parent.parent == SCRATCH)
    clone_ms = _copy(SEED, path)
    require(path.is_file() and path.stat().st_size == source[-1] and source == _closed_seed())
    start = perf_counter_ns()
    digest = _digest(path)
    hash_ms = (perf_counter_ns() - start) / 1e6
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        meta = dict(db.execute("SELECT key,value FROM metadata WHERE key IN "
                               "('authority_path','authority_epoch','authority_id','instance_id')"))
        require(meta == dict(pin["binding"], instance_id=pin["instance_id"]))
    if pruned:
        path, removed = project(path)
    else:
        removed = 0
    # Create a fresh rehearsal authority before any Store opens this file.
    binding = instance_copy.bind_copied_database(str(path), pin["instance_id"],
                                                 str(path.parent / "control/authority.json"))["binding"]
    media = SEED.with_name(SEED.name + ".media")
    target = path.with_name(path.name + ".media")
    require(media.resolve(strict=True) == media and media.is_dir())
    with os.scandir(media) as entries:
        require(all(e.is_file(follow_symlinks=False) for e in entries))
    media_ms = _copy(media, target)
    require(target.is_dir() and source == _closed_seed())
    if receipt is not None:
        receipt.update(clone_ms=clone_ms, uncached_hash_ms=hash_ms, media_clone_ms=media_ms)
    return path, pin["instance_id"], binding, digest, removed


def catalog(db):
    """Only count messages the selected reader could actually receive."""
    actor = db.execute("SELECT w.owner_id FROM workspaces w JOIN actors a ON a.id=w.owner_id "
                       "JOIN topics t ON t.workspace_id=w.id JOIN messages m ON m.topic_id=t.id "
                       "WHERE a.kind='human' AND a.enabled AND " + VISIBLE.replace(":actor", "a.id") +
                       " GROUP BY w.owner_id "
                       "ORDER BY count(*) DESC,w.owner_id LIMIT 1").fetchone()[0]
    rows = db.execute(f"""
        SELECT t.id,count(*),count(s.message_id),f.folder_id IS NOT NULL
        FROM topics t JOIN workspaces w ON w.id=t.workspace_id JOIN messages m ON m.topic_id=t.id
        LEFT JOIN (SELECT DISTINCT message_id FROM pipeline_item_sources) s ON s.message_id=m.id
        LEFT JOIN folder_entries f ON f.topic_id=t.id AND NOT f.alias
        WHERE NOT t.archived AND t.state != 'done' AND t.kind='topic' AND t.replaced_by IS NULL AND w.owner_id=:actor AND {VISIBLE}
        AND NOT EXISTS (SELECT 1 FROM pipeline_done_topics d WHERE d.topic_id=t.id)
        GROUP BY t.id ORDER BY t.id
    """, {"actor": actor}).fetchall()
    return actor, rows


def topic_plan(db, store):
    """Choose a deterministic, disjoint sample without recording first exposure."""
    actor, rows = catalog(db)
    selected = []
    for size, low, high, linked in [(14, 2, 19, False), (14, 2, 19, True), (8, 2, 19, False),
                                    (140, 100, 149, None), (150, 150, 600, None),
                                    (300, 150, 600, None), (500, 150, 600, None), (5000, 4000, 6000, None)]:
        candidates = [r for r in rows if low <= r[1] <= high and (linked is None or bool(r[2]) == linked)]
        require(candidates)
        for row in sorted(candidates, key=lambda r: (abs(r[1] - size), bool(r[3]))):
            opening = store._view(actor, "topic_opening", {"topic_id": row[0]}, marks=False)
            if (opening.get("feed") or {}).get("items"):
                break
        else:
            raise ValueError("Empty topic sample")
        rows.remove(row)
        topic, count, _, _ = row
        cards = db.execute("SELECT id,EXISTS(SELECT 1 FROM pipeline_item_sources WHERE message_id=m.id) "
                           f"FROM messages m WHERE topic_id=:topic AND {VISIBLE} ORDER BY seq",
                           {"actor": actor, "topic": topic}).fetchall()
        require(count == len(cards))
        selected.append(dict(topic=topic, count=count,
                             cards=[m for m, _ in cards], linked=[m for m, source in cards if source]))
    return actor, selected


def controls(store, instance, binding, actor, topics):
    """Create the same small action targets through Core, in this copy alone."""
    store.register_actor(WRITER, "agent", "Fixture writer")
    pin = {k: binding[k] for k in ("authority_id", "authority_epoch")}

    def commit(kind, key, args, target=None, expected=None, author=actor):
        result = store.command(author, dict(v=1, instance_id=instance, operation_id="walk-" + key,
                              target=target or {}, kind=kind, args=args, expected=dict(expected or {}, authority=pin)))
        if result["status"] != "committed":
            reasons = ("FORBIDDEN", "TLDR_MISSING", "INVALID_ARGUMENT", "DIVERGENCE_REASON_REQUIRED",
                       "LINK_UNOPENABLE", "DATABASE_BUSY", "REVISION_CONFLICT", "DUPLICATE_OPERATION",
                       "NOT_FOUND", "STALE_AUTHORITY", "LINK_UNREADABLE", "TOO_LONG", "UNKNOWN_TOPIC")
            code = result.get("error", {}).get("code")
            raise Incomplete(kind, [reasons.index(code) if code in reasons else -1])
        return result["result"]

    commit("workspace.create", "room", dict(id=ROOM, title="Walkthrough", team=[WRITER], coordinator=WRITER))
    links = " ".join(f"[Switch {i}](?topic={target['topic']})" for i, target in enumerate(topics or [{"topic": AWAY}]))
    roots = {}
    for topic in (HOME, AWAY, FILED):
        draft, submission = "draft-" + topic, "submit-" + topic
        target = {"topic_id": topic}
        commit("draft.save", draft, dict(source_ref=dict(kind="new_topic", id=draft, workspace_id=ROOM),
               topic_id=topic, generation="first", body="Walkthrough opening", attachments=[], quotes=[],
               addressees=[], opening=dict(workspace_id=ROOM, title=topic, participants=[WRITER])),
               {"draft_id": draft}, {"draft_revision": 0})
        commit("submission.prepare", submission, dict(draft_id=draft, submission_id=submission,
               send_operation_id="walk-" + topic), target, {"draft_revision": 1})
        roots[topic] = commit("topic.create_and_send", topic, {"submission_id": submission}, target)["message_id"]
    folder = commit("folder.create", "folder", dict(name="Trial", topic_ids=[FILED]),
                    {"workspace_id": ROOM})["folder"]["id"]
    commit("message.star", "away-star", {"starred": True}, {"message_id": roots[AWAY]}, {"star_revision": 0})
    home = {"topic_id": HOME}
    # The owner already has access to the selected topics. The fixture agent
    # has none outside its own workspace and must never be granted any.
    commit("draft.save", "route-draft", dict(source_ref=dict(kind="topic", id=HOME), topic_id=HOME,
           generation="first", body=links, attachments=[], quotes=[], addressees=[]),
           {"draft_id": "walk-routes"}, {"draft_revision": 0})
    commit("submission.prepare", "route-prepare", dict(draft_id="walk-routes", submission_id="walk-routes",
           send_operation_id="walk-route"), home, {"draft_revision": 1})
    route = commit("message.send", "route", {"submission_id": "walk-routes"}, home)["message_id"]
    question = dict(actor_id=actor, text="Which route?", options=OPTIONS, default=OPTIONS[0], reason=None)
    ask = commit("message.post", "question", dict(body="Which route?", intent="ask", addressees=[actor],
                 divergence_reason="Separate choice exercise", go_ahead=False,
                 ask_wait=dict(root_id=None, cover_revision=0, questions=[question])), home, author=WRITER)["message_id"]
    card = commit("message.post", "subject", dict(body="Fixture for a reply", intent="tell", addressees=[actor],
                  divergence_reason="Independent reply exercise"), home, author=WRITER)["message_id"]
    commit("message.post", "reply", dict(body="First reply", reply_to=card, intent="tell", addressees=[actor],
           reply_without_quote="This concerns the whole fixture."), home, author=WRITER)
    return dict(home=HOME, route=route, away=AWAY, filed=FILED, folder=folder, card=card, ask=ask, other=roots[AWAY],
                options=OPTIONS, actor=actor, instance=instance)


@contextmanager
def fixture(real=False, *, pruned=False, receipt=None):
    require(real or not pruned)
    if real:
        require(inside_admission() and SCRATCH.resolve(strict=True) == SCRATCH)
        require(SCRATCH.stat().st_dev == SEED.stat().st_dev != Path("/").stat().st_dev)
    with tempfile.TemporaryDirectory(dir=SCRATCH if real else None, prefix="walkthrough-") as folder:
        root = Path(folder).resolve()
        path = root / "data.sqlite3"
        if real:
            path, instance, binding, digest, removed = clone(path, pruned, receipt=receipt)
            sample = Store(str(path), instance, expected_binding=binding, tools=root / "empty-tools")
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
                actor, topics = topic_plan(db, sample)
        else:
            instance, actor, topics, digest = "walkthrough", "observer", [], sha256()
            binding = initialize(path, instance, [dict(id=actor, kind="human")],
                                 authority_path=root / "control/authority.json")["binding"]

        def factory():
            return Store(str(path), instance, expected_binding=binding, tools=root / "empty-tools")

        plan = controls(factory(), instance, binding, actor, topics)
        if pruned:
            plan["pruned_count"] = removed
        plan["topics"] = topics or [dict(topic=AWAY, cards=[plan["other"]], count=1, linked=[])]
        digest.update(json.dumps([actor, topics, OPTIONS], sort_keys=True).encode())
        yield path, factory, plan, digest
