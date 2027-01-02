"""Reader-scoped output tiles and history for Team cards."""

import json
from bisect import bisect_right
from contextlib import closing
from datetime import datetime, time, timedelta, timezone
from heapq import merge
from itertools import islice
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from . import image_dimensions
from .contract import LIMITS, READABLE, Refusal, _bounded_page, _identifier, _json, _page_size
from .cover_values import stored_value
from .delivery import _now_ms
from .file_tags import FILE_AVAILABLE, FILE_CARRIER_UNHELD, file_carrier_pairs
from .message_edit import reading, withheld
from .piece_clock import PREFIX as CLOCK_PREFIX
from .release_cards import identity_key
from .removal import VISIBLE


RECENT_MS = 14 * 24 * 60 * 60 * 1000
TIMED_HISTORY_START_MS = int(datetime(2026, 12, 1, tzinfo=ZoneInfo("America/Los_Angeles")).timestamp() * 1000)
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
           page.id AS page_id, page.scope_kind, page.scope_id, rev.revision, rev.title, substr(rev.body,1,160) AS opening
    FROM {operations}
    LEFT JOIN messages m ON m.author_id=o.actor_id AND m.operation_id=o.id
    LEFT JOIN topics t ON t.id=m.topic_id
    LEFT JOIN workspaces w ON w.id=t.workspace_id
    LEFT JOIN memory_revisions rev ON o.kind IN (""" + PAGE_KINDS + """)
      AND rev.author_id=o.actor_id AND rev.operation_id=o.id
    LEFT JOIN memory_items page ON page.id=rev.item_id
    LEFT JOIN memory_revisions current ON current.item_id=page.id AND current.revision=page.current_revision
    WHERE o.actor_id=:member AND {window}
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
_LEGACY = {
    "time": "coalesce(m.sent_ms,0)",
    "window": "o.recorded_ms IS NULL AND "
              "((m.sent_ms>=:since AND m.sent_ms<:legacy_until) OR (m.id IS NULL AND :include_undated)) "
              "AND (coalesce(m.sent_ms,0)<:before_ms OR "
              "(coalesce(m.sent_ms,0)=:before_ms AND o.rowid<=:before_op))",
    "newer_window": "(newer_op.recorded_ms IS NULL OR newer_op.recorded_ms<:until)",
    "order": "output_ms DESC",
}
_KNOWN_OPERATIONS = ("json_each(:exact_operations) requested "
                     "CROSS JOIN operations o ON o.actor_id=:member AND o.id=requested.value")
CARRIER_OPERATIONS = """
    SELECT m.operation_id
    FROM media_intents i INDEXED BY owned_media
    CROSS JOIN message_file_carriers f ON f.media_id=i.id
    CROSS JOIN messages m ON m.id=f.message_id
    WHERE i.actor_id=:member AND m.author_id=i.actor_id
"""
PAGE_OPERATIONS = "SELECT operation_id FROM memory_revisions WHERE author_id=:member"

# If the small lookup fills, keep its source index in SQL. The candidate set
# grows with output sources, without widening to the agent's whole journal.
_EXPANDED_OPERATIONS = """
    (
      SELECT value AS operation_id FROM json_each(:exact_operations)
      UNION
""" + CARRIER_OPERATIONS + """ AND :expand_files
      UNION
""" + PAGE_OPERATIONS + """ AND :expand_pages
    ) requested
    CROSS JOIN operations o ON o.actor_id=:member AND o.id=requested.operation_id
"""
KNOWN_TIMED_OUTPUTS = OP_OUTPUTS.format(operations=_KNOWN_OPERATIONS, **_RECORDED)
KNOWN_LEGACY_OUTPUTS = OP_OUTPUTS.format(operations=_KNOWN_OPERATIONS, **_LEGACY)
TIMED_OUTPUTS = OP_OUTPUTS.format(operations=_EXPANDED_OPERATIONS, **_RECORDED)
LEGACY_OUTPUTS = OP_OUTPUTS.format(operations=_EXPANDED_OPERATIONS, **_LEGACY)

PUBLIC_PAYLOAD_ROOT = """
    root.private_to IS NULL
    AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=root.id AND r.kind='unsent')
"""

CURRENT_COVER = """
    AND NOT EXISTS (SELECT 1 FROM message_acts b WHERE b.message_id=a.message_id
                    AND b.kind='cover' AND b.owner='' AND b.revision>a.revision)
"""

POST_PAYLOADS = """
    SELECT a.id,a.value,root.id AS root_id
    FROM messages m
    CROSS JOIN message_acts a INDEXED BY cover_payloads
    JOIN messages root ON root.id=a.message_id AND root.topic_id=m.topic_id
    WHERE m.id=? AND """ + PAYLOAD_FOR_POST + " AND " + PUBLIC_PAYLOAD_ROOT + CURRENT_COVER + """
    ORDER BY root.id DESC
"""

# Day counts and output pages use the same recorded time and legacy fence.
DATED_MESSAGE_OUTPUT = """
    ((o.recorded_ms>=:since AND o.recorded_ms<:until) OR
     (o.recorded_ms IS NULL AND m.sent_ms>=:since AND m.sent_ms<:legacy_until))
"""

# The cover index is global. Walk it once for the whole request, including
# timed and legacy posts.
PAYLOAD_SOURCE = """
    FROM message_acts a INDEXED BY cover_payloads
    CROSS JOIN messages m ON m.id=json_extract(a.value,'$.payload.message_id')
    CROSS JOIN operations o ON o.actor_id=m.author_id AND o.id=m.operation_id
"""

PAYLOAD_WINDOW = """
    WHERE a.kind='cover' AND a.owner='' AND json_extract(a.value,'$.payload.message_id')>''
      AND m.author_id IN (SELECT value FROM json_each(:members)) AND m.private_to IS NULL
      AND """ + DATED_MESSAGE_OUTPUT + " AND " + VISIBLE + CURRENT_COVER + """
      AND (a.message_id=m.id OR EXISTS (
        SELECT 1 FROM messages root WHERE root.id=a.message_id AND root.topic_id=m.topic_id
          AND """ + PUBLIC_PAYLOAD_ROOT + """
      ))
"""

PAYLOAD_CANDIDATES = """
    SELECT m.author_id,m.operation_id,m.id AS message_id,a.message_id AS root_id,
           o.rowid AS ordinal,coalesce(o.recorded_ms,m.sent_ms) AS output_ms
""" + PAYLOAD_SOURCE + """
    JOIN topics t ON t.id=m.topic_id
    JOIN workspaces w ON w.id=t.workspace_id
""" + PAYLOAD_WINDOW + """
      AND output_ms<=:before_ms AND """ + READABLE + """
    ORDER BY m.author_id,output_ms DESC,o.rowid DESC
"""

CALENDAR_WINDOWS = """
    WITH windows AS MATERIALIZED (
      SELECT key AS day_index,CAST(json_extract(value,'$[0]') AS INTEGER) AS start_ms,
             CAST(json_extract(value,'$[1]') AS INTEGER) AS end_ms
      FROM json_each(:windows)
    )
    SELECT m.author_id,m.topic_id,day.day_index,count(*)
"""

CALENDAR_OUTPUT_DAY = """
    CROSS JOIN windows day ON coalesce(o.recorded_ms,m.sent_ms)>=day.start_ms
      AND coalesce(o.recorded_ms,m.sent_ms)<day.end_ms
"""

CALENDAR_OUTPUT_GROUP = " GROUP BY m.author_id,m.topic_id,day.day_index"

CALENDAR_PAYLOAD_COUNTS = CALENDAR_WINDOWS + PAYLOAD_SOURCE + CALENDAR_OUTPUT_DAY + PAYLOAD_WINDOW + """
      AND (:held='[]' OR (
        m.id NOT IN (SELECT value FROM json_each(:held))
        AND a.message_id NOT IN (SELECT value FROM json_each(:held))
      ))
""" + CALENDAR_OUTPUT_GROUP

CALENDAR_FILE_COUNTS = CALENDAR_WINDOWS + """
    FROM json_each(:members) member
    CROSS JOIN media_intents i INDEXED BY owned_media ON i.actor_id=member.value
    CROSS JOIN message_file_carriers f ON f.media_id=i.id
    CROSS JOIN messages m ON m.id=f.message_id AND m.author_id=i.actor_id AND m.topic_id=f.topic_id
    CROSS JOIN operations o ON o.actor_id=m.author_id AND o.id=m.operation_id
""" + CALENDAR_OUTPUT_DAY + """
    WHERE m.private_to IS NULL AND """ + DATED_MESSAGE_OUTPUT + " AND " + VISIBLE + """
      AND """ + FILE_CARRIER_UNHELD + " AND " + FILE_AVAILABLE + """
      AND (:held='[]' OR m.id NOT IN (SELECT value FROM json_each(:held)))
""" + CALENDAR_OUTPUT_GROUP

CALENDAR_PAGE_ROWS = """
    SELECT rev.author_id,page.id AS page_id,page.scope_kind,page.scope_id,o.recorded_ms AS output_ms
    FROM json_each(:members) member
    CROSS JOIN memory_revisions rev ON rev.author_id=member.value
    CROSS JOIN operations o ON o.actor_id=rev.author_id AND o.id=rev.operation_id
    JOIN memory_items page ON page.id=rev.item_id
    JOIN memory_revisions current ON current.item_id=page.id AND current.revision=page.current_revision
    WHERE o.kind IN (""" + PAGE_KINDS + """) AND o.recorded_ms>=:since AND o.recorded_ms<:until
      AND rev.draft=0 AND rev.deleted=0 AND current.draft=0 AND current.deleted=0
"""

# Find owned Build pieces once for the requested agents. Only their items
# reach the release ledger, by its existing item-to-release clock keys.
# Older releases can have a retained stage or topic release instead.
# For a combined release, the carried source closed in the transaction that
# opened the release piece. Entry order separates consecutive combines when
# the same item was returned and carried again within one millisecond.
RELEASE_OUTPUTS = """
    WITH builds AS MATERIALIZED (
      SELECT max(e.seq) AS entry
      FROM pipeline_stage_entries e INDEXED BY stage_history
      WHERE e.workspace_id=:release_workspace AND e.stage_id='build' AND e.left_ms IS NOT NULL
      GROUP BY e.piece_id
    ), owned AS MATERIALIZED (
      SELECT e.piece_id,coalesce(
          json_extract(clock.value,'$.lane'),
          (SELECT f.by_actor FROM pipeline_piece_freezes f INDEXED BY freeze_of_piece
           WHERE f.piece_id=e.piece_id ORDER BY f.seq DESC LIMIT 1),
          e.entered_by
        ) AS member
      FROM builds CROSS JOIN pipeline_stage_entries e ON e.seq=builds.entry
      LEFT JOIN metadata clock ON clock.key=:clock_prefix||e.piece_id
      WHERE member IN (SELECT value FROM json_each(:members))
    )
    SELECT owned.member,r.number,r.deployed_ms,json_group_array(DISTINCT m.number) AS attributed_items
    FROM owned
    CROSS JOIN pipeline_pieces p ON p.id=owned.piece_id AND p.kind='piece'
    CROSS JOIN pipeline_piece_members m ON m.piece_id=p.id AND m.left_reason IS NOT 'dropped'
    CROSS JOIN topics t ON t.id=p.topic_id
    CROSS JOIN workspaces w ON w.id=t.workspace_id
    LEFT JOIN metadata live ON live.key=:live_prefix||m.number
    LEFT JOIN pipeline_done_topics done ON done.topic_id=p.topic_id
    LEFT JOIN pipeline_piece_members current INDEXED BY one_piece_per_item
      ON current.workspace_id=m.workspace_id AND current.number=m.number AND current.left_ms IS NULL
    LEFT JOIN pipeline_pieces carry ON carry.id=current.piece_id AND carry.kind='release'
    LEFT JOIN pipeline_stage_entries shipped ON shipped.seq=(
      SELECT e.seq FROM pipeline_stage_entries e INDEXED BY piece_entries
      WHERE e.piece_id=carry.id ORDER BY e.seq DESC LIMIT 1
    ) AND shipped.left_outcome='shipped'
    LEFT JOIN pipeline_stage_entries source_end ON source_end.seq=(
      SELECT e.seq FROM pipeline_stage_entries e INDEXED BY piece_entries
      WHERE live.key IS NULL AND e.piece_id=p.id ORDER BY e.seq DESC LIMIT 1
    ) AND source_end.left_outcome='shipped'
    CROSS JOIN releases r ON r.number=coalesce(
      json_extract(live.value,'$.release'),cast(substr(shipped.left_note,length('Shipped in release ')+1) AS INTEGER),
      cast(substr(source_end.left_note,length('Shipped in release ')+1) AS INTEGER),done.release
    )
    WHERE r.recorded_ms<:as_of_ms AND r.deployed_ms>=:since AND r.deployed_ms<:until
      AND (r.deployed_ms<:before_ms OR (r.deployed_ms=:before_ms AND
           (:before_release IS NULL OR r.number<:before_release)))
      AND EXISTS (SELECT 1 FROM json_each(r.items) item WHERE item.value=m.number)
      AND """ + READABLE + """
      AND p.id=CASE WHEN shipped.left_note='Shipped in release '||r.number THEN (
        SELECT old.piece_id
        FROM pipeline_piece_members old INDEXED BY item_pieces
        CROSS JOIN pipeline_stage_entries final INDEXED BY piece_entries ON final.piece_id=old.piece_id
        CROSS JOIN pipeline_stage_entries combined ON combined.seq=(
          SELECT first.seq FROM pipeline_stage_entries first INDEXED BY piece_entries
          WHERE first.piece_id=carry.id ORDER BY first.seq LIMIT 1
        )
        WHERE old.workspace_id=m.workspace_id AND old.number=m.number AND old.left_reason='combined'
          AND old.left_ms=combined.entered_ms AND final.left_outcome='combined' AND final.seq<combined.seq
        ORDER BY final.seq DESC LIMIT 1
      ) ELSE (
        SELECT old.piece_id
        FROM pipeline_piece_members old INDEXED BY item_pieces
        CROSS JOIN pipeline_pieces source ON source.id=old.piece_id AND source.kind='piece'
        CROSS JOIN pipeline_stage_entries entry INDEXED BY piece_entries ON entry.piece_id=old.piece_id
        WHERE old.workspace_id=m.workspace_id AND old.number=m.number AND old.left_reason IS NOT 'dropped'
          AND entry.stage_id='build' AND entry.entered_ms<=r.recorded_ms
        ORDER BY entry.seq DESC LIMIT 1
      ) END
    GROUP BY owned.member,r.number
    ORDER BY r.deployed_ms DESC,r.number DESC
    LIMIT :limit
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
    def _team_batch_ids(self, args, limit=LIMITS["workspace_members"]):
        requested = args.get("actor_ids")
        allow_missing = args.get("allow_missing", False)
        if not isinstance(requested, list) or not 1 <= len(requested) <= limit:
            raise Refusal("INVALID_ARGUMENT", "Name a bounded list of Team agent IDs")
        if type(allow_missing) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Use a boolean for allow_missing")
        actor_ids = []
        for identity in requested:
            try:
                actor_ids.append(_identifier(identity, "agent ID"))
            except Refusal:
                if not allow_missing:
                    raise
        if len(set(actor_ids)) != len(actor_ids):
            raise Refusal("INVALID_ARGUMENT", "Name each Team agent once")
        return actor_ids, allow_missing

    def _team_output_agents(self, db, reader, workspace_id, actor_ids, *, allow_missing=False):
        workspace = self._workspace(db, reader, workspace_id)
        members = db.execute(
            "SELECT a.id FROM json_each(?) requested "
            "JOIN workspace_members member ON member.workspace_id=? AND member.actor_id=requested.value "
            "JOIN actors a ON a.id=member.actor_id AND a.kind='agent' ORDER BY requested.key",
            (_json(actor_ids), workspace["id"]),
        ).fetchall()
        if not allow_missing and len(members) != len(actor_ids):
            raise Refusal("FORBIDDEN", "The requested outputs must belong to agents on this Team")
        return [member[0] for member in members]

    def _team_output_snapshot(self, now=None):
        return {"as_of_ms": (_now_ms() if now is None else now) + 1, "before": None}

    def _team_payload_operations(self, db, reader, members, since, until, cursor, limit):
        before = cursor["before"]
        until = min(until, cursor["as_of_ms"])
        scope = dict(actor=reader, members=_json(members), since=max(0, since), until=until,
                     legacy_until=min(until, TIMED_HISTORY_START_MS), before_ms=before[0] if before else MAX_POSITION)
        by_author = {member: set() for member in members}
        remaining = len(members)
        with closing(db.execute(PAYLOAD_CANDIDATES, scope)) as rows:
            for row in rows:
                operations = by_author[row["author_id"]]
                if len(operations) == limit or withheld(row["message_id"]) or withheld(row["root_id"]):
                    continue
                key = (row["output_ms"] or 0, 1, f"{row['ordinal']:019d}", "1:" + row["root_id"])
                if before is not None and key >= before:
                    continue
                operations.add(row["operation_id"])
                if len(operations) == limit:
                    remaining -= 1
                    if not remaining:
                        break
        return by_author

    def _team_output_hints(self, db, member, payload_operations):
        scope = {"member": member, "hint_limit": OUTPUT_HINT_LIMIT + 1}
        pages = db.execute(PAGE_OPERATIONS + " LIMIT :hint_limit", scope).fetchall()
        # Agents' post attachments are published under their own media owner.
        # Delegated publication can carry another writer's media for a person.
        files = db.execute(CARRIER_OPERATIONS + " LIMIT :hint_limit", scope).fetchall()
        expand_files = len(files) > OUTPUT_HINT_LIMIT
        expand_pages = len(pages) > OUTPUT_HINT_LIMIT
        operations = set(payload_operations)
        if not expand_files:
            operations.update(row[0] for row in files)
        if not expand_pages:
            operations.update(row[0] for row in pages)
        return dict(exact_operations=_json(sorted(operations)), expand_files=expand_files, expand_pages=expand_pages)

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
                    "topic_id": row["topic_id"], "source_ref": source, "cover_root_id": act["root_id"],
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
                    outputs = (("", {"kind": "page", "title": row["title"], "opening": row["opening"], "recorded_ms": recorded, "owner_scope": owner,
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

    def _team_release_scope(self, db, reader, members, since, until, cursor, limit):
        workspace = db.execute("SELECT workspace_id FROM pipelines WHERE ships_in_releases=1").fetchone()
        if workspace is None:
            return None
        before = cursor["before"]
        return dict(release_workspace=workspace[0], actor=reader, members=_json(members),
                    clock_prefix=CLOCK_PREFIX, live_prefix=CLOCK_PREFIX + "live:", since=since,
                    until=min(until, cursor["as_of_ms"]), as_of_ms=cursor["as_of_ms"], limit=limit,
                    before_ms=before[0] if before else MAX_POSITION,
                    before_release=int(before[2]) if before and before[1] == 0 else None)

    def _team_release_outputs(self, db, reader, members, since, until, cursor, *, limit=-1):
        outputs = {member: [] for member in members}
        scope = self._team_release_scope(db, reader, members, since, until, cursor, limit)
        if scope is None:
            return outputs
        try:
            topic = self._topic(db, reader, RELEASES_TOPIC)["id"]
        except Refusal:
            topic = None
        locations = {}
        with closing(db.execute(RELEASE_OUTPUTS, scope)) as rows:
            for row in rows:
                number, deployed = row["number"], row["deployed_ms"]
                if number not in locations:
                    locations[number] = self._team_release_location(db, reader, scope["release_workspace"], number, topic)
                topic_id, message_id = locations[number]
                key = (deployed, 0, f"{number:019d}", "")
                output = {
                    "kind": "release", "title": "Release %d" % number, "recorded_ms": deployed,
                    "release": number, "deployed_ms": deployed, "item_numbers": sorted(json.loads(row["attributed_items"])),
                    "topic_id": topic_id, "message_id": message_id,
                }
                outputs[row["member"]].append((key, output))
        return outputs

    def _team_output_page(self, db, reader, member, since, until, cursor, limit, hints, releases, include_undated=False):
        before = cursor["before"]
        expanded = hints["expand_files"] or hints["expand_pages"]
        until = min(until, cursor["as_of_ms"])
        legacy_until = min(until, TIMED_HISTORY_START_MS)
        scope = dict(cursor, actor=reader, member=member, since=max(0, since), until=until,
                     legacy_until=legacy_until, include_undated=include_undated,
                     **hints,
                     before_ms=before[0] if before else MAX_POSITION,
                     before_op=(int(before[2]) if before[1] == 1 else 0) if before else MAX_POSITION)
        sources = []
        if expanded or hints["exact_operations"] != "[]":
            timed = TIMED_OUTPUTS if expanded else KNOWN_TIMED_OUTPUTS
            sources.append(self._team_operation_outputs(db, scope, timed))
            if include_undated or since < legacy_until:
                legacy = LEGACY_OUTPUTS if expanded else KNOWN_LEGACY_OUTPUTS
                sources.append(self._team_operation_outputs(db, scope, legacy))
        try:
            rows = merge(releases, *sources, key=lambda row: row[0], reverse=True)
            eligible = (row for row in rows if before is None or row[0] < before)
            page = list(eligible if limit is None else islice(eligible, limit))
            image_dimensions.measure_page(db, (output for _, output in page))
            return page
        finally:
            for source in sources:
                source.close()

    def _team_calendar_output_counts(self, db, reader, members, boundaries, since, until, snapshot):
        counts = {member: [0] * (len(boundaries) - 1) for member in members}
        view = reading.get()
        held = sorted(view.held) if view is not None and view.agent else []
        scope = dict(actor=reader, members=_json(members), since=since, until=until,
                     legacy_until=min(until, TIMED_HISTORY_START_MS), held=_json(held),
                     windows=_json(list(zip(boundaries, boundaries[1:]))))

        def day_index(timestamp):
            return bisect_right(boundaries, timestamp) - 1

        readable_scopes = {}

        def readable(kind, owner):
            scope_key = (kind, owner)
            if scope_key not in readable_scopes:
                try:
                    self._memory_scope(db, reader, {"kind": kind, "id": owner})
                except Refusal as error:
                    if error.code != "FORBIDDEN":
                        raise
                    readable_scopes[scope_key] = False
                else:
                    readable_scopes[scope_key] = True
            return readable_scopes[scope_key]

        for query in (CALENDAR_FILE_COUNTS, CALENDAR_PAYLOAD_COUNTS):
            for author, topic, day, count in db.execute(query, scope):
                if readable("topic", topic):
                    counts[author][day] += count

        # Multiple revisions of one Notebook count as one output on each day.
        pages = {(author, page, day_index(stamp))
                 for author, page, kind, owner, stamp in db.execute(CALENDAR_PAGE_ROWS, scope)
                 if readable(kind, owner)}
        for author, _, day in pages:
            counts[author][day] += 1

        release_scope = self._team_release_scope(db, reader, members, since, until, snapshot, -1)
        if release_scope and db.execute(
            "SELECT 1 FROM releases WHERE deployed_ms>=:since AND deployed_ms<:until AND recorded_ms<:as_of_ms LIMIT 1",
            release_scope,
        ).fetchone():
            for author, _, stamp, _ in db.execute(RELEASE_OUTPUTS, release_scope):
                counts[author][day_index(stamp)] += 1
        return counts

    def _team_card_day_outputs(self, db, reader, member, since_ms, until_ms):
        snapshot = self._team_output_snapshot()
        limit = LIMITS["page_max"] + 1
        payloads = self._team_payload_operations(db, reader, [member], since_ms, until_ms, snapshot, limit)
        hints = self._team_output_hints(db, member, payloads[member])
        releases = self._team_release_outputs(db, reader, [member], since_ms, until_ms, snapshot, limit=limit)[member]
        rows = self._team_output_page(db, reader, member, since_ms, until_ms, snapshot, limit, hints, releases)
        if len(rows) > LIMITS["page_max"]:
            raise Refusal("VIEW_TOO_LARGE", "This day has too many outputs for one summary")
        outputs = [row[1] for row in rows]
        answer = {"outputs": outputs, "releases": [row for row in outputs if row["kind"] == "release"]}
        return self._team_output_bound(answer)

    def _team_output_bound(self, answer):
        limit = LIMITS["summary_utf8_bytes"]
        if len(_json(answer).encode("utf-8")) <= limit:
            return answer
        # The focus identity is optional in larger previews and day answers.
        # Keep the original rows and links when they fit without it.
        for card in answer.get("items", [answer]):
            for output in card["outputs"]:
                output.pop("cover_root_id", None)
        if len(_json(answer).encode("utf-8")) > limit:
            raise Refusal("VIEW_TOO_LARGE", "The Team outputs do not fit in one bounded response")
        return answer

    def _view_workspace_team_card_outputs(self, db, actor, args):
        actor_ids, allow_missing = self._team_batch_ids(args)
        agents = self._team_output_agents(db, actor, args.get("workspace_id"), actor_ids, allow_missing=allow_missing)
        now = _now_ms()
        today, start, end = _day_bounds(now, args.get("time_zone"))
        if not agents:
            return {"instance_id": self.instance_id, "today": today, "items": []}
        snapshot = self._team_output_snapshot(now)
        since = now - RECENT_MS
        payloads = self._team_payload_operations(db, actor, agents, since, now + 1, snapshot, PREVIEW_LIMIT)
        all_releases = self._team_release_outputs(db, actor, agents, since, now + 1, snapshot)
        items = []
        for member in agents:
            hints = self._team_output_hints(db, member, payloads[member])
            release_rows = all_releases[member]
            rows = self._team_output_page(db, actor, member, since, now + 1, snapshot, PREVIEW_LIMIT, hints, release_rows)
            releases = [output for key, output in release_rows if start <= key[0] < end]
            cursor = dict(snapshot, before=list(rows[-1][0])) if rows else None
            items.append({"actor_id": member, "outputs": [row[1] for row in rows], "next_cursor": cursor,
                          "releases": releases})
        return self._team_output_bound({"instance_id": self.instance_id, "today": today, "items": items})

    def _view_workspace_team_card_output_history(self, db, actor, args):
        member, = self._team_output_agents(db, actor, args.get("workspace_id"), [_identifier(args.get("actor_id"), "agent ID")])
        limit = _page_size(args)
        cursor = _output_cursor(args.get("cursor")) or self._team_output_snapshot()
        payloads = self._team_payload_operations(db, actor, [member], 0, MAX_POSITION, cursor, limit + 1)
        hints = self._team_output_hints(db, member, payloads[member])
        releases = self._team_release_outputs(db, actor, [member], 0, MAX_POSITION, cursor, limit=limit + 1)[member]
        rows = self._team_output_page(db, actor, member, 0, MAX_POSITION, cursor, limit + 1, hints, releases, include_undated=True)
        page = _bounded_page({"instance_id": self.instance_id, "actor_id": member}, rows, limit,
                             lambda row: dict(row[1], position=dict(cursor, before=list(row[0]))), "position")
        outputs = page.pop("items")
        for output in outputs:
            output.pop("position")
        return dict(page, outputs=outputs)
