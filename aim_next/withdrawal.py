from __future__ import annotations

"""Asker withdrawal and system retirement of a replaced scheduled Wiki Ask."""

import json

from .contract import Refusal
from .delivery import _now_ms

# Match the Feed's viewer-specific title rule in the existing opening reads.
# Only the reader's own Asks need a lookup by the withdrawal primary key.
OWN_WITHDRAWN_ASK = ("CASE WHEN m.author_id=:actor AND m.intent='ask' THEN "
                     "EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id=m.id) ELSE 0 END")

WITHDRAWAL_SCHEMA = [
    "CREATE TABLE message_withdrawals (message_id TEXT PRIMARY KEY REFERENCES messages(id), "
    "by TEXT NOT NULL REFERENCES actors(id), at_ms INTEGER NOT NULL)",
    "CREATE TRIGGER withdrawals_stay_u BEFORE UPDATE ON message_withdrawals BEGIN SELECT RAISE(ABORT, 'immutable withdrawal'); END",
    "CREATE TRIGGER withdrawals_stay_d BEFORE DELETE ON message_withdrawals BEGIN SELECT RAISE(ABORT, 'immutable withdrawal'); END",
]
WITHDRAWAL_DOWN = ("DROP TABLE message_withdrawals",)
WITHDRAWAL_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM message_withdrawals)"


def dossier_excerpt_sql():
    """The archive, tagged and Trash lists use this excerpt only as a fallback title."""
    from .message_edit import words
    return "CASE WHEN " + OWN_WITHDRAWN_ASK + " THEN '' ELSE " + words("m", chars=160) + " END"


def withdrawn(db, message_id):
    row = db.execute("SELECT by,at_ms FROM message_withdrawals WHERE message_id=?", (message_id,)).fetchone()
    if not row:
        return None
    values = {message_id: dict(row)}
    _mark_replaced(db, values)
    return values[message_id]


def _mark_replaced(db, values):
    # No lookup for ordinary withdrawals. Batch the system receipts for a page.
    from .health import HEALTH_ACTOR
    system = [mid for mid, value in values.items() if value["by"] == HEALTH_ACTOR]
    if system:
        from .wiki_done import PREFIX
        keys = json.dumps([PREFIX + mid for mid in system])
        for key, in db.execute("SELECT key FROM metadata WHERE key IN (SELECT value FROM json_each(?)) "
                               "AND json_extract(value,'$.scheduled')=1", (keys,)):
            values[key[len(PREFIX):]]["note"] = "Replaced by the newer run"


class Withdrawal:
    def _withdrawal_value(self, db, message_id):
        return withdrawn(db, message_id)

    def _command_message_withdraw(self, db, actor, envelope):
        if set(envelope["target"]) != {"message_id"} or envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Withdraw one question, without changing its words")
        # Same author/read/open-outcome authority as editing, for people and agents.
        message = self._editable(db, actor, envelope["target"]["message_id"], people=False)
        # _editable has already checked canonical source reach, authorship and
        # the open outcome. Wait routing needs no words or attachment metadata.
        ask = db.execute("SELECT id,topic_id,seq,author_id,intent,addressees,private_to FROM messages WHERE id=?",
                         (message["id"],)).fetchone()
        if ask["intent"] != "ask" or ask["private_to"] is not None:
            raise Refusal("NOT_A_QUESTION", "Only a question can be withdrawn")
        existing = withdrawn(db, ask["id"])
        if existing is not None:
            return dict(message_id=ask["id"], topic_id=ask["topic_id"], withdrawal=existing, changed=False), []
        topic = self._topic(db, actor, ask["topic_id"])
        return self._record_withdrawal(db, actor, topic, ask)

    def _record_withdrawal(self, db, actor, topic, ask, *, expired_at_ms=None):
        """Apply an authorized withdrawal, including every linked wait and projection."""
        from .standing_conversation import is_conversation

        # When Core retires a verified scheduled question, its former author
        # might no longer have access. Notify only the remaining readers.
        automatic = expired_at_ms is not None
        value = {"by": actor, "at_ms": expired_at_ms if automatic else _now_ms()}
        db.execute("INSERT INTO message_withdrawals VALUES (?,?,?)", (ask["id"], actor, value["at_ms"]))
        members = [member for member in json.loads(ask["addressees"]) if member != actor]
        affected = []
        for member in members:
            affected.extend(self._set_linked_wait(db, member, ask["id"], False, by=actor, notify_writer=not automatic))
        if is_conversation(topic):
            db.execute("DELETE FROM conversation_waits WHERE ask_id=?", (ask["id"],))
            self._sync_waits(db, topic, members)
        else:
            for member in members:
                self._topic_ask_answered(db, topic, member, ask)
                self._sync_linked_attention(db, topic, member)
        version = self._touch_topic(db, topic)
        self._sync_blocked_piece_for_message(db, ask["id"], now=value["at_ms"])
        for reader in self._message_readers(db, ask, None if automatic else actor):
            if reader is not None:
                self._change(db, "actor", reader, "withdrawal", ask["id"], 1)
        for member in members:
            self._change(db, "actor", member, "waiting", topic["id"], version)
        result = dict(message_id=ask["id"], topic_id=ask["topic_id"], withdrawal=value, changed=True)
        return result, affected + [{"kind": "topic", "id": topic["id"], "version": version}]

    def _withdrawal_fields(self, db, items):
        ids = [item["id"] for item in items]
        if not ids:
            return
        values = {row["message_id"]: {"by": row["by"], "at_ms": row["at_ms"]} for row in db.execute(
            "SELECT * FROM message_withdrawals WHERE message_id IN (%s)" % ",".join("?" * len(ids)), ids)}
        _mark_replaced(db, values)
        for item in items:
            item["withdrawal"] = values.get(item["id"])
