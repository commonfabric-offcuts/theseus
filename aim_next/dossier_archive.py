from __future__ import annotations

"""The signals that can bring back a person's archived dossier."""

import json

from . import cover_values
from .source_item_covers import archive_releases, preview_releases


def _wait_key(wait, owner):
    source = wait.get("ask_id") or wait.get("message_id") or wait["text"]
    return wait.get("actor_id") or owner, source


def _payload_key(value):
    return (value["message_id"], value["kind"]) if value else None


def _cover_returns(db, actor, topic, after, roots):
    if not after:
        return {}
    # Read only the current cover and the cover in effect when this reader
    # archived. A later change to unrelated cover words must not wake it.
    rows = db.execute(
        "WITH archives AS (SELECT a.message_id AS root,a.id FROM json_each(:archives) roots"
        " CROSS JOIN message_acts a ON a.message_id=roots.value AND a.kind='aside' AND a.owner=:actor"
        " AND a.revision=(SELECT max(b.revision) FROM message_acts b"
        " WHERE b.message_id=a.message_id AND b.kind='aside' AND b.owner=:actor))"
        " SELECT a.message_id,a.value,a.at_ms,w.owner_id,"
        " (SELECT previous.value FROM message_acts previous WHERE previous.message_id=a.message_id"
        "  AND previous.kind='cover' AND previous.owner='' AND previous.id<archives.id"
        "  ORDER BY previous.revision DESC LIMIT 1) AS prior"
        " FROM archives CROSS JOIN message_acts a ON a.message_id=archives.root AND a.kind='cover' AND a.owner=''"
        " CROSS JOIN topics t ON t.id=a.topic_id CROSS JOIN workspaces w ON w.id=t.workspace_id"
        " WHERE a.topic_id=:topic AND t.archived=0 AND a.id>archives.id"
        " AND a.revision=(SELECT max(b.revision) FROM message_acts b"
        "  WHERE b.message_id=a.message_id AND b.kind='cover' AND b.owner='')",
        {"topic": topic, "actor": actor, "archives": json.dumps(list(after))}).fetchall()
    waiting, previews = {}, {}
    for row in rows:
        root, owner = row["message_id"], row["owner_id"]
        value = cover_values.stored_value(row["value"])
        prior = cover_values.stored_value(row["prior"]) if row["prior"] else cover_values.EMPTY_COVER
        known = {_wait_key(wait, owner) for wait in prior["waiting"]}
        payload = value["payload"]
        preview = cover_values.pending_preview(payload)
        if any((key := _wait_key(wait, owner))[0] == actor and key not in known and
               not (preview and cover_values.preview_wait(wait, payload, root, owner)) and
               (not wait.get("ask_id") or roots.root(wait["ask_id"]) == root) and
               cover_values.cover_wait_open(db, wait) for wait in value["waiting"]):
            waiting[root] = row["at_ms"]
        if owner != actor or not payload or payload.get("done") or _payload_key(payload) == _payload_key(prior["payload"]):
            continue
        if preview:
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
        releases = archive_releases(db, actor, topic, missing, roots)
        waits = _cover_returns(db, actor, topic, {root: at for root, at in missing.items() if root not in releases}, roots)
        signals.update((root, releases.get(root, (waits.get(root), None))) for root in missing)
    return signals
