from __future__ import annotations

"""Run a cover action and attach its owner's reply in the same dossier."""

import json

from . import action_notices, action_schedules, action_standing, delegation
from .contract import Refusal, _identifier
from .cover_values import stored_value
from .delivery import _now_ms
from .message_edit import held_refusal, is_held
from .operation_records import run_notice
from .outside_agents import record_for as outside_record
from .removal import value as removal
from .stacks import StackRoots


RETRY_MS = 3_600_000
RUN_HISTORY = action_schedules.HISTORY


class CoverRuns:
    def _run_owner_reply(self, db, actor, parent_id):
        notice = run_notice(db, parent_id)
        if notice is None:
            return False
        if actor in json.loads(notice["addressees"]):
            return True
        # A retained ID may have changed owners since the button press.
        cover = self._act_value(db, notice["reply_to"], "cover", "") or {}
        return any(a["owner"] == actor and ((a.get("open") or {}).get("run_message_id") == parent_id
                                            or parent_id in a.get("superseded", ()))
                   for a in cover.get("actions", ()))

    def _action_context(self, db, actor, envelope):
        root, topic = self._acted_message(db, actor, envelope["target"])
        if StackRoots(db, actor).root(root["id"]) != root["id"]:
            raise Refusal("STACK_CHANGED", "This dossier has moved. Read its cover again.")
        self._refuse_if_closed(db, actor, topic["workspace_id"])
        if self._actor_kind(db, actor) == "agent" and is_held(db, root["id"], _now_ms()):
            raise held_refusal(root["id"])
        row = db.execute("SELECT revision,value,actor_id,at_ms FROM message_acts WHERE message_id=? "
                         "AND kind='cover' AND owner='' ORDER BY revision DESC LIMIT 1", (root["id"],)).fetchone()
        revision = row["revision"] if row else 0
        self._check_revision(envelope, "cover_revision", revision)
        raw = json.loads(row["value"]) if row else {}
        before = stored_value(raw)
        key = _identifier(envelope["args"]["action_id"], "action_id")
        action = next((a for a in before.get("actions", ()) if a["id"] == key), None)
        if action is None:
            raise Refusal("INVALID_ARGUMENT", "No such action on this cover")
        # Keep the last cover credit on display while recording the real
        # actor and timestamp in the history of every Run revision.
        credit = raw.get("revision_entry", {}).get("credit") or {"by": row["actor_id"], "at_ms": row["at_ms"]}
        return root, topic, revision, before, dict(action), credit

    def _record_action(self, db, actor, root, revision, before, action, credit, result, affected):
        value = dict(before, actions=[action if a["id"] == action["id"] else a for a in before["actions"]])
        version = self._record_cover(db, actor, root, before, value, revision + 1, credit=credit)
        version = self._cover_refreshed(db, actor, root, before, value, revision + 1, version)
        affected.append({"kind": "acts", "id": root["topic_id"], "version": version})
        return dict(result, root_id=root["id"], action_id=action["id"], cover_revision=revision + 1), affected

    def _command_action_notice_seen(self, db, actor, envelope):
        return action_notices.seen(self, db, actor, envelope)

    def _view_action_run_authority(self, db, actor, args):
        if set(args) != {"run_id", "destination"}:
            raise Refusal("INVALID_ARGUMENT", "Name a run and one destination")
        return dict(authorized=action_standing.authorized(self, db, actor, args["run_id"], args["destination"]))

    def _command_action_schedule(self, db, actor, envelope):
        args = envelope["args"]
        if set(args) != {"action_id", "schedule"}:
            raise Refusal("INVALID_ARGUMENT", "Name a cover action and its schedule or null")
        if self._actor_kind(db, actor) != "human" or delegation.writer_for(actor):
            raise Refusal("FORBIDDEN", "Only a person may schedule a cover action")
        root, topic, revision, _, action, _ = self._action_context(db, actor, envelope)
        if not self._may_say(db, topic, actor):
            raise Refusal("FORBIDDEN", "Only a writer in this topic may schedule a cover action")
        if root["private_to"] and args["schedule"] is not None:
            raise Refusal("WHISPER_SHAPE", "Theseus cannot post a scheduled run inside a private exchange")
        schedule = action_schedules.configure(self, db, actor, root, action, args["schedule"], _now_ms())
        revision = self._act_revision(db, root["id"], "cover", "")
        affected = action_schedules.notify(self, db, root)
        return dict(root_id=root["id"], action_id=action["id"], cover_revision=revision, schedule=schedule), affected

    def _command_action_run(self, db, actor, envelope):
        if set(envelope["args"]) != {"action_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name the cover action to run")
        context = self._action_context(db, actor, envelope)
        if not self._may_say(db, context[1], actor):
            raise Refusal("FORBIDDEN", "Only a writer in this topic can run a cover action")
        return self._start_action_run(db, actor, envelope["operation_id"], context,
                                      credit={"by": actor}, now=_now_ms())

    def _start_action_run(self, db, actor, operation, context, *, credit, now, schedule=None):
        root, topic, revision, before, action, cover_credit = context
        if outside_record(db, action["owner"]) is not None:
            raise Refusal("INVALID_RECIPIENT", "Outside agents cannot record action results")
        previous = action.get("open")
        if previous:
            if now - previous["at_ms"] < RETRY_MS:
                raise Refusal("ACTION_RUNNING", "This action is already running")
            # Retain only outstanding IDs for late replies, scoped to this
            # definition's lifetime. A removed and reintroduced ID starts fresh.
            action["superseded"] = (action.get("superseded", []) + [previous["run_message_id"]])[-RUN_HISTORY:]
            details = dict(action.get("superseded_runs", {}))
            details[previous["run_message_id"]] = previous
            for expired in details.keys() - set(action["superseded"]):
                action_notices.forget_candidates(db, details[expired])
            action["superseded_runs"] = {key: details[key] for key in action["superseded"] if key in details}
        private = root["private_to"] is not None
        if schedule is not None:
            name = "Scheduled"
            if isinstance(credit, dict) and "confirmed_by" in credit:
                name = self._actor(db, credit["confirmed_by"])["name"] + " confirmed"
        else:
            name = self._actor(db, actor)["name"] + " ran"
        snapshot = self._writing({"reply_to": root["id"], "addressees": [action["owner"]],
                                  "body": "%s: %s" % (name, action["text"]),
                                  "intent": None if private else "tell", "whisper": private})
        receipt, affected = self._publish(db, actor, operation, topic["id"], snapshot,
                                          topic=topic, record_only=True, addressed_only=True,
                                          fold_answered=False, run_notice=True)
        action["open"] = {"run_message_id": receipt["message_id"], "by": actor, "at_ms": now, "credit": credit}
        if schedule is not None:
            # A once schedule is gone by the time its owner reports back.
            action["open"].update(set_by=schedule["set_by"], tell_when_done=schedule["tell_when_done"])
        action_schedules.started(db, root, action["id"], previous, now, schedule)
        return self._record_action(db, actor, root, revision, before, action, cover_credit,
                                   dict(receipt, **action["open"]), affected)

    def _command_action_result(self, db, actor, envelope):
        args = envelope["args"]
        if set(args) != {"action_id", "run_message_id", "reply_message_id", "outcome"} or args["outcome"] not in ("done", "failed"):
            raise Refusal("INVALID_ARGUMENT", "Name the action, run, reply and outcome (done or failed)")
        root, topic, revision, before, action, credit = self._action_context(db, actor, envelope)
        if actor != action["owner"] or self._actor_kind(db, actor) != "agent":
            raise Refusal("FORBIDDEN", "Only this action's owner can record its result")
        run = _identifier(args["run_message_id"], "run_message_id")
        reply = _identifier(args["reply_message_id"], "reply_message_id")
        if (action.get("open") or {}).get("run_message_id") == run:
            active, action["open"] = action["open"], None
        elif run in action.get("superseded", ()):
            details = dict(action.get("superseded_runs", {}))
            active = details.pop(run, None)
            if details:
                action["superseded_runs"] = details
            else:
                action.pop("superseded_runs", None)
            remaining = [mid for mid in action["superseded"] if mid != run]
            if remaining:
                action["superseded"] = remaining
            else:
                del action["superseded"]
        else:
            raise Refusal("INVALID_ARGUMENT", "This action has no outstanding run with that message ID")

        # Check both links by ID. Do not reconstruct the dossier or copy
        # mutable reply words into historical cover revisions.
        roots = StackRoots(db, actor)
        for mid, parent in ((run, root["id"]), (reply, run)):
            message, _ = self._acted_message(db, actor, {"message_id": mid}, topic=topic)
            if (message["reply_to"] != parent or roots.root(mid) != root["id"] or removal(db, mid)
                    or (mid == reply and message["author_id"] != actor)
                    or (message["private_to"] is not None and
                        {message["author_id"], message["private_to"]} != {root["author_id"], root["private_to"]})):
                raise Refusal("INVALID_ARGUMENT", "Name your direct reply to this run in the same dossier")
        result = dict(run_message_id=run, reply_message_id=reply, outcome=args["outcome"], at_ms=_now_ms(),
                      reply_source={"kind": "message", "id": reply})
        if active:
            result.update(started_ms=active["at_ms"], credit=active.get("credit", {"by": active["by"]}))
            action_notices.completed(db, root["id"], action["id"], active, result)
            action_schedules.completed(db, root["id"], action["id"], result)
        action["runs"] = (action.get("runs", []) + [result])[-RUN_HISTORY:]
        return self._record_action(db, actor, root, revision, before, action, credit, result, [])
