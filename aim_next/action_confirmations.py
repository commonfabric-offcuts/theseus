from __future__ import annotations

"""A single scheduled slot may ask for consent. Only its linked choice can grant it."""

import json
import uuid

from . import action_schedules as schedules, delivery
from .contract import READABLE, Refusal, _json
from .cover_values import action_definition
from .message_edit import withheld
from .operation_records import confirmation_notice, operation_fingerprint, record_operation
from .outside_agents import record_for as outside_record
from .removal import ACTIVE
from .stacks import StackRoots

CONFIRM = "action-confirm:"


def post(store, db, context, state, now):
    root, topic, revision, _, action, _ = context
    owner, setter = action["owner"], state["set_by"]
    # The generated question can only speak for a current, eligible owner.
    store._topic(db, owner, topic["id"])
    if store._actor(db, owner)["kind"] != "agent" or outside_record(db, owner) is not None:
        raise Refusal("INVALID_RECIPIENT", "This action needs an available owner")
    title = action["text"]
    text = f"Run {title} now?"
    warning = action.get("risky")
    body = text + ("\n\n" + warning if warning else "")
    source = dict(kind="cover", id=root["id"], revision=revision, part="action." + action["id"])
    quote = dict(source=source, section="Action", start=0, end=len(title), excerpt=title)
    question = dict(actor_id=setter, text=body, options=["Run", "Skip"], default="Skip", reason=None)
    snapshot = store._writing(dict(body=body, reply_to=root["id"], intent="ask", addressees=[setter],
                                   quotes=[quote], ask_wait=dict(root_id=root["id"], cover_revision=revision,
                                                                questions=[question])))
    op = "action-confirm-" + uuid.uuid4().hex
    receipt, affected = store._publish(db, owner, op, topic["id"], snapshot, topic=topic,
                                       record_only=True, addressed_only=True, fold_answered=False,
                                       action_confirmation=True)
    ask = receipt["message_id"]
    stamp = dict(root=root["id"], action=action["id"], tz=state["tz"],
                 slot_ms=state.get("slot_ms", state["next_due_ms"]))
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (CONFIRM + ask, _json(stamp)))
    state["confirmation"] = dict(ask_id=ask, set_by=setter, definition=action_definition(action),
                                 tell_when_done=state["tell_when_done"], slot_ms=stamp["slot_ms"])
    envelope = dict(kind="action.confirm", operation_id=op, target={"message_id": root["id"]}, args=stamp)
    record_operation(db, owner, op, operation_fingerprint(envelope), "action.confirm",
                     store._receipt(envelope, "committed", True, receipt, affected), now)


def open_ask(db, pending):
    return db.execute("SELECT 1 FROM ask_cover_links WHERE ask_id=? AND actor_id=? AND active=1",
                      (pending["ask_id"], pending["set_by"])).fetchone() is not None


def expired(state, pending, now):
    # A timed slot expires at the next due instant, even when the runner is
    # late. Activity polls are not new slots, and once has no successor.
    return (state.get("kind") not in (None, "after_activity")
            and (state["last_target_ms"] != pending["slot_ms"] or now >= state["next_due_ms"]))


def project_wait(db, actor, state, now):
    pending = state["confirmation"]
    if not open_ask(db, pending):
        return {}
    ask = pending["ask_id"]
    wait = dict(waiting_on=pending["set_by"], ask_id=ask)
    if expired(state, pending, now) or withheld(ask):
        return wait
    readable = db.execute(
        "SELECT 1 FROM messages m JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
        "WHERE m.id=:ask AND m.intent='ask' AND m.private_to IS NULL AND " + READABLE + " AND " + ACTIVE
        + " AND NOT EXISTS (SELECT 1 FROM message_withdrawals WHERE message_id=m.id)",
        {"ask": ask, "actor": actor}).fetchone()
    if readable:
        wait["confirmation_slot_ms"] = pending["slot_ms"]
    return wait


def discard(store, db, state, now):
    pending = state.pop("confirmation", None)
    if not pending:
        return
    ask = pending["ask_id"]
    db.execute("DELETE FROM metadata WHERE key=?", (CONFIRM + ask,))
    if open_ask(db, pending):
        question = confirmation_notice(db, ask)
        if (not question or question["author_id"] != pending["definition"]["owner"]
                or json.loads(question["addressees"]) != [pending["set_by"]]):
            raise Refusal("QUESTION_NOT_WAITING", "The generated question no longer matches this slot")
        topic = db.execute("SELECT t.*,w.owner_id,w.coordinator_id FROM topics t JOIN workspaces w "
                           "ON w.id=t.workspace_id WHERE t.id=?", (question["topic_id"],)).fetchone()
        store._refuse_if_closed(db, question["author_id"], topic["workspace_id"])
        store._record_withdrawal(db, question["author_id"], topic, question, expired_at_ms=now)
    schedules._remember(state, dict(outcome="skipped", reason="not confirmed", at_ms=now, credit="scheduled"))


def definitions_changed(store, db, root, previous, definitions):
    # Do this before writing the new cover. Withdrawing an Ask itself writes
    # a revision, and the new cover must not copy its old wait back in.
    from . import action_notices
    new = {a["id"]: a for a in definitions}
    for action in previous:
        key = action["id"]
        if new.get(key) == action_definition(action):
            continue
        if key not in new:
            action_notices.forget_candidates(db, action.get("open") or {})
            for run in action.get("superseded_runs", {}).values():
                action_notices.forget_candidates(db, run)
        prior = schedules.read_state(db, root, key)
        if prior:
            # Clear the old choice in the edit transaction, even if the
            # author later restores the old words or reuses a removed ID.
            state = dict(prior)
            schedules.reset_confirmation(state)
            if "confirmation" in state:
                discard(store, db, state, delivery._now_ms())
            schedules._save(db, root, key, prior, state)


def receipt(db, ask_id):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (CONFIRM + ask_id,)).fetchone()
    return json.loads(row[0]) if row else None


def choose(store, db, actor, ask, ordinal, stamp):
    root, action = stamp["root"], stamp["action"]
    prior = schedules.read_state(db, root, action)
    state = dict(prior)
    pending = state.pop("confirmation", None)
    if (not pending or pending["ask_id"] != ask["id"] or pending["set_by"] != actor
            or pending["slot_ms"] != stamp["slot_ms"] or ask["message_revision"] != 1
            or StackRoots(db, actor).root(ask["id"]) != root):
        raise Refusal("QUESTION_NOT_WAITING", "This confirmation no longer matches the scheduled action")
    now = delivery._now_ms()
    if expired(state, pending, now):
        raise Refusal("QUESTION_NOT_WAITING", "This confirmation expired at the next scheduled slot")
    if ordinal == 0:
        # Fetch after the reply cleared its linked wait, so the run appends
        # to the new cover revision. A refusal rolls back the reply as well.
        context = store._action_context(db, actor, dict(target={"message_id": root},
                                                       args={"action_id": action}, expected={}))
        store._topic(db, context[4]["owner"], context[1]["id"])
        if context[1]["archived"] or action_definition(context[4]) != pending["definition"]:
            raise Refusal("QUESTION_NOT_WAITING", "The scheduled action changed")
        # A one-time plan has already cleared. Retain only its launch settings.
        launch = state if "kind" in state else dict(state, set_by=actor, tell_when_done=pending["tell_when_done"])
        affected = schedules._launch(store, db, context, launch, now, confirmed=ask["id"])
        if "kind" not in state:
            launch = {"history": launch["history"]} if launch.get("history") else {}
        state = launch
    else:
        schedules._remember(state, dict(outcome="skipped", reason="said skip", at_ms=now, credit="scheduled"))
        message, _ = store._acted_message(db, actor, {"message_id": root})
        affected = schedules.notify(store, db, message)
    db.execute("DELETE FROM metadata WHERE key=?", (CONFIRM + ask["id"],))
    schedules._save(db, root, action, prior, state)
    return affected
