"""Per-reader length limits for an agent's own words."""
from __future__ import annotations

import json

from .addressing import leading_mention_end
from .contract import Refusal

LIMITS = {"brief": 600, "detailed": 1500}
PREFIX = "prose.v1:"
OVERRIDES = "agent_prose.override"


def authored_length(body):
    from .query_links import named_link_overhead
    size = len(body) - leading_mention_end(body)
    return size - named_link_overhead(body) if "](" in body else size


def reason(value):
    if not isinstance(value, str) or not value.strip():
        raise Refusal("INVALID_ARGUMENT", "Give a nonblank reason for --long")
    return value.strip()


def preference(db, actor):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (PREFIX + actor,)).fetchone()
    return "detailed" if row and row[0] == "detailed" else "brief"


def enforce(db, recipients, body, override, now):
    """Check one publication or edit, inside the effect savepoint."""
    if not recipients or (override is None and len(body) <= LIMITS["brief"]):
        return
    # Explicit addressees are bounded at 32. Resolve the preference by key
    # only for enabled people, never for the topic's subscription audience.
    people = db.execute(
        "SELECT a.name,p.value FROM actors a LEFT JOIN metadata p ON p.key=?||a.id "
        "WHERE a.kind='human' AND a.enabled=1 AND a.id IN (%s) ORDER BY a.id" %
        ",".join("?" for _ in recipients), (PREFIX, *recipients))
    strictest = None
    for name, value in people:
        if override is not None:
            record_count(db, OVERRIDES, now)
            return
        strictest = (name, "detailed" if value == "detailed" else "brief")
        if strictest[1] == "brief":
            break
    if strictest is None:
        return
    name, mode = strictest
    limit = LIMITS[mode]
    if len(body) > limit and authored_length(body) > limit:
        raise Refusal("TOO_LONG_FOR_PERSON",
                      f"Messages to {name} are capped at {limit} characters (their setting: {mode.title()}). "
                      "Put the detail on the cover or in a note and link it, or pass --long REASON.")


def record_count(db, key, now):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,json_object('count',1,'last_ms',?)) "
               "ON CONFLICT(key) DO UPDATE SET value=json_object("
               "'count',json_extract(value,'$.count')+1,'last_ms',max(json_extract(value,'$.last_ms'),?))",
               (key, now, now))


def read_count(db, key):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
    return json.loads(row[0]) if row else {"count": 0, "last_ms": None}
