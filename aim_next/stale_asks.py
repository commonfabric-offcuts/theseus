from __future__ import annotations

"""Reader-initiated checks that end an Ask after an hour of silence."""

from contextlib import contextmanager
from contextvars import ContextVar
import json
import sys
from heapq import nsmallest

from .contract import LIMITS, READABLE, Refusal, _identifier, _json
from .outcome_asks import record_ask
from .outcome_end import ENDED
from .query_links import query_link
from .removal import ACTIVE, value as removal_value
from .standing_conversation import is_conversation


HOUR_MS = 60 * 60 * 1000
DAY_MS = 24 * HOUR_MS
WAKE_GRACE_MS = 3 * 60 * 1000
DUE = "for_you.check_due.v1:"
DUE_END = DUE[:-1] + ";"
CLOSED = "for_you.silence_closed.v1:"
CLOSED_ROOT = "for_you.silence_closed_root.v1:"
KEPT = "message.ask_kept.v1:"
GUIDANCE = "for_you.check_guidance.v1:"
_CLOCK_STARTED = ContextVar("ask_clock_started_ms", default=None)


@contextmanager
def serving_clock(started_ms):
    token = _CLOCK_STARTED.set(started_ms)
    try:
        yield
    finally:
        _CLOCK_STARTED.reset(token)


def closure_key(ask, reader):
    return CLOSED + _json(ask) + ":" + _json(reader)


def silence_closed(db, ask, reader):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (closure_key(ask, reader),)).fetchone()
    return json.loads(row[0]) if row else None


def _guidance_key(ask, recipient):
    return GUIDANCE + _json(recipient) + ":" + ask


def save_check_guidance(db, ask, recipient, lines):
    db.execute("INSERT INTO metadata VALUES (?,?)", (_guidance_key(ask, recipient), _json(lines)))


def check_guidance(db, ask, actor):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (_guidance_key(ask, actor),)).fetchone()
    return json.loads(row[0]) if row else None


def ask_actions_available(db, actor, topic):
    return db.execute(
        "SELECT 1 FROM topics t JOIN workspaces w ON w.id=t.workspace_id "
        "JOIN actors a ON a.id=:actor AND a.enabled=1 AND a.kind='human' "
        "WHERE t.id=:topic AND NOT t.archived AND t.replaced_by IS NULL AND " + READABLE +
        " AND NOT EXISTS (SELECT 1 FROM outcome_reached WHERE workspace_id=w.id) AND NOT (" + ENDED + ")",
        {"actor": actor, "topic": topic},
    ).fetchone() is not None


def _public_check_reply(db, question, author):
    return db.execute(
        "SELECT 1 FROM messages m INDEXED BY message_reply_links "
        "WHERE m.reply_to=? AND m.author_id=? AND m.private_to IS NULL AND " + ACTIVE + " LIMIT 1",
        (question, author),
    ).fetchone() is not None


def may_check_again(db, marker, author):
    return marker.get("clock_stopped", False) or _public_check_reply(db, marker["question_id"], author)


def open_check(db, ask, author, reader, can_act):
    from .blocking import first_line
    from .for_you_checks import check_confirmations, checking_records
    from .message_edit import current_words, mark, withheld
    from .reply_passages import prefix, read

    checked = checking_records(db, reader, {ask})
    marker = checked.get(ask)
    if marker is None:
        return {"reader_id": reader, "author_id": author, "can_check": True} if can_act else None
    row = {"reader_id": reader, "author_id": author, "question_id": marker["question_id"],
           "checked_ms": marker["checked_ms"]}
    confirmation = check_confirmations(db, checked).get(ask)
    if confirmation is None:
        row["can_pull_back"] = can_act
        row["can_check"] = can_act and may_check_again(db, marker, author)
        return row
    row["confirmed_ms"], seq = confirmation
    row["can_check"] = can_act
    answer = db.execute("SELECT id FROM messages WHERE seq=?", (seq,)).fetchone()[0]
    if not withheld(answer):
        words, revision, _ = current_words(db, answer, plain=True)
        basis = read(db, answer)
        if basis:
            words = words.removeprefix(prefix(basis))
        row["reason"] = mark(answer, revision, first_line(words))
    return row


def closed_check(db, actor, ask, closed, can_act):
    from .message_edit import mark

    if not can_act or actor != closed["reader_id"]:
        return closed
    link = db.execute("SELECT value FROM ask_cover_links WHERE ask_id=? AND actor_id=?", (ask["id"], actor)).fetchone()
    labels = json.loads(link[0])["options"] if link is not None else []
    if ask["go_ahead"]:
        labels = ["Go ahead", "Don't"]
    return dict(closed, can_reply=True, options=[mark(ask["id"], 1, label) for label in labels])


def card_checks(db, actor, message, question, can_act):
    from .message_edit import withheld

    ask = message["id"]
    key = CLOSED + _json(ask) + ":"
    rows = [closed_check(db, actor, message, json.loads(value), can_act) for (value,) in db.execute(
        "SELECT value FROM metadata WHERE key>=? AND key<? ORDER BY key", (key, key[:-1] + ";"))]
    for reader in question["waiting_on"]:
        mine = can_act and actor == reader and not withheld(ask)
        row = open_check(db, ask, message["author_id"], reader, mine)
        if row is not None:
            rows.append(row)
    return rows


def cover_closures(db, actor, root, archived):
    from .blocking import first_line
    from .message_edit import current_words, revision, withheld
    from .stacks import StackRoots

    key = CLOSED_ROOT + _json(root) + ":"
    records = db.execute(
        "SELECT m.id,m.topic_id,m.go_ahead,m.sent_ms," + revision() + " AS revision,c.value "
        "FROM metadata i CROSS JOIN metadata c ON c.key=i.value "
        "JOIN messages m ON m.id=json_extract(c.value,'$.ask_id') "
        "WHERE i.key>=? AND i.key<? AND m.private_to IS NULL AND " + ACTIVE +
        " AND NOT EXISTS (SELECT 1 FROM message_withdrawals x WHERE x.message_id=m.id) "
        " ORDER BY i.key DESC", (key, key[:-1] + ";")).fetchall()
    if not records:
        return []
    roots = StackRoots(db, actor)
    rows = []
    availability = {}
    for ask in records:
        if withheld(ask["id"]) or roots.root(ask["id"]) != root:
            continue
        closed = json.loads(ask["value"])
        words = current_words(db, ask["id"], shape=first_line)[0]
        can_reply = False
        if not archived and actor == closed["reader_id"]:
            topic = ask["topic_id"]
            if topic not in availability:
                availability[topic] = ask_actions_available(db, actor, topic)
            can_reply = availability[topic]
        rows.append({"ask": dict(id=ask["id"], topic_id=ask["topic_id"], sent_ms=ask["sent_ms"],
                                 revision=ask["revision"], body=words),
                     "check": closed_check(db, actor, ask, closed, can_reply)})
    return rows


def schedule(db, ask, reader, marker, due=None):
    due = marker["checked_ms"] + HOUR_MS if due is None else due
    key = DUE + f"{due:019d}:" + marker["question_id"]
    value = dict(marker, ask_id=ask, reader=reader, due_ms=due)
    db.execute("INSERT INTO metadata VALUES (?,?)", (key, _json(value)))


def next_due(db):
    row = db.execute("SELECT key FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT 1",
                     (DUE, DUE_END)).fetchone()
    return int(row[0][len(DUE):len(DUE) + 19]) if row else None


def _ask_row(db, message_id):
    from .blocking import ASK_COLUMNS

    return db.execute("SELECT " + ASK_COLUMNS + " FROM messages m WHERE id=?", (message_id,)).fetchone()


def _due_check(store, db, entry):
    from .for_you_checks import checking_key, checking_records

    reader, ask_id = entry["reader"], entry["ask_id"]
    marker = checking_records(db, reader, {ask_id}).get(ask_id)
    if marker is None or marker["question_id"] != entry["question_id"]:
        return None
    if not db.execute("SELECT 1 FROM actors WHERE id=? AND enabled=1", (reader,)).fetchone():
        return None
    ask = _ask_row(db, ask_id)
    if ask is None:
        return None
    if _public_check_reply(db, entry["question_id"], ask["author_id"]):
        db.execute("UPDATE metadata SET value=? WHERE key=?",
                   (_json(dict(marker, clock_stopped=True)), checking_key(reader, ask_id)))
        return None
    try:
        topic = store._topic(db, reader, ask["topic_id"])
    except Refusal as error:
        if error.code != "FORBIDDEN":
            raise
        return None
    if (topic["replaced_by"] is not None or store._closed(db, topic["workspace_id"]) is not None
            or record_ask(db, ask_id, topic["workspace_id"], topic["id"])
            or not store._ask_waits(db, topic, ask, reader)):
        return None
    return ask, topic, marker


def close_check_question(store, db, topic, actor, question_id):
    question = _ask_row(db, question_id)
    if (question is None or store._question_closed(db, question_id)
            or store._withdrawal_value(db, question_id) or removal_value(db, question_id)):
        return None
    store._close_question(db, actor, topic, question, "resolved")
    if is_conversation(topic):
        db.execute("UPDATE conversation_items SET settled=1 WHERE message_id=?", (question_id,))
    return question


def _close_for_reader(store, db, topic, ask, marker, reader, now):
    from .health import HEALTH_ACTOR
    from .stacks import StackRoots

    members = set(json.loads(ask["addressees"])) - {ask["author_id"]}
    closed = {"ask_id": ask["id"], "reader_id": reader, "author_id": ask["author_id"],
              "checked_ms": marker["checked_ms"], "closed_ms": now}
    key = closure_key(ask["id"], reader)
    root = StackRoots(db, reader).root(ask["id"])
    db.execute("INSERT INTO metadata VALUES (?,?),(?,?)", (key, _json(closed),
        CLOSED_ROOT + _json(root) + f":{now:019d}:" + key, key))
    if all(silence_closed(db, ask["id"], member) for member in members):
        store._close_question(db, HEALTH_ACTOR, topic, ask, "resolved")
    else:
        store._set_linked_wait(db, reader, ask["id"], False, by=HEALTH_ACTOR)
        if is_conversation(topic):
            db.execute("DELETE FROM conversation_waits WHERE ask_id=? AND actor_id=?", (ask["id"], reader))
            store._sync_waits(db, topic, [reader])
        else:
            store._topic_ask_answered(db, topic, reader, ask)

    check = close_check_question(store, db, topic, HEALTH_ACTOR, marker["question_id"])
    store._sync_blocked_piece_for_message(db, ask["id"], now=now)
    store._sync_linked_attention(db, topic, reader)
    version = store._touch_topic(db, topic)
    store._question_changed(db, HEALTH_ACTOR, ask, version)
    if check is not None:
        store._question_changed(db, HEALTH_ACTOR, check, version)
    for member in (reader, ask["author_id"]):
        store._change(db, "actor", member, "waiting", topic["id"], version)
    _notify_asker(store, db, topic, ask, marker, reader)


def _notify_asker(store, db, topic, ask, marker, reader):
    from .health import HEALTH_ACTOR

    name = store._actor(db, reader)["name"]
    link = query_link({"topic": topic["id"], "message": ask["id"]})
    body = (f"{name}'s wait on [Ask #{ask['seq']}]({link}) closed after an hour without a reply to their check. "
            "They didn't answer, and nothing was decided. You can ask again.")
    db.execute("SAVEPOINT stale_ask_notice")
    try:
        store._publish(db, HEALTH_ACTOR, "stale-ask:" + marker["question_id"], topic["id"],
                       {"body": body, "attachments": [], "quotes": [], "addressees": [ask["author_id"]], "whisper": True},
                       topic=topic, record_only=True, private_agent_notice=True)
    except Refusal:
        db.execute("ROLLBACK TO stale_ask_notice")
    finally:
        db.execute("RELEASE stale_ask_notice")


def _host_wake_ms():
    if sys.platform != "darwin":
        return 0
    import ctypes

    # XNU returns a 64-bit user timeval for kern.waketime.
    wake = (ctypes.c_int64 * 2)()
    size = ctypes.c_size_t(ctypes.sizeof(wake))
    sysctl = ctypes.CDLL(None).sysctlbyname
    if sysctl(b"kern.waketime", ctypes.byref(wake), ctypes.byref(size), None, 0) or size.value != ctypes.sizeof(wake):
        return 0
    return wake[0] * 1000 + wake[1] // 1000


def settle_due(store, db, now):
    # Local writes can continue while the HTTP service is down.
    clock_started_ms = _CLOCK_STARTED.get()
    if clock_started_ms is None:
        return False
    # The metadata index orders the deadlines without loading the pending queue.
    rows = db.execute("SELECT key,value FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT 8",
                      (DUE, DUE + f"{now + 1:019d}")).fetchall()
    if not rows:
        return False
    available_since_ms = max(clock_started_ms, _host_wake_ms())
    for row in rows:
        entry = json.loads(row["value"])
        check = _due_check(store, db, entry)
        db.execute("DELETE FROM metadata WHERE key=?", (row["key"],))
        if check is None:
            continue
        ask, topic, marker = check
        if (entry["due_ms"] <= available_since_ms or now - entry["due_ms"] > WAKE_GRACE_MS
                or not store._health_author(db)):
            schedule(db, ask["id"], entry["reader"], marker, now + HOUR_MS)
            continue
        _close_for_reader(store, db, topic, ask, marker, entry["reader"], now)
    return True


class AskReview:
    def _view_old_asks(self, db, actor, args):
        from .blocking import first_line
        from .delivery import _now_ms
        from .for_you_checks import check_confirmations, checking_records
        from .message_edit import current_words, withheld

        recipients = args.get("recipients")
        if (not isinstance(recipients, list) or not 0 < len(recipients) <= LIMITS["recipients"]):
            raise Refusal("INVALID_ARGUMENT", "Name the people a new Ask would address")
        recipients = dict.fromkeys(_identifier(person, "person") for person in recipients)
        if self._actor_kind(db, actor) != "agent":
            return {"instance_id": self.instance_id, "items": []}
        from . import snoozes
        older_than = _now_ms() - DAY_MS

        def candidates():
            for person in recipients:
                if self._actor_kind(db, person) != "human":
                    continue
                snoozed = snoozes.read(db, person).active
                topics = db.execute(
                    "SELECT t.id,t.kind,t.workspace_id FROM topic_waiting q INDEXED BY reader_waiting "
                    "CROSS JOIN topics t ON t.id=q.topic_id CROSS JOIN workspaces w ON w.id=t.workspace_id "
                    "WHERE q.actor_id=:person AND q.archived=0 AND q.ask_message_id IS NOT NULL "
                    "AND t.replaced_by IS NULL AND " + READABLE, {"actor": actor, "person": person})
                for topic in topics:
                    if self._closed(db, topic["workspace_id"]) is not None:
                        continue
                    for ask in self._iter_waiting_asks(db, topic, person, author=actor, skip_settled=True,
                                                       before_ms=older_than, snoozed=snoozed):
                        ask_id = ask["id"]
                        if ask["private_to"] is not None or withheld(ask_id):
                            continue
                        kept = db.execute("SELECT value FROM metadata WHERE key=?", (KEPT + ask_id,)).fetchone()
                        if kept and json.loads(kept[0])["at_ms"] >= older_than:
                            continue
                        checked = checking_records(db, person, {ask_id})
                        confirmation = check_confirmations(db, checked).get(ask_id)
                        if confirmation is not None and confirmation[0] >= older_than:
                            continue
                        pending = checked.get(ask_id) if confirmation is None else None
                        yield ask, person, pending

        items = []
        for ask, person, pending in nsmallest(5, candidates(), key=lambda row: (row[0]["sent_ms"], row[0]["seq"], row[1])):
            items.append({"message_id": ask["id"], "topic_id": ask["topic_id"], "seq": ask["seq"],
                          "recipient": person, "sent_ms": ask["sent_ms"],
                          "words": current_words(db, ask["id"], shape=first_line)[0],
                          "check_id": pending["question_id"] if pending else None})
        return {"instance_id": self.instance_id, "items": items}

    def _command_message_keep_ask(self, db, actor, envelope):
        from .delivery import _now_ms

        target, args = envelope["target"], envelope["args"]
        reason = args.get("reason")
        if (set(target) != {"message_id"} or set(args) != {"reason"} or not isinstance(reason, str)
                or not reason.strip() or len(reason) > 300 or len(reason.splitlines()) != 1):
            raise Refusal("INVALID_ARGUMENT", "Name one Ask and give a one-line reason of up to 300 characters")
        identity = self._message_access(db, actor, target["message_id"])
        if identity["author_id"] != actor or self._actor_kind(db, actor) != "agent" or identity["private_to"] is not None:
            raise Refusal("FORBIDDEN", "Only an agent can keep their own public Ask")
        topic = self._topic(db, actor, identity["topic_id"])
        ask = _ask_row(db, identity["id"])
        if (ask["intent"] != "ask" or topic["replaced_by"] is not None
                or self._closed(db, topic["workspace_id"]) is not None
                or not any(self._actor_kind(db, person) == "human" and self._ask_waits(db, topic, ask, person)
                           for person in json.loads(ask["addressees"]))):
            raise Refusal("ASK_NOT_WAITING", "This Ask no longer waits on a person", recorded=False)
        now = _now_ms()
        db.execute("INSERT INTO metadata VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                   (KEPT + ask["id"], _json({"at_ms": now, "reason": reason.strip()})))
        return {"message_id": ask["id"], "kept_ms": now}, []
