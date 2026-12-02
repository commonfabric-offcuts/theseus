from __future__ import annotations

"""Reader-scoped Team snapshots."""

import json

from .contract import LIMITS, READABLE, Refusal, _json, _prefix
from .removal import VISIBLE
from .route_pins import RoutePinError


MESSAGE_WRITES = ("message.post", "message.send", "topic.create_and_send", "opening.publish", "message.edit",
                  "message.withdraw", "message.retract", "release_card.create", "release_card.update",
                  "stack.name", "stack.birth", "stack.cover")

# Only shared command receipts with an attributable source can establish activity.
# Drafts, read receipts and private settings are independently recorded commands.
WRITE_SOURCES = {
    **dict.fromkeys(MESSAGE_WRITES, "message"),
    **dict.fromkeys(("memory.create", "memory.revise", "memory.move", "memory.copy"), "memory"),
    **dict.fromkeys(("topic.update", "participation.set"), "topic"),
    **dict.fromkeys(("pipeline.piece_start", "pipeline.freeze", "pipeline.piece_move", "pipeline.stage_enter",
                     "pipeline.stage_note", "pipeline.combine", "pipeline.piece_finish"), "piece"),
    **dict.fromkeys(("workspace.create", "workspace.update", "workspace.member_set", "workspace.owner_set",
                     "workspace.coordinator_set", "workspace.link_set", "workspace.link_batch_remove",
                     "workspace.link_batch_undo", "pipeline.item_add", "pipeline.source_add", "pipeline.item_edit",
                     "pipeline.item_move", "pipeline.configure", "pipeline.stages_set", "outcome.kind_set",
                     "target.propose", "target.settle", "check.define", "check.report", "check.accept_worse"),
                    "workspace"),
}

WRITE_CANDIDATES = """
    SELECT kind,recorded_ms,json_extract(outcome,'$.result') AS result
    FROM operations INDEXED BY operations_actor_recorded
    WHERE actor_id=:member AND recorded_ms IS NOT NULL
      AND kind IN (SELECT value FROM json_each(:kinds))
      AND json_extract(outcome,'$.status')='committed' AND json_type(outcome,'$.result')='object'
      AND json_extract(outcome,'$.result.changed') IS NOT 0
      AND (kind!='check.report' OR json_extract(outcome,'$.result.recorded')=1
          OR json_extract(outcome,'$.result.base_recorded')=1)
      AND (kind NOT IN ('workspace.update','workspace.member_set','workspace.owner_set','workspace.coordinator_set')
          OR json_array_length(outcome,'$.affected')>0)
      AND (kind!='pipeline.piece_move' OR json_extract(outcome,'$.result.from_topic_id')
          IS NOT json_extract(outcome,'$.result.topic_id'))
      AND (kind NOT IN (SELECT value FROM json_each(:messages)) OR EXISTS (
          SELECT 1 FROM messages m JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id
          WHERE m.id=json_extract(operations.outcome,'$.result.message_id') AND m.private_to IS NULL
          AND """ + READABLE + " AND " + VISIBLE + """
      ))
    ORDER BY recorded_ms DESC,rowid DESC
"""

# Hosted provenance names the public topics of each hand. The delivery
# bounds also fence mixed hands, since provenance by itself omits whispers.
# Unknown or unreadable origins are deliberately indistinguishable from no turn.
VISIBLE_TURN = """
    SELECT h.handed_ms, h.finished_ms
    FROM hosted_turns h INDEXED BY {index}
    WHERE h.thread_id=:thread AND h.recipient_id=:member AND h.final_status IS {finished}
      {first_finished}
      AND NOT EXISTS (
        SELECT 1 FROM hosted_turns hand INDEXED BY hosted_turns_turn
        LEFT JOIN wake_attempts claim ON claim.id=hand.attempt_id
        WHERE hand.thread_id=h.thread_id AND hand.turn_id=h.turn_id
          AND (hand.recipient_id IS NOT :member OR claim.id IS NULL
            OR NOT EXISTS (
                SELECT 1 FROM hosted_turn_topics origin WHERE origin.attempt_id=hand.attempt_id
            )
            OR EXISTS (
                SELECT 1 FROM hosted_turn_topics origin
                JOIN topics t ON t.id=origin.topic_id JOIN workspaces w ON w.id=t.workspace_id
                WHERE origin.attempt_id=hand.attempt_id AND NOT """ + READABLE + """
            )
            OR EXISTS (
                SELECT 1 FROM deliveries d INDEXED BY recipient_deliveries
                LEFT JOIN messages m ON m.id=d.message_id
                LEFT JOIN topics t ON t.id=m.topic_id LEFT JOIN workspaces w ON w.id=t.workspace_id
                WHERE d.recipient_id=:member AND d.seq>coalesce(claim.handed_seq,0)
                  AND d.seq<=max(claim.captured_seq,hand.announced_seq)
                  AND d.state IN ('pending','acknowledged','held','cancelled')
                  AND (m.id IS NULL OR d.answer_id IS NOT NULL OR m.private_to IS NOT NULL OR NOT """ + READABLE + """)
            )
          )
      )
    ORDER BY {order}
    LIMIT 1
"""
VISIBLE_OPEN_TURN = VISIBLE_TURN.format(index="hosted_turns_open", finished="NULL", order="h.rowid", first_finished="")
VISIBLE_FINISHED_TURN = VISIBLE_TURN.format(
    index="hosted_turns_turn", finished="NOT NULL", order="h.rowid DESC",
    first_finished="AND h.rowid=(SELECT ended.rowid FROM hosted_turns ended INDEXED BY hosted_turns_turn "
                   "WHERE ended.thread_id=h.thread_id AND ended.turn_id=h.turn_id AND ended.finished_ms IS NOT NULL "
                   "ORDER BY ended.rowid LIMIT 1)")


class Team:
    def _legacy_freeze_piece(self, db, member, result):
        # Old receipts omit the piece ID. Require a unique match to the
        # append-only freeze facts before checking the viewer's access.
        freeze = result.get("freeze")
        if not isinstance(freeze, dict) or freeze.get("by") != member or not isinstance(freeze.get("files"), list):
            return None
        rows = db.execute(
            "SELECT piece_id FROM pipeline_piece_freezes WHERE by_actor=? AND ms=? "
            "AND piece_revision=? AND base_commit=? AND head_commit=? AND files=? AND judged=? LIMIT 2",
            (member, freeze.get("at_ms"), freeze.get("piece_revision"), freeze.get("base_commit"),
             freeze.get("head_commit"), _json(freeze["files"]), freeze.get("judged"))).fetchall()
        return rows[0]["piece_id"] if len(rows) == 1 else None

    def _team_write_source(self, db, reader, member, kind, result):
        source = WRITE_SOURCES[kind]
        identity = result.get(source + "_id")
        try:
            if source == "message":
                # WRITE_CANDIDATES already checked read access and visibility.
                return {"kind": source, "id": identity}
            elif source == "memory":
                identity = result.get("item_id")
                self._memory_scope(db, reader, result.get("owner_scope"))
                if kind in ("memory.move", "memory.copy"):
                    self._memory_scope(db, reader, result.get("from_scope"))
                    self._memory_scope(db, reader, result.get("to_scope"))
                item = self._memory_identity(db, reader, identity)
                revision = result.get("revision")
                # Keep both source scopes and both revisions inside the read
                # boundary, without loading the Notebook's words.
                if not db.execute(
                    "SELECT 1 FROM memory_revisions written JOIN memory_revisions current ON current.item_id=written.item_id "
                    "WHERE written.item_id=? AND written.revision=? AND current.revision=? "
                    "AND written.draft=0 AND written.deleted=0 AND current.draft=0 AND current.deleted=0",
                    (identity, revision, item["current_revision"])).fetchone():
                    return None
                return {"kind": source, "id": identity, "revision": revision}
            elif source == "topic":
                self._topic(db, reader, identity)
            elif source == "piece":
                if kind == "pipeline.freeze" and identity is None:
                    identity = self._legacy_freeze_piece(db, member, result)
                self._piece(db, reader, identity)
            else:
                if kind == "workspace.create":
                    identity = result.get("workspace", {}).get("id")
                self._workspace(db, reader, identity)
        except Refusal:
            return None
        return {"kind": source, "id": identity}

    def _team_last_write(self, db, reader, member):
        rows = db.execute(WRITE_CANDIDATES, {"actor": reader, "member": member,
                                             "kinds": json.dumps(list(WRITE_SOURCES)),
                                             "messages": json.dumps(MESSAGE_WRITES)})
        for row in rows:
            if not row["result"]:
                continue
            source = self._team_write_source(db, reader, member, row["kind"], json.loads(row["result"]))
            if source is not None:
                return {"recorded_ms": row["recorded_ms"], "source": source}
        return None

    def _team_now(self, db, reader, member, thread):
        scope = {"actor": reader, "member": member, "thread": thread}
        row = db.execute(VISIBLE_OPEN_TURN, scope).fetchone()
        if row is not None:
            return {"state": "working", "since_ms": row["handed_ms"]}
        row = db.execute(VISIBLE_FINISHED_TURN, scope).fetchone()
        return {"state": "idle", "since_ms": row["finished_ms"]} if row is not None else None

    def _team_member(self, db, reader, row):
        identity = row["actor_id"]
        name, truncated = _prefix(row["name_prefix"])
        kind, lifecycle, now = "person", row["seat_state"], None
        if row["kind"] == "agent":
            try:
                thread = self._hosted_thread(db, identity)
            except RoutePinError:
                thread = None
            kind = "hosted" if lifecycle is not None or thread is not None else "mac"
            if thread is not None and lifecycle in (None, "ready") and row["enabled"]:
                now = self._team_now(db, reader, identity, thread)
        return {"actor_id": identity, "name": name, "name_truncated": truncated, "kind": kind,
                "enabled": bool(row["enabled"]), "seat_state": lifecycle, "now": now,
                "last_recorded_act": self._team_last_write(db, reader, identity)}

    def _view_workspace_team(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))
        rows = db.execute(
            "SELECT a.id AS actor_id,a.kind,a.enabled,substr(CAST(a.name AS BLOB),1,1025) AS name_prefix,"
            "coalesce(s.end_state,s.state) AS seat_state "
            "FROM workspace_members m JOIN actors a ON a.id=m.actor_id LEFT JOIN hosted_seats s ON s.agent_id=a.id "
            "WHERE m.workspace_id=? ORDER BY m.actor_id LIMIT ?", (workspace["id"], LIMITS["workspace_members"]))
        return {"instance_id": self.instance_id, "workspace_id": workspace["id"],
                "items": [self._team_member(db, actor, row) for row in rows]}
