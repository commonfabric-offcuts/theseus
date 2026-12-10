from __future__ import annotations

"""The signals that can bring back a person's archived dossier."""

import json

from . import cover_values
from .delivery import _now_ms
from .source_item_covers import archive_releases, preview_releases


ARCHIVE_TIME = "coalesce(json_extract(a.value,'$.archive_boundary.at_ms'),a.at_ms)"
ARCHIVE_ACT = "coalesce(json_extract(a.value,'$.archive_boundary.id'),a.id)"
START_KEY = "quiet_archive_start_ms.733"


def archive_boundary(db, actor, root, revision):
    """The original boundary of the archive Undo is restoring."""
    return db.execute(
        f"SELECT {ARCHIVE_ACT} AS id,{ARCHIVE_TIME} AS at_ms FROM message_acts a "
        "WHERE a.message_id=? AND a.kind='aside' AND a.owner=? AND a.revision=?",
        (root, actor, revision)).fetchone()


def record_start(db):
    """The first serving process sets the rollout boundary for this authority."""
    return db.execute("INSERT OR IGNORE INTO metadata(key,value) "
                      "SELECT ?,json_array(?,coalesce(max(id),0)) FROM message_acts",
                      (START_KEY, str(_now_ms()))).rowcount == 1


def archive_start(db, context):
    if "quiet_archive_start" not in context:
        row = db.execute("SELECT value FROM metadata WHERE key=?", (START_KEY,)).fetchone()
        context["quiet_archive_start"] = tuple(map(int, json.loads(row[0]))) if row else None
    return context["quiet_archive_start"]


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


def _cover_returns(db, actor, topic, after, roots, start_ms, start_act):
    if not after:
        return {}
    # Read only the current cover and the cover in effect when this reader
    # archived. A later change to unrelated cover words must not wake it.
    rows = db.execute(
        f"WITH archives AS (SELECT a.message_id AS root,{ARCHIVE_ACT} AS id FROM json_each(:archives) roots"
        " CROSS JOIN message_acts a ON a.message_id=roots.value AND a.kind='aside' AND a.owner=:actor"
        " AND a.revision=(SELECT max(b.revision) FROM message_acts b"
        " WHERE b.message_id=a.message_id AND b.kind='aside' AND b.owner=:actor))"
        " SELECT a.message_id,a.value,a.at_ms,w.owner_id,"
        " (SELECT previous.value FROM message_acts previous WHERE previous.message_id=a.message_id"
        "  AND previous.kind='cover' AND previous.owner=''"
        "  AND (previous.id<=max(archives.id,:start_act) OR previous.at_ms<:start_ms)"
        "  ORDER BY previous.revision DESC LIMIT 1) AS prior"
        " FROM archives CROSS JOIN message_acts a ON a.message_id=archives.root AND a.kind='cover' AND a.owner=''"
        " CROSS JOIN topics t ON t.id=a.topic_id CROSS JOIN workspaces w ON w.id=t.workspace_id"
        " WHERE a.topic_id=:topic AND t.archived=0 AND a.id>max(archives.id,:start_act) AND a.at_ms>=:start_ms"
        " AND a.revision=(SELECT max(b.revision) FROM message_acts b"
        "  WHERE b.message_id=a.message_id AND b.kind='cover' AND b.owner='')",
        {"topic": topic, "actor": actor, "archives": json.dumps(list(after)),
         "start_ms": start_ms, "start_act": start_act}).fetchall()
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
    start = archive_start(db, context) if missing else None
    if start is not None:
        start_ms, start_act = start
        from .stacks import StackRoots
        roots = context.get("roots")
        if roots is None:
            roots = context["roots"] = StackRoots(db, actor)
        releases = archive_releases(db, actor, topic, {root: max(at, start_ms) for root, at in missing.items()}, roots)
        waits = _cover_returns(db, actor, topic, {root: at for root, at in missing.items() if root not in releases},
                               roots, start_ms, start_act)
        signals.update((root, releases.get(root, (waits.get(root), None))) for root in missing)
    return signals
