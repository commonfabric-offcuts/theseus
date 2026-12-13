"""Private cutoffs for the history of each editor."""
from __future__ import annotations

from dataclasses import asdict, dataclass
import json

from .contract import _json


@dataclass(frozen=True)
class HistoryMark:
    cleared_through: int = 0
    published_through: int = 0
    revision: int = 0


def _prefix(actor):
    return "reply-draft-history:" + actor.encode("utf-8").hex().upper() + ":"


def _key(actor, source_key, topic_id):
    return _prefix(actor) + source_key.encode("utf-8").hex().upper() + ":" + topic_id


def read_mark(db, actor, source_key, topic_id):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (_key(actor, source_key, topic_id),)).fetchone()
    return HistoryMark(**json.loads(row[0])) if row else HistoryMark()


def save_mark(db, actor, source_key, topic_id, mark):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (_key(actor, source_key, topic_id), _json(asdict(mark))))


def marks_for_sources(db, actor, source_keys):
    """Read each visible source's destination marks using a range on the metadata key."""
    prefix = _prefix(actor)
    result = {}
    # hex() encodes the same UTF-8 bytes as _key. ':' and ';' bound the source's destinations.
    for row in db.execute(
            "SELECT s.value AS source_key,h.key,h.value FROM json_each(?) s CROSS JOIN metadata h"
            " ON h.key>=?||hex(s.value)||':' AND h.key<?||hex(s.value)||';'",
            (_json(list(source_keys)), prefix, prefix)):
        topic_id = row["key"].split(":", 3)[3]
        result.setdefault(row["source_key"], {})[topic_id] = HistoryMark(**json.loads(row["value"]))
    return result
