from __future__ import annotations

"""The reader's Checking markers for For you (docs/agents.md)."""

import json

from .contract import _json
from .questions import QUESTION_BACK
from .removal import ACTIVE

CHECKING = "for_you.checking.v1:"


def _reader_prefix(reader):
    return CHECKING + _json(reader) + ":"


def checking_key(reader, ask):
    return _reader_prefix(reader) + ask


def checking_records(db, reader, asks):
    if not asks:
        return {}
    # Seek only the actor's currently projected Ask keys, never the marker history.
    return {ask: json.loads(value) for ask, value in db.execute(
        "SELECT a.value,m.value FROM json_each(?) a CROSS JOIN metadata m ON m.key=?||a.value",
        (_json(sorted(asks)), _reader_prefix(reader)))}


def check_confirmations(db, checked):
    if not checked:
        return {}
    # Seek the first eligible reply to each current check in reply-link
    # order. Only the original asker can confirm, even after a pull-back.
    questions = {ask: marker["question_id"] for ask, marker in checked.items()}
    rows = db.execute(
        "SELECT c.key,(SELECT json_array(m.sent_ms,m.seq) FROM messages m INDEXED BY message_reply_links "
        "WHERE m.reply_to=c.value AND m.author_id=origin.author_id "
        "AND m.private_to IS NULL AND " + ACTIVE +
        " AND (m.intent IS NOT 'ask' OR NOT EXISTS (SELECT 1 FROM metadata WHERE key=?||m.id)) "
        "AND NOT EXISTS (SELECT 1 FROM conversation_takes k WHERE k.item_id=m.reply_to "
        "AND k.kind='answer' AND k.ref=m.id AND k.part=1) "
        "ORDER BY m.seq LIMIT 1) "
        "FROM json_each(?) c CROSS JOIN messages origin ON origin.id=c.key",
        (QUESTION_BACK, _json(questions)))
    return {ask: tuple(json.loads(answer)) for ask, answer in rows if answer is not None}


def pending_checks(db, reader, asks):
    if not asks:
        return set()
    prefix = _reader_prefix(reader)
    # Skip per-Ask probes when this reader has no markers. Semicolon follows
    # the prefix's final colon in SQLite's binary key order.
    if db.execute("SELECT 1 FROM metadata WHERE key>=? AND key<? LIMIT 1",
                  (prefix, prefix[:-1] + ";")).fetchone() is None:
        return set()
    checked = checking_records(db, reader, asks)
    return checked.keys() - check_confirmations(db, checked).keys()


def wait_order(entry, confirmed):
    source, wait, preview = entry
    answer = confirmed.get(wait.get("ask_id"))
    return (answer[1] if answer else source["seq"], bool(wait.get("ask_id")), preview is not None)
