from __future__ import annotations

"""Private, local-only reminder review. No message text is an instruction."""

import json
import re
import uuid

from . import action_schedules, delivery, imessage_intake as intake, people
from .contract import Refusal, _identifier, _json
from .imessage_intake import _metadata, require
from .operation_records import operation_fingerprint, record_operation
from .reminder_time import display_time, suggested_time
from .stacks import StackRoots

ROUTE = "imessage-review:v1"
ASK = "imessage-proposal:"
MOVED = "imessage-moved:"
LEAVE = "Leave unchanged"
STALE = "The reminder or the proposal is no longer current. Nothing moved."


def _insert(db, key, value):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (key, _json(value)))


def configure(store, *, person, alias):
    """Operator only. Bind one enrolled reader alias to one human, never infer a sender."""
    _identifier(person)
    require(isinstance(alias, str) and re.fullmatch("[a-z][a-z0-9-]{0,47}", alias))

    def write(db):
        binding = _metadata(db, intake.BINDING)
        require(binding)
        assistant = binding["assistant"]
        intake._route(store, db, assistant, "assistant")
        require(store._actor(db, person)["kind"] == "human")
        store._topic(db, person, binding["topic"])
        old = _metadata(db, ROUTE)
        if old:
            require(old["person"] == person and old["alias"] == alias and old["binding"] == binding)
            return False
        pair = tuple(sorted((person, assistant)))
        dm, _ = store._open_pair(db, person, pair, "Private reminder review")
        _insert(db, ROUTE, dict(binding=binding, person=person, alias=alias, topic=dm["topic_id"]))
        return True

    return store._operator_write(write, "configured", "private reminder review")


def _private_topic(store, db, route):
    person, assistant = route["person"], route["binding"]["assistant"]
    require(store._actor(db, person)["kind"] == "human")
    topic = store._topic(db, assistant, route["topic"])
    require(topic["workspace_id"] == people.PEOPLE_WORKSPACE and not topic["archived"]
            and not topic["replaced_by"] and topic["state"] != "done")
    pair = sorted((person, assistant))
    require(db.execute("SELECT 1 FROM dm_pairs WHERE topic_id=? AND actor_a=? AND actor_b=?",
                       (topic["id"], *pair)).fetchone())
    store._topic(db, person, topic["id"])
    store._refuse_if_closed(db, assistant, topic["workspace_id"])
    return topic


def _current(store, db, route, root, action, now):
    person, binding = route["person"], route["binding"]
    state = action_schedules.read_state(db, root, action)
    if (state.get("kind") != "once" or state["aim"] != "starts" or state["set_by"] != person or state["paused"]
            or state["skip_next_ms"] or state["next_due_ms"] <= now or "confirmation" in state):
        return None
    try:
        context = store._action_context(db, person, dict(target={"message_id": root},
                                                        args={"action_id": action}, expected={}))
    except Refusal:
        return None
    message, topic, revision, _, definition, _ = context
    if (topic["id"] != binding["topic"] or message["private_to"] or definition["owner"] != binding["assistant"]
            or definition.get("open") or not store._may_say(db, topic, person)
            or db.execute("SELECT 1 FROM message_removals WHERE message_id=?", (root,)).fetchone()):
        return None
    return dict(root=root, action=action, title=definition["text"], cover=revision,
                revision=operation_fingerprint([root, action, revision, state]),
                tz=state["tz"], old=state["once_at"], configured_ms=state.get("configured_ms", 0))


def _candidates(store, db, route, event, now):
    # Use the live due index. Never rank by how recently somebody wrote.
    prefix = action_schedules.QUEUE
    rows = db.execute(
        "SELECT q.value FROM metadata q JOIN messages m ON m.id=json_extract(q.value,'$[0]') "
        "WHERE q.key>=? AND q.key<? AND m.topic_id=? AND m.private_to IS NULL ORDER BY q.key",
        (prefix + f"{now + 1:019d}", prefix[:-1] + ";", route["binding"]["topic"]))
    matches = []
    for row in rows:
        root, action = json.loads(row[0])
        candidate = _current(store, db, route, root, action, now)
        if not candidate:
            continue
        sent = event["sent_ms"]
        # Do not turn a late delivery into a proposal for a replacement schedule.
        if candidate["configured_ms"] > sent or db.execute(
                "SELECT 1 FROM message_acts WHERE message_id=? AND kind='cover' AND owner='' "
                "AND revision=? AND at_ms>?", (root, candidate["cover"], sent)).fetchone():
            continue
        target = suggested_time(event["text"], sent, candidate["tz"])
        if target is None or not now < target < 253402214400000:
            # A gap, ambiguous wall time or past date in one timezone must
            # not silently select another reminder in a different timezone.
            return []
        matches.append(dict(candidate, target=target))
    return matches


def _label(item):
    return f'{item["title"]} ({display_time(item["old"], item["tz"])})'


def _publish(store, db, route, body, *, parent=None, matches=None):
    """Address only the paired person. No subscriber or external notification."""
    topic = _private_topic(store, db, route)
    assistant, person = route["binding"]["assistant"], route["person"]
    args = dict(body=body, intent="tell", addressees=[person])
    if parent:
        args.update(reply_to=parent, reply_without_quote="This follows your private choice.")
    if matches:
        if len(matches) == 1:
            item = matches[0]
            options = ["Move to " + display_time(item["target"], item["tz"])]
        else:
            page = matches[:2] if len(matches) > 3 else matches
            options = [f"{i}. {_label(item)}" for i, item in enumerate(page, 1)]
            if len(matches) > len(page):
                options.append("More reminders")
        question = dict(actor_id=person, text=body, options=options + [LEAVE], default=LEAVE, reason=None)
        root = StackRoots(db, assistant).root(parent) if parent else None
        revision = store._act_revision(db, root, "cover", "") if root else 0
        args.update(intent="ask", ask_wait=dict(root_id=root, cover_revision=revision, questions=[question]))
    op = "reminder-review-" + uuid.uuid4().hex
    result, affected = store._publish(db, assistant, op, topic["id"], store._writing(args), topic=topic,
                                      record_only=True, addressed_only=True, fold_answered=False)
    mid = result["message_id"]
    now = delivery._now_ms()
    if matches:
        _insert(db, ASK + mid, dict(person=person, matches=matches, root=root or mid))
        store._ask(db, topic, assistant, mid, now, [person])
    envelope = dict(kind="imessage.review", operation_id=op, target={"topic_id": topic["id"]}, args=args)
    record_operation(db, assistant, op, operation_fingerprint(envelope), envelope["kind"],
                     store._receipt(envelope, "committed", True, result, affected), now)
    return mid, affected


def _offer(store, db, route, matches, parent=None):
    if not matches:
        return _publish(store, db, route, "I couldn’t match a clear future time to an active reminder. Nothing moved.")
    if len(matches) == 1:
        item = matches[0]
        body = f'Move {_label(item)} to {display_time(item["target"], item["tz"])}?'
    else:
        body = "Which reminder should I review? You’ll confirm the exact time before anything moves."
    return _publish(store, db, route, body, matches=matches, parent=parent)


def review(consumer, guid):
    """Only the assistant can review a committed wake. Replays need no reply file."""
    intake.check_guid(guid)

    def inspect(db, binding):
        route = _metadata(db, ROUTE)
        require(route and route["binding"] == binding)
        return route, _metadata(db, intake.PIN + guid)

    route, pin = consumer._read("assistant", inspect)
    if not pin:
        consumer.fetch(guid)

    def propose(db, destination, event):
        require(route == _metadata(db, ROUTE) and event["alias"] == route["alias"])
        matches = _candidates(consumer.store, db, route, event, delivery._now_ms())
        return _offer(consumer.store, db, route, matches)[0]

    return consumer.process(guid, destination=route["topic"], propose=propose)


def _move(store, db, person, reply, item, now):
    # Independent uniqueness boundaries for a replayed answer and for a
    # second proposal (e.g. a forwarded copy) against the same old revision.
    op = "reminder-move-" + reply
    key = MOVED + item["revision"]
    if _metadata(db, key) or db.execute("SELECT 1 FROM operations WHERE actor_id=? AND id=?", (person, op)).fetchone():
        return None
    envelope = dict(kind="action.schedule", operation_id=op, target={"message_id": item["root"]},
                    args=dict(action_id=item["action"], schedule={"once_at": item["target"]}),
                    expected={"cover_revision": item["cover"]})
    try:
        result, affected = store._command_action_schedule(db, person, envelope)
    except Refusal as error:
        # An old schedule may predate a newly added warning. Only the
        # normal human scheduling command may decide if it can still move.
        if error.code == "SCHEDULE_REFUSED_RISKY":
            return None
        raise
    record_operation(db, person, op, operation_fingerprint(envelope), envelope["kind"],
                     store._receipt(envelope, "committed", True, result, affected), now)
    _insert(db, key, reply)
    return affected


def choose(store, db, actor, ask, question, choice, proposal):
    """Only entered by a settled native choice, within the answer transaction."""
    route = _metadata(db, ROUTE)
    require(route and actor == route["person"] == proposal["person"] and route["topic"] == ask["topic_id"]
            and ask["author_id"] == route["binding"]["assistant"])
    ordinal = choice["ordinal"]
    if ordinal is None or choice["option"] == LEAVE:
        return []
    parent = ask["id"]

    def clarify():
        return _publish(store, db, route, STALE, parent=parent)[1]

    if ask["message_revision"] != 1 or question.get("stale_generation"):
        return clarify()
    if (_metadata(db, intake.BINDING) != route["binding"]
            or StackRoots(db, actor).root(parent) != proposal["root"]):
        return clarify()
    try:
        intake.active_topic(store, db, route["binding"])
    except Refusal:
        return clarify()
    matches = proposal["matches"]
    if len(matches) > 3 and ordinal == 2:
        return _offer(store, db, route, matches[2:], parent)[1]
    item = matches[ordinal]
    now = delivery._now_ms()
    current = _current(store, db, route, item["root"], item["action"], now)
    if (not current or current["revision"] != item["revision"] or item["target"] <= now
            or item["target"] == item["old"]):
        return clarify()
    if len(matches) > 1:
        return _offer(store, db, route, [item], parent)[1]
    affected = _move(store, db, actor, choice["reply_id"], item, now)
    if affected is None:
        return clarify()
    body = f'Saved. {item["title"]} moved to {display_time(item["target"], item["tz"])}.'
    return affected + _publish(store, db, route, body, parent=parent)[1]


def receipt(db, ask_id):
    return _metadata(db, ASK + ask_id)
