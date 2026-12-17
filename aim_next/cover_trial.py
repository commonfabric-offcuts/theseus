from __future__ import annotations

"""The opt-in public reply check and trial counts."""

import json

from .contract import Refusal, _identifier, _json
from .cover_echo import cover_step_words, write_cover_steps
from .cover_values import has_cover_words, stored_value, written
from .delivery import _now_ms
from .stacks import StackRoots


KEY = "cover_check.v1:"
REQUIRED = "COVER_CHECK_NEEDED"
STALE = "REVISION_CONFLICT"


class CheckStopped(Refusal):
    def __init__(self, agent, workspace_id, cover, *, stale=False):
        code = STALE if stale else REQUIRED
        words = "Not sent. The cover changed since it was read." if stale else "Not sent. Does the cover still say the right thing?"
        versions = {"cover_revision": cover["cover_revision"]} if stale else None
        super().__init__(code, words, versions, recorded=False, details={"cover_check": cover})
        self.agent = agent
        self.workspace_id = workspace_id
        self.root = cover["root_id"]


def state(db, agent):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (KEY + agent,)).fetchone()
    return json.loads(row[0]) if row else {}


def save(db, agent, value):
    db.execute("INSERT INTO metadata VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (KEY + agent, _json(value)))


def stopped(db, refusal, operation_id):
    """Store a trial observation after the attempted reply has rolled back."""
    settings = state(db, refusal.agent)
    trial = settings[refusal.workspace_id]
    attempts = trial.setdefault("stopped_operations", [])
    if operation_id in attempts:
        return
    attempts.append(operation_id)
    pending = trial.setdefault("pending_roots", [])
    if refusal.root not in pending:
        pending.append(refusal.root)
    save(db, refusal.agent, settings)


def _current_roots(db, actor, pending):
    roots = StackRoots(db, actor)
    roots.prefetch(pending)
    for recorded in pending:
        try:
            current = roots.root(recorded)
        except Refusal:
            current = recorded
        yield recorded, current


def check_values(selection):
    if (not isinstance(selection, dict) or set(selection) - {"update"} != {"root_id", "cover_revision"}
            or type(selection["cover_revision"]) is not int or selection["cover_revision"] < 0):
        raise Refusal("INVALID_ARGUMENT", "A cover check names a dossier root and its cover revision")
    _identifier(selection["root_id"], "cover root")
    if "update" in selection:
        update = selection["update"]
        if (not isinstance(update, dict) or not update or set(update) - {"stands", "now", "next"}
                or any(not isinstance(value, str) for value in update.values())):
            raise Refusal("INVALID_ARGUMENT", "A cover check update gives stands, Now, or Next as text")


def _cover_summary(root, revision, value):
    fields = cover_step_words({"stands": value["stands"], "sections": [
        {"key": key, "text": words} for key, words in value.get("sections", {}).items()]})
    return {"root_id": root, "cover_revision": revision, "stands": value["stands"],
            "now": fields.get("now"), "next": fields.get("next")}


def _updated_fields(value, update):
    fields = {key: update[key] for key in ("stands",) if key in update}
    if "now" in update or "next" in update:
        try:
            how = write_cover_steps(value.get("sections", {}).get("how", ""), update.get("now"), update.get("next"))
        except ValueError as error:
            raise Refusal("INVALID_ARGUMENT", str(error)) from error
        fields["sections"] = {"how": how}
    return fields


def check_reply(store, db, actor, topic, parent, snapshot, intent, selection, *, eligible, decision):
    if selection is not None:
        check_values(selection)
    if not eligible:
        if selection is not None:
            raise Refusal("INVALID_ARGUMENT", "A cover check belongs to an enrolled agent's public reply")
        return None
    workspace_id = topic["workspace_id"]
    settings = state(db, actor)
    trial = settings.get(workspace_id)
    if not trial or not trial.get("enabled"):
        if selection is not None:
            raise Refusal("INVALID_ARGUMENT", "This agent is not enrolled in the cover check trial")
        return None
    store._refuse_if_closed(db, actor, workspace_id)
    root = StackRoots(db, actor).root(parent["id"])
    current = db.execute("SELECT a.value,coalesce(w.actor_id,a.actor_id) AS writer,a.revision "
                         "FROM message_acts a LEFT JOIN cover_writers w ON w.message_id=a.message_id "
                         "WHERE a.message_id=? AND a.kind='cover' AND a.owner='' ORDER BY a.revision DESC LIMIT 1",
                         (root,)).fetchone()
    value = stored_value(json.loads(current["value"]) if current else None)
    if not has_cover_words(value) and selection is None:
        return None
    if selection is None:
        opens_wait = intent == "ask" and any(recipient != actor for recipient in snapshot["addressees"])
        if (current["writer"] == actor or store._actor_kind(db, parent["author_id"]) == "human"
                or opens_wait or (store._reply_settles_ask(db, topic, parent, actor, None, snapshot.get("part", False), decision)
                                  and store._ask_waits(db, topic, parent, actor))):
            raise CheckStopped(actor, workspace_id, _cover_summary(root, current["revision"], value))
        return None
    revision = current["revision"] if current else 0
    if root != selection["root_id"] or revision != selection["cover_revision"]:
        raise CheckStopped(actor, workspace_id, _cover_summary(root, revision, value), stale=True)
    if not has_cover_words(value):
        raise Refusal("INVALID_ARGUMENT", "This dossier has no written cover to check")
    return settings, workspace_id, root, revision, value, selection.get("update")


def apply_reply_check(store, db, actor, checked):
    if checked is None:
        return None, []
    settings, workspace_id, root, revision, value, update = checked
    action, affected = "ok", []
    if update is not None:
        fields = written(_updated_fields(value, update))
        proposed = dict(value, stands=fields.get("stands", value["stands"]),
                        sections=dict(value.get("sections", {}), **fields.get("sections", {})))
        summary = _cover_summary(root, revision, value)
        if summary == _cover_summary(root, revision, proposed):
            raise CheckStopped(actor, workspace_id, summary)
        changed, affected = store._command_stack_cover(db, actor, {
            "target": {"message_id": root}, "args": fields, "expected": {"cover_revision": revision}})
        action = "updated"
        revision = changed["cover_revision"]
    trial = settings[workspace_id]
    pending = trial.get("pending_roots")
    if pending:
        remaining = [recorded for recorded, current in _current_roots(db, actor, pending) if current != root]
        if remaining != pending:
            trial["pending_roots"] = remaining
            save(db, actor, settings)
    return {"action": action, "actor_id": actor, "workspace_id": workspace_id,
            "root_id": root, "cover_revision": revision}, affected


class CoverTrial:
    def _cover_trial_agent(self, db, actor, target):
        if set(target) != {"workspace_id", "actor_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name the trial's outcome and agent")
        workspace = self._workspace(db, actor, target["workspace_id"], organise=True)
        agent = _identifier(target["actor_id"], "actor_id")
        if not db.execute("SELECT 1 FROM workspace_members m JOIN actors a ON a.id=m.actor_id "
                          "WHERE m.workspace_id=? AND m.actor_id=? AND a.kind='agent'",
                          (workspace["id"], agent)).fetchone():
            raise Refusal("FORBIDDEN", "The trial applies to an agent on this outcome's team")
        return agent

    def _command_cover_trial_set(self, db, actor, envelope):
        agent = self._cover_trial_agent(db, actor, envelope["target"])
        args = envelope["args"]
        if set(args) != {"enabled"} or type(args["enabled"]) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Set enabled to true or false")
        settings = state(db, agent)
        trial = settings.setdefault(envelope["target"]["workspace_id"], {})
        now = _now_ms()
        trial.update(enabled=args["enabled"], by=actor, at_ms=now)
        trial.setdefault("started_ms", now)
        save(db, agent, settings)
        return {"actor_id": agent, "enabled": args["enabled"], "by": actor, "at_ms": now}, []

    def _view_cover_trial(self, db, actor, args):
        agent = self._cover_trial_agent(db, actor, args)
        workspace_id = args["workspace_id"]
        trial = state(db, agent).get(workspace_id, {})
        counts = dict(db.execute(
            "SELECT json_extract(outcome,'$.result.cover_check.action'),count(*) FROM operations "
            "WHERE actor_id=? AND recorded_ms>=? AND kind IN ('message.post','message.send') "
            "AND json_extract(outcome,'$.result.cover_check.workspace_id')=? "
            "GROUP BY json_extract(outcome,'$.result.cover_check.action')",
            (agent, trial["started_ms"], workspace_id))) if trial else {}
        return {"actor_id": agent, "enabled": trial.get("enabled", False), "by": trial.get("by"),
                "at_ms": trial.get("at_ms"), "counts": {
                    "stopped": len(trial.get("stopped_operations", ())),
                    "given_up": len({current for _, current in _current_roots(db, agent, trial.get("pending_roots", ()))}),
                    "updated": counts.get("updated", 0), "ok": counts.get("ok", 0)}}
