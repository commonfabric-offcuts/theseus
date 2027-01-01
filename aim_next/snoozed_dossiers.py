"""Reader-local placement for an Ask snooze. The earliest timer owns the wake."""

from __future__ import annotations

from . import dossier_order, snoozes
from .blocking import ASK_COLUMNS
from .contract import _json
from .dossier_feed import _archived, _row_members
from .stacks import StackRoots
from .topic_reading import unread_groups
from .whispers import VISIBLE


def _placement(store, db, reader, topic, root):
    """Only a current, still-hidden aside may return a dossier."""
    if (store._act_value(db, root, "trash", reader) or {}).get("trashed"):
        return None
    prior = store._act_value(db, root, "aside", reader) or {}
    if _archived(db, reader, topic, root, prior.get("through"), {}):
        return prior if "until_ms" in prior else None
    return {}


def _timers(db, reader, topic, root, active):
    # Resolve only the reader's current timers in this topic. A join may
    # have changed the dossier of an Ask since it was snoozed.
    rows = list(db.execute(
        "SELECT " + ASK_COLUMNS + " FROM json_each(:active) s CROSS JOIN messages m ON m.id=s.key "
        "WHERE m.topic_id=:topic AND " + VISIBLE,
        {"actor": reader, "topic": topic, "active": _json(active)}))
    roots = StackRoots(db, reader)
    roots.prefetch(row["id"] for row in rows)
    return [row for row in rows if roots.root(row["id"]) == root]


def _snooze_through(store, db, reader, topic, root, message, active):
    if store._dossier_wait_kinds(db, reader, topic["id"], snoozed=active).get(root):
        return None
    groups = _json(unread_groups(db, reader, topic["id"]))
    through = message["seq"]
    for row in _row_members(db, reader, topic, [root], groups, read_stars=False):
        if row["seq"] > message["seq"] and (row["pending"] or row["marked"]):
            return None
        through = max(through, row["seq"])
    return through


def put_aside(store, db, reader, topic, message, active, kind):
    root = StackRoots(db, reader).root(message["id"])
    prior = _placement(store, db, reader, topic["id"], root)
    if prior is None:
        return  # Respect a manual archive or Trash.
    # A preview on its own keeps its existing placement. When it shares
    # a dossier with a snoozed Ask, the first of those timers wins.
    rows = _timers(db, reader, topic["id"], root, active)
    if kind != "ask" and not prior and not any(store._ask_waits(db, topic, row, reader) for row in rows):
        return
    through = _snooze_through(store, db, reader, topic, root, message, active)
    if through is None and not prior:
        return
    revision = store._act_revision(db, root, "aside", reader) + 1
    opening = db.execute("SELECT id,topic_id,seq FROM messages WHERE id=?", (root,)).fetchone()
    if through is None:
        # A replacement timer can no longer own the previous placement
        # once newer unread work needs to stay in the feed. Keep the new
        # card timer, and unhide the dossier without moving it.
        store._record_act(db, "aside", opening, reader, reader, {"through": None}, revision, order=False)
        return
    clocks = [(active[row["id"]], row["id"]) for row in rows]
    # An answered question can still own the current deadline when a
    # different pending question gets rescheduled in the same dossier.
    if prior and prior["wake_ask"] not in active:
        previous = prior["wake_ask"]
        timer = snoozes._get(db, snoozes.record_key(reader, previous))
        if timer and timer.get("ended") and timer.get("dossier") == [root, revision - 1]:
            clocks.append((timer["until_ms"], previous))
            if min(clocks)[1] != previous:
                snoozes.clear(db, reader, previous, cancel_wake=True)
    until, ask = min(clocks)
    store._clear_archive_new(db, reader, opening, through, snoozed_cards=[row["id"] for row in rows])
    store._record_act(db, "aside", opening, reader, reader,
                      {"through": through, "until_ms": until, "wake_ask": ask}, revision)
    # Keep the same ordered health queue. If the question is answered, its
    # reminder still belongs to the reader until the placement deadline.
    db.execute("UPDATE metadata SET value=json_set(value,'$.dossier',json_array(?,?)) WHERE key=?",
               (root, revision, snoozes.record_key(reader, ask)))


def wake(store, db, reader, topic, root, *, revision=None, until=None, cleared=None):
    prior = _placement(store, db, reader, topic["id"], root)
    if not prior or (until is not None and prior["until_ms"] != until):
        return False
    current = store._act_revision(db, root, "aside", reader)
    if revision is not None and current != revision:
        return False
    opening = db.execute("SELECT id,topic_id,seq FROM messages m WHERE m.id=:root AND m.topic_id=:topic AND " +
                         VISIBLE, {"root": root, "actor": reader, "topic": topic["id"]}).fetchone()
    if not opening or StackRoots(db, reader).root(root) != root:
        return False
    ask = prior["wake_ask"]
    if cleared is not None:
        active = snoozes.read(db, reader).active
        for row in _timers(db, reader, topic["id"], root, active):
            snoozes.clear(db, reader, row["id"], cancel_wake=True)
            cleared.append(row)
        reminder = snoozes._get(db, snoozes.record_key(reader, ask))
        if reminder and reminder.get("dossier") == [root, current]:
            snoozes.clear(db, reader, ask, cancel_wake=True)
    dossier_order.raise_to_top(db, reader, topic["id"], root, opening["seq"])
    store._record_act(db, "aside", opening, reader, reader, {"through": None}, current + 1, order=False)
    # An open Ask restores its own gold badge. A reminder is never a
    # personal mark, even if the question was withdrawn while asleep.
    return True
