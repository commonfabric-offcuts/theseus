from __future__ import annotations

"""Per-reader Ask and deliverable timers. The underlying wait remains authoritative."""

import json
from typing import NamedTuple

from .people import reader_title
from .contract import READABLE, Refusal, _json, _prefix
from .delivery import _now_ms

RECORD = "ask.snooze.v1:"
DUE = "ask.snooze_due.v1:"
YEAR_MS = 365 * 86400000
MAX_ACTIVE = 200


def record_key(reader, message):
    return f"{RECORD}{reader}:{message}"


def _due(reader, message, until):
    return f"{DUE}{until:019d}:{reader}:{message}"


def _get(db, key):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
    return json.loads(row[0]) if row else None


class Timers(NamedTuple):
    human: bool
    active: dict
    woken: dict
    reminders: int = 0


def read(db, reader, *, now=None):
    """One primary-key range per reader. Message IDs are generated without colons."""
    if now is None:
        now = _now_ms()
    prefix = record_key(reader, "")
    active, woken, reminders = {}, {}, 0
    # Combine the rail's actor-kind lookup with the timer range. The LEFT JOIN
    # keeps the actor even when no timers exist, without a second statement.
    human = False
    for kind, key, value in db.execute(
            "SELECT a.kind,key,value FROM actors a LEFT JOIN metadata ON key>=? AND key<? WHERE a.id=?",
            (prefix, prefix[:-1] + ";", reader)):
        human = kind == "human"
        if key is None:
            continue
        message = key[len(prefix):]
        if ":" in message:  # A different actor ID can extend this prefix.
            continue
        timer = json.loads(value)
        if timer["until_ms"] > now:
            if timer.get("ended"):
                reminders += 1
            else:
                active[message] = timer["until_ms"]
        elif "woke_ms" in timer:
            woken[message] = {"until_ms": timer["until_ms"], "woke_ms": timer["woke_ms"]}
    return Timers(human, active, woken, reminders)


def for_pairs(db, pairs):
    """Fetch timers for a bounded page of (reader, Ask) pairs by exact key."""
    keys = {record_key(reader, ask): (reader, ask) for reader, ask in pairs}
    if not keys:
        return
    for key, until, woke in db.execute(
            "SELECT key,json_extract(value,'$.until_ms'),json_extract(value,'$.woke_ms') FROM metadata "
            "WHERE key IN (SELECT value FROM json_each(?)) AND json_extract(value,'$.ended') IS NULL", (_json(list(keys)),)):
        yield keys[key], until, woke


def badges(db, pairs):
    now = _now_ms()
    return {pair: until for pair, until, _ in for_pairs(db, pairs) if until > now}


def clear(db, reader, message, *, if_until_ms=None, cancel_wake=False):
    key = record_key(reader, message)
    old = _get(db, key)
    if old is None:
        return False
    if if_until_ms is not None and (old["until_ms"] != if_until_ms or "woke_ms" in old or if_until_ms <= _now_ms()):
        raise Refusal("SNOOZE_CHANGED", "This snooze changed. Check the current timer in For you.")
    if "woke_ms" in old:
        from . import owner_signal
        owner_signal.cancel_ask(db, reader, message, old["woke_ms"])
    keep = not cancel_wake and "dossier" in old and "woke_ms" not in old
    if keep:
        root, revision = old["dossier"]
        latest = db.execute("SELECT max(revision) FROM message_acts WHERE message_id=? AND kind='aside' AND owner=?",
                            (root, reader)).fetchone()[0]
        keep = revision == latest
    if keep:
        # Settlement removes the waiting card, not the reader's reminder.
        # Retain one deadline in the existing bounded reader/health indexes.
        db.execute("UPDATE metadata SET value=? WHERE key=?", (_json(dict(old, ended=True)), key))
    else:
        db.execute("DELETE FROM metadata WHERE key IN (?,?)", (key, _due(reader, message, old["until_ms"])))
    return True


def clear_topic(db, reader, topic):
    """Drop even unlinked timers when every wait in a topic ends for a reader."""
    prefix = record_key(reader, "")
    rows = db.execute(
        "SELECT m.id FROM metadata z CROSS JOIN messages m ON m.id=substr(z.key,?) "
        "WHERE z.key>=? AND z.key<? AND m.topic_id=?",
        (len(prefix) + 1, prefix, prefix[:-1] + ";", topic)).fetchall()
    for (message,) in rows:
        clear(db, reader, message)


def _changed(store, db, reader, topic, message, siblings=()):
    version = store._touch_topic(db, topic)
    store._question_changed(db, reader, message, version)
    for other in siblings:
        if other["id"] != message["id"]:
            store._question_changed(db, reader, other, version)
    store._change(db, "actor", reader, "waiting", topic["id"], version)
    return [{"kind": "topic", "id": topic["id"], "version": version}]


def set_timer(store, db, reader, envelope, *, remove=False):
    from . import owner_signal, snoozed_dossiers
    from .stacks import StackRoots

    args = envelope["args"]
    if remove:
        guard = args.get("if_until_ms")
        revision = args.get("if_aside_revision")
        if args and (set(args) - {"if_until_ms", "if_aside_revision"} or type(guard) is not int or guard <= 0
                     or "if_aside_revision" in args and (type(revision) is not int or revision <= 0)):
            raise Refusal("INVALID_ARGUMENT", "Wake takes an optional positive deadline in milliseconds")
    elif set(args) != {"until_ms"}:
        raise Refusal("INVALID_ARGUMENT", "Name a single snooze deadline")
    if store._actor_kind(db, reader) != "human":
        raise Refusal("NOT_WAITING", "Only a person can snooze a waiting card")
    message = store._reacted_message(db, reader, envelope["target"])
    ask = message["id"]
    topic = store._topic(db, reader, message["topic_id"])
    siblings = []
    result = {"message_id": ask, "changed": True}
    if remove:
        if revision is not None:
            # The rail names a dossier, including when its Ask has ended.
            if guard <= _now_ms() or not snoozed_dossiers.wake(
                    store, db, reader, topic, ask, revision=revision, until=guard, cleared=siblings):
                raise Refusal("SNOOZE_CHANGED", "This dossier changed. Check the current snoozes.")
        else:
            if not clear(db, reader, ask, if_until_ms=guard, cancel_wake=True):
                return dict(result, changed=False), []
            snoozed_dossiers.wake(store, db, reader, topic, StackRoots(db, reader).root(ask), cleared=siblings)
    else:
        now, until = _now_ms(), args["until_ms"]
        if type(until) is not int or not now < until <= now + YEAR_MS:
            raise Refusal("INVALID_ARGUMENT", "Choose a future time within 365 days")
        kind = store._snooze_wait_kind(db, topic, message, reader)
        if not kind:
            raise Refusal("NOT_WAITING", "This card is not waiting on you")
        timers = read(db, reader, now=now)
        if ask not in timers.active and len(timers.active) + timers.reminders >= MAX_ACTIVE:
            raise Refusal("TOO_MANY_SNOOZES", "Wake a card before snoozing another")
        clear(db, reader, ask, cancel_wake=True)
        if ask not in timers.woken:
            owner_signal.cancel_ask(db, reader, ask, None)
        db.executemany("INSERT INTO metadata(key,value) VALUES (?,?)", [
            (record_key(reader, ask), _json({"until_ms": until, "at_ms": now})),
            (_due(reader, ask, until), _json([reader, ask])),
        ])
        if kind == "ask" or timers.active:
            snoozed_dossiers.put_aside(store, db, reader, topic, message, {**timers.active, ask: until}, kind)
        result["until_ms"] = until
    return result, _changed(store, db, reader, topic, message, siblings)


def next_due(db):
    row = db.execute("SELECT key FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT 1",
                     (DUE, DUE[:-1] + ";")).fetchone()
    return int(row[0][len(DUE):len(DUE) + 19]) if row else None


def settle_due(store, db, now):
    from . import owner_signal, snoozed_dossiers

    rows = db.execute("SELECT key,value FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT 8",
                      (DUE, DUE + f"{now + 1:019d}")).fetchall()
    for due, value in rows:
        db.execute("DELETE FROM metadata WHERE key=?", (due,))
        reader, ask = json.loads(value)
        key = record_key(reader, ask)
        timer = _get(db, key)
        if not timer or "woke_ms" in timer or due != _due(reader, ask, timer["until_ms"]):
            continue
        message = db.execute("SELECT id,topic_id,seq,author_id,private_to,addressees,go_ahead,intent,sent_ms "
                             "FROM messages WHERE id=?", (ask,)).fetchone()
        topic = message and db.execute(
            "SELECT t.* FROM topics t JOIN workspaces w ON w.id=t.workspace_id WHERE t.id=:topic AND " + READABLE,
            {"actor": reader, "topic": message["topic_id"]}).fetchone()
        if topic and "dossier" in timer:
            root, revision = timer["dossier"]
            snoozed_dossiers.wake(store, db, reader, topic, root, revision=revision)
        kind = store._snooze_wait_kind(db, topic, message, reader) if topic and not timer.get("ended") else None
        if kind is None:
            db.execute("DELETE FROM metadata WHERE key=?", (key,))
            continue
        db.execute("UPDATE metadata SET value=? WHERE key=?", (_json(dict(timer, woke_ms=now)), key))
        owner_signal.record_ask(db, topic["id"], ask, message["author_id"], [reader], now,
                                db_path=store.path, instance_id=store.instance_id, wake=True, wait_kind=kind)
        _changed(store, db, reader, topic, message)
    return bool(rows)


def section(store, db, reader, active, workspaces_json, excluded_workspace, routes):
    from .blocking import ASK_COLUMNS, first_line
    from .dossier_feed import VisibleWaitDossiers
    from .message_edit import withheld, words
    from .removal import ACTIVE
    from .whispers import VISIBLE

    items, count = [], 0
    if active:
        visibility = VisibleWaitDossiers(db, reader, include_snoozed=True)
        payloads = store._payload_waits(db, reader, active)
        rows = db.execute(
            "SELECT " + ASK_COLUMNS + ",t.workspace_id,t.kind AS topic_kind,substr(CAST(t.title AS BLOB),1,1025) AS title,"
            + words("m", chars=512, plain=True) + " AS line FROM json_each(:active) s "
            "CROSS JOIN messages m ON m.id=s.key CROSS JOIN topics t ON t.id=m.topic_id "
            "CROSS JOIN workspaces w ON w.id=t.workspace_id WHERE t.archived=0 AND t.replaced_by IS NULL "
            "AND (:workspaces IS NULL OR t.workspace_id IN (SELECT value FROM json_each(:workspaces))) "
            "AND t.workspace_id IS NOT :excluded AND "
            + READABLE + " AND " + VISIBLE + " AND " + ACTIVE + " ORDER BY s.value,m.seq",
            {"active": _json(active), "actor": reader, "workspaces": workspaces_json, "excluded": excluded_workspace})
        for row in rows:
            ask, topic, outcome = row["id"], row["topic_id"], row["workspace_id"]
            payload = payloads.get(ask)
            if not payload and row["intent"] != "ask":
                continue
            # Only an open question for this reader can bypass Unfollow.
            # Resolve ambiguous sources only, without rereading ordinary timers.
            ask_id = None if payload else ask
            if payload and row["intent"] == "ask" and outcome in routes.quiet:
                place = {"id": topic, "workspace_id": outcome, "kind": row["topic_kind"]}
                if store._ask_waits(db, place, row, reader):
                    ask_id = ask
            if withheld(ask) or not routes.shows(outcome, ask_id) or not visibility.includes(topic, ask):
                continue
            count += 1
            if len(items) < 50:
                item = dict(message_id=ask, topic_id=topic, workspace_id=outcome, asked_by=row["author_id"],
                            topic_title=reader_title(db, reader, outcome, topic, _prefix(row["title"])[0], preview=True),
                            until_ms=active[ask])
                if payload:
                    item.update(kind="preview", line=payload["text"])
                else:
                    item["line"] = first_line(row["line"])
                items.append(item)
    return {"count": count, "items": items}
