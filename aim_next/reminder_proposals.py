from __future__ import annotations

"""Private, local-only reminder review. No message text is an instruction."""

import json
import re
import unicodedata
import uuid

from . import action_schedules, delivery, imessage_intake as intake
from .contract import Refusal, _identifier, _json
from .dossier_move import readers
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


def check_readers(db, workspace, members):
    """Keep existing review history private, even between proposals."""
    route = _metadata(db, ROUTE)
    if route and workspace == route["workspace"]:
        if not set(members) <= {route["person"], route["binding"]["assistant"]}:
            raise Refusal("FORBIDDEN", "This outcome is reserved for private reminder review")


def _private_team(store, db, route):
    person, assistant = route["person"], route["binding"]["assistant"]
    workspace = route["workspace"]
    require(store._actor(db, person)["kind"] == "human")
    require(store._actor(db, assistant)["kind"] == "agent")
    team = store._workspace(db, person, workspace)
    require(team["owner_id"] == person and team["coordinator_id"] in (None, person, assistant))
    require({row[0] for row in db.execute("SELECT actor_id FROM workspace_members WHERE workspace_id=?",
                                         (workspace,))} == {person, assistant})
    store._refuse_if_closed(db, assistant, workspace)


def configure(store, *, person, alias, workspace):
    """Operator only. Use a fresh, dedicated outcome. Never infer a sender."""
    _identifier(person)
    _identifier(workspace)
    require(isinstance(alias, str) and re.fullmatch("[a-z][a-z0-9-]{0,47}", alias))

    def write(db):
        binding = _metadata(db, intake.BINDING)
        require(binding)
        assistant = binding["assistant"]
        _, source = intake._route(store, db, assistant, "assistant")
        store._topic(db, person, binding["topic"])
        require(workspace != source["workspace_id"])
        route = dict(binding=binding, person=person, alias=alias, workspace=workspace)
        old = _metadata(db, ROUTE)
        if old:
            require(old == dict(route, topic=old["topic"]))
            _private_topic(store, db, old)
            return False
        _private_team(store, db, route)
        require(not store._retirement_reservations(db, workspace, team=True))
        require(not db.execute("SELECT 1 FROM topics WHERE workspace_id=? AND kind<>'conversation'",
                               (workspace,)).fetchone())
        topic = "t-" + uuid.uuid4().hex
        store._open_topic(db, person, topic, workspace, "Reminder review", [assistant],
                          Refusal("INVALID_ARGUMENT", "Missing review title"))
        _insert(db, ROUTE, dict(route, topic=topic))
        return True

    return store._operator_write(write, "configured", "private reminder review")


def _private_topic(store, db, route):
    _private_team(store, db, route)
    person, assistant = route["person"], route["binding"]["assistant"]
    topic = store._topic(db, assistant, route["topic"])
    require(topic["workspace_id"] == route["workspace"] and topic["creator_id"] == person
            and not topic["archived"] and not topic["replaced_by"] and topic["state"] != "done")
    require(readers(db, topic["id"]) == {person, assistant})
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
        # Never silently select another reminder, including across zones.
        if target == candidate["old"]:
            return None
        if target is None or not now < target < 253402214400000:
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
    if matches is None:
        return _publish(store, db, route, "An active reminder is already set for that time. Nothing moved.")
    if not matches:
        return _publish(store, db, route, "I couldn’t match a clear future time to an active reminder. Nothing moved.")
    if parent is None and len(matches) > 1:
        # Compare the full list before pagination. Option numbers alone
        # cannot tell the person which reminder they would be moving.
        labels = {" ".join(unicodedata.normalize("NFKC", _label(item)).casefold().split()) for item in matches}
        if len(labels) != len(matches):
            body = ("Two or more reminders have the same name and time. "
                    "Nothing moved. Open the original reminder to change it.")
            return _publish(store, db, route, body)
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
        require(route == _metadata(db, ROUTE) and event["v"] == 1 and event["alias"] == route["alias"])
        matches = _candidates(consumer.store, db, route, event, delivery._now_ms())
        return _offer(consumer.store, db, route, matches)[0]

    return consumer.process(guid, destination=route["topic"], propose=propose)


def _move(store, db, person, reply, item, now):
    # Independent uniqueness boundaries for a replayed answer and for a
    # second proposal (e.g. a forwarded copy) against the same old revision.
    op = "reminder-move-" + reply
    key = MOVED + item["revision"]
    if _metadata(db, key) or db.execute("SELECT 1 FROM operations WHERE actor_id=? AND id=?", (person, op)).fetchone():
        return [], STALE
    envelope = dict(kind="action.schedule", operation_id=op, target={"message_id": item["root"]},
                    args=dict(action_id=item["action"], schedule={"once_at": item["target"]}),
                    expected={"cover_revision": item["cover"]})
    try:
        result, affected = store._command_action_schedule(db, person, envelope)
    except Refusal as error:
        # An old schedule may predate a newly added warning. Only the
        # normal human scheduling command may decide if it can still move.
        # The target can pass between the revision check and the writer's
        # own clock read. Its validation happens before any schedule write.
        if error.code == "INVALID_ARGUMENT" and item["target"] <= delivery._now_ms():
            return [], STALE
        if error.code == "SCHEDULE_REFUSED_RISKY":
            return [], "This reminder needs your run approval again. Nothing moved."
        raise
    record_operation(db, person, op, operation_fingerprint(envelope), envelope["kind"],
                     store._receipt(envelope, "committed", True, result, affected), now)
    _insert(db, key, reply)
    return affected, f'Saved. {item["title"]} moved to {display_time(item["target"], item["tz"])}.'


def choose(store, db, actor, ask, question, choice, proposal):
    """Only entered by a settled native choice, within the answer transaction."""
    route = _metadata(db, ROUTE)
    require(route and actor == route["person"] == proposal["person"] and route["topic"] == ask["topic_id"]
            and ask["author_id"] == route["binding"]["assistant"])
    _private_topic(store, db, route)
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
    affected, body = _move(store, db, actor, choice["reply_id"], item, now)
    return affected + _publish(store, db, route, body, parent=parent)[1]


def receipt(db, ask_id):
    return _metadata(db, ASK + ask_id)
