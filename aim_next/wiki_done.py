"""Wiki completion receipts. Only the destination and access are live on read."""

from __future__ import annotations

import json

from . import delegation
from .contract import Refusal, _json
from .knowledge import RECALL_READABLE
from .wiki_build import _totals

PREFIX = "wiki_done.v1:"


def count(store, db, actor, wiki_id):
    wiki = store._wiki(db, actor, wiki_id)
    writer = delegation.writer_for(actor)
    if writer is not None:
        store._workspace(db, writer, wiki["workspace_id"])
    counts = _totals(db, actor, wiki)
    if not counts["pages"]:
        raise Refusal("WIKI_EMPTY", "This Wiki has no pages yet, so it can't be called done. Nothing was sent.")
    return dict(wiki_id=wiki["id"], name=wiki["name"], **counts)


def record(db, message_id, receipt):
    sent_ms = db.execute("SELECT sent_ms FROM messages WHERE id=?", (message_id,)).fetchone()[0]
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?)",
               (PREFIX + message_id, _json(dict(receipt, at_ms=sent_ms))))


# Match _wiki's current state and workspace check even when the message
# lives in a different topic or outcome. Pages without receipts never need
# to visit Knowledge. Check each distinct destination in one batch.
DESTINATIONS = """
SELECT k.id,k.workspace_id,k.topic_id
FROM knowledge_wikis k CROSS JOIN workspaces w ON w.id=k.workspace_id
WHERE k.id IN (SELECT value FROM json_each(:wikis)) AND k.state='current' AND """ + RECALL_READABLE


def enrich(db, actor, messages):
    if not messages:
        return
    keys = _json([PREFIX + mid for mid in messages])
    rows = db.execute("SELECT key,value FROM metadata WHERE key IN (SELECT value FROM json_each(?))", (keys,))
    receipts = {key[len(PREFIX):]: json.loads(value) for key, value in rows}
    if not receipts:
        return
    wikis = sorted({receipt["wiki_id"] for receipt in receipts.values()})
    visible = {wiki: dict(workspace_id=workspace, topic_id=topic) for wiki, workspace, topic in
               db.execute(DESTINATIONS, {"actor": actor, "wikis": _json(wikis)})}
    for mid, receipt in receipts.items():
        if receipt["wiki_id"] in visible:
            messages[mid]["wiki_done"] = dict(receipt, **visible[receipt["wiki_id"]])
