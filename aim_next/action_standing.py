from __future__ import annotations

"""Destination approvals for recurring actions. Only the local sender can consume a send."""

import json
import re
import time
import uuid

from . import delivery
from .cadence_plan import HOUR_MS
from .contract import Refusal, _identifier, _json
from .operation_records import operation_fingerprint, run_notice

SENDER = "action-sender:"


def _check(ok):
    if not ok:
        raise Refusal("INVALID_ARGUMENT", "Choose approved destinations for this recurring action")


def _catalog(db, agent):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (SENDER + agent,)).fetchone()
    return json.loads(row[0]) if row else None


def catalog(db, agent, person):
    registry = _catalog(db, agent)
    entry = (registry or {}).get(person)
    return entry if entry and entry["routes"] else None


def publish_routes(store, agent, person, routes):
    """Operator import only. No Web, CLI command envelope or agent tool can register a route."""
    _check(isinstance(routes, list) and len(routes) <= 100)
    for item in routes:
        _check(isinstance(item, dict) and item.keys() == {"channel", "to", "label"}
               and item["channel"] == "imessage" and isinstance(item["to"], str)
               and re.fullmatch("[0-9a-f]{64}", item["to"]) and isinstance(item["label"], str)
               and item["label"].isprintable() and 0 < len(item["label"].strip()) <= 80)
    _check(len({r["to"] for r in routes}) == len({r["label"].strip().casefold() for r in routes}) == len(routes))

    def write(db):
        from .action_schedules import _put
        _check(store._outside_access is None and store._actor(db, agent)["kind"] == "agent"
               and store._actor(db, person)["kind"] == "human")
        registry = _catalog(db, agent) or {}
        prior = registry.get(person, {})
        if prior.get("routes") == routes:
            return False
        # Preserve grants for unchanged routes. Reintroducing a withdrawn
        # route later gives it a fresh identity, even under the same label.
        versions = {row["to"]: prior["versions"][row["to"]] if row in prior.get("routes", [])
                    else uuid.uuid4().hex for row in routes}
        registry[person] = dict(routes=routes, versions=versions)
        _put(db, SENDER + agent, _json(registry))
        return True

    return store._operator_write(write, "registered", "approved destinations")


def selected(scope, source):
    if not source or not isinstance(scope, list) or not 0 < len(scope) <= len(source["routes"]):
        return False
    choices = [{"channel": row["channel"], "to": row["to"]} for row in source["routes"]]
    return all(item in choices for item in scope) and len({item["to"] for item in scope}) == len(scope)


def fingerprint(root, action, scope):
    return operation_fingerprint(dict(root_id=root, action_id=action["id"], text=action["text"],
                                      risky=action.get("risky"), owner=action["owner"], scope=scope))


def _versions(source, scope):
    return [source["versions"][row["to"]] for row in scope]


def valid(db, root, action, state):
    grant = state.get("standing")
    if not grant or grant["by"] != state.get("set_by") or state["confirm_first"] or state["kind"] == "once":
        return False
    source = catalog(db, action["owner"], grant["by"])
    return (selected(grant["scope"], source) and _versions(source, grant["scope"]) == state.get("sender_version")
            and grant["fingerprint"] == fingerprint(root, action, grant["scope"]))


def configure(db, root, action, prior, state, value, now):
    from .action_schedules import _remember, reset_confirmation
    # Replanning changes timing, never the identity or age of consent.
    for key in ("standing", "approval_revision", "sender_version", "last_send"):
        if key in prior:
            state[key] = prior[key]
    if state["confirm_first"] or state["kind"] == "once" or not action.get("risky"):
        _check("scope" not in value and "approval_revision" not in value)
        if state.pop("standing", None):
            _remember(state, dict(outcome="approval_revoked", at_ms=now))
            state["approval_revision"] = uuid.uuid4().hex
            state.pop("sender_version", None)
        return
    if "scope" not in value and "approval_revision" not in value:
        # A plain untick only schedules the action. No route is implicit,
        # even when its agent can also send messages for this person.
        return
    source = catalog(db, action["owner"], state["set_by"])
    _check(value.get("confirm_first") is False and selected(value.get("scope"), source))
    if value.get("approval_revision") != prior.get("approval_revision"):
        raise Refusal("INVALID_ARGUMENT", "Approval changed. Reopen the schedule before approving it.")
    scope = sorted(value["scope"], key=lambda item: item["to"])
    if "standing" in state:
        if state["standing"]["scope"] != scope:
            reset_confirmation(state, now)
        return
    token = uuid.uuid4().hex
    state.update(approval_revision=token, sender_version=_versions(source, scope),
                 standing=dict(id=token, by=state["set_by"], at_ms=now,
                               fingerprint=fingerprint(root, action, scope), scope=scope))


def credit(state):
    grant = state.get("standing")
    if not grant:
        return "scheduled"
    return dict(standing_id=grant["id"], fingerprint=grant["fingerprint"], approved_by=grant["by"])


def _authorized(store, db, actor, run, destination):
    from .action_schedules import read_state
    from .removal import value as removal
    from .stacks import StackRoots
    notice = run_notice(db, run)
    if not notice or json.loads(notice["addressees"]) != [actor] or store._actor(db, actor)["kind"] != "agent":
        return
    root = notice["reply_to"]
    store._acted_message(db, actor, {"message_id": run})
    if removal(db, run) or removal(db, root) or StackRoots(db, actor).root(run) != root:
        return
    cover = store._act_value(db, root, "cover", "") or {}
    for action in cover.get("actions", []):
        active = action.get("open") or {}
        if active.get("run_message_id") != run:
            continue
        if (action["owner"] != actor or not isinstance(active.get("credit"), dict)
                or not 0 <= delivery._now_ms() - active["at_ms"] < HOUR_MS):
            return
        state = read_state(db, root, action["id"])
        person = active.get("set_by")
        if not person or state.get("set_by") != person or store._actor(db, person)["kind"] != "human":
            return
        envelope = dict(target={"message_id": root}, args={"action_id": action["id"]}, expected={})
        message, topic, _, _, current, _ = store._action_context(db, person, envelope)
        if (message["private_to"] or topic["archived"] or not store._may_say(db, topic, person)
                or state.get("paused") or not valid(db, root, current, state)
                or active["credit"] != credit(state) or destination not in state["standing"]["scope"]):
            return
        sent = state.get("last_send", {})
        if sent.get("run") == run and destination in sent["destinations"]:
            return
        return root, action["id"], state


def authorized(store, db, actor, run, destination):
    _identifier(run, "run_id")
    try:
        return bool(_authorized(store, db, actor, run, destination))
    except Refusal:
        return False


def claim(store, actor, person, run, destination, *, registered, expires=None):
    """Serialize competing helpers. A view answer alone never permits a dispatch."""
    from .action_schedules import _save

    def write(db):
        if store._outside_access is not None:
            return False
        # Another helper can replace the registration between staging and
        # the claim. Match the complete list under the same lock as the debit.
        if not registered or registered != (catalog(db, actor, person) or {}).get("routes"):
            return False
        try:
            current = _authorized(store, db, actor, run, destination)
        except Refusal:
            return False
        if (not current or current[2]["set_by"] != person
                or expires is not None and not time.time() < expires):
            return False
        root, key, prior = current
        sent = prior.get("last_send", {})
        used = sent["destinations"] if sent.get("run") == run else []
        state = dict(prior, last_send={"run": run, "destinations": [*used, destination]})
        _save(db, root, key, prior, state)
        return True

    return store._operator_write(write, "claimed", "scheduled send")
