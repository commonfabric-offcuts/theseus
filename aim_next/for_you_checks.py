from __future__ import annotations

"""The reader's Checking markers for For you (docs/agents.md)."""

import json

from .contract import _json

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


def wait_order(entry):
    source, wait, preview = entry
    return source["seq"], bool(wait.get("ask_id")), preview is not None
