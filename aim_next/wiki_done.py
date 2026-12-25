"""Wiki completion receipts. Only the destination and access are live on read."""

from __future__ import annotations

from datetime import datetime
import json
import re
from zoneinfo import ZoneInfo

from . import agent_prose, delegation, wiki_cadence
from .contract import Refusal, _json
from .knowledge import RECALL_READABLE
from .wiki_build import _totals

PREFIX = "wiki_done.v1:"


def count(store, db, actor, wiki_id):
    wiki = store._wiki(db, actor, wiki_id)
    writer = delegation.writer_for(actor)
    if writer is not None:
        store._workspace(db, writer, wiki["workspace_id"])
    counts = _totals(db, actor, wiki, writer=writer)
    if not counts["pages"]:
        raise Refusal("WIKI_EMPTY", "This Wiki has no pages yet, so it can't be called done. Nothing was sent.")
    return dict(wiki_id=wiki["id"], name=wiki["name"], **counts)


def record(db, message_id, sent_ms, receipt):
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


def _window(start_ms, end_ms, zone):
    start, end = (datetime.fromtimestamp(ms / 1000, ZoneInfo(zone)) for ms in (start_ms, end_ms))
    if start.date() != end.date():
        return f"{start:%b %-d, %-I:%M %p}–{end:%b %-d, %-I:%M %p}"
    if start.utcoffset() != end.utcoffset():
        return f"{start:%-I:%M %p %Z}–{end:%-I:%M %p %Z}"
    suffix = "" if start.hour // 12 == end.hour // 12 else start.strftime(" %p")
    return f"{start:%-I:%M}{suffix}–{end:%-I:%M %p}"


def _open_ask(store, db, actor, topic, wiki_id, mid):
    if not mid:
        return None
    # Only Core's own scheduled receipt for this Wiki can authorize retiring
    # another keeper's wait. A message id in the schedule alone is insufficient.
    row = db.execute(
        "SELECT m.id,m.topic_id,m.seq,m.author_id,m.intent,m.addressees,m.private_to "
        "FROM messages m JOIN ask_cover_links l ON l.ask_id=m.id AND l.root_id=m.id "
        "JOIN metadata r ON r.key=? WHERE m.id=? AND m.topic_id=? AND l.actor_id=? AND l.active=1 "
        "AND json_extract(r.value,'$.scheduled')=1 AND json_extract(r.value,'$.wiki_id')=?",
        (PREFIX + mid, mid, topic["id"], topic["owner_id"], wiki_id)).fetchone()
    question = row and store._question_value(db, actor, mid)
    return row if question and topic["owner_id"] in question["waiting_on"] else None


def completion_ask(store, db, actor, topic, wiki, tell, end_ms, counts):
    """Publish or revise one owner Ask in the same transaction as wiki.ran."""
    from .message_edit import current_words

    wiki_id, owner = wiki["id"], topic["owner_id"]
    state = wiki_cadence.read_state(db, wiki_id)
    mid = state.get("completion_ask_id")
    try:
        receipt = dict(count(store, db, actor, wiki_id), scheduled=True, keeper_id=actor, question_counts=counts)
    except Refusal as error:
        if error.code != "WIKI_EMPTY":
            raise
        # Keep the scheduler's completion time, but never claim that a Wiki
        # without a readable page is ready or manufacture a done receipt.
        return store._wiki_changed(db, topic, wiki_id)
    zone = state.get("schedule", {}).get("timezone", wiki_cadence.PACIFIC)
    window = _window(tell["told_ms"], end_ms, zone)
    title = " ".join(wiki["name"].split())
    escaped = re.sub(r'([\\`*_[\]<>~:/?#@-])', r'\\\1', title)
    # Markdown escapes can double a valid 500-character name. The receipt
    # retains the full name even when the generated summary needs shortening.
    suffix = f" is ready.** Ran {window}."
    room = agent_prose.LIMITS["brief"] - len("**") - len(suffix)
    if len(escaped) > room:
        escaped = escaped[:room - 1].rstrip(" \\") + "…"
    body = f"**{escaped}{suffix}"
    options = ["Looks right", "Needs changes"]
    if receipt["proposed"]:
        options.insert(0, "Review proposals")
    question = dict(actor_id=owner, text=body,
                    options=options, default="Looks right", reason=None)
    operation = f"wiki-ran-ask:{wiki_id}:{tell['told_ms']}"
    previous = _open_ask(store, db, actor, topic, wiki_id, mid)
    if previous and previous["author_id"] == actor:
        _, revision, _ = current_words(db, mid, plain=True)
        result, affected = store._command_message_edit(db, actor, {
            "operation_id": operation, "target": {"message_id": mid}, "args": {"body": body},
            "expected": {"message_revision": revision},
        }, completion_question=question)
        db.execute("UPDATE metadata SET value=? WHERE key=?",
                   (_json(dict(receipt, at_ms=result["edited_ms"])), PREFIX + mid))
        version, changes = store._wiki_changed(db, topic, wiki_id)
        return version, affected + changes

    retired = []
    if previous:
        # The system that issued the scheduled Tell retires only its managed
        # wait. Neither keeper writes as the other. Publication can still roll
        # back the withdrawal together with the rest of this run.
        from .health import HEALTH_ACTOR
        _, retired = store._record_withdrawal(db, HEALTH_ACTOR, topic, previous)
    snapshot = store._writing(dict(body=body, intent="ask", addressees=[owner],
                                   divergence_reason="A scheduled Wiki run is ready for review.",
                                   ask_wait=dict(root_id=None, cover_revision=0, questions=[question])))
    result, affected = store._publish(db, actor, operation, topic["id"], snapshot, wiki_receipt=receipt)
    wiki_cadence._save(db, wiki_id, state, dict(state, completion_ask_id=result["message_id"]))
    version = result["topic"]["version"]
    store._signal_wiki_record(db, topic, wiki_id, version)
    return version, retired + affected
