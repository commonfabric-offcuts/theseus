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
_LEGACY = {
    "time": "coalesce(m.sent_ms,0)",
    "window": "o.recorded_ms IS NULL AND "
              "((m.sent_ms>=:since AND m.sent_ms<:legacy_until) OR (m.id IS NULL AND :include_undated)) "
              "AND (coalesce(m.sent_ms,0)<:before_ms OR "
              "(coalesce(m.sent_ms,0)=:before_ms AND o.rowid<=:before_op))",
    "newer_window": "(newer_op.recorded_ms IS NULL OR newer_op.recorded_ms<:until)",
    "order": "output_ms DESC",
}
_AUTHOR_OPERATIONS = "operations o INDEXED BY operations_actor_recorded"
_KNOWN_OPERATIONS = ("json_each(:exact_operations) requested "
                     "CROSS JOIN operations o ON o.actor_id=:member AND o.id=requested.value")
TIMED_OUTPUTS = OP_OUTPUTS.format(operations=_AUTHOR_OPERATIONS, **_RECORDED)
LEGACY_OUTPUTS = OP_OUTPUTS.format(operations=_AUTHOR_OPERATIONS, **_LEGACY)
KNOWN_TIMED_OUTPUTS = OP_OUTPUTS.format(operations=_KNOWN_OPERATIONS, **_RECORDED)
KNOWN_LEGACY_OUTPUTS = OP_OUTPUTS.format(operations=_KNOWN_OPERATIONS, **_LEGACY)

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
    def _team_batch_ids(self, args):
        requested = args.get("actor_ids")
        allow_missing = args.get("allow_missing", False)
        if not isinstance(requested, list) or not 1 <= len(requested) <= LIMITS["workspace_members"]:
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

    def _team_release_outputs(self, db, reader, members, since, until, cursor, *, limit=-1):
        outputs = {member: [] for member in members}
        workspace = db.execute("SELECT workspace_id FROM pipelines WHERE ships_in_releases=1").fetchone()
        if workspace is None:
            return outputs
        before = cursor["before"]
        scope = dict(release_workspace=workspace[0], actor=reader, members=_json(members),
                     clock_prefix=CLOCK_PREFIX, live_prefix=CLOCK_PREFIX + "live:", since=since,
                     until=min(until, cursor["as_of_ms"]), as_of_ms=cursor["as_of_ms"], limit=limit,
                     before_ms=before[0] if before else MAX_POSITION,
                     before_release=int(before[2]) if before and before[1] == 0 else None)
        try:
            topic = self._topic(db, reader, RELEASES_TOPIC)["id"]
        except Refusal:
            topic = None
        locations = {}
        with closing(db.execute(RELEASE_OUTPUTS, scope)) as rows:
            for row in rows:
                number, deployed = row["number"], row["deployed_ms"]
                if number not in locations:
                    locations[number] = self._team_release_location(db, reader, workspace[0], number, topic)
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
        post_operations, has_pages, exact_operations = hints
        until = min(until, cursor["as_of_ms"])
        legacy_until = min(until, TIMED_HISTORY_START_MS)
        scope = dict(cursor, actor=reader, member=member, since=max(0, since), until=until,
                     legacy_until=legacy_until, include_undated=include_undated,
                     post_operations=post_operations, has_pages=has_pages, exact_operations=exact_operations,
                     before_ms=before[0] if before else MAX_POSITION,
                     before_op=(int(before[2]) if before[1] == 1 else 0) if before else MAX_POSITION)
        sources = []
        if post_operations != "[]" or has_pages:
            timed = TIMED_OUTPUTS if exact_operations is None else KNOWN_TIMED_OUTPUTS
            sources.append(self._team_operation_outputs(db, scope, timed))
            if include_undated or since < legacy_until:
                legacy = LEGACY_OUTPUTS if exact_operations is None else KNOWN_LEGACY_OUTPUTS
                sources.append(self._team_operation_outputs(db, scope, legacy))
        try:
            rows = merge(releases, *sources, key=lambda row: row[0], reverse=True)
            eligible = (row for row in rows if before is None or row[0] < before)
            return list(eligible if limit is None else islice(eligible, limit))
        finally:
            for source in sources:
                source.close()

    def _team_card_day_outputs(self, db, reader, member, since_ms, until_ms):
        snapshot = self._team_output_snapshot()
        hints = self._team_output_hints(db, member, self._team_payload_operations(db))
        limit = LIMITS["page_max"] + 1
        releases = self._team_release_outputs(db, reader, [member], since_ms, until_ms, snapshot, limit=limit)[member]
        rows = self._team_output_page(db, reader, member, since_ms, until_ms, snapshot, limit, hints, releases)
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
        actor_ids, allow_missing = self._team_batch_ids(args)
        agents = self._team_output_agents(db, actor, args.get("workspace_id"), actor_ids, allow_missing=allow_missing)
        now = _now_ms()
        today, start, end = _day_bounds(now, args.get("time_zone"))
        if not agents:
            return {"instance_id": self.instance_id, "today": today, "items": []}
        snapshot = self._team_output_snapshot(now)
        payload_operations = self._team_payload_operations(db)
        since = now - RECENT_MS
        all_releases = self._team_release_outputs(db, actor, agents, since, now + 1, snapshot)
        items = []
        for member in agents:
            hints = self._team_output_hints(db, member, payload_operations)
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
        hints = self._team_output_hints(db, member, self._team_payload_operations(db))
        releases = self._team_release_outputs(db, actor, [member], 0, MAX_POSITION, cursor, limit=limit + 1)[member]
        rows = self._team_output_page(db, actor, member, 0, MAX_POSITION, cursor, limit + 1, hints, releases, include_undated=True)
        page = _bounded_page({"instance_id": self.instance_id, "actor_id": member}, rows, limit,
                             lambda row: dict(row[1], position=dict(cursor, before=list(row[0]))), "position")
        outputs = page.pop("items")
        for output in outputs:
            output.pop("position")
        return dict(page, outputs=outputs)
