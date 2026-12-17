from __future__ import annotations

"""Shared operation eligibility for Team's last write and hourly activity."""

from .contract import READABLE, _json
from .removal import VISIBLE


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

CHANGED_WRITE = """
      json_extract(outcome,'$.status')='committed' AND json_type(outcome,'$.result')='object'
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
"""

WRITE_CANDIDATES = """
    SELECT kind,recorded_ms,json_extract(outcome,'$.result') AS result
    FROM operations INDEXED BY operations_actor_recorded
    WHERE actor_id=:member AND recorded_ms IS NOT NULL
      AND kind IN (SELECT value FROM json_each(:kinds))
      AND """ + CHANGED_WRITE + """
    ORDER BY recorded_ms DESC,rowid DESC
"""

ACTIVE_SLOT_MS = 600_000
HOURS = 12


def _workspace_readable(identity):
    return f"""EXISTS (
        SELECT 1 FROM workspaces w WHERE w.id={identity} AND
        (w.owner_id=:actor OR EXISTS (
            SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=w.id AND wm.actor_id=:actor))
    )"""


def _topic_readable(identity):
    return f"""EXISTS (
        SELECT 1 FROM topics t JOIN workspaces w ON w.id=t.workspace_id
        WHERE t.id={identity} AND {READABLE}
    )"""


def _scope_readable(kind, identity):
    return f"""CASE {kind}
        WHEN 'topic' THEN {_topic_readable(identity)}
        WHEN 'workspace' THEN {_workspace_readable(identity)}
        ELSE 0 END"""


def _receipt_scope(field):
    return _scope_readable(f"json_extract(outcome,'$.result.{field}.kind')",
                           f"json_extract(outcome,'$.result.{field}.id')")


# Check the same scopes as Team._team_write_source without doing a separate
# read for every operation. Unknown or missing sources contribute nothing.
READABLE_PAGE = f"""
    EXISTS (
        SELECT 1 FROM memory_items page
        JOIN memory_revisions written ON written.item_id=page.id
          AND written.revision=json_extract(outcome,'$.result.revision')
        JOIN memory_revisions current ON current.item_id=page.id AND current.revision=page.current_revision
        WHERE page.id=json_extract(outcome,'$.result.item_id')
          AND written.draft=0 AND written.deleted=0 AND current.draft=0 AND current.deleted=0
          AND {_scope_readable('page.scope_kind', 'page.scope_id')}
          AND {_receipt_scope('owner_scope')}
          AND (operations.kind NOT IN ('memory.move','memory.copy')
               OR ({_receipt_scope('from_scope')} AND {_receipt_scope('to_scope')}))
    )
"""

READABLE_ACK = f"""
    json_extract(outcome,'$.result.acknowledged')=1
    AND json_extract(outcome,'$.result.already_acknowledged') IS NOT 1
    AND EXISTS (
        SELECT 1 FROM deliveries d
        LEFT JOIN refresh_requests r ON r.id=d.request_id
        JOIN messages m ON m.id=coalesce(d.message_id,r.message_id,d.retraction_id)
        JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id
        WHERE d.id=json_extract(outcome,'$.result.delivery_id') AND d.recipient_id=operations.actor_id
          AND m.private_to IS NULL AND {VISIBLE} AND {READABLE}
    )
"""

WORKSPACE_ID = """CASE WHEN operations.kind='workspace.create'
                       THEN json_extract(outcome,'$.result.workspace.id')
                       ELSE json_extract(outcome,'$.result.workspace_id') END"""
PIECE_WORKSPACE_ID = "(SELECT workspace_id FROM pipeline_pieces WHERE id=json_extract(outcome,'$.result.piece_id'))"

# One indexed range per member and local hour. Explicit boundaries also
# cover the shorter and longer local hours at fractional DST changes.
# CHANGED_WRITE already enforces public, readable message sources.
HOURLY_COUNTS = f"""
    SELECT requested.value, hour.key AS hour_index,
           count(*), count(DISTINCT (recorded_ms-json_extract(hour.value,'$[0]'))/{ACTIVE_SLOT_MS})
    FROM json_each(:members) requested CROSS JOIN json_each(:hours) hour
    CROSS JOIN operations INDEXED BY operations_actor_recorded
    WHERE actor_id=requested.value AND recorded_ms>=json_extract(hour.value,'$[0]')
      AND recorded_ms<json_extract(hour.value,'$[1]')
      AND kind IN (SELECT key FROM json_each(:sources))
      AND {CHANGED_WRITE}
      AND CASE json_extract(:sources,'$."' || kind || '"')
        WHEN 'message' THEN 1
        WHEN 'delivery' THEN {READABLE_ACK}
        WHEN 'topic' THEN {_topic_readable("json_extract(outcome,'$.result.topic_id')")}
        WHEN 'workspace' THEN {_workspace_readable(WORKSPACE_ID)}
        WHEN 'piece' THEN {_workspace_readable(PIECE_WORKSPACE_ID)}
        WHEN 'memory' THEN {READABLE_PAGE}
        ELSE 0 END
    GROUP BY requested.value, hour_index
"""

ACTIVITY_ARGS = {"sources": _json({**WRITE_SOURCES, "delivery.ack": "delivery"}), "messages": _json(MESSAGE_WRITES)}


def hourly_activity(windows, counts):
    hours = [{"start_ms": start, "act_count": counts.get(index, (0, 0))[0]}
             for index, (start, _) in enumerate(windows)]
    return {"hours": hours, "act_count": sum(acts for acts, _ in counts.values()),
            "work_ms": sum(slots for _, slots in counts.values()) * ACTIVE_SLOT_MS}
