from __future__ import annotations

"""Reader-visible hourly activity for Team cards."""

from .contract import READABLE, _json
from .removal import VISIBLE
from .team import CHANGED_WRITE, MESSAGE_WRITES, WRITE_SOURCES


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
