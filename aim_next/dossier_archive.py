from __future__ import annotations

"""The signals that can bring back a person's archived dossier."""

import json
from pathlib import Path

from . import cover_values
from .contract import Refusal
from .releases import _moment
from .source_item_covers import archive_releases, preview_releases


ARCHIVE_TIME = "coalesce(json_extract(a.value,'$.archive_boundary.at_ms'),a.at_ms)"
ARCHIVE_ACT = "coalesce(json_extract(a.value,'$.archive_boundary.id'),a.id)"
ROLLOUT_START = "archive_return_signals_started_ms"
ROLLOUT_ITEM = 706


def _rollout_release(db):
    return db.execute(
        "SELECT r.commit_sha,r.deployed_ms,r.evidence FROM source_cover_releases s"
        " JOIN releases r ON r.number=s.release WHERE s.item=? AND r.source='deploy'"
        " ORDER BY r.number LIMIT 1", (ROLLOUT_ITEM,)).fetchone()


def _recorded_start(db):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (ROLLOUT_START,)).fetchone()
    return int(row[0]) if row else None


def _first_served_ms(release, instance_dir):
    """Recover readiness of the server that introduced the rule on an upgraded instance."""
    if not release["evidence"]:
        return None
    try:
        proof = json.loads((Path(release["evidence"]) / "07-server.json").read_text())
        run = Path(proof["run"]).resolve()
        if run.parent != instance_dir or not run.name.startswith("run-server-"):
            return None
        launch = json.loads((run / "launch.json").read_text())
        if launch["revision"] != release["commit_sha"]:
            return None
        _, launched_ms = _moment(launch["at"])
        stdout = run / "stdout.log"
        with stdout.open() as stream:
            ready_line = stream.readline(8192).rstrip("\n")
        if ready_line != proof["ready"] or json.loads(ready_line)["status"] != "ready":
            return None
        ready_ms = stdout.stat().st_mtime_ns // 1_000_000
    except (OSError, ValueError, TypeError, KeyError, RuntimeError, Refusal):
        return None
    # The launcher captures the ready line before verification records the release.
    return ready_ms if launched_ms <= ready_ms <= release["deployed_ms"] else None


def record_rollout_start(db, started_ms, instance_dir):
    """Latch the rollout once, before a server can answer archive reads."""
    if _recorded_start(db) is not None:
        return False
    release = _rollout_release(db)
    start = started_ms
    if release is not None:
        start = _first_served_ms(release, instance_dir) or release["deployed_ms"]
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (ROLLOUT_START, str(start)))
    return True


def _rollout_start(db):
    start = _recorded_start(db)
    if start is not None:
        return start
    release = _rollout_release(db)
    return release["deployed_ms"] if release is not None else 0


def archive_boundary(db, actor, root, revision):
    """The original boundary of the archive Undo is restoring."""
    return db.execute(
        f"SELECT {ARCHIVE_ACT} AS id,{ARCHIVE_TIME} AS at_ms FROM message_acts a "
        "WHERE a.message_id=? AND a.kind='aside' AND a.owner=? AND a.revision=?",
        (root, actor, revision)).fetchone()


def returned_archive(db, actor, message, revision):
    root = message["id"]
    boundary = archive_boundary(db, actor, root, revision)
    return boundary is not None and any(archive_signals(db, actor, message["topic_id"], {root: boundary["at_ms"]}, {})[root])


def _open_waits(db, actor, root, owner, cover, roots):
    sources, text_only = set(), 0
    payload = cover["payload"]
    for wait in cover["waiting"]:
        if (wait.get("actor_id") or owner) != actor:
            continue
        if cover_values.pending_preview(payload) and cover_values.preview_wait(wait, payload, root, owner):
            continue
        ask = wait.get("ask_id")
        if (ask and roots.root(ask) != root) or not cover_values.cover_wait_open(db, wait):
            continue
        source = ask or wait.get("message_id")
        if source:
            sources.add(source)
        else:
            text_only += 1
    return sources, text_only


def _payload_key(value):
    return (value["message_id"], value["kind"]) if value else None


def _cover_returns(db, actor, topic, after, roots, start):
    if not after:
        return {}
    # Compare to the cover in effect at the later of archive and rollout.
    # Editing words on an older open wait must leave the archive in place.
    rows = db.execute(
        f"WITH archives AS (SELECT a.message_id AS root,{ARCHIVE_ACT} AS id FROM json_each(:archives) roots"
        " CROSS JOIN message_acts a ON a.message_id=roots.value AND a.kind='aside' AND a.owner=:actor"
        " AND a.revision=(SELECT max(b.revision) FROM message_acts b"
        " WHERE b.message_id=a.message_id AND b.kind='aside' AND b.owner=:actor))"
        " SELECT a.message_id,a.value,a.at_ms,w.owner_id,"
        " (SELECT previous.value FROM message_acts previous WHERE previous.message_id=a.message_id"
        "  AND previous.kind='cover' AND previous.owner=''"
        "  AND previous.revision<a.revision AND (previous.id<archives.id OR previous.at_ms<=:start)"
        "  ORDER BY previous.revision DESC LIMIT 1) AS prior"
        " FROM archives CROSS JOIN message_acts a ON a.message_id=archives.root AND a.kind='cover' AND a.owner=''"
        " CROSS JOIN topics t ON t.id=a.topic_id CROSS JOIN workspaces w ON w.id=t.workspace_id"
        " WHERE a.topic_id=:topic AND t.archived=0 AND a.id>archives.id AND a.at_ms>:start"
        " AND a.revision=(SELECT max(b.revision) FROM message_acts b"
        "  WHERE b.message_id=a.message_id AND b.kind='cover' AND b.owner='')",
        {"topic": topic, "actor": actor, "archives": json.dumps(list(after)), "start": start}).fetchall()
    waiting, previews = {}, {}
    for row in rows:
        root, owner = row["message_id"], row["owner_id"]
        value = cover_values.stored_value(row["value"])
        prior = cover_values.stored_value(row["prior"]) if row["prior"] else cover_values.EMPTY_COVER
        known, known_text = _open_waits(db, actor, root, owner, prior, roots)
        sources, text_only = _open_waits(db, actor, root, owner, value, roots)
        if sources - known or text_only > known_text:
            waiting[root] = row["at_ms"]
        payload = value["payload"]
        if owner != actor or not payload or payload.get("done") or _payload_key(payload) == _payload_key(prior["payload"]):
            continue
        if cover_values.pending_preview(payload):
            previews[root] = (payload, row["at_ms"])
        else:
            waiting[root] = row["at_ms"]
    if previews:
        shipped = preview_releases(db, actor, {topic: {root: value for root, (value, _) in previews.items()}}, roots)
        waiting.update((root, stamp) for root, (_, stamp) in previews.items() if root not in shipped)
    return waiting


def archive_signals(db, actor, topic, after, context):
    """Use one projection per requested archive in the view's snapshot."""
    signals = context.setdefault("archive_signals", {})
    missing = {root: at for root, at in after.items() if root not in signals}
    if missing:
        from .stacks import StackRoots
        roots = context.setdefault("roots", StackRoots(db, actor))
        start = context.get("archive_return_start")
        if start is None:
            start = context["archive_return_start"] = _rollout_start(db)
        after_rollout = {root: max(at, start) for root, at in missing.items()}
        releases = archive_releases(db, actor, topic, after_rollout, roots)
        waits = _cover_returns(db, actor, topic, {root: at for root, at in missing.items() if root not in releases}, roots, start)
        signals.update((root, releases.get(root, (waits.get(root), None))) for root in missing)
    return signals
