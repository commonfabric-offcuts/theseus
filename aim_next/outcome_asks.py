from __future__ import annotations

"""Held asks (6.6 of the outcome-page plan; docs/targets.md).

An ask that an open record still needs stays waiting after its reader writes in
the topic: a target wording still proposed to the owner (D8), or an open entry
of an owner-gated stage (D24). A reply leaves a record-owned Ask open.
The target or stage decision clears the wait that belongs to that record.
"""

import json
from contextlib import contextmanager
from contextvars import ContextVar

from .standing_conversation import is_conversation

_RECORD_STAGE_LIMIT = 8192
_RECORD_TARGET_LIMIT = 1024
_record_asks_read = ContextVar("record_asks_read", default=None)



def held_ask(db, topic_id, writer):
    """The id of an ask in topic_id to writer that an open record still needs, or None."""
    selected = _record_asks_read.get()
    if selected is None or selected.db is not db:
        return _held_ask(db, topic_id, writer)
    key = (topic_id, writer)
    if key not in selected.held:
        selected.held[key] = _held_ask(db, topic_id, writer)
    return selected.held[key]


# Dossiers and their records stay in the same outcome when moved.
_HELD_ASKS = (
    "SELECT r.ask_message_id,0 AS priority FROM topics t "
    "CROSS JOIN outcome_target_revisions r ON r.workspace_id=t.workspace_id "
    "CROSS JOIN messages m ON m.id=r.ask_message_id WHERE {topics} AND m.topic_id=t.id AND r.outcome IS NULL "
    "UNION ALL SELECT e.ask_message_id,1 AS priority FROM topics t "
    "CROSS JOIN pipeline_stage_entries e INDEXED BY open_entries ON e.workspace_id=t.workspace_id "
    "CROSS JOIN messages m ON m.id=e.ask_message_id WHERE {topics} AND m.topic_id=t.id AND e.left_ms IS NULL "
    "ORDER BY priority,ask_message_id"
)


def held_ask_ids(db, topics, writer):
    """Select the same first eligible record per topic as held_ask, including untimed competitors."""
    if not topics:
        return set()
    query = _HELD_ASKS.format(topics="t.id IN (SELECT value FROM json_each(:topics))")
    held = {}
    for topic, mid, addressees in db.execute(
            "SELECT m.topic_id,m.id,m.addressees FROM (" + query + ") q CROSS JOIN messages m ON m.id=q.ask_message_id "
            "WHERE NOT EXISTS (SELECT 1 FROM message_withdrawals WHERE message_id=m.id) "
            "AND NOT EXISTS (SELECT 1 FROM message_removals WHERE message_id=m.id) "
            "ORDER BY q.priority,m.id", {"topics": json.dumps(sorted(topics))}):
        if writer in json.loads(addressees):
            held.setdefault(topic, mid)
    return set(held.values())


def _held_ask(db, topic_id, writer):
    rows = db.execute(_HELD_ASKS.format(topics="t.id=:topic"), {"topic": topic_id}).fetchall()
    for message_id, _ in rows:
        addressees = db.execute("SELECT addressees FROM messages WHERE id=?", (message_id,)).fetchone()[0]
        if writer in json.loads(addressees) and db.execute(
                "SELECT 1 FROM message_withdrawals WHERE message_id=? UNION ALL SELECT 1 FROM message_removals WHERE message_id=?", (message_id, message_id)).fetchone() is None:
            return message_id
    return None


def _stage_asks(filter_sql="", *, columns="ask_message_id", scope="workspace_id=:workspace"):
    # Both existing indexes start with the stage entry's outcome. An entry
    # keeps the piece's outcome even if the dossier moves away from its Ask.
    return (
        f"SELECT {columns} FROM pipeline_stage_entries INDEXED BY open_entries "
        f"WHERE {scope} AND left_ms IS NULL " + filter_sql +
        f" UNION ALL SELECT {columns} FROM pipeline_stage_entries INDEXED BY stage_history "
        f"WHERE {scope} AND left_ms IS NOT NULL " + filter_sql
    )


_RECORD_STAGE_ROWS = _stage_asks("AND ask_message_id IS NOT NULL")
_RECORD_TARGET_ROWS = (
    "SELECT ask_message_id FROM outcome_target_revisions "
    "WHERE workspace_id=:workspace AND ask_message_id IS NOT NULL"
)


class _RecordAskRead:
    def __init__(self, db):
        self.db = db
        self.by_workspace = {}
        self.held = {}

    def receipts(self, workspace_id):
        if workspace_id not in self.by_workspace:
            # Bound the Ask rows we retain, even when most of the history has no Ask.
            stages = self.db.execute(
                _RECORD_STAGE_ROWS + " LIMIT :limit",
                {"workspace": workspace_id, "limit": _RECORD_STAGE_LIMIT + 1},
            ).fetchall()
            targets = self.db.execute(
                _RECORD_TARGET_ROWS + " LIMIT :limit",
                {"workspace": workspace_id, "limit": _RECORD_TARGET_LIMIT + 1},
            ).fetchall()
            self.by_workspace[workspace_id] = (
                {row[0] for row in stages + targets}
                if len(stages) <= _RECORD_STAGE_LIMIT and len(targets) <= _RECORD_TARGET_LIMIT else None
            )
        return self.by_workspace[workspace_id]


@contextmanager
def record_asks_read(db):
    """Share receipt and held Ask lookups only within this read phase."""
    selected = _record_asks_read.get()
    if selected is not None and selected.db is db:
        yield
        return
    token = _record_asks_read.set(_RecordAskRead(db))
    try:
        yield
    finally:
        _record_asks_read.reset(token)


_RECORD_ASK = (
    "SELECT 1 FROM outcome_target_revisions WHERE workspace_id=:workspace AND ask_message_id=:ask "
    "UNION ALL " + _stage_asks("AND ask_message_id=:ask") + " LIMIT 1"
)


def record_ask_ids(db, workspaces):
    """The record_ask test for a batch of {ask ID: outcome ID}."""
    if not workspaces:
        return set()
    if len(workspaces) > len(set(workspaces.values())):
        # Stage history is indexed by outcome, not by Ask. Walk each
        # outcome's ranges once even if the reader has several inboxes.
        # An Ask can move between outcomes, so verify the exact pair too.
        scope = "workspace_id IN (SELECT value FROM json_each(:asks))"
        match = "AND ask_message_id IN (SELECT key FROM json_each(:asks))"
        columns = "ask_message_id,workspace_id"
        rows = db.execute(
            f"SELECT {columns} FROM outcome_target_revisions WHERE {scope} {match} UNION ALL "
            + _stage_asks(match, columns=columns, scope=scope), {"asks": json.dumps(workspaces)})
        return {mid for mid, workspace in rows if workspaces.get(mid) == workspace}
    receipt = _RECORD_ASK.replace(":workspace", "candidate.value").replace(":ask", "candidate.key")
    return {mid for (mid,) in db.execute(
        "SELECT candidate.key FROM json_each(?) candidate WHERE EXISTS (" + receipt + ")",
        (json.dumps(workspaces),))}


def record_ask(db, message_id, workspace_id, topic_id):
    """Whether a record names message_id as its ask, open or settled: a target wording's (D8) or an
    owner-gated stage entry's (D24). Its record answers it, so a thumbs-up never does (item 239).

    Scope to the outcome because a piece can move away from its earlier Ask's topic.
    """
    selected = _record_asks_read.get()
    if selected is not None and selected.db is db:
        receipts = selected.receipts(workspace_id)
        if receipts is not None:
            return message_id in receipts
    return db.execute(_RECORD_ASK, {"workspace": workspace_id, "ask": message_id}).fetchone() is not None


def release_held(store, db, message_id):
    """Release a record-owned Ask and keep the other waits in its topic."""
    for link in db.execute("SELECT actor_id FROM ask_cover_links WHERE ask_id=? AND active=1", (message_id,)).fetchall():
        store._set_linked_wait(db, link["actor_id"], message_id, False)
    topic = db.execute("SELECT t.* FROM messages m JOIN topics t ON t.id=m.topic_id WHERE m.id=?", (message_id,)).fetchone()
    if topic is None:
        return
    topic_id = topic["id"]
    if is_conversation(topic):
        actors = [row["actor_id"] for row in db.execute("SELECT actor_id FROM conversation_waits WHERE ask_id=?", (message_id,))]
        db.execute("DELETE FROM conversation_waits WHERE ask_id=?", (message_id,))
        store._sync_waits(db, topic, actors)
    else:
        rows = db.execute("SELECT actor_id,said FROM topic_waiting WHERE topic_id=? AND ask_message_id=?",
                          (topic_id, message_id)).fetchall()
        actors = [row["actor_id"] for row in rows]
        for row in rows:
            actor = row["actor_id"]
            still = held_ask(db, topic_id, actor)
            if still is not None:
                # Keep the existing priority of a proposal or stage that still needs a decision.
                db.execute("UPDATE topic_waiting SET ask_message_id=?,state_ms=(SELECT sent_ms FROM messages WHERE id=?) "
                           "WHERE topic_id=? AND actor_id=?", (still, still, topic_id, actor))
            else:
                # A record can have moved this pointer past an older Ask. Find
                # its replacement in this recipient's indexed topic history.
                following = store._next_open_ask(db, topic, actor, 0)
                if following is not None:
                    store._wait_from(db, topic, actor, following)
                elif row["said"]:
                    db.execute("UPDATE topic_waiting SET ask_message_id=NULL WHERE topic_id=? AND actor_id=?", (topic_id, actor))
                else:
                    db.execute("DELETE FROM topic_waiting WHERE topic_id=? AND actor_id=?", (topic_id, actor))
            store._sync_linked_attention(db, topic, actor)
    if actors:
        from . import snoozes
        version = store._touch_topic(db, topic)
        for actor in actors:
            # A record-owned Ask need not have a linked cover.
            snoozes.clear(db, actor, message_id)
            store._change(db, "actor", actor, "waiting", topic_id, version)
    store._sync_blocked_piece_for_message(db, message_id)
