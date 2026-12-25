from __future__ import annotations

"""Personal outcome choices, independent of Dim, membership and Ask settlement."""

import json

from .contract import ACTOR_SEAT_ENDED, Refusal, _identifier, _json, _revision

KIND = "unfollowed_outcomes"
HANDOVER_LIMIT = 500


def _saved(db, actor):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (KIND + ":" + actor,)).fetchone()
    return json.loads(row[0]) if row else {"revision": 0, "outcomes": []}


def _visible(db, actor, saved):
    if not saved["outcomes"]:
        return set()
    # Losing access hides a choice without advancing another device's revision.
    rows = db.execute(
        "SELECT w.id FROM json_each(:ids) j CROSS JOIN workspaces w ON w.id=j.value "
        "WHERE w.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members m "
        "WHERE m.workspace_id=w.id AND m.actor_id=:actor)",
        {"ids": _json(saved["outcomes"]), "actor": actor})
    return {row[0] for row in rows}


def unfollowed_outcomes(db, actor):
    """Readable outcome IDs the actor has unfollowed in this snapshot."""
    return _visible(db, actor, _saved(db, actor))


def _team(db, workspace):
    return dict(db.execute(
        "SELECT a.id,a.name FROM workspace_members m CROSS JOIN actors a ON a.id=m.actor_id "
        "WHERE m.workspace_id=? AND a.enabled=1 AND a.kind='agent' AND NOT " + ACTOR_SEAT_ENDED +
        " ORDER BY a.name COLLATE NOCASE,a.id", (workspace,)))


def _targets(db, workspace, actor, choice):
    """An author is disqualified separately for each individual message."""
    coordinator = db.execute("SELECT coordinator_id FROM workspaces WHERE id=?", (workspace,)).fetchone()[0]
    team = {row[0] for row in db.execute(
        "SELECT a.id FROM actors a JOIN workspace_members m ON m.actor_id=a.id "
        "WHERE a.id IN (?,?) AND m.workspace_id=? AND a.enabled=1 AND a.kind='agent' AND NOT " + ACTOR_SEAT_ENDED,
        (choice, coordinator, workspace))}
    return tuple(dict.fromkeys(a for a in (choice, coordinator) if a in team and a != actor))


def _target(targets, author):
    return next((agent for agent in targets if agent != author), None)


# A team change can cancel a delivery, or make someone eligible who never
# received an earlier Ask. Check the actual original delivery, including a
# completed acknowledgment. A correction or a canceled group cannot cover it.
# Moving a dossier can also settle a subscription left in its old topic.
# Direct groups, unlike subscription and dossier groups, span topics.
# Both the bulk wait query and single-source reads bind the same two agents.
COVERED_ASK = (
    "EXISTS (SELECT 1 FROM deliveries d INDEXED BY ordinary_message_delivery "
    "CROSS JOIN delivery_groups g ON g.id=d.group_id "
    "WHERE d.message_id=m.id AND d.recipient_id IN (:stand_in,:fallback) AND d.recipient_id<>m.author_id "
    "AND d.answer_id IS NULL AND d.revision=1 AND g.active=1 "
    "AND (g.kind='direct' OR g.topic_id=m.topic_id) "
    "AND d.state IN ('pending','held','acknowledged'))")


class Routes:
    """One snapshot of a reader's unfollows. Resolve only outcomes this read visits."""

    def __init__(self, db, actor):
        self.db, self.actor = db, actor
        saved = _saved(db, actor)
        self.quiet = _visible(db, actor, saved)
        self.choices = saved.get("stand_ins", {})
        self._targets = {}

    def coverage(self, workspace):
        if workspace not in self._targets:
            agents = _targets(self.db, workspace, self.actor, self.choices.get(workspace))
            self._targets[workspace] = ({"stand_in": agents[0], "fallback": agents[1] if len(agents) > 1 else None}
                                        if agents else {})
        return self._targets[workspace]

    def shows(self, workspace, ask_id):
        if workspace not in self.quiet:
            return True
        if not ask_id:
            return False
        agents = self.coverage(workspace)
        return not agents or not self.db.execute(
            "SELECT 1 FROM messages m WHERE m.id=:ask AND " + COVERED_ASK,
            dict(agents, ask=ask_id)).fetchone()

    def covered_asks(self, asks):
        """Batch the same stand-in and original-delivery check for {Ask: outcome}."""
        choices = {workspace: self.choices.get(workspace) for workspace in asks.values() if workspace in self.quiet}
        if not choices:
            return set()
        targets = {}
        for workspace, agent in self.db.execute(
                "SELECT w.id,a.id FROM json_each(:choices) s CROSS JOIN workspaces w ON w.id=s.key "
                "CROSS JOIN actors a ON a.id IN (s.value,w.coordinator_id) "
                "CROSS JOIN workspace_members wm ON wm.workspace_id=w.id AND wm.actor_id=a.id "
                "WHERE a.id<>:actor AND a.enabled=1 AND a.kind='agent' AND NOT " + ACTOR_SEAT_ENDED,
                dict(choices=_json(choices), actor=self.actor)):
            targets.setdefault(workspace, []).append(agent)
        pairs = {ask: targets[workspace] for ask, workspace in asks.items() if workspace in targets}
        if not pairs:
            return set()
        covered = COVERED_ASK.replace(":stand_in", "json_extract(s.value,'$[0]')").replace(
            ":fallback", "json_extract(s.value,'$[1]')")
        return {mid for (mid,) in self.db.execute(
            "SELECT m.id FROM json_each(?) s CROSS JOIN messages m ON m.id=s.key WHERE " + covered,
            (_json(pairs),))}

    def entries(self, workspace, authors):
        for sources in authors.values():
            for entry in sources.values():
                if self.shows(workspace, entry[1].get("ask_id")):
                    yield entry


def route_public(db, workspace, author, addressees, audience):
    """After dossier selection, retain the original delivery for direct reads."""
    if not addressees:
        return
    rows = db.execute(
        "SELECT j.value,m.value FROM json_each(?) j CROSS JOIN metadata m ON m.key=?||j.value",
        (_json(addressees), KIND + ":"))
    for reader, raw in rows:
        saved = json.loads(raw)
        if workspace not in saved["outcomes"] or workspace not in _visible(db, reader, saved):
            continue
        target = _target(_targets(db, workspace, reader, saved.get("stand_ins", {}).get(workspace)), author)
        if target:
            audience.setdefault(target, {"dossier": None})


class Unfollow:
    def _view_unfollowed_outcomes(self, db, actor, args):
        saved = _saved(db, actor)
        outcomes = _visible(db, actor, saved)
        return {"instance_id": self.instance_id, "outcomes": sorted(outcomes), "unfollow_revision": saved["revision"],
                "stand_ins": {w: a for w, a in saved.get("stand_ins", {}).items() if w in outcomes},
                "last_stand_in": saved.get("last_stand_in")}

    def _unfollow_questions(self, db, actor, workspaces, *, uncovered=None):
        """Only current waiting topics in the requested set, using the normal Ask rules."""
        if not workspaces:
            return
        topics = db.execute(
            "SELECT t.id,t.kind,t.workspace_id,m.seq AS first_seq "
            "FROM topic_waiting q INDEXED BY reader_waiting CROSS JOIN topics t ON t.id=q.topic_id "
            "CROSS JOIN messages m ON m.id=q.ask_message_id WHERE q.actor_id=? AND q.archived=0 "
            "AND t.archived=0 AND t.replaced_by IS NULL AND t.workspace_id IN (SELECT value FROM json_each(?))",
            (actor, _json(sorted(workspaces))))
        # Ordinary topics may have older decisions. Share their record lookups
        # across these questions without shortening the waiting history.
        from .outcome_asks import record_asks_read
        with record_asks_read(db):
            for topic in topics:
                agents = uncovered.coverage(topic["workspace_id"]) if uncovered is not None else None
                # Conversations keep the earliest wait.
                after = topic["first_seq"] - 1 if topic["kind"] == "conversation" else 0
                for ask in self._iter_waiting_asks(db, topic, actor, after=after, skip_settled=True,
                                                   uncovered_by=agents):
                    if ask["private_to"] is None:
                        yield topic["workspace_id"], ask

    def _view_unfollow_preview(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))
        key = workspace["id"]
        saved = _saved(db, actor)
        return {"instance_id": self.instance_id, "workspace_id": key, "unfollow_revision": saved["revision"],
                "coordinator_id": workspace["coordinator_id"], "stand_in": saved.get("stand_ins", {}).get(key),
                "last_stand_in": saved.get("last_stand_in"),
                "agents": [{"id": a, "name": name} for a, name in _team(db, key).items() if a != actor],
                "waiting_count": sum(1 for _ in self._unfollow_questions(db, actor, [key]))}

    def _handover_question(self, db, ask, agent):
        from .delivery import _now_ms
        from .message_edit import holding

        # An agent may already have received this message as a subscriber.
        # There is exactly one ordinary delivery per message, agent and revision.
        row = db.execute(
            "SELECT d.id,d.seq,d.state,d.group_id,g.active FROM deliveries d INDEXED BY ordinary_message_delivery "
            "JOIN delivery_groups g ON g.id=d.group_id WHERE d.message_id=? AND d.recipient_id=? "
            "AND d.answer_id IS NULL AND d.revision=1", (ask["id"], agent)).fetchone()
        if row is None:
            delivery = self._queue_delivery(db, ask["id"], agent, ask["topic_id"], {"dossier": None})
        else:
            if row["active"] and row["state"] in ("pending", "held"):
                return
            group = self._dossier_delivery_group(db, agent, ask["topic_id"])
            delivery = self._renew_agent_delivery(db, ask, agent, row, group, "dossier", _now_ms())
        if not holding(db, ask["id"]):
            self._change(db, "actor", agent, "delivery", delivery, 1)

    def _command_outcome_unfollow_set(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if (set(target) != {"workspace_id"} or set(args) - {"unfollowed", "stand_in"}
                or type(args.get("unfollowed")) is not bool or ("stand_in" in args and not args["unfollowed"])):
            raise Refusal("INVALID_ARGUMENT", "Name one outcome and choose a stand-in only when unfollowing")
        workspace, unfollowed = target["workspace_id"], args["unfollowed"]
        self._workspace(db, actor, workspace)
        saved = _saved(db, actor)
        revision = saved["revision"]
        _revision(envelope["expected"], "unfollow_revision", revision)
        outcomes = set(saved["outcomes"])
        choices = saved.get("stand_ins", {})
        current = choices.get(workspace)
        choice = current
        if "stand_in" in args:
            choice = _identifier(args["stand_in"], "stand_in")
            if choice == actor or choice not in _team(db, workspace):
                raise Refusal("INVALID_RECIPIENT", "Choose an enabled agent on this outcome's team")
        result = {"workspace_id": workspace, "unfollowed": unfollowed, "unfollow_revision": revision, "changed": False}
        if (workspace in outcomes) == unfollowed and current == choice:
            return result, []
        if unfollowed:
            outcomes.add(workspace)
            if choice is not None:
                choices[workspace] = saved["last_stand_in"] = choice
            targets = _targets(db, workspace, actor, choice)
            for index, (_, ask) in enumerate(self._unfollow_questions(db, actor, [workspace])):
                if index >= HANDOVER_LIMIT:
                    raise Refusal("TOO_MANY_QUESTIONS", "Resolve some waiting questions before handing them over")
                agent = _target(targets, ask["author_id"])
                if agent:
                    self._handover_question(db, ask, agent)
        else:
            outcomes.remove(workspace)
            choices.pop(workspace, None)
        if choices or "stand_ins" in saved:
            saved["stand_ins"] = choices
        revision += 1
        saved.update(revision=revision, outcomes=sorted(outcomes))
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                   (KIND + ":" + actor, _json(saved)))
        self._change(db, "actor", actor, KIND, actor, revision)
        return dict(result, unfollow_revision=revision, changed=True), [{"kind": KIND, "id": actor, "version": revision}]
