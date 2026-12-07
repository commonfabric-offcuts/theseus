"""Reader-scoped output tiles and history for Team cards."""

import json
from contextlib import closing
from datetime import datetime, time, timedelta, timezone
from heapq import merge
from itertools import islice
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .contract import LIMITS, READABLE, Refusal, _bounded_page, _identifier, _json, _page_size
from .cover_values import stored_value
from .delivery import _now_ms
from .file_tags import file_carrier_pairs
from .message_edit import withheld
from .release_cards import identity_key
from .removal import VISIBLE


RECENT_MS = 14 * 24 * 60 * 60 * 1000
PREVIEW_LIMIT = 6
OUTPUT_HINT_LIMIT = 256
MAX_POSITION = 2**63 - 1
MAX_WIRE_INTEGER = 2**53 - 1
RELEASES_TOPIC = "t-9e76576dce8d4e6082f163ddb3697490"

# These are the writes whose operation can be joined to a retained source.
# The joins use the source's author and operation key, not the saved outcome.
PAGE_KINDS = "'memory.create','memory.revise'"
# Unary plus leaves the message ID value alone and drops its column affinity,
# so SQLite can seek the JSON expression index on an outer row's ID.
PAYLOAD_FOR_POST = ("a.kind='cover' AND a.owner='' AND "
                    "json_extract(a.value,'$.payload.message_id')=+m.id")

OP_OUTPUTS = """
    SELECT o.rowid AS ordinal, {time} AS output_ms,
           m.id AS message_id, m.topic_id, m.attachments,
           page.id AS page_id, page.scope_kind, page.scope_id, rev.revision, rev.title
    FROM {operations}
    LEFT JOIN messages m ON m.author_id=o.actor_id AND m.operation_id=o.id
      AND (:post_operations IS NULL OR o.id IN (SELECT value FROM json_each(:post_operations)))
    LEFT JOIN topics t ON t.id=m.topic_id
    LEFT JOIN workspaces w ON w.id=t.workspace_id
    LEFT JOIN memory_revisions rev ON o.kind IN (""" + PAGE_KINDS + """)
      AND rev.author_id=o.actor_id AND rev.operation_id=o.id
    LEFT JOIN memory_items page ON page.id=rev.item_id
    LEFT JOIN memory_revisions current ON current.item_id=page.id AND current.revision=page.current_revision
    WHERE o.actor_id=:member AND {window}
      AND ((:post_operations IS NULL OR o.id IN (SELECT value FROM json_each(:post_operations)))
           OR (o.kind IN (""" + PAGE_KINDS + """) AND :has_pages))
      AND (
        (m.private_to IS NULL AND m.id IS NOT NULL AND """ + READABLE + """ AND """ + VISIBLE + """
         AND (m.attachments<>'[]' OR EXISTS (
           SELECT 1 FROM message_acts a INDEXED BY cover_payloads WHERE """ + PAYLOAD_FOR_POST + """
         )))
        OR
        (page.id IS NOT NULL AND rev.draft=0 AND rev.deleted=0 AND current.draft=0 AND current.deleted=0
         AND NOT EXISTS (
           SELECT 1 FROM memory_revisions newer
           CROSS JOIN operations newer_op ON newer_op.actor_id=newer.author_id AND newer_op.id=newer.operation_id
           WHERE newer.item_id=page.id AND newer.revision>rev.revision AND newer.author_id=:member
             AND newer.draft=0 AND newer.deleted=0 AND newer_op.kind IN (""" + PAGE_KINDS + """)
             AND {newer_window}
         ))
      )
    ORDER BY {order},o.rowid DESC
"""

_RECORDED = {
    "time": "o.recorded_ms",
    "window": "o.recorded_ms>=:since AND o.recorded_ms<:until AND o.recorded_ms<=:before_ms "
              "AND (o.recorded_ms<:before_ms OR o.rowid<=:before_op)",
    "newer_window": "newer_op.recorded_ms>=:since AND newer_op.recorded_ms<:until",
    "order": "o.recorded_ms DESC",
}
_UNDATED = {
    "time": "coalesce(m.sent_ms,0)",
    "window": "o.recorded_ms IS NULL AND (coalesce(m.sent_ms,0)<:before_ms OR "
              "(coalesce(m.sent_ms,0)=:before_ms AND o.rowid<=:before_op))",
    "newer_window": "(newer_op.recorded_ms IS NULL OR newer_op.recorded_ms<:until)",
    "order": "output_ms DESC",
}
_AUTHOR_OPERATIONS = "operations o INDEXED BY operations_actor_recorded"
_KNOWN_OPERATIONS = ("json_each(:exact_operations) requested "
                     "CROSS JOIN operations o ON o.actor_id=:member AND o.id=requested.value")
TIMED_OUTPUTS = OP_OUTPUTS.format(operations=_AUTHOR_OPERATIONS, **_RECORDED)
UNDATED_OUTPUTS = OP_OUTPUTS.format(operations=_AUTHOR_OPERATIONS, **_UNDATED)
KNOWN_TIMED_OUTPUTS = OP_OUTPUTS.format(operations=_KNOWN_OPERATIONS, **_RECORDED)
KNOWN_UNDATED_OUTPUTS = OP_OUTPUTS.format(operations=_KNOWN_OPERATIONS, **_UNDATED)

POST_PAYLOADS = """
    SELECT a.id,a.value,root.id AS root_id
    FROM messages m
    CROSS JOIN message_acts a INDEXED BY cover_payloads
    JOIN messages root ON root.id=a.message_id AND root.topic_id=m.topic_id
    WHERE m.id=? AND """ + PAYLOAD_FOR_POST + """
      AND root.private_to IS NULL
      AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=root.id AND r.kind='unsent')
      AND a.revision=(SELECT max(b.revision) FROM message_acts b
                      WHERE b.message_id=a.message_id AND b.kind='cover' AND b.owner='')
    ORDER BY root.id DESC
"""

# Released items retain their source pieces. Start with the release window
# and follow those item keys back to the bound builder or recorded handoff.
RELEASE_OUTPUTS = """
    SELECT r.number,r.deployed_ms,(
      SELECT json_group_array(CAST(shipped.value AS integer))
      FROM json_each(r.items) shipped
      WHERE EXISTS (
        SELECT 1 FROM pipeline_piece_members pm INDEXED BY item_pieces
        JOIN pipeline_pieces p ON p.id=pm.piece_id AND p.kind='piece'
        JOIN topics t ON t.id=p.topic_id JOIN workspaces w ON w.id=t.workspace_id
        LEFT JOIN metadata clock ON clock.key='piece_clock.v1:'||p.id
        WHERE pm.workspace_id=:release_workspace AND pm.number=shipped.value AND pm.left_reason IS NOT 'dropped'
          AND """ + READABLE + """
          AND (
            (pm.left_reason='combined' AND EXISTS (
              SELECT 1 FROM pipeline_piece_members rm INDEXED BY item_pieces
              JOIN pipeline_pieces combined ON combined.id=rm.piece_id
              WHERE rm.workspace_id=pm.workspace_id AND rm.number=pm.number AND rm.left_ms IS NULL
                AND combined.kind='release' AND EXISTS (
                  SELECT 1 FROM pipeline_stage_entries ship INDEXED BY piece_entries
                  WHERE ship.piece_id=combined.id AND ship.left_outcome='shipped'
                    AND ship.left_note='Shipped in release '||r.number
                )
                AND EXISTS (
                  SELECT 1 FROM pipeline_facts f INDEXED BY pipeline_fact_order
                  WHERE f.workspace_id=pm.workspace_id AND f.kind='combine' AND f.ms=pm.left_ms
                    AND json_extract(f.payload,'$.release')=combined.id
                    AND EXISTS (SELECT 1 FROM json_each(f.payload,'$.pieces') source WHERE source.value=p.id)
                )
            ))
            OR (
              NOT EXISTS (
                SELECT 1 FROM pipeline_piece_members rm INDEXED BY item_pieces
                JOIN pipeline_pieces combined ON combined.id=rm.piece_id
                WHERE rm.workspace_id=pm.workspace_id AND rm.number=pm.number AND rm.left_ms IS NULL
                  AND combined.kind='release' AND EXISTS (
                    SELECT 1 FROM pipeline_stage_entries ship INDEXED BY piece_entries
                    WHERE ship.piece_id=combined.id AND ship.left_outcome='shipped'
                      AND ship.left_note='Shipped in release '||r.number
                  )
              )
              AND p.id=(
                SELECT candidate.id FROM pipeline_piece_members m INDEXED BY item_pieces
                JOIN pipeline_pieces candidate ON candidate.id=m.piece_id AND candidate.kind='piece'
                JOIN pipeline_stage_entries e INDEXED BY piece_entries ON e.piece_id=candidate.id
                WHERE m.workspace_id=pm.workspace_id AND m.number=pm.number AND m.left_reason IS NOT 'dropped'
                  AND e.stage_id='build' AND e.entered_ms<=r.recorded_ms
                ORDER BY e.seq DESC LIMIT 1
              )
            )
          )
          AND coalesce(
            json_extract(clock.value,'$.lane'),
            (SELECT f.by_actor FROM pipeline_piece_freezes f INDEXED BY freeze_of_piece
             WHERE f.piece_id=p.id AND f.ms<=r.deployed_ms ORDER BY f.seq DESC LIMIT 1),
            (SELECT e.entered_by FROM pipeline_stage_entries e INDEXED BY piece_entries
             WHERE e.piece_id=p.id AND e.stage_id='build' AND e.entered_ms<=r.deployed_ms
             ORDER BY e.seq DESC LIMIT 1)
          )=:member
      )
    ) AS attributed_items
    FROM releases r
    WHERE r.recorded_ms<:as_of_ms AND r.deployed_ms>=:since AND r.deployed_ms<:until AND r.deployed_ms<=:before_ms
      AND (r.deployed_ms<:before_ms OR r.number<=:before_release)
    ORDER BY r.deployed_ms DESC,r.number DESC
"""


def _output_cursor(cursor):
    if cursor is None:
        return None
    fields = {"as_of_ms", "before"}
    if not isinstance(cursor, dict) or set(cursor) != fields:
        raise Refusal("INVALID_ARGUMENT", "Use the Team output cursor from the previous page")
    before = cursor["before"]
    if (not isinstance(before, list) or len(before) != 4
            or any(type(value) is not int or not 0 <= value <= MAX_WIRE_INTEGER
                   for value in (cursor["as_of_ms"], *before[:2]))
            or before[1] not in (0, 1) or not isinstance(before[2], str)
            or not before[2].isascii() or not before[2].isdigit() or len(before[2]) != 19
            or int(before[2]) > MAX_POSITION
            or not isinstance(before[3], str) or len(before[3]) > 256):
        raise Refusal("INVALID_ARGUMENT", "Use the Team output cursor from the previous page")
    return dict(cursor, before=tuple(before))


def _day_bounds(now, name):
    name = _identifier(name, "time_zone")
    try:
        if name in ("localtime", "posixrules") or name.startswith(("right/", "posix/")):
            raise ValueError(name)
        zone = ZoneInfo(name)
    except (ValueError, ZoneInfoNotFoundError) as error:
        raise Refusal("INVALID_ARGUMENT", "Choose a named IANA time zone") from error
    today = datetime.fromtimestamp(now / 1000, timezone.utc).astimezone(zone).date()
    midnight = datetime.combine(today, time.min, zone)
    tomorrow = datetime.combine(today + timedelta(days=1), time.min, zone)
    return today.isoformat(), int(midnight.timestamp() * 1000), int(tomorrow.timestamp() * 1000)


class TeamOutputs:
    def _team_output_agents(self, db, reader, workspace_id, actor_ids):
        workspace = self._workspace(db, reader, workspace_id)
        if not isinstance(actor_ids, list) or not 1 <= len(actor_ids) <= LIMITS["workspace_members"]:
            raise Refusal("INVALID_ARGUMENT", "Name a bounded list of Team agent IDs")
        actor_ids = [_identifier(identity, "agent ID") for identity in actor_ids]
        if len(set(actor_ids)) != len(actor_ids):
            raise Refusal("INVALID_ARGUMENT", "Name each Team agent once")
        count = db.execute(
            "SELECT count(*) FROM json_each(?) requested "
            "JOIN workspace_members member ON member.workspace_id=? AND member.actor_id=requested.value "
            "JOIN actors a ON a.id=member.actor_id AND a.kind='agent'", (_json(actor_ids), workspace["id"]),
        ).fetchone()[0]
        if count != len(actor_ids):
            raise Refusal("FORBIDDEN", "The requested outputs must belong to agents on this Team")
        return actor_ids

    def _team_output_snapshot(self, now=None):
        return {"as_of_ms": (_now_ms() if now is None else now) + 1, "before": None}

    def _team_payload_operations(self, db):
        # This is a negative hint only. When the bounded walk fills, revert
        # to the ordinary author/time walk and its per-post expression seek.
        rows = db.execute(
            "SELECT json_extract(value,'$.payload.message_id') FROM message_acts INDEXED BY cover_payloads "
            "WHERE kind='cover' AND json_extract(value,'$.payload.message_id') IS NOT NULL LIMIT ?",
            (OUTPUT_HINT_LIMIT + 1,),
        ).fetchall()
        if len(rows) > OUTPUT_HINT_LIMIT:
            return None
        by_author = {}
        for author, operation in db.execute(
            "SELECT m.author_id,m.operation_id FROM json_each(?) ids CROSS JOIN messages m ON m.id=ids.value",
            (_json([row[0] for row in rows]),),
        ):
            by_author.setdefault(author, set()).add(operation)
        return by_author

    def _team_output_hints(self, db, member, payload_operations):
        pages = db.execute("SELECT operation_id FROM memory_revisions WHERE author_id=? LIMIT ?",
                           (member, OUTPUT_HINT_LIMIT + 1)).fetchall()
        if payload_operations is None:
            return None, bool(pages), None
        # Agents' post attachments are published under their own media owner.
        # Delegated publication can carry another writer's media for a person.
        files = db.execute(
            "SELECT m.operation_id FROM media_intents i INDEXED BY owned_media "
            "CROSS JOIN message_file_carriers f ON f.media_id=i.id "
            "CROSS JOIN messages m ON m.id=f.message_id "
            "WHERE i.actor_id=? AND m.author_id=i.actor_id LIMIT ?", (member, OUTPUT_HINT_LIMIT + 1),
        ).fetchall()
        if len(files) > OUTPUT_HINT_LIMIT:
            return None, bool(pages), None
        operations = {row[0] for row in files} | payload_operations.get(member, set())
        exact = None if len(pages) > OUTPUT_HINT_LIMIT else _json(sorted(operations | {row[0] for row in pages}))
        return _json(sorted(operations)), bool(pages), exact

    def _team_post_outputs(self, db, reader, row, recorded):
        mid = row["message_id"]
        if withheld(mid):
            return
        source = {"kind": "message", "id": mid}
        attachments = {file["id"]: file for file in json.loads(row["attachments"])}
        available = file_carrier_pairs(db, reader, [(mid, media_id) for media_id in attachments])
        for media_id in sorted(attachments, reverse=True):
            if (mid, media_id) in available:
                file = attachments[media_id]
                yield "2:" + media_id, {
                    "kind": "file", "title": file["name"], "recorded_ms": recorded, "topic_id": row["topic_id"],
                    "source_ref": source, "attachment": file,
                }
        for act in db.execute(POST_PAYLOADS, (mid,)):
            if not withheld(act["root_id"]):
                payload = stored_value(act["value"])["payload"]
                yield "1:" + act["root_id"], {
                    "kind": "payload", "title": payload["text"], "recorded_ms": recorded,
                    "topic_id": row["topic_id"], "source_ref": source,
                    "payload_kind": payload.get("kind"), "link": payload.get("link"),
                }

    def _team_operation_outputs(self, db, scope, query):
        with closing(db.execute(query, scope)) as rows:
            for row in rows:
                recorded = row["output_ms"] or None
                if row["message_id"] is not None:
                    outputs = self._team_post_outputs(db, scope["actor"], row, recorded)
                else:
                    owner = {"kind": row["scope_kind"], "id": row["scope_id"]}
                    try:
                        self._memory_scope(db, scope["actor"], owner)
                    except Refusal as error:
                        if error.code != "FORBIDDEN":
                            raise
                        continue
                    outputs = (("", {"kind": "page", "title": row["title"], "recorded_ms": recorded, "owner_scope": owner,
                                     "source_ref": {"kind": "memory", "id": row["page_id"], "revision": row["revision"]}}),)
                for position, output in outputs:
                    yield (recorded or 0, 1, f"{row['ordinal']:019d}", position), output

    def _team_release_location(self, db, reader, workspace_id, number, topic):
        identity = db.execute("SELECT value FROM metadata WHERE key=?", (identity_key(workspace_id, number),)).fetchone()
        if identity:
            mid = json.loads(identity[0])
            row = db.execute("SELECT m.topic_id FROM messages m JOIN topics t ON t.id=m.topic_id "
                             "JOIN workspaces w ON w.id=t.workspace_id WHERE m.id=:message AND m.private_to IS NULL "
                             "AND " + READABLE + " AND " + VISIBLE, {"message": mid, "actor": reader}).fetchone()
            if row and not withheld(mid):
                return row["topic_id"], mid
        return topic, None

    def _team_release_outputs(self, db, scope):
        workspace = db.execute("SELECT workspace_id FROM pipelines WHERE ships_in_releases=1").fetchone()
        if workspace is None:
            return
        scope = dict(scope, release_workspace=workspace[0])
        try:
            topic = self._topic(db, scope["actor"], RELEASES_TOPIC)["id"]
        except Refusal:
            topic = None
        with closing(db.execute(RELEASE_OUTPUTS, scope)) as rows:
            for row in rows:
                numbers = json.loads(row["attributed_items"])
                if not numbers:
                    continue
                number, deployed = row["number"], row["deployed_ms"]
                topic_id, message_id = self._team_release_location(db, scope["actor"], workspace[0], number, topic)
                yield (deployed, 0, f"{number:019d}", ""), {
                    "kind": "release", "title": "Release %d" % number, "recorded_ms": deployed,
                    "release": number, "deployed_ms": deployed, "item_numbers": sorted(set(numbers)),
                    "topic_id": topic_id, "message_id": message_id,
                }

    def _team_output_page(self, db, reader, member, since, until, cursor, limit, hints, include_undated=False):
        before = cursor["before"]
        post_operations, has_pages, exact_operations = hints
        scope = dict(cursor, actor=reader, member=member, since=max(0, since), until=min(until, cursor["as_of_ms"]),
                     post_operations=post_operations, has_pages=has_pages, exact_operations=exact_operations,
                     before_ms=before[0] if before else MAX_POSITION,
                     before_op=(int(before[2]) if before[1] == 1 else 0) if before else MAX_POSITION,
                     before_release=int(before[2]) if before and before[1] == 0 else MAX_POSITION)
        sources = [self._team_release_outputs(db, scope)]
        if post_operations != "[]" or has_pages:
            timed = TIMED_OUTPUTS if exact_operations is None else KNOWN_TIMED_OUTPUTS
            sources.append(self._team_operation_outputs(db, scope, timed))
            if include_undated:
                undated = UNDATED_OUTPUTS if exact_operations is None else KNOWN_UNDATED_OUTPUTS
                sources.append(self._team_operation_outputs(db, scope, undated))
        try:
            rows = merge(*sources, key=lambda row: row[0], reverse=True)
            eligible = (row for row in rows if before is None or row[0] < before)
            return list(eligible if limit is None else islice(eligible, limit))
        finally:
            for source in sources:
                source.close()

    def _team_card_day_outputs(self, db, reader, member, since_ms, until_ms):
        snapshot = self._team_output_snapshot()
        hints = self._team_output_hints(db, member, self._team_payload_operations(db))
        rows = self._team_output_page(db, reader, member, since_ms, until_ms, snapshot, LIMITS["page_max"] + 1, hints)
        if len(rows) > LIMITS["page_max"]:
            raise Refusal("VIEW_TOO_LARGE", "This day has too many outputs for one summary")
        outputs = [row[1] for row in rows]
        answer = {"outputs": outputs, "releases": [row for row in outputs if row["kind"] == "release"]}
        return self._team_output_bound(answer)

    def _team_output_bound(self, answer):
        if len(_json(answer).encode("utf-8")) > LIMITS["summary_utf8_bytes"]:
            raise Refusal("VIEW_TOO_LARGE", "The Team outputs do not fit in one bounded response")
        return answer

    def _view_workspace_team_card_outputs(self, db, actor, args):
        agents = self._team_output_agents(db, actor, args.get("workspace_id"), args.get("actor_ids"))
        now = _now_ms()
        today, start, end = _day_bounds(now, args.get("time_zone"))
        snapshot = self._team_output_snapshot(now)
        payload_operations = self._team_payload_operations(db)
        items = []
        for member in agents:
            hints = self._team_output_hints(db, member, payload_operations)
            rows = self._team_output_page(db, actor, member, now - RECENT_MS, now + 1, snapshot, PREVIEW_LIMIT, hints)
            release_scope = dict(snapshot, actor=actor, member=member, since=start,
                                 until=min(end, snapshot["as_of_ms"]), before_ms=MAX_POSITION,
                                 before_release=MAX_POSITION)
            releases = [output for _, output in self._team_release_outputs(db, release_scope)]
            cursor = dict(snapshot, before=list(rows[-1][0])) if rows else None
            items.append({"actor_id": member, "outputs": [row[1] for row in rows], "next_cursor": cursor,
                          "releases": releases})
        return self._team_output_bound({"instance_id": self.instance_id, "today": today, "items": items})

    def _view_workspace_team_card_output_history(self, db, actor, args):
        member, = self._team_output_agents(db, actor, args.get("workspace_id"), [args.get("actor_id")])
        limit = _page_size(args)
        cursor = _output_cursor(args.get("cursor")) or self._team_output_snapshot()
        hints = self._team_output_hints(db, member, self._team_payload_operations(db))
        rows = self._team_output_page(db, actor, member, 0, MAX_POSITION, cursor, limit + 1, hints, include_undated=True)
        page = _bounded_page({"instance_id": self.instance_id, "actor_id": member}, rows, limit,
                             lambda row: dict(row[1], position=dict(cursor, before=list(row[0]))), "position")
        outputs = page.pop("items")
        for output in outputs:
            output.pop("position")
        return dict(page, outputs=outputs)
