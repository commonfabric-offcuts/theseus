from __future__ import annotations

"""Reader-scoped Team snapshots."""

import json
import re
from collections import OrderedDict
from contextlib import closing
from heapq import nsmallest
from secrets import token_urlsafe
from threading import Lock

from .blocking import WAITS_FROM_AN_ASK
from .contract import LIMITS, READABLE, Refusal, _bounded_page, _identifier, _json, _page_size, _prefix, organises
from .delivery import _now_ms
from .hosted_seats import ACTIVE_LIMIT
from .message_edit import mark, revision, withheld, words
from .removal import ACTIVE, VISIBLE
from .route_pins import RoutePinError
from .standing_conversation import excerpt
from .team_outputs import TeamOutputs
from .topic_preview import opening
from .work import work_by_topic


MESSAGE_WRITES = ("message.post", "message.send", "topic.create_and_send", "opening.publish", "message.edit",
                  "message.withdraw", "message.retract", "release_card.create", "release_card.update",
                  "stack.name", "stack.birth", "stack.cover")

CARD_WINDOW_MS = 14 * 24 * 60 * 60 * 1000
CARD_TOPIC_LIMIT = 3
CARD_HISTORY_WINDOW = 256
CARD_HISTORY_CATALOG_LIMIT = 256
CARD_HISTORY_CURSOR_LIMIT = 256
_CARD_HISTORY_CURSORS = OrderedDict()
_CARD_HISTORY_CURSORS_LOCK = Lock()
CARD_PUBLICATION_KINDS = ("message.post", "message.send", "topic.create_and_send", "opening.publish",
                          "release_card.create", "assessment.finish", "tool.record", "target.propose", "topic.update")
CARD_MENTIONS = re.compile(r"^(?:@[A-Za-z0-9_.-]+(?=[\s,:;!?]|$)[\s,:;]*)+")
CARD_PUBLICATIONS = ("o.kind IN (" + ",".join(repr(kind) for kind in CARD_PUBLICATION_KINDS)
                     + ") AND m.private_to IS NULL AND " + VISIBLE)
CARD_OPERATION_MESSAGES = """
    FROM operations o INDEXED BY operations_actor_recorded
    CROSS JOIN messages m INDEXED BY sqlite_autoindex_messages_2
      ON m.author_id=o.actor_id AND m.operation_id=o.id
"""
CARD_PREVIEW_RANGE = "o.recorded_ms>=:since AND o.recorded_ms<=:now"
CARD_PREVIEW_FLOOR = """
    SELECT o.recorded_ms,o.rowid AS operation_order
    FROM operations o INDEXED BY operations_actor_recorded
    WHERE o.actor_id=:member AND """ + CARD_PREVIEW_RANGE + """
    ORDER BY o.recorded_ms DESC,o.rowid DESC LIMIT 1 OFFSET :offset
"""
RECENT_CARD_TOPICS = """
    SELECT t.id AS topic_id,m.seq,substr(CAST(t.title AS BLOB),1,1025) AS title_prefix
""" + CARD_OPERATION_MESSAGES + """
    JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id
    WHERE o.actor_id=:member AND {position}
      AND """ + CARD_PUBLICATIONS + " AND " + READABLE + """
    ORDER BY o.recorded_ms DESC,o.rowid DESC
"""

# Read a fixed-size operation window before looking at any message or
# topic. A separate rowid seek resumes efficiently even within a tied time.
CARD_HISTORY_OPERATIONS = """
    SELECT o.rowid AS operation_order,o.recorded_ms,o.kind
    FROM operations o INDEXED BY operations_actor_recorded
    WHERE o.actor_id=:member AND {position}
    ORDER BY o.recorded_ms DESC,o.rowid DESC LIMIT :limit
"""
CARD_HISTORY_POSTS = """
    SELECT o.rowid AS operation_order,m.seq,t.id AS topic_id,
           substr(CAST(t.title AS BLOB),1,1025) AS title_prefix
    FROM json_each(:orders) requested
    CROSS JOIN operations o ON o.rowid=requested.value
    CROSS JOIN messages m INDEXED BY sqlite_autoindex_messages_2
      ON m.author_id=o.actor_id AND m.operation_id=o.id
    JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id
    WHERE o.actor_id=:member AND """ + CARD_PUBLICATIONS + " AND " + READABLE

CARD_HISTORY_MORE_TOPICS = """
    SELECT 1 FROM topics t JOIN workspaces w ON w.id=t.workspace_id
    WHERE t.id NOT IN (SELECT value FROM json_each(:emitted)) AND """ + READABLE + """
      AND EXISTS (
          SELECT 1 FROM messages m INDEXED BY public_actor_writing
          WHERE m.topic_id=t.id AND m.author_id=:member AND m.private_to IS NULL AND m.seq<=:through_seq
      )
    LIMIT 1
"""

CARD_POSTS = (
    "SELECT m.seq,m.id,m.author_id,m.sent_ms," + revision("m") + " AS revision,"
    " CASE WHEN r.kind='retracted' THEN '' ELSE " + words("m", chars=1024, plain=True) + " END AS body"
    " FROM messages m LEFT JOIN message_removals r ON r.message_id=m.id"
    " WHERE m.seq IN (SELECT value FROM json_each(?))")


def card_first_line(body):
    for line in (body or "").splitlines():
        line = CARD_MENTIONS.sub("", line.strip())
        text, truncated = opening(line)
        if text:
            return text, truncated
    return "", False


def card_history_position(stamp, order):
    return (stamp is not None, stamp if stamp is not None else 0, order)


class CardHistory:
    """One open All sheet, with one position per topic it has emitted."""

    def __init__(self, identity, through, through_seq):
        self.identity = identity
        self.through = through
        self.through_seq = through_seq
        self.emitted = {}
        self.lock = Lock()

    @classmethod
    def resume(cls, token, identity):
        with _CARD_HISTORY_CURSORS_LOCK:
            cursor = _CARD_HISTORY_CURSORS.get(token)
            if cursor is None or cursor[0].identity != identity:
                raise Refusal("RESYNC_REQUIRED", "Reopen All Topics to read this history again")
            _CARD_HISTORY_CURSORS.move_to_end(token)
            return cursor

    def continuation(self, operation):
        token = token_urlsafe(24)
        # Raw journal positions stay inside Core, including when an entire
        # window contains hidden material. Old bookmarks expire on restart.
        with _CARD_HISTORY_CURSORS_LOCK:
            _CARD_HISTORY_CURSORS[token] = (self, operation["recorded_ms"], operation["operation_order"])
            while len(_CARD_HISTORY_CURSORS) > CARD_HISTORY_CURSOR_LIMIT:
                _CARD_HISTORY_CURSORS.popitem(last=False)
        return {"token": token}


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
    SELECT h.turn_id, h.handed_ms, h.finished_ms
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

# Team keeps links to readable sources, never another actor's inbox envelope.
DELIVERY_HOLDS = """
    SELECT d.seq AS position,m.id AS message_id,t.id AS topic_id,
           coalesce(a.at_ms,r.created_ms,x.at_ms,edit.edited_ms,m.sent_ms) AS recorded_ms
    FROM delivery_groups g INDEXED BY eligible_groups
    CROSS JOIN deliveries d INDEXED BY pending_group_deliveries ON d.group_id=g.id AND d.state='pending'
    LEFT JOIN refresh_requests r ON r.id=d.request_id
    LEFT JOIN answer_receipts a ON a.id=d.answer_id
    LEFT JOIN message_removals x ON x.message_id=d.retraction_id
    LEFT JOIN message_revisions edit ON edit.message_id=d.message_id AND edit.revision=d.revision
    JOIN messages m ON m.id=coalesce(d.message_id,r.message_id,d.retraction_id)
    JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id
    WHERE g.recipient_id=:member AND g.active=1 AND g.pending_count>0
      AND m.private_to IS NULL AND """ + READABLE + " AND " + VISIBLE + """
      AND NOT EXISTS (SELECT 1 FROM hosted_seats s WHERE s.agent_id=:member AND s.end_state='ended')
"""

TEAM_HOLDS = """
    SELECT w.id AS position,w.id AS workspace_id,substr(CAST(w.title AS BLOB),1,1025) AS title_prefix
    FROM workspace_members m INDEXED BY actor_workspaces
    CROSS JOIN workspaces w ON w.id=m.workspace_id
    WHERE m.actor_id=:member AND (w.owner_id=:actor OR EXISTS (
        SELECT 1 FROM workspace_members viewer WHERE viewer.workspace_id=w.id AND viewer.actor_id=:actor
    ))
"""

PIECE_HOLDS = """
    SELECT e.seq AS position,p.id AS piece_id,p.topic_id,p.workspace_id,e.entered_ms AS recorded_ms,
           (SELECT min(i.number) FROM pipeline_piece_members i WHERE i.piece_id=p.id AND i.left_ms IS NULL) AS item_number
    FROM (""" + TEAM_HOLDS + """) visible
    CROSS JOIN pipeline_stage_entries e INDEXED BY open_entries
        ON e.workspace_id=visible.workspace_id AND e.left_ms IS NULL
    JOIN pipeline_pieces p ON p.id=e.piece_id
    JOIN topics t ON t.id=p.topic_id
    JOIN pipelines active ON active.workspace_id=e.workspace_id AND active.enabled=1
    WHERE e.stage_id='build' AND e.entered_by=:member AND p.kind='piece' AND t.archived=0 AND t.state<>'done'
"""

ASK_TOPICS = """
    SELECT t.id,t.kind,t.workspace_id
    FROM topic_waiting INDEXED BY reader_waiting
    CROSS JOIN topics t ON t.id=topic_waiting.topic_id JOIN workspaces w ON w.id=t.workspace_id
    WHERE topic_waiting.actor_id=:member AND """ + WAITS_FROM_AN_ASK + " AND " + READABLE

HOLD_ROWS = {"deliveries": DELIVERY_HOLDS, "pieces": PIECE_HOLDS, "teams": TEAM_HOLDS}
HOLD_CATEGORIES = ("deliveries", "asks", "pieces", "teams")

VISIBLE_UNANSWERED_WAKE = """
    WITH wake_range AS (
        SELECT a.handed_seq AS after,a.captured_seq AS through,r.finished_ms AS wake_ms,
               a.started_ms AS began_ms,NULL AS hosted_attempt
        FROM runner_state runner
        CROSS JOIN wake_attempts a INDEXED BY runner_attempts ON a.runner_token=runner.runner_token
        JOIN wake_results r ON r.attempt_id=a.id
        WHERE runner.id=1 AND a.recipient_id=:member AND a.started_ms>=:earliest
          AND r.outcome='accepted' AND r.finished_ms>=:since
        UNION ALL
        SELECT a.handed_seq,min(a.captured_seq,h.announced_seq),h.handed_ms,a.started_ms,h.attempt_id
        FROM hosted_turns h INDEXED BY hosted_turns_turn JOIN wake_attempts a ON a.id=h.attempt_id
        WHERE h.thread_id=:thread AND h.recipient_id=:member AND h.final_status='completed'
          AND h.handed_ms>=:since
    )
    SELECT 1 FROM wake_range
    WHERE EXISTS (
        SELECT 1 FROM (""" + DELIVERY_HOLDS + """) pending
        WHERE pending.position>coalesce(wake_range.after,0) AND pending.position<=wake_range.through
          AND pending.recorded_ms<=wake_range.wake_ms
          AND (wake_range.hosted_attempt IS NULL OR EXISTS (
              SELECT 1 FROM hosted_turn_topics origin
              WHERE origin.attempt_id=wake_range.hosted_attempt AND origin.topic_id=pending.topic_id
          ))
          AND NOT EXISTS (
              SELECT 1 FROM message_edit_sessions edit
              WHERE edit.message_id=pending.message_id AND edit.released_ms>=wake_range.began_ms
          )
    )
    LIMIT 1
"""


class Team(TeamOutputs):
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

    def _team_card_where(self, db, thread, turn):
        row = db.execute(
            "WITH topics_in_turn AS (SELECT DISTINCT origin.topic_id "
            "FROM hosted_turns hand INDEXED BY hosted_turns_turn "
            "JOIN hosted_turn_topics origin ON origin.attempt_id=hand.attempt_id "
            "WHERE hand.thread_id=? AND hand.turn_id=?) "
            "SELECT t.id,substr(CAST(t.title AS BLOB),1,1025) AS title_prefix,count(*) OVER ()-1 AS more "
            "FROM topics_in_turn origin JOIN topics t ON t.id=origin.topic_id "
            "ORDER BY t.id LIMIT 1", (thread, turn)).fetchone()
        if row is None:
            return None
        title, truncated = _prefix(row["title_prefix"])
        return {"topic_id": row["id"], "title": title, "title_truncated": truncated, "more": row["more"]}

    def _team_now(self, db, reader, member, thread, card_since=None):
        scope = {"actor": reader, "member": member, "thread": thread}
        row = db.execute(VISIBLE_OPEN_TURN, scope).fetchone()
        if row is not None:
            working = {"state": "working", "since_ms": row["handed_ms"]}
            piece = db.execute("SELECT item_number FROM (" + PIECE_HOLDS + ") piece "
                               "WHERE piece.item_number IS NOT NULL AND EXISTS ("
                               " SELECT 1 FROM hosted_turns hand INDEXED BY hosted_turns_turn "
                               " JOIN hosted_turn_topics origin ON origin.attempt_id=hand.attempt_id "
                               " WHERE hand.thread_id=:thread AND hand.turn_id=:turn "
                               " AND origin.topic_id=piece.topic_id) ORDER BY piece.position LIMIT 1",
                               dict(scope, turn=row["turn_id"])).fetchone()
            if piece is not None:
                working["item_number"] = piece["item_number"]
            if card_since is not None:
                working["where"] = self._team_card_where(db, thread, row["turn_id"])
            return working
        row = db.execute(VISIBLE_FINISHED_TURN, scope).fetchone()
        if row is None:
            return None
        idle = {"state": "idle", "since_ms": row["finished_ms"]}
        if card_since is not None and row["finished_ms"] >= card_since:
            idle["where"] = self._team_card_where(db, thread, row["turn_id"])
        return idle

    def _team_card_members(self, db, reader, workspace_id, actor_ids):
        workspace = self._workspace(db, reader, workspace_id)
        rows = db.execute(
            "SELECT a.id,a.enabled,coalesce(s.end_state,s.state) AS seat_state "
            "FROM json_each(?) requested "
            "JOIN workspace_members member ON member.workspace_id=? AND member.actor_id=requested.value "
            "JOIN actors a ON a.id=member.actor_id AND a.kind='agent' "
            "LEFT JOIN hosted_seats s ON s.agent_id=a.id ORDER BY requested.key",
            (_json(actor_ids), workspace["id"])).fetchall()
        if len(rows) != len(actor_ids):
            raise Refusal("FORBIDDEN", "The requested cards must belong to agents on this Team")
        return rows

    def _team_card_topic_rows(self, db, actor, rows):
        if not rows:
            return []
        post_seqs = [row["seq"] for row in rows]
        topics = list(dict.fromkeys(row["topic_id"] for row in rows))
        works = work_by_topic(db, self._waits_by_topic(db, topics, reader=actor), actor)
        posts = {}
        for row in db.execute(CARD_POSTS, (_json(post_seqs),)):
            text, truncated = card_first_line(row["body"])
            posts[row["seq"]] = {
                "id": row["id"], "author_id": row["author_id"], "sent_ms": row["sent_ms"],
                "revision": row["revision"], "opening": mark(row["id"], row["revision"], text),
                "truncated": truncated, "withheld": withheld(row["id"]),
            }
        items = []
        for row in rows:
            title, truncated = _prefix(row["title_prefix"])
            items.append({"topic_id": row["topic_id"], "title": title, "title_truncated": truncated,
                          "work": works[row["topic_id"]], "post": posts[row["seq"]]})
        return items

    def _team_card_recent_topics(self, db, actor, member, since, now):
        scope = {"actor": actor, "member": member, "since": since, "now": now, "offset": CARD_HISTORY_WINDOW - 1}
        floor = db.execute(CARD_PREVIEW_FLOOR, scope).fetchone()
        positions = (CARD_PREVIEW_RANGE,)
        if floor is not None:
            scope.update(floor_ms=floor["recorded_ms"], floor_order=floor["operation_order"])
            # The rowid range bounds reads even if the oldest timestamp in
            # the window is shared by thousands of earlier operations.
            positions = ("o.recorded_ms>:floor_ms AND o.recorded_ms<=:now",
                         "o.recorded_ms=:floor_ms AND o.rowid>=:floor_order")
        recent = {}
        for position in positions:
            with closing(db.execute(RECENT_CARD_TOPICS.format(position=position), scope)) as rows:
                for row in rows:
                    recent.setdefault(row["topic_id"], row)
                    if len(recent) == CARD_TOPIC_LIMIT:
                        return list(recent.values())
        return list(recent.values())

    def _view_workspace_team_cards(self, db, actor, args):
        actor_ids = args.get("actor_ids")
        if not isinstance(actor_ids, list) or not 1 <= len(actor_ids) <= LIMITS["workspace_members"]:
            raise Refusal("INVALID_ARGUMENT", "Name a bounded list of Team agent IDs")
        actor_ids = [_identifier(identity, "agent ID") for identity in actor_ids]
        if len(set(actor_ids)) != len(actor_ids):
            raise Refusal("INVALID_ARGUMENT", "Name each Team agent once")
        members = self._team_card_members(db, actor, args.get("workspace_id"), actor_ids)
        now = _now_ms()
        since = max(0, now - CARD_WINDOW_MS)
        rows, authors = [], []
        cards = {identity: {"actor_id": identity, "working_in": None, "topics": []} for identity in actor_ids}
        for identity in actor_ids:
            recent = self._team_card_recent_topics(db, actor, identity, since, now)
            rows.extend(recent)
            authors.extend([identity] * len(recent))
        for identity, topic in zip(authors, self._team_card_topic_rows(db, actor, rows)):
            cards[identity]["topics"].append(topic)
        for member in members:
            if not member["enabled"] or member["seat_state"] not in (None, "ready"):
                continue
            try:
                thread = self._hosted_thread(db, member["id"])
            except RoutePinError:
                continue
            if thread is not None:
                scope = {"actor": actor, "member": member["id"], "thread": thread}
                turn = db.execute(VISIBLE_OPEN_TURN, scope).fetchone()
                if turn is not None:
                    cards[member["id"]]["working_in"] = self._team_card_where(db, thread, turn["turn_id"])
        return {"instance_id": self.instance_id, "items": list(cards.values())}

    def _view_workspace_team_card_topics(self, db, actor, args):
        identity = _identifier(args.get("actor_id"), "agent ID")
        workspace_id = args.get("workspace_id")
        self._team_card_members(db, actor, workspace_id, [identity])
        limit = _page_size(args)
        cursor = args.get("cursor")
        owner = (self.instance_id, self.binding["authority_id"], self.binding["authority_epoch"], actor, workspace_id, identity)
        if cursor:
            history, before_ms, before_order = CardHistory.resume(cursor["token"], owner)
        else:
            through = db.execute("SELECT coalesce(max(rowid),0) FROM operations").fetchone()[0]
            through_seq = db.execute("SELECT coalesce(max(seq),0) FROM messages").fetchone()[0]
            history = CardHistory(owner, through, through_seq)
            before_ms = before_order = None
        scope = {"actor": actor, "member": identity, "before_order": before_order, "before_ms": before_ms}
        operations = self._team_card_history_operations(db, scope)
        window = operations[:CARD_HISTORY_WINDOW]
        by_order = {row["operation_order"]: row for row in window}
        orders = [order for order, row in by_order.items()
                  if order <= history.through and row["kind"] in CARD_PUBLICATION_KINDS]
        posts = {row["operation_order"]: row for row in db.execute(CARD_HISTORY_POSTS, dict(scope, orders=_json(orders)))}
        anchor = card_history_position(before_ms, before_order) if cursor else None
        with history.lock:
            seen, rows = set(), []
            for order in orders:
                row = posts.get(order)
                if row is None or row["topic_id"] in seen:
                    continue
                topic = row["topic_id"]
                seen.add(topic)
                prior = history.emitted.get(topic)
                if prior is not None and anchor is not None and prior >= anchor:
                    continue
                rows.append(row)
                if len(rows) > limit:
                    break
            shaped = self._team_card_topic_rows(db, actor, rows[:limit])
            items = {row["seq"]: dict(item, position=row["seq"]) for row, item in zip(rows, shaped)}
            page = _bounded_page({"instance_id": self.instance_id}, rows, limit, lambda row: items[row["seq"]], "position")
            emitted = rows[:len(page["items"])]
            for row in emitted:
                order = row["operation_order"]
                position = card_history_position(by_order[order]["recorded_ms"], order)
                history.emitted[row["topic_id"]] = max(history.emitted.get(row["topic_id"], position), position)
            if page["next_cursor"] is not None:
                page["next_cursor"] = history.continuation(by_order[emitted[-1]["operation_order"]])
            elif len(operations) > len(window):
                # A small catalog can prove there are no remaining topics
                # with keyed existence probes. Otherwise keep walking in
                # operation windows without scanning the topic catalog.
                last = window[-1]
                position = card_history_position(last["recorded_ms"], last["operation_order"])
                full_catalog = (len(history.emitted) > CARD_HISTORY_CATALOG_LIMIT or db.execute(
                    "SELECT rowid FROM topics ORDER BY rowid LIMIT 1 OFFSET ?", (CARD_HISTORY_CATALOG_LIMIT,),
                ).fetchone() is not None)
                if full_catalog or db.execute(
                    CARD_HISTORY_MORE_TOPICS,
                    dict(scope, emitted=_json([topic for topic, sent in history.emitted.items() if sent >= position]),
                         through_seq=history.through_seq),
                ).fetchone():
                    page["next_cursor"] = history.continuation(last)
            return page

    def _team_card_history_operations(self, db, scope):
        rows = []

        def take(position):
            if len(rows) <= CARD_HISTORY_WINDOW:
                rows.extend(db.execute(CARD_HISTORY_OPERATIONS.format(position=position),
                                       dict(scope, limit=CARD_HISTORY_WINDOW + 1 - len(rows))))

        if scope["before_ms"] is not None:
            take("o.recorded_ms=:before_ms AND o.rowid<:before_order")
            take("o.recorded_ms<:before_ms")
        elif scope["before_order"] is None:
            take("o.recorded_ms IS NOT NULL")
        if scope["before_order"] is not None and scope["before_ms"] is None:
            take("o.recorded_ms IS NULL AND o.rowid<:before_order")
        else:
            take("o.recorded_ms IS NULL")
        return rows

    def _team_member(self, db, reader, row, card_since=None):
        identity = row["actor_id"]
        name, truncated = _prefix(row["name_prefix"])
        kind, lifecycle, now = "person", row["seat_state"], None
        roles = {}
        if row["kind"] == "agent":
            roles = self._team_roles(db, reader, identity)
            try:
                thread = self._hosted_thread(db, identity)
            except RoutePinError:
                thread = None
            kind = "hosted" if lifecycle is not None or thread is not None else "mac"
            if thread is not None and lifecycle in (None, "ready") and row["enabled"]:
                now = self._team_now(db, reader, identity, thread, card_since=card_since)
        return {"actor_id": identity, "name": name, "name_truncated": truncated, "kind": kind,
                "enabled": bool(row["enabled"]), "seat_state": lifecycle, "now": now,
                "last_recorded_act": self._team_last_write(db, reader, identity), **roles}

    def _team_asks(self, db, scope):
        for topic in db.execute(ASK_TOPICS, scope):
            for ask in self._iter_waiting_asks(db, topic, scope["member"], after=scope.get("after", 0)):
                if ask["private_to"] is None:
                    yield {"position": ask["seq"], "message_id": ask["id"], "topic_id": topic["id"],
                           "recorded_ms": ask["sent_ms"]}

    def _team_stale(self, db, scope):
        # The global unanswered fact says when the streak began. A visible
        # pending delivery must belong to one of those exact wake ranges.
        fact = db.execute(
            "SELECT f.unanswered_since_ms FROM wake_facts f JOIN actors a ON a.id=f.recipient_id "
            "WHERE f.recipient_id=:member AND f.unanswered_wakes>0 AND a.enabled=1",
            scope).fetchone()
        if fact is None or fact[0] is None:
            return False
        try:
            thread = self._hosted_thread(db, scope["member"])
        except RoutePinError:
            thread = None
        # Claims last at most the runner's maximum lease. Keep the queue
        # search in the current runner's indexed range, even after years of history.
        return db.execute(VISIBLE_UNANSWERED_WAKE, dict(scope, thread=thread, since=fact[0],
                                                       earliest=fact[0] - 120000)).fetchone() is not None

    def _team_prompt(self, db, member):
        row = db.execute(
            "SELECT p.version,p.recorded_ms,substr(CAST(a.name AS BLOB),1,81) AS editor_name "
            "FROM agent_prompt_versions p JOIN actors a ON a.id=p.editor_id "
            "WHERE p.actor_id=? ORDER BY p.version DESC LIMIT 1", (member,)).fetchone()
        applied = self._applied_hosted_prompt_version(db, member)
        if row is None:
            return {"state": "missing", "version": None, "applied_version": applied}
        return {"state": "saved", "version": row["version"], "recorded_ms": row["recorded_ms"],
                "editor_name": _prefix(row["editor_name"], 80)[0], "applied_version": applied}

    def _team_holds(self, db, workspace, reader, member, now, card_openings=False):
        scope = {"actor": reader, "member": member}
        count, oldest = db.execute("SELECT count(*),min(recorded_ms) FROM (" + DELIVERY_HOLDS + ")", scope).fetchone()
        asks, earliest, ask_id = 0, None, None
        for ask in self._team_asks(db, scope):
            at = ask["recorded_ms"]
            if at is not None and (earliest is None or at < earliest):
                earliest = at
            asks += 1
            ask_id = ask["message_id"]
        counts = {"deliveries": count, "asks": asks}
        counts["pieces"] = db.execute("SELECT count(*) FROM (" + PIECE_HOLDS + ")", scope).fetchone()[0]
        counts["teams"] = db.execute("SELECT count(*) FROM (" + TEAM_HOLDS + ")", scope).fetchone()[0]
        holds = {category: {"count": counts[category], "view": "workspace_team_holds",
                            "args": {"workspace_id": workspace, "actor_id": member, "category": category}}
                 for category in HOLD_CATEGORIES}
        holds["deliveries"].update(oldest_ms=oldest, oldest_age_ms=max(0, now - oldest) if oldest is not None else None)
        holds["asks"]["oldest_ms"] = earliest
        if card_openings and asks == 1:
            row = db.execute("SELECT " + words("m", chars=1024, plain=True) + " AS body,"
                             + revision("m") + " AS revision FROM messages m WHERE m.id=? AND " + ACTIVE,
                             (ask_id,)).fetchone()
            if row is not None and (text := excerpt(row["body"])):
                holds["asks"]["opening"] = mark(ask_id, row["revision"], text)
                holds["asks"]["source_ref"] = {"kind": "message", "id": ask_id}
        return holds, bool(count and self._team_stale(db, scope))

    def _view_workspace_team_holds(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))
        member = _identifier(args.get("actor_id"), "actor_id")
        if not db.execute("SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?",
                          (workspace["id"], member)).fetchone():
            raise Refusal("FORBIDDEN", "No such member on this team")
        category = args.get("category")
        if category not in HOLD_CATEGORIES:
            raise Refusal("INVALID_ARGUMENT", "Use a Team hold category")
        cursor, limit = args.get("cursor", ""), _page_size(args)
        if category != "teams" and cursor and (not cursor.isascii() or not cursor.isdecimal() or
                                                  len(cursor) > 19 or int(cursor) > 9223372036854775807):
            raise Refusal("INVALID_ARGUMENT", "Use the previous Team hold cursor")
        after = cursor if category == "teams" else int(cursor or 0)
        scope = {"actor": actor, "member": member, "after": after, "count": limit + 1}
        if category == "asks":
            rows = nsmallest(limit + 1, self._team_asks(db, scope), key=lambda row: row["position"])
        else:
            rows = db.execute("SELECT * FROM (" + HOLD_ROWS[category] + ") "
                              "WHERE position>:after ORDER BY position LIMIT :count", scope).fetchall()

        def item(row):
            result = dict(row)
            result["position"] = str(result["position"])
            if category == "teams":
                result["title"], result["title_truncated"] = _prefix(result.pop("title_prefix"))
            return result

        return _bounded_page({"instance_id": self.instance_id, "workspace_id": workspace["id"],
                              "actor_id": member, "category": category}, rows, limit, item, "position")

    def _view_workspace_team(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))
        rows = db.execute(
            "SELECT a.id AS actor_id,a.kind,a.enabled,substr(CAST(a.name AS BLOB),1,1025) AS name_prefix,"
            "coalesce(s.end_state,s.state) AS seat_state "
            "FROM workspace_members m JOIN actors a ON a.id=m.actor_id LEFT JOIN hosted_seats s ON s.agent_id=a.id "
            "WHERE m.workspace_id=? ORDER BY m.actor_id LIMIT ?", (workspace["id"], LIMITS["workspace_members"]))
        now = _now_ms()
        card_locations = args.get("card_locations", False)
        card_since = max(0, now - CARD_WINDOW_MS) if card_locations else None
        items = []
        for row in rows:
            item = self._team_member(db, actor, row, card_since=card_since)
            holds, stale = self._team_holds(db, workspace["id"], actor, row["actor_id"], now, card_openings=card_locations)
            prompt = self._team_prompt(db, row["actor_id"]) if item.get("can_edit_roles") else None
            item.update(holds=holds, stale=stale, prompt=prompt)
            if row['kind'] == 'agent' and row['enabled']:
                try:
                    self._retirement_subject(db, actor, row['actor_id'])
                except Refusal:
                    pass
                else:
                    item['can_retire'] = True
            items.append(item)
        title, _ = _prefix(workspace["title"].encode("utf-8")[:1025])
        in_use = db.execute(
            "SELECT count(*) FROM hosted_seats s INDEXED BY hosted_seats_active JOIN workspaces w ON w.id=s.workspace_id "
            "WHERE s.end_state IS NOT 'ended' AND s.state IN ('pending','preparing','ready') "
            "AND (w.owner_id=? OR EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=w.id AND m.actor_id=?))",
            (actor, actor)).fetchone()[0]
        return {"instance_id": self.instance_id, "workspace_id": workspace["id"], "title": title,
                'workspace_revision': workspace['version'], 'can_add_agent': organises(workspace, actor),
                'can_add_hosted': workspace['owner_id'] == actor and self._actor_kind(db, actor) == 'human',
                "retired_revision": self._retired_roster_revision(db, workspace["id"]),
                "owner_id": workspace["owner_id"], "coordinator_id": workspace["coordinator_id"],
                "workspace_revision": workspace["version"],
                "may_add_members": organises(workspace, actor) and self._closed(db, workspace["id"]) is None,
                "hosted_seats": {"in_use": in_use, "limit": ACTIVE_LIMIT}, "items": items}
