from __future__ import annotations

"""Reader-scoped Team snapshots."""

import json
import re
import shlex
import uuid
from collections import OrderedDict
from hashlib import sha256
from heapq import nlargest, nsmallest
from itertools import islice
from secrets import token_urlsafe
from threading import Lock

from . import action_notices, reply_passages, scheduled_asks, snoozes, stale_asks
from .agent_roles import AGENT_ROLES, RESOLVED_ROLES
from .ask_choice_views import ask_rows
from .blocking import ASK_COLUMNS, WAITS_FROM_AN_ASK
from .choice_context import choice_context
from .data_subjects import answer_dismissals, discussion_answers
from .people import reader_title
from .contract import ACTOR_SEAT_ENDED, LIMITS, READABLE, Refusal, _bounded_page, _identifier, _json, _page_size, _prefix, manages_topic, organises, topic_management_roles
from .covers import dossier_question_ids
from .delivery import _now_ms
from .outside_agents import records_for as outside_records
from .dossier_attachment_titles import AttachmentTitles, wordless_sql
from .dossier_feed import addressed_open_roots, dossier_title, public_open_roots
from .for_you_checks import check_confirmations, checking_key, checking_records, pending_checks, wait_order
from .for_you_releases import acknowledge_release, release_notice_words, release_notices
from .for_you_wiki_deadlines import acknowledge_deadline, deadline_notices, deadline_zone
from .hosted_seats import ACTIVE_LIMIT, SEAT_MODELS
from .message_edit import current_words, edited, mark, plain, revision, withheld, words
from .withdrawal import OWN_WITHDRAWN_ASK
from .outcome_asks import record_asks_read
from .outcome_end import ENDED
from .removal import ACTIVE, VISIBLE
from .route_pins import RoutePinError
from .stacks import StackRoots, current_acts
from .standing_conversation import excerpt
from .team_outputs import TeamOutputs
from .topic_preview import OPENING_CHARS, opening
from .whispers import VISIBLE as WHISPER_VISIBLE
from .work import work_by_topic
from .workspace_waits import WorkspaceWaits


SETUP_OUTCOMES = (" FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id "
                  "WHERE m.actor_id=:actor AND NOT " + ENDED)
SETUP_ORGANISES = "(w.owner_id=:actor OR w.coordinator_id=:actor)"

MESSAGE_WRITES = ("message.post", "message.send", "topic.create_and_send", "opening.publish", "message.edit",
                  "message.withdraw", "message.retract", "release_card.create", "release_card.update",
                  "stack.name", "stack.birth", "stack.cover")

CARD_WINDOW_MS = 14 * 24 * 60 * 60 * 1000
CARD_TOPIC_LIMIT = 3
AGENT_DOSSIER_OPENING_CHARS = 1024
AGENT_WRITTEN_TOPICS = 6
AGENT_JOINED_TOPICS = 4
AGENT_MORE_TOPICS = 16
CARD_HISTORY_CURSOR_LIMIT = 256
CARD_HISTORY_TOKEN_BYTES = 24
_CARD_HISTORY_CURSORS = OrderedDict()
_CARD_HISTORY_CURSORS_LOCK = Lock()
CARD_PUBLICATION_KINDS = ("message.post", "message.send", "topic.create_and_send", "opening.publish",
                          "release_card.create", "assessment.finish", "tool.record", "target.propose", "topic.update")
CARD_MENTIONS = re.compile(r"^(?:@[A-Za-z0-9_.-]+(?=[\s,:;!?]|$)[\s,:;]*)+")
CARD_PUBLICATIONS = ("o.kind IN (" + ",".join(repr(kind) for kind in CARD_PUBLICATION_KINDS)
                     + ") AND m.private_to IS NULL AND " + VISIBLE)
# Ownership keeps a workspace membership row. An ordinary topic keeps
# its creator's participation row, even if inactive. An agent can create a
# standing Conversation without a participation row, so include that route.
CARD_READER_TOPICS = """
    SELECT t.id
    FROM workspace_members member INDEXED BY actor_workspaces
    CROSS JOIN topics t INDEXED BY workspace_topics ON t.workspace_id=member.workspace_id
    WHERE member.actor_id=:actor
    UNION
    SELECT t.id
    FROM topic_participants p INDEXED BY participant_topics
    CROSS JOIN topics t ON t.id=p.topic_id
    WHERE p.actor_id=:actor AND (p.active=1 OR t.creator_id=:actor)
    UNION
    SELECT t.id FROM topics t INDEXED BY outcome_conversation
    WHERE (SELECT kind FROM actors WHERE id=:actor)='agent'
      AND t.kind='conversation' AND t.creator_id=:actor
"""

CARD_TOPIC_ROWS = """
    WITH reader_topics AS (""" + CARD_READER_TOPICS + """)
    SELECT t.id AS topic_id,post.seq,substr(CAST(t.title AS BLOB),1,1025) AS title_prefix,
           publication.recorded_ms,publication.rowid AS operation_order
    FROM reader_topics reader
    CROSS JOIN topics t ON t.id=reader.id
    CROSS JOIN workspaces w ON w.id=t.workspace_id
    CROSS JOIN operations publication ON publication.rowid=(
        SELECT o.rowid
        FROM messages m INDEXED BY public_actor_writing
        CROSS JOIN operations o ON o.actor_id=m.author_id AND o.id=m.operation_id
        WHERE m.topic_id=t.id AND m.author_id=:member
          AND """ + CARD_PUBLICATIONS + """
          AND (:since IS NULL OR o.recorded_ms BETWEEN :since AND :now)
          AND (:through IS NULL OR o.rowid<=:through)
          AND (:before_order IS NULL OR
              (o.recorded_ms IS NOT NULL,coalesce(o.recorded_ms,0),o.rowid)
                < (:before_timed,:before_ms,:before_order))
        ORDER BY o.recorded_ms DESC,o.rowid DESC LIMIT 1
    )
    CROSS JOIN messages post ON post.author_id=publication.actor_id AND post.operation_id=publication.id
    WHERE t.id NOT IN (SELECT value FROM json_each(:excluded)) AND """ + READABLE + """
    ORDER BY publication.recorded_ms DESC,publication.rowid DESC LIMIT :count
"""

CARD_POSTS = (
    "SELECT m.seq,m.id,m.author_id,m.sent_ms," + revision("m") + " AS revision,"
    " CASE WHEN r.kind='retracted' THEN '' ELSE " + words("m", chars=1024, plain=True) + " END AS body"
    " FROM messages m LEFT JOIN message_removals r ON r.message_id=m.id"
    " WHERE m.seq IN (SELECT value FROM json_each(?))")


# Seek at most the requested number of sequences per topic and agent.
# Merge those candidates before fetching any bodies, even for long topics.
CARD_MESSAGE_LIMIT = 5
CARD_MESSAGE_MAX = 10
CARD_ASK_LIMIT = 2
_CARD_MESSAGE_DETAIL = (
    "SELECT newest.rank,m.id,m.topic_id,m.author_id,m.sent_ms,substr(CAST(t.title AS BLOB),1,1025) AS title,"
    + revision("m") + " AS revision," + words("m", plain=True) + " AS body "
    "FROM newest CROSS JOIN messages m ON m.seq=newest.seq CROSS JOIN topics t ON t.id=m.topic_id "
    "WHERE newest.rank<=:count"
)


def card_message_query(by_topic):
    location = "t.id=:topic" if by_topic else "t.workspace_id=:workspace"
    topics = "topics t" if by_topic else "topics t INDEXED BY workspace_topics"
    return """
        WITH readable_topics AS MATERIALIZED (
            SELECT t.id FROM """ + topics + """
            CROSS JOIN workspaces w INDEXED BY sqlite_autoindex_workspaces_1 ON w.id=t.workspace_id
            WHERE """ + location + " AND " + READABLE + """
        ), newest AS MATERIALIZED (
            SELECT row_number() OVER (PARTITION BY requested.value ORDER BY found.value DESC) AS rank,
                   found.value AS seq
            FROM readable_topics CROSS JOIN json_each(:agents) requested
            CROSS JOIN json_each((
                SELECT json_group_array(seq) FROM (
                    SELECT m.seq FROM messages m INDEXED BY public_actor_writing
                    WHERE m.topic_id=readable_topics.id AND m.author_id=requested.value
                      AND m.private_to IS NULL AND """ + WHISPER_VISIBLE + " AND " + ACTIVE + """
                      AND NOT EXISTS (SELECT 1 FROM message_withdrawals d WHERE d.message_id=m.id)
                    ORDER BY m.seq DESC LIMIT :count
                )
            )) found
        )
        """ + _CARD_MESSAGE_DETAIL


CARD_MESSAGES_BY_OUTCOME = card_message_query(False)
CARD_MESSAGES_BY_TOPIC = card_message_query(True)


# Start at this agent's active participation rows. Use the same visibility
# and public writing predicate as the existing agent page's written topics.
# A new activation has a precise position. Earlier memberships use the
# retained participation event or the topic's first recorded change.
JOINED_AGENT_ORDER = """
        SELECT t.id,t.list_position,
               coalesce(
                   (SELECT c.seq FROM changes c INDEXED BY source_cover_changes
                    WHERE c.scope_kind='actor' AND c.scope_id=:member
                      AND c.resource_kind='participation_added' AND c.resource_id=t.id AND c.version=joined.epoch
                    ORDER BY c.seq DESC LIMIT 1),
                   (SELECT c.seq FROM changes c INDEXED BY source_cover_changes
                    WHERE c.scope_kind='actor' AND c.scope_id=:member
                      AND c.resource_kind='participation' AND c.resource_id=t.id
                    ORDER BY c.seq DESC LIMIT 1),
                   (SELECT c.seq FROM changes c INDEXED BY source_cover_changes
                    WHERE c.scope_kind='topic' AND c.scope_id=t.id
                      AND c.resource_kind='topic' AND c.resource_id=t.id
                    ORDER BY c.seq LIMIT 1),0) AS joined_position
        FROM topic_participants joined INDEXED BY participant_topics
        CROSS JOIN topics t ON t.id=joined.topic_id
        CROSS JOIN workspaces w ON w.id=t.workspace_id
        WHERE joined.actor_id=:member AND joined.active=1
          AND t.workspace_id=:workspace AND t.archived=0 AND """ + READABLE + """
          AND t.id NOT IN (SELECT value FROM json_each(:excluded))
          AND NOT EXISTS (
              SELECT 1 FROM messages m INDEXED BY public_actor_writing
              WHERE m.topic_id=t.id AND m.author_id=:member AND m.private_to IS NULL AND """ + VISIBLE + """
          )
"""

JOINED_AGENT_TOPICS = """
    WITH picked AS (
        SELECT id,list_position,joined_position,count(*) OVER () AS total
        FROM (""" + JOINED_AGENT_ORDER + """)
        ORDER BY joined_position DESC,list_position DESC,id LIMIT :count
    )
    SELECT picked.id,substr(CAST(t.title AS BLOB),1,1025) AS title,picked.total
    FROM picked CROSS JOIN topics t ON t.id=picked.id
    ORDER BY picked.joined_position DESC,picked.list_position DESC,picked.id
"""


def agent_topic_page(cursor, keys, cap):
    """Fence continuation offsets on the ordered, reader-visible projection."""
    offset, previous = cursor["offset"], cursor["snapshot"]
    snapshot = sha256(_json(keys).encode("utf-8")).hexdigest()
    if offset and previous != snapshot:
        return [], {"changed": True}
    if not offset and previous == snapshot:
        return [], {"unchanged": True}
    page = keys[cap + offset:cap + offset + AGENT_MORE_TOPICS]
    offset += len(page)
    next_cursor = {"offset": offset, "snapshot": snapshot} if cap + offset < len(keys) else None
    return [key[0] for key in page], {"snapshot": snapshot, "next_cursor": next_cursor}


def card_first_line(body, *, limit=OPENING_CHARS, source_limit=None):
    for line in (body or "").splitlines():
        line = CARD_MENTIONS.sub("", line.strip()[:source_limit])
        text, truncated = opening(line, limit=limit)
        if text:
            return text, truncated
    return "", False


def card_history_position(stamp, order):
    return (stamp is not None, stamp if stamp is not None else 0, order)


class CardHistory:
    """One open All sheet, with one position per topic it has emitted."""

    def __init__(self, identity, through):
        self.identity = identity
        self.through = through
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
        token = token_urlsafe(CARD_HISTORY_TOKEN_BYTES)
        # The publication position stays inside Core. Bookmarks expire
        # when the bounded cache evicts them or Core restarts.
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
                     "pipeline.item_move", "pipeline.configure", "pipeline.move_approver", "pipeline.stages_set", "outcome.kind_set",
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

HIDDEN_DELIVERY = """d.state IN ('pending','acknowledged','held','cancelled')
                  AND (m.id IS NULL OR d.answer_id IS NOT NULL OR m.private_to IS NOT NULL OR NOT """ + READABLE + """)"""
# Hosted provenance names the public topics of each hand. The delivery
# bounds also fence mixed hands, since provenance by itself omits whispers.
# Unknown or unreadable origins are deliberately indistinguishable from no turn.
# For hands without a starting sequence, the earliest hidden delivery is
# the same for this reader and member across all turns in the lookup.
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
                WHERE d.recipient_id=:member AND d.seq>claim.handed_seq
                  AND d.seq<=max(claim.captured_seq,hand.announced_seq)
                  AND """ + HIDDEN_DELIVERY + """
            )
            OR claim.handed_seq IS NULL AND max(claim.captured_seq,hand.announced_seq)>=(
                SELECT min(d.seq) FROM deliveries d INDEXED BY recipient_deliveries
                LEFT JOIN messages m ON m.id=d.message_id
                LEFT JOIN topics t ON t.id=m.topic_id LEFT JOIN workspaces w ON w.id=t.workspace_id
                WHERE d.recipient_id=:member AND d.seq>0 AND """ + HIDDEN_DELIVERY + """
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


def _fit_for_you(page, excess, rows, cursor, checking):
    """Make room for the complete count map without re-reading or skipping a row."""
    def size(value):
        return len(_json(plain(value)).encode("utf-8"))

    def shorten(items, key, position):
        nonlocal excess
        # Leave a first row and resume strictly after the last row actually shown.
        while excess > 0 and len(items) > 1:
            excess -= size(items.pop()) + 1
            previous = page[key]
            page[key] = position(len(items) - 1)
            excess += size(page[key]) - size(previous)

    checks = page.get("checking", [])
    if len(checks) > 1:
        visible = {item["ask_id"] for item in checks}
        check_positions = {row["source"][1]["ask_id"]: row["position"] for row in checking
                           if row["source"][1]["ask_id"] in visible}
        shorten(checks, "checking_next_cursor", lambda i: list(check_positions[checks[i]["ask_id"]]))
    answers = page.get("answers", [])
    shorten(answers, "next_answer_cursor", lambda i: answers[i]["seq"])
    items = page.get("items", [])
    if excess > 0 and len(items) > 1:
        eligible = (row["position"] for row in rows if cursor is None or row["position"] > cursor)
        positions = list(islice(eligible, len(items)))
        shorten(items, "next_cursor", lambda i: -positions[i][0] if len(positions[i]) == 1 else list(positions[i]))
    # Action notices are already a newest-first preview. Older ones surface on dismissal.
    notices = page.get("action_notices", [])
    while excess > 0 and len(notices) > 1:
        excess -= size(notices.pop()) + 1
    if excess > 0:
        if items:
            items[0]["wait"].pop("ask_context", None)
        if size(page) > LIMITS["summary_utf8_bytes"]:
            raise Refusal("VIEW_TOO_LARGE", "A For you preview cannot fit in the bounded response")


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

    def _team_card_members(self, db, reader, workspace_id, actor_ids, *, allow_missing=False):
        workspace = self._workspace(db, reader, workspace_id)
        rows = db.execute(
            "SELECT a.id,a.enabled,coalesce(s.end_state,s.state) AS seat_state "
            "FROM json_each(?) requested "
            "JOIN workspace_members member ON member.workspace_id=? AND member.actor_id=requested.value "
            "JOIN actors a ON a.id=member.actor_id AND a.kind='agent' "
            "LEFT JOIN hosted_seats s ON s.agent_id=a.id ORDER BY requested.key",
            (_json(actor_ids), workspace["id"])).fetchall()
        if not allow_missing and len(rows) != len(actor_ids):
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

    def _team_card_topic_page(self, db, actor, member, count, *, since=None, now=None,
                              through=None, before=(False, 0, None), excluded=()):
        return db.execute(CARD_TOPIC_ROWS, {
            "actor": actor, "member": member, "count": count, "since": since, "now": now, "through": through,
            "before_timed": before[0], "before_ms": before[1], "before_order": before[2], "excluded": _json(excluded),
        }).fetchall()

    def _team_agent_topics(self, db, actor, workspace, member):
        return {row["id"]: row for row in db.execute(
            "SELECT t.id,t.kind,substr(CAST(t.title AS BLOB),1,1025) AS title, "
            "(SELECT m.seq FROM messages m INDEXED BY public_actor_writing "
            "WHERE m.topic_id=t.id AND m.author_id=:member AND m.private_to IS NULL AND " + VISIBLE +
            " ORDER BY m.seq DESC LIMIT 1) AS last_seq "
            "FROM topics t INDEXED BY workspace_topics JOIN workspaces w ON w.id=t.workspace_id "
            "WHERE t.workspace_id=:workspace AND t.archived=0 AND " + READABLE +
            " AND last_seq IS NOT NULL ORDER BY last_seq DESC",
            {"actor": actor, "workspace": workspace, "member": member})}

    def _team_agent_titles(self, db, actor, roots):
        found = {row["id"]: dict(row) for row in db.execute(
            "SELECT m.id,m.author_id,m.sent_ms,m.attachments,t.workspace_id,r.kind AS removal," + revision("m") + " AS revision,"
            + OWN_WITHDRAWN_ASK + " AS own_withdrawn," + wordless_sql() + " AS wordless,"
            + words("m", chars=AGENT_DOSSIER_OPENING_CHARS + 1, plain=True) + " AS body,"
            "(SELECT json_extract(a.value,'$.name') FROM message_acts a "
            "WHERE a.message_id=m.id AND a.kind='name' AND a.owner='' ORDER BY a.revision DESC LIMIT 1) AS name "
            "FROM json_each(:roots) requested CROSS JOIN messages m ON m.id=requested.value "
            "JOIN topics t ON t.id=m.topic_id LEFT JOIN message_removals r ON r.message_id=m.id WHERE " + VISIBLE,
            {"actor": actor, "roots": _json(roots)})}
        wordless = {root: json.loads(row["attachments"]) for root, row in found.items()
                    if row["wordless"] and not (row["name"] or row["removal"] or row["own_withdrawn"] or withheld(root))}
        titles = AttachmentTitles(db, wordless.values())
        for root, attachments in wordless.items():
            row = found[root]
            row.update(titles.fields(row["workspace_id"], row["author_id"], row["sent_ms"], attachments))
        return found

    def _team_agent_title(self, source):
        if source["name"]:
            return source["name"]
        if source["own_withdrawn"]:
            return "Dossier"
        opening_text, _ = card_first_line(source["body"], limit=AGENT_DOSSIER_OPENING_CHARS)
        return mark(source["id"], source["revision"], opening_text) or source.get("attachment_name", "")

    def _team_agent_with_you(self, db, actor, workspace, member, cursor):
        topics = db.execute(
            "SELECT t.id,t.kind,substr(CAST(t.title AS BLOB),1,1025) AS title"
            " FROM topics t INDEXED BY workspace_topics JOIN workspaces w ON w.id=t.workspace_id"
            " WHERE t.workspace_id=:workspace AND t.archived=0 AND " + READABLE +
            " AND EXISTS (SELECT 1 FROM message_addressees a WHERE a.topic_id=t.id AND a.actor_id=:member)",
            {"actor": actor, "workspace": workspace, "member": member})
        rows, titles = [], {}
        for topic in topics:
            roots = addressed_open_roots(db, actor, topic, member)
            if not roots:
                continue
            topic_id = topic["id"]
            titles[topic_id] = _prefix(topic["title"])[0]
            rows.extend({"root_id": root["id"], "topic_id": topic_id, "position": (0, -root["seq"])}
                        for root in roots if not withheld(root["id"]))
        rows.sort(key=lambda row: row["position"])
        page = self._team_agent_cover_page(db, actor, titles, rows, cursor, limit=3, own_openings=True)
        page["through_seq"] = db.execute("SELECT coalesce(max(seq),0) FROM messages").fetchone()[0]
        return page

    def _team_agent_cover_page(self, db, actor, topics, rows, cursor, *, limit=6, own_openings=False):
        count = len(rows)
        candidates = [row for row in rows if cursor is None or row["position"] > cursor][:limit + 1]
        roots = [row["root_id"] for row in candidates[:limit]]
        acts = current_acts(db, actor, roots)
        sources = self._team_agent_titles(db, actor, roots)
        budget = LIMITS["summary_utf8_bytes"] // 3
        items = []
        for row in candidates[:limit]:
            root, topic_id = row["root_id"], row["topic_id"]
            value = acts.get(root, {})
            source = sources[root]
            retracted = own_openings and source["removal"] == "retracted"
            item = {"root_id": root, "topic_id": topic_id, "topic_title": topics[topic_id],
                    "title": (source["name"] or "Message retracted") if retracted else self._team_agent_title(source),
                    "acts": {key: value[key] for key in ("cover", "cover_revision", "cover_nature",
                                                         "answered_choices", "answered_choices_at_ms") if key in value}}
            if "title_from" in source:
                item["title_from"] = source["title_from"]
            if row.get("reply_to"):
                item["reply_to"] = row["reply_to"]
            if own_openings:
                body = source["body"] or ""
                item["seq"] = -row["position"][1]
                if retracted:
                    item["opening"] = {"body": "Message retracted.", "truncated": False}
                else:
                    item["opening"] = {"body": mark(root, source["revision"], body[:AGENT_DOSSIER_OPENING_CHARS]),
                                       "truncated": len(body) > AGENT_DOSSIER_OPENING_CHARS}
            size = len(_json(plain(item)).encode("utf-8"))
            if size + 1 > budget and items:
                break
            if size + 1 > budget:
                item["acts"] = {}
                item["open_full_cover"] = True
                size = len(_json(plain(item)).encode("utf-8"))
            items.append(item)
            budget -= size + 1
        return {"items": items, "count": count, "next_cursor": list(candidates[len(items) - 1]["position"])
                if items and len(items) < len(candidates) else None}

    def _team_agent_wait_page(self, db, actor, rows, cursor, describe=None, *, for_you=False):
        candidates = [row for row in rows if cursor is None or row["position"] > cursor][:7]
        roots = self._team_agent_titles(db, actor, list(dict.fromkeys(
            row["root_id"] for row in candidates[:6] if "deadline" not in row)))
        budget = LIMITS["summary_utf8_bytes"] // 3
        items = []
        outside_authors = outside_records(db, (row["source"][0]["author_id"] for row in candidates[:6]
                                                if for_you and "source" in row))
        for row in candidates[:6]:
            if "deadline" in row:
                deadline = row["deadline"]
                item = {"root_id": deadline["page_id"], "topic_id": deadline["topic_id"],
                        "workspace_id": deadline["workspace_id"], "title": deadline["page_name"],
                        "wait": {"kind": "wiki_deadline", "sent_ms": deadline["starts_ms"]},
                        "wiki_deadline": {key: deadline[key] for key in
                                          ("id", "wiki_id", "page_id", "date_ms", "fact_id", "words")}}
                size = len(_json(plain(item)).encode("utf-8")) + 1
                if size > budget and items:
                    break
                items.append(item)
                budget -= size
                continue
            notice = row.get("notice")
            if notice:
                source = notice
                wait = {"kind": "release", "message_id": notice["source_id"],
                        "text": release_notice_words(notice)}
            else:
                source, prompt, preview = row["source"]
                wait = self._team_wait_row(db, actor, source, prompt, preview, for_you=for_you)
                outside = outside_authors.get(wait.get("author_id"))
                if outside is not None:
                    wait.update(outside=True, outside_owner=outside["owner_label"])
                if wait.get("ask_id"):
                    if "edited_ms" not in wait:
                        wait["text"] = prompt.get("text") or wait["text"]
                    context = choice_context(db, actor, source["id"], ask=True)
                    if context:
                        wait["ask_context"] = context
            root = row["root_id"]
            item = {"root_id": root, "topic_id": row["topic_id"], "title": self._team_agent_title(roots[root]),
                    "wait": wait}
            if "title_from" in roots[root]:
                item["title_from"] = roots[root]["title_from"]
            if describe is not None:
                describe(item, row, source)
            size = len(_json(plain(item)).encode("utf-8")) + 1
            if size > budget and items:
                break
            if size > budget:
                wait.pop("ask_context", None)
                size = len(_json(plain(item)).encode("utf-8")) + 1
            items.append(item)
            budget -= size
        return {"items": items, "count": len({row["root_id"] for row in rows}),
                "next_cursor": list(candidates[len(items) - 1]["position"])
                if items and len(items) < len(candidates) else None}

    def _for_you_checking_page(self, db, actor, rows, cursor):
        count = len(rows)
        if cursor is not None:
            rows = [row for row in rows if row["position"] < cursor]
        rows = nsmallest(7, rows, key=lambda row: tuple(-value for value in row["position"]))
        page = rows[:6]
        titles = self._team_agent_titles(db, actor, list({row["root_id"] for row in page})) if page else {}
        outside_authors = outside_records(db, (row["source"][0]["author_id"] for row in page))
        items = []
        for row in page:
            source, prompt, preview = row["source"]
            text = prompt.get("text") or self._team_wait_row(db, actor, source, prompt, preview)["text"]
            title = titles[row["root_id"]]
            view = dict(row["check"], root_id=row["root_id"], topic_id=row["topic_id"],
                        ask_id=prompt["ask_id"], text=text, sent_ms=source["sent_ms"],
                        title=self._team_agent_title(title))
            outside = outside_authors.get(source["author_id"])
            if outside is not None:
                view.update(outside=True, outside_owner=outside["owner_label"], author_id=source["author_id"])
            if "title_from" in title:
                view["title_from"] = title["title_from"]
            items.append(view)
        return {"checking": items, "checking_count": count,
                "checking_next_cursor": list(page[-1]["position"]) if len(rows) > len(page) else None}

    def _for_you_sources(self, db, actor, routes, dossiers, workspaces=None, excluded_workspace=None, checking=None,
                         woken=None):
        """Choose the same active prompt per dossier for For you and the outcome Wheelhouse."""
        groups = [(dossier, list(routes.entries(dossier["workspace_id"], authors)))
                  for dossier, authors, _ in dossiers if dossier["workspace_id"] != excluded_workspace]
        checked = checking_records(db, actor, {entry[1]["ask_id"] for _, entries in groups for entry in entries
                                               if entry[1].get("ask_id")})
        confirmed = check_confirmations(db, checked)

        def arrival(entry):
            order = wait_order(entry, confirmed)
            if not woken:
                return order
            ask = entry[1].get("ask_id")
            when = confirmed[ask][0] if ask in confirmed else entry[0]["sent_ms"]
            return max(when or 0, woken.get(entry[0]["id"], {}).get("woke_ms", 0)), order

        for dossier, entries in groups:
            root, topic_id = dossier["message_id"], dossier["topic_id"]
            in_scope = workspaces is None or dossier["workspace_id"] in workspaces
            active = []
            for entry in entries:
                ask_id = entry[1].get("ask_id")
                check = checked.get(ask_id)
                if check is None or ask_id in confirmed:
                    active.append(entry)
                elif checking is not None and in_scope:
                    checking.append({"root_id": root, "topic_id": topic_id, "source": entry, "check": check,
                                     "position": (check["checked_ms"], entry[0]["seq"])})
            if active:
                source = max(active, key=arrival)
                yield dossier, source, confirmed.get(source[1].get("ask_id"))

    def _view_for_you(self, db, actor, args):
        window = args.get("window", False)
        if type(window) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Request window row details with a boolean")
        releases = args.get("releases", False)
        if type(releases) is not bool or (releases and not window):
            raise Refusal("INVALID_ARGUMENT", "Release notices belong to the For you window")
        release_only = args.get("release_only", False)
        if type(release_only) is not bool or (release_only and not releases):
            raise Refusal("INVALID_ARGUMENT", "Release-only reads need release notices")
        deadlines = args.get("wiki_deadlines", False)
        if (type(deadlines) is not bool or (deadlines and (not releases or release_only))
                or ("deadline_time_zone" in args and not deadlines)):
            raise Refusal("INVALID_ARGUMENT", "Wiki deadlines belong to the release-aware For you window")
        excluded = _identifier(args["exclude_root"], "exclude_root") if "exclude_root" in args else None
        excluded_workspace = (_identifier(args["exclude_workspace_id"], "exclude_workspace_id")
                              if "exclude_workspace_id" in args else None)
        dismissed = args.get("dismissed", {})
        if not isinstance(dismissed, dict) or any(type(rev) is not int or rev < 0 for rev in dismissed.values()):
            raise Refusal("INVALID_ARGUMENT", "Dismissed dossiers need their cover revisions")
        for root in dismissed:
            _identifier(root, "dismissed root")
        workspace = args.get("workspace_id")
        if workspace is not None and excluded_workspace is not None:
            raise Refusal("INVALID_ARGUMENT", "Choose an outcome to include or exclude")
        ids = args.get("workspace_ids", [workspace] if workspace is not None else None)
        workspaces = frozenset(ids) if ids is not None else None
        workspaces_json = _json(ids) if ids is not None else None
        counts = dict.fromkeys(ids, 0) if "workspace_ids" in args else None
        check_cursor = args.get("checking_cursor")
        if "checking_cursor" in args:
            if (not isinstance(check_cursor, list) or len(check_cursor) != 2
                    or any(type(value) is not int or not 0 <= value < 2**63 for value in check_cursor)):
                raise Refusal("INVALID_ARGUMENT", "Pass the cursor from Checking")
            check_cursor = tuple(check_cursor)
        answer_topic = (self._topic(db, actor, args["answer_topic_id"])["id"]
                        if "answer_topic_id" in args else None)
        dismissed_answers = answer_dismissals(args)
        answer_cursor = args.get("answer_cursor")
        if "answer_cursor" in args and (not window or type(answer_cursor) is not int or not 0 < answer_cursor < 2**63):
            raise Refusal("INVALID_ARGUMENT", "Pass the cursor from Answers to you")
        from .unfollow import Routes
        routes = Routes(db, actor)
        timers = snoozes.Timers(False, {}, {}) if release_only else snoozes.read(db, actor)
        sleeping, woken = timers.active, timers.woken

        def answers():
            return discussion_answers(db, actor, workspaces_json=workspaces_json, excluded_workspace=excluded_workspace,
                                      topic=answer_topic, dismissed=dismissed_answers, before=answer_cursor,
                                      quiet=routes.quiet, window=window)

        def finish(page):
            page["instance_id"] = self.instance_id
            if counts is not None:
                page["counts"] = counts
            if not release_only:
                page["snoozed"] = snoozes.section(self, db, actor, sleeping, workspaces_json, excluded_workspace, routes)
            previews = page["snoozed"]["items"] if not release_only else []
            if previews or counts is not None:
                # Preserve totals and keep the earliest snoozes that fit beside the other sections.
                excess = len(_json(plain(page)).encode("utf-8")) - LIMITS["summary_utf8_bytes"]
                while previews and excess > 0:
                    removed = previews.pop()
                    excess -= len(_json(removed).encode("utf-8")) + (1 if previews else 0)
                if counts is not None and excess > 0:
                    _fit_for_you(page, excess, rows, cursor, checking)
            return page

        if answer_cursor is not None:
            if not timers.human:
                raise Refusal("INVALID_ARGUMENT", "Answers to you belong to the reader's For you window")
            # Only set requests need the wait counts alongside an answer-only page.
            if counts is None:
                return finish(answers())
        elsewhere = 0
        rows, checking = [], []
        cursor = args.get("cursor")
        # A cursor fixes the order for the rest of the walk. A wake can appear
        # or disappear between requests, including the Ask that ended a page.
        by_arrival = (releases or bool(woken)) if cursor is None else isinstance(cursor, list)
        # Counts outside the selected outcomes still matter. Batch all visible
        # Ask and cover sources once, then apply scope and dismissal as before.
        dossiers = () if release_only else self._waiting_dossiers(
            db, actor, snoozed=sleeping, batch=WorkspaceWaits(db, actor, None, sleeping))
        for dossier, source, confirmation in self._for_you_sources(
                db, actor, routes, dossiers, workspaces, excluded_workspace,
                checking if answer_cursor is None else None, woken):
            root, topic_id = dossier["message_id"], dossier["topic_id"]
            if root in dismissed and self._act_revision(db, root, "cover", "") == dismissed[root]:
                continue
            if workspaces is not None and dossier["workspace_id"] not in workspaces:
                if root != excluded:
                    elsewhere += 1
                continue
            # A confirmation can put its dossier under the reader while returning the Ask to For you.
            if root == excluded and confirmation is None:
                continue
            if counts is not None:
                counts[dossier["workspace_id"]] += 1
            if answer_cursor is not None:
                continue
            when, seq = confirmation or (source[0]["sent_ms"], source[0]["seq"])
            wake = woken.get(source[0]["id"])
            if wake:
                when = max(when or 0, wake["woke_ms"])
            position = (-(when or 0), 0, -seq) if by_arrival else (-seq,)
            rows.append({"root_id": root, "topic_id": topic_id, "source": source, "position": position,
                         "confirmed_ms": confirmation[0] if confirmation else None})
        if answer_cursor is not None:
            return finish(answers())
        wait_count = len(rows)
        scheduled = scheduled_asks.project(db, actor, {
            row["source"][1]["ask_id"]: row["root_id"] for row in rows if row["source"][1].get("ask_id")
        })
        if scheduled and answer_topic:
            scheduled_here = sum(row["topic_id"] == answer_topic and row["source"][1].get("ask_id") in scheduled
                                 for row in rows)
        elsewhere_releases = 0
        elsewhere_deadlines = 0
        deadline_count = 0
        deadline_refresh = None
        if releases:
            for notice in release_notices(db, actor):
                scope = notice["shipping_workspace_id"] or notice["workspace_id"]
                if (notice["root_id"] == excluded or scope == excluded_workspace
                        or scope in routes.quiet or notice["workspace_id"] in routes.quiet):
                    continue
                if workspaces is not None and scope not in workspaces:
                    elsewhere_releases += 1
                    continue
                rows.append({"root_id": notice["root_id"], "topic_id": notice["topic_id"], "notice": notice,
                             "position": (-notice["sent_ms"], 1, -notice["item"])})
            if deadlines:
                zone = deadline_zone(args.get("deadline_time_zone", "UTC"))
                for notice in deadline_notices(db, actor, zone):
                    scope = notice["workspace_id"]
                    if scope == excluded_workspace or scope in routes.quiet:
                        continue
                    delay = notice["refresh_in_ms"]
                    deadline_refresh = delay if deadline_refresh is None else min(deadline_refresh, delay)
                    if not notice["visible"]:
                        continue
                    if workspaces is not None and scope not in workspaces:
                        elsewhere_deadlines += 1
                        continue
                    rows.append({"root_id": notice["page_id"], "deadline": notice,
                                 "position": (-notice["starts_ms"], 2, -notice["position"])})
                    deadline_count += 1
        rows.sort(key=lambda row: row["position"])
        if cursor is not None:
            cursor = tuple(cursor) if by_arrival else (-cursor,)

        def describe(item, row, source):
            wait = item["wait"]
            if wait.get("ask_id") in scheduled:
                wait["scheduled"] = scheduled[wait["ask_id"]]
            if wait.get("message_id") in woken:
                wait["snooze"] = woken[wait["message_id"]]
            if row.get("confirmed_ms") is not None:
                wait["confirmed_ms"] = row["confirmed_ms"]
            if not window:
                return
            topic = db.execute("SELECT workspace_id,substr(CAST(title AS BLOB),1,1025) FROM topics WHERE id=?",
                               (row["topic_id"],)).fetchone()
            item.update(cover_revision=self._act_revision(db, row["root_id"], "cover", ""),
                        topic_title=reader_title(db, actor, topic[0], row["topic_id"], _prefix(topic[1])[0], preview=True),
                        workspace_id=topic[0],
                        outcome_color=self._outcome_color(db, actor, topic[0])["color"])
            item["wait"].update(author_id=source["author_id"], sent_ms=source["sent_ms"])
            if row.get("notice"):
                item["release"] = {"item": source["item"], "number": source["release"]}
                if len(source["shipments"]) > 1:
                    item["release"]["items"] = sorted(source["shipments"])
                    item["release"]["group"] = source["group"]
                elif source["item_title"]:
                    item["release"]["title"] = source["item_title"]
            elif not wait.get("ask_id"):
                wait["message_revision"] = source["revision"]
                payload = row["source"][2]
                if payload is not None:
                    wait["payload_kind"] = payload.get("kind")
                    if payload.get("link"):
                        wait["link"] = payload["link"]

        page = self._team_agent_wait_page(db, actor, rows, cursor, describe, for_you=True)
        if scheduled:
            page["scheduled_count"] = len(scheduled)
            if answer_topic:
                page["scheduled_topic_count"] = scheduled_here
        if releases:
            page["count"] = wait_count
            if deadlines:
                page["wiki_deadline_count"] = deadline_count
                if deadline_refresh is not None:
                    page["wiki_deadline_refresh_in_ms"] = deadline_refresh
        elif not by_arrival and page["next_cursor"] is not None:
            page["next_cursor"] = -page["next_cursor"][-1]
        if workspaces is not None:
            page["elsewhere"] = elsewhere
            if releases:
                page["elsewhere_releases"] = elsewhere_releases
                if elsewhere_deadlines:
                    page["elsewhere_deadlines"] = elsewhere_deadlines
        page.update(self._for_you_checking_page(db, actor, checking, check_cursor))
        if (not release_only and "cursor" not in args and "checking_cursor" not in args
                and timers.human):
            notices = action_notices.pending(db, actor, workspaces_json, excluded_workspace, excluded, quiet=routes.quiet)
            if notices:
                page["action_notices"] = notices
            page.update(answers())
        return finish(page)

    def _command_imessage_chat_change(self, db, actor, envelope):
        from .imessage_chats import change
        return change(self, db, actor, envelope)

    def _view_imessage_chats(self, db, actor, args):
        from .imessage_chats import view
        return view(self, db, actor, args)

    def _command_for_you_release_ack(self, db, actor, envelope):
        return acknowledge_release(self, db, actor, envelope)

    def _command_for_you_wiki_deadline_ack(self, db, actor, envelope):
        return acknowledge_deadline(self, db, actor, envelope)

    def _for_you_check_target(self, db, actor, envelope):
        if set(envelope["target"]) != {"ask_id"} or envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Name one Ask in For you")
        if self._actor_kind(db, actor) != "human":
            raise Refusal("FORBIDDEN", "Checking belongs to the person who received the Ask")
        return _identifier(envelope["target"]["ask_id"], "ask_id")

    def _command_for_you_check(self, db, actor, envelope):
        ask_id = self._for_you_check_target(db, actor, envelope)
        ask = self._message_access(db, actor, ask_id)
        source = db.execute("SELECT intent,sent_ms FROM messages WHERE id=?", (ask_id,)).fetchone()
        if source["intent"] != "ask" or ask["private_to"] is not None or withheld(ask_id):
            raise Refusal("ASK_NOT_WAITING", "Checking is for public Asks in For you", recorded=False)
        for _, authors, _ in self._waiting_dossiers(db, actor, topic_id=ask["topic_id"]):
            if not any(wait.get("ask_id") == ask_id for waits in authors.values() for _, wait, _ in waits.values()):
                continue
            checked = checking_records(db, actor, {ask_id})
            prior = checked.get(ask_id)
            if prior is not None and not stale_asks.may_check_again(db, prior, ask["author_id"]):
                return dict(prior, ask_id=ask_id, changed=False), []
            break
        else:
            raise Refusal("ASK_NOT_WAITING", "This Ask is no longer waiting on you", recorded=False)
        name = self._actor(db, actor)["name"]
        question_id = "m-" + uuid.uuid4().hex
        checked_ms = _now_ms()
        sent_ms = source["sent_ms"]
        hours = max(0, checked_ms - sent_ms) // stale_asks.HOUR_MS
        count, unit = (hours // 24, "day") if hours >= 24 else (hours, "hour")
        age = f"{count} {unit}{'s' if count != 1 else ''} ago" if count else "less than an hour ago"
        words = current_words(db, ask_id, plain=True)[0]
        passage = "\n".join("> " + line for line in _prefix(words.encode(), 2048)[0].splitlines())
        keep = f"aim-next reply {question_id} --tells {shlex.quote(actor)} --quote 'Is this still needed?' -"
        body = f"Is this still needed?\n\n{passage}"
        guidance = [f"{name} asked you to check your Ask from {age}.",
                    "To keep it, send a one-line reason on stdin:",
                    keep, f"To withdraw the Ask: aim-next withdraw {ask_id}"]
        snapshot = self._writing({"body": body, "reply_to": ask_id, "intent": "ask",
                                  "addressees": [ask["author_id"]],
                                  "reply_without_quote": "The reader requested a check on the whole Ask."})
        posted, affected = self._publish(db, actor, envelope["operation_id"], ask["topic_id"], snapshot,
                                         supersede_questions=False, message_id=question_id)
        if self._actor_kind(db, ask["author_id"]) == "agent":
            stale_asks.save_check_guidance(db, question_id, ask["author_id"], guidance)
        # A generated check is an addressed Conversation request even when
        # its reply link is itself a question back. It can take a partial reply.
        db.execute("INSERT OR IGNORE INTO conversation_items(message_id) "
                   "SELECT ? FROM topics WHERE id=? AND kind='conversation'",
                   (question_id, ask["topic_id"]))
        if prior is not None and not check_confirmations(db, checked):
            topic = self._topic(db, actor, ask["topic_id"])
            closed = stale_asks.close_check_question(self, db, topic, actor, prior["question_id"])
            if closed is not None:
                self._question_changed(db, actor, closed, topic["version"])
        marker = {"question_id": posted["message_id"], "checked_ms": checked_ms}
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                   (checking_key(actor, ask_id), _json(marker)))
        stale_asks.schedule(db, ask_id, actor, marker)
        return dict(marker, ask_id=ask_id, changed=True), affected

    def _command_for_you_uncheck(self, db, actor, envelope):
        ask_id = self._for_you_check_target(db, actor, envelope)
        expected = envelope["expected"].get("checking_question_id")
        # The command's write transaction keeps this check and its deletion together.
        checked = checking_records(db, actor, {ask_id})
        marker = checked.get(ask_id)
        confirmed = check_confirmations(db, checked)
        if marker is None or expected is not None and (marker["question_id"] != expected or confirmed):
            return {"ask_id": ask_id, "changed": False}, []
        changed = db.execute("DELETE FROM metadata WHERE key=?", (checking_key(actor, ask_id),)).rowcount != 0
        if changed:
            # Pull back can restore a count without publishing a message.
            topic = db.execute("SELECT t.* FROM messages m JOIN topics t ON t.id=m.topic_id "
                               "JOIN workspaces w ON w.id=t.workspace_id "
                               "WHERE m.id=:ask AND m.private_to IS NULL AND " + READABLE,
                               {"ask": ask_id, "actor": actor}).fetchone()
            if topic is not None:
                closed = None if confirmed else stale_asks.close_check_question(
                    self, db, topic, actor, marker["question_id"])
                version = self._touch_topic(db, topic)
                message = db.execute("SELECT " + ASK_COLUMNS + " FROM messages m WHERE id=?", (ask_id,)).fetchone()
                self._question_changed(db, actor, message, version)
                if closed is not None:
                    self._question_changed(db, actor, closed, version)
                    for recipient in json.loads(closed["addressees"]):
                        self._change(db, "actor", recipient, "waiting", topic["id"], version)
                self._change(db, "actor", actor, "waiting", topic["id"], version)
        return {"ask_id": ask_id, "changed": changed}, []

    def _view_workspace_team_agent_dossiers(self, db, actor, args):
        workspace = _identifier(args.get("workspace_id"), "workspace_id")
        member = _identifier(args.get("actor_id"), "actor_id")
        here = self._topic(db, actor, args.get("topic_id"))
        if here["workspace_id"] != workspace:
            raise Refusal("FORBIDDEN", "Open the agent view from a topic on its Team")
        focus = _identifier(args["focus_wait"], "focus_wait") if "focus_wait" in args else None
        self._team_card_members(db, actor, workspace, [member])
        section, cursor = args.get("section"), args.get("cursor")
        topic_group = section in ("written_topics", "joined_topics")
        if topic_group:
            if (not isinstance(cursor, dict) or set(cursor) != {"offset", "snapshot"}
                    or type(cursor["offset"]) is not int or not 0 <= cursor["offset"] < 2**63
                    or not (cursor["snapshot"] is None or isinstance(cursor["snapshot"], str)
                            and re.fullmatch(r"[0-9a-f]{64}", cursor["snapshot"]))):
                raise Refusal("INVALID_ARGUMENT", "Pass the cursor from the selected topic group")
        elif section not in (None, "waiting", "working", "with_you") or (cursor is not None and section is None):
            raise Refusal("INVALID_ARGUMENT", "Pass the cursor from the selected agent view section")
        elif cursor is not None:
            cursor = tuple(cursor)

        answer = {"instance_id": self.instance_id, "workspace_id": workspace, "topic_id": here["id"],
                  "actor_id": member}
        if section in (None, "with_you"):
            answer["with_you"] = self._team_agent_with_you(db, actor, workspace, member, cursor)
            if section == "with_you":
                return answer

        activity = self._team_agent_topics(db, actor, workspace, member)
        titles = {topic_id: _prefix(row["title"])[0] for topic_id, row in activity.items()}
        working, covered_topics = [], set()
        for topic_id, row in activity.items():
            for root in public_open_roots(db, actor, row, member):
                if not withheld(root["id"]):
                    working.append(dict(root_id=root["id"], topic_id=topic_id,
                                        position=(int(topic_id != here["id"]), -root["seq"])))
                    covered_topics.add(topic_id)

        waiting = []
        wait_counts = {"questions": 0, "to_accept": 0}
        wait_cards = args.get("wait_cards", False)
        for row, authors, kind in self._counted_waiting_dossiers(db, actor, workspace_id=workspace,
                                                               public_only=not wait_cards):
            sources = authors.get(member)
            if not sources or withheld(row["message_id"]):
                continue
            topic_id = row["topic_id"]
            if topic_id not in titles:
                # An agent can write a cover without sending a message in its topic.
                try:
                    topic = self._topic(db, actor, topic_id)
                except Refusal as error:
                    if error.code == "FORBIDDEN":
                        continue
                    raise
                titles[topic_id] = _prefix(topic["title"].encode("utf-8")[:1025])[0]
            covered_topics.add(topic_id)
            wait_counts[kind] += 1
            root = row["message_id"]
            if wait_cards:
                priority = 0 if root == focus else 1 + int(topic_id != here["id"])
                waiting.extend(dict(root_id=root, topic_id=topic_id, source=entry,
                                    position=(priority, entry[0]["seq"])) for entry in sources.values())
            else:
                reply_to = min(sources.values(), key=lambda entry: entry[0]["seq"])[0]["id"]
                position = (0, -row["seq"]) if root == focus else (int(topic_id != here["id"]), row["seq"])
                waiting.append(dict(root_id=root, topic_id=topic_id, reply_to=reply_to, position=position))

        waiting.sort(key=lambda row: row["position"])
        waiting_roots = {row["root_id"] for row in waiting}
        working = [row for row in working if row["root_id"] not in waiting_roots]
        working.sort(key=lambda row: row["position"])
        if section in (None, "written_topics"):
            written = [topic for topic in activity if topic not in covered_topics]
            if topic_group:
                ids, page = agent_topic_page(cursor, [(id, titles[id]) for id in written], AGENT_WRITTEN_TOPICS)
                return dict(answer, **page, other_topics=[{"topic_id": id, "title": titles[id]} for id in ids])
            written_rows = [{"topic_id": id, "title": titles[id]} for id in written[:AGENT_WRITTEN_TOPICS]]
            written_remaining = len(written) - len(written_rows)
        if section in (None, "joined_topics"):
            params = {"actor": actor, "workspace": workspace, "member": member,
                      "excluded": _json(sorted(covered_topics)), "count": AGENT_JOINED_TOPICS}
            if topic_group:
                keys = [(row["id"], _prefix(row["title"])[0]) for row in db.execute(
                    "SELECT eligible.id,substr(CAST(t.title AS BLOB),1,1025) AS title"
                    " FROM (" + JOINED_AGENT_ORDER + ") eligible CROSS JOIN topics t ON t.id=eligible.id"
                    " ORDER BY eligible.joined_position DESC,eligible.list_position DESC,eligible.id", params)]
                ids, page = agent_topic_page(cursor, keys, AGENT_JOINED_TOPICS)
                extra_titles = dict(keys) if ids else {}
                return dict(answer, **page, other_topics=[
                    {"topic_id": id, "title": extra_titles[id], "joined": True} for id in ids])
            joined = db.execute(JOINED_AGENT_TOPICS, params).fetchall()
            joined_total = joined[0]["total"] if joined else 0
            joined_remaining = joined_total - len(joined)
            joined_rows = [{"topic_id": row["id"], "title": _prefix(row["title"])[0], "joined": True}
                           for row in joined]
        if section is None:
            latest = next(iter(activity), None)
            answer.update(recent_topic={"topic_id": latest, "title": titles[latest]} if latest else None,
                          waiting_on_others=self._agent_outgoing_cover_waits(db, actor, workspace, member),
                          other_topics=written_rows + joined_rows,
                          other_topics_more=written_remaining + joined_remaining,
                          other_topics_more_by_group={"written": written_remaining, "joined": joined_remaining})
        for kind, rows in (("waiting", waiting), ("working", working)):
            if section is None or section == kind:
                answer[kind] = (self._team_agent_wait_page(db, actor, rows, cursor)
                                if kind == "waiting" and wait_cards
                                else self._team_agent_cover_page(db, actor, titles, rows, cursor))
                if kind == "waiting":
                    answer[kind]["wait_counts"] = wait_counts
        return answer

    def _view_workspace_team_cards(self, db, actor, args):
        actor_ids, allow_missing = self._team_batch_ids(args)
        members = self._team_card_members(db, actor, args.get("workspace_id"), actor_ids, allow_missing=allow_missing)
        actor_ids = [member["id"] for member in members]
        now = _now_ms()
        since = max(0, now - CARD_WINDOW_MS)
        rows, authors = [], []
        cards = {identity: {"actor_id": identity, "working_in": None, "topics": []} for identity in actor_ids}
        for identity in actor_ids:
            recent = self._team_card_topic_page(db, actor, identity, CARD_TOPIC_LIMIT, since=since, now=now)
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

    def _view_workspace_team_card_messages(self, db, actor, args):
        workspace = _identifier(args.get("workspace_id"), "workspace_id")
        actor_ids, allow_missing = self._team_batch_ids(args, LIMITS["team_card_message_agents"])
        limit = args.get("limit", CARD_MESSAGE_LIMIT)
        if type(limit) is not int or not 1 <= limit <= CARD_MESSAGE_MAX:
            raise Refusal("INVALID_ARGUMENT", f"Choose between 1 and {CARD_MESSAGE_MAX} latest messages")
        include_overflow = args.get("include_overflow", False)
        if type(include_overflow) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Use a boolean for include_overflow")
        members = self._team_card_members(db, actor, workspace, actor_ids, allow_missing=allow_missing)
        topic = _identifier(args["topic_id"], "topic_id") if "topic_id" in args else None
        if topic is not None and db.execute("SELECT 1 FROM topics WHERE id=? AND workspace_id=?",
                                            (topic, workspace)).fetchone() is None:
            raise Refusal("FORBIDDEN", "Open the Agents grid from a topic on its Team")
        cards = {row["id"]: {"actor_id": row["id"], "asks_you": {"count": 0, "items": []}, "latest": []}
                 for row in members}
        if cards:
            with record_asks_read(db):
                self._team_card_asks(db, actor, workspace, cards)
                if include_overflow:
                    self._team_card_wait_overflow(db, actor, workspace, cards)
            query = CARD_MESSAGES_BY_OUTCOME if topic is None else CARD_MESSAGES_BY_TOPIC
            latest = {identity: [] for identity in cards}
            for row in db.execute(query, {"workspace": workspace, "topic": topic,
                                          "agents": _json(list(cards)), "actor": actor, "count": limit}):
                text, _ = card_first_line(row["body"], source_limit=1024)
                entry = {"message_id": row["id"], "topic_id": row["topic_id"], "topic_title": _prefix(row["title"])[0],
                         "sent_ms": row["sent_ms"], "excerpt": mark(row["id"], row["revision"], text)}
                latest[row["author_id"]].append((row["rank"], entry))
            for identity, rows in latest.items():
                cards[identity]["latest"] = [entry for _, entry in sorted(rows)]
        return {"instance_id": self.instance_id, "items": list(cards.values())}

    def _team_card_wait_overflow(self, db, actor, workspace, cards):
        shown = {author: {item["message_id"] for item in card["asks_you"]["items"]}
                 for author, card in cards.items() if card["asks_you"]["items"]}
        if not shown:
            return
        for author in shown:
            cards[author]["more_for_you"] = 0
        # Give the shared For you read the topic IDs so its wait traversal
        # starts in this outcome, even when the reader has waits elsewhere.
        topics = [row["id"] for row in db.execute(
            "SELECT id FROM topics INDEXED BY workspace_topic_order "
            "WHERE workspace_id=? AND archived=0 AND replaced_by IS NULL", (workspace,))]
        for _, authors, _ in self._counted_waiting_dossiers(
                db, actor, workspace_id=workspace, topics=topics, public_only=True):
            for author in authors.keys() & shown.keys():
                cards[author]["more_for_you"] += len(authors[author].keys() - shown[author])

    def _team_card_asks(self, db, reader, workspace, cards):
        candidates = [
            (dossier, author, source, wait)
            for dossier, authors, _ in self._waiting_dossiers(db, reader, workspace_id=workspace, public_only=True,
                                                              ask_authors=list(cards))
            for author, entries in authors.items() for source, wait, _ in entries.values()
        ]
        checking = pending_checks(db, reader, {wait["ask_id"] for _, _, _, wait in candidates})
        asks = {identity: [] for identity in cards}
        for dossier, author, source, wait in candidates:
            if wait["ask_id"] not in checking:
                asks[author].append((dossier, source, wait))

        titles = {}
        for author, rows in asks.items():
            summary = cards[author]["asks_you"]
            summary["count"] = len(rows)
            for dossier, source, prompt in nlargest(CARD_ASK_LIMIT, rows, key=lambda row: row[1]["seq"]):
                topic_id = dossier["topic_id"]
                if topic_id not in titles:
                    title = db.execute("SELECT substr(CAST(title AS BLOB),1,1025) FROM topics WHERE id=?",
                                       (topic_id,)).fetchone()[0]
                    titles[topic_id] = _prefix(title)[0]
                wait = self._team_wait_row(db, reader, source, prompt, None, for_you=True)
                # The message excerpt was clipped before marking. Only a
                # replacement from the cover still needs the card limit.
                if "edited_ms" not in wait and prompt.get("text"):
                    wait["text"] = prompt["text"][:280]
                if "edited_ms" in wait:
                    basis = reply_passages.read(db, source["id"])
                    if basis is not None:
                        prefix = reply_passages.prefix(basis)
                        text, _, _ = current_words(
                            db, source["id"], lambda body: " ".join(body.removeprefix(prefix)[:280].split()))
                        wait["text"] = text or "Open the message"
                summary["items"].append({"root_id": dossier["message_id"], "message_id": source["id"],
                                         "topic_id": topic_id, "topic_title": titles[topic_id],
                                         "sent_ms": source["sent_ms"], "wait": wait})

    def _view_workspace_team_agent_topics(self, db, actor, args):
        workspace = _identifier(args.get("workspace_id"), "workspace_id")
        member = _identifier(args.get("actor_id"), "agent ID")
        limit = _page_size(args)
        params = {"workspace": workspace, "actor": actor, "member": member, "limit": limit + 1}
        before = ""
        if "cursor" in args:
            params["before_ms"], params["before_id"] = args["cursor"]
            before = " AND (t.activity_ms,t.id)<(:before_ms,:before_id)"
        rows = []
        # The outcome index puts Done and open topics in separate ranges.
        # Read at most a page from each, then combine them by activity alone.
        for done in (0, 1):
            rows.extend(db.execute(
                "SELECT t.id,t.activity_ms,t.version,t.creator_id,t.workspace_id,"
                "substr(CAST(t.title AS BLOB),1,1025) AS title_prefix"
                " FROM topics t INDEXED BY workspace_topic_order"
                " JOIN workspaces w ON w.id=t.workspace_id"
                " WHERE t.workspace_id=:workspace AND t.archived=0 AND (t.state='done')=:done"
                " AND t.kind='topic' AND " + READABLE +
                " AND EXISTS (SELECT 1 FROM topic_participants member"
                " JOIN actors a ON a.id=member.actor_id AND a.kind='agent'"
                " WHERE member.topic_id=t.id AND member.actor_id=:member AND member.active=1)" +
                before + " ORDER BY t.activity_ms DESC,t.id DESC LIMIT :limit",
                dict(params, done=done)))
        rows.sort(key=lambda row: (row["activity_ms"], row["id"]), reverse=True)

        roles = topic_management_roles(db, actor, [workspace])

        def item(row):
            title, truncated = _prefix(row["title_prefix"])
            return {"topic_id": row["id"], "title": title, "title_truncated": truncated,
                    "activity_ms": row["activity_ms"], "topic_revision": row["version"],
                    "may_remove": manages_topic(db, row, actor, roles=roles)}

        return _bounded_page({"instance_id": self.instance_id}, rows, limit, item,
                             lambda row: [row["activity_ms"], row["topic_id"]])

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
            history = CardHistory(owner, through)
            before_ms = before_order = None
        anchor = card_history_position(before_ms, before_order)
        with history.lock:
            # A topic already emitted before this bookmark stays emitted if
            # its newest post disappears. Later emissions do not affect a retry.
            excluded = [topic for topic, prior in history.emitted.items() if prior >= anchor]
            rows = self._team_card_topic_page(db, actor, identity, limit + 1, through=history.through,
                                              before=anchor, excluded=excluded)
            shaped = self._team_card_topic_rows(db, actor, rows[:limit])
            items = {row["seq"]: dict(item, position=row["seq"]) for row, item in zip(rows, shaped)}
            cursor_shape = {"token": "x" * (CARD_HISTORY_TOKEN_BYTES * 4 // 3)}
            page = _bounded_page({"instance_id": self.instance_id}, rows, limit, lambda row: items[row["seq"]],
                                 lambda _: cursor_shape)
            emitted = rows[:len(page["items"])]
            for row in emitted:
                position = card_history_position(row["recorded_ms"], row["operation_order"])
                topic = row["topic_id"]
                history.emitted[topic] = max(history.emitted.get(topic, position), position)
            if page["next_cursor"] is not None:
                page["next_cursor"] = history.continuation(emitted[-1])
            return page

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
        if card_openings:
            builds = list(db.execute(
                "SELECT workspace_id,item_number FROM (" + PIECE_HOLDS + ") WHERE item_number IS NOT NULL "
                "ORDER BY position DESC LIMIT 3", scope))
            holds["pieces"]["preview"] = [row["item_number"] for row in builds]
            holds["pieces"]["targets"] = [dict(row) for row in builds]
            holds["teams"]["preview"] = [
                _prefix(row["title_prefix"])[0] or row["workspace_id"] for row in db.execute(
                    "SELECT workspace_id,title_prefix FROM (" + TEAM_HOLDS + ") ORDER BY title_prefix LIMIT 3", scope)
            ]
        if card_openings and asks == 1:
            # The authored line can follow a citation longer than the preview.
            row = db.execute("SELECT " + words("m", plain=True) + " AS body,"
                             + revision("m") + " AS revision FROM messages m WHERE m.id=? AND " + ACTIVE,
                             (ask_id,)).fetchone()
            if row is not None and (text := excerpt(card_first_line(row["body"])[0])):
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

    def _setup_outcome_owners(self, db, actor):
        # One owner other than the agent is enough to edit Outcomes. Two
        # distinct owners let the same answer serve the entire Team roster.
        return [row["owner_id"] for row in db.execute(
            "SELECT DISTINCT w.owner_id" + SETUP_OUTCOMES + " AND " + SETUP_ORGANISES + " LIMIT 2",
            {"actor": actor})]

    def _team_agent_setup_runtime(self, db, actor, agent, enabled):
        from .broker_routes import HOSTED_EFFORTS
        seat = db.execute(
            "SELECT s.id,s.workspace_id,s.version,s.state,s.end_state,s.model,s.reasoning_effort,"
            "EXISTS (SELECT 1 FROM workspace_members origin_member WHERE origin_member.workspace_id=s.workspace_id "
            "AND origin_member.actor_id=s.agent_id) AS origin_member "
            "FROM hosted_seats s WHERE s.agent_id=? AND EXISTS (SELECT 1 FROM workspace_members m "
            "WHERE m.workspace_id=s.workspace_id AND m.actor_id=?)", (agent, actor)).fetchone()
        runtime = None
        if seat:
            origin = self._workspace(db, actor, seat["workspace_id"])
            may_end = (actor == origin["owner_id"] and self._actor_kind(db, actor) == "human"
                       and seat["end_state"] is None)
            ready = seat["state"] == "ready" and seat["end_state"] is None and enabled and seat["origin_member"]
            may_edit = ready and (may_end or self._is_operate_runtime_editor(db, actor, origin))
            runtime = {
                "seat_request_id": seat["id"], "workspace_id": origin["id"], "seat_revision": seat["version"],
                "model": seat["model"], "reasoning_effort": seat["reasoning_effort"],
                "state": seat["end_state"] or seat["state"],
                "can_end": may_end, "may_edit": bool(may_edit),
                "models": list(SEAT_MODELS), "efforts": list(HOSTED_EFFORTS),
            }
        return runtime

    def _view_workspace_team_agent_setup(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))
        agent = _identifier(args.get("actor_id"), "actor_id")
        member = self._team_card_members(db, actor, workspace["id"], [agent])[0]
        roles = self._team_roles(db, actor, agent)
        runtime = self._team_agent_setup_runtime(db, actor, agent, member["enabled"])
        active = bool(member["enabled"]) and member["seat_state"] not in ("ending", "ended")

        limit = _page_size(args)
        rows = db.execute(
            "SELECT w.id,w.owner_id,w.version,substr(CAST(w.title AS BLOB),1,1025) AS name_prefix, "
            + SETUP_ORGANISES + " AS can_organise, "
            "EXISTS (SELECT 1 FROM workspace_members other WHERE other.workspace_id=w.id AND other.actor_id=:agent) AS present "
            + SETUP_OUTCOMES + " AND m.workspace_id>:cursor ORDER BY m.workspace_id LIMIT :limit",
            {"agent": agent, "actor": actor, "cursor": args.get("cursor", ""), "limit": limit + 1}).fetchall()

        def outcome(row):
            present = bool(row["present"])
            return {"workspace_id": row["id"], "title": _prefix(row["name_prefix"])[0], "present": present,
                    "workspace_revision": row["version"],
                    "may_edit": active and bool(row["can_organise"]) and row["owner_id"] != agent}

        can_edit_roles = active and roles["can_edit_roles"]
        can_edit_setup = active and (can_edit_roles or bool(runtime and runtime["may_edit"])
                                    or any(owner != agent for owner in self._setup_outcome_owners(db, actor)))
        return _bounded_page({
            "instance_id": self.instance_id, "workspace_id": workspace["id"], "actor_id": agent,
            "roles": roles["roles"], "catalog": list(AGENT_ROLES), "resolved_roles": list(RESOLVED_ROLES),
            "can_edit_roles": can_edit_roles, "can_edit_setup": can_edit_setup, "runtime": runtime,
        }, rows, limit, outcome, "workspace_id")

    def _team_waits_for_viewer(self, db, actor, topic, members):
        if (topic["archived"] or topic["replaced_by"] is not None
                or self._closed(db, topic["workspace_id"]) is not None
                or self._actor_kind(db, actor) != "human"):
            return {}
        waiting = {}
        for dossier, authors, kind in self._counted_waiting_dossiers(db, actor, topic_id=topic["id"]):
            count_here = sum(len(sources) for sources in authors.values())
            questions = dossier_question_ids(authors)
            only_question = next(questions, None)
            if next(questions, None) is not None:
                only_question = None
            for author, sources in authors.items():
                if author not in members:
                    continue
                if author not in waiting:
                    source, wait, preview = min(sources.values(), key=lambda entry: entry[0]["seq"])
                    first = self._team_wait_row(db, actor, source, wait, preview)
                    first.update(root_id=dossier["message_id"], order=[dossier["seq"], 0], sent_ms=source["sent_ms"],
                                 more_here=count_here - 1, more_from_author=len(sources) - 1)
                    if len(sources) > 1 and source["id"] == only_question:
                        first["accept_after_answer"] = True
                    waiting[author] = {"count": 0, "first": first, "wait_counts": {"questions": 0, "to_accept": 0}}
                waiting[author]["count"] += 1
                waiting[author]["wait_counts"][kind] += 1
        if waiting:
            roots = list(dict.fromkeys(summary["first"]["root_id"] for summary in waiting.values()))
            sources = self._team_agent_titles(db, actor, roots)
            titles = {root: (dossier_title(root, row["revision"], row["name"],
                                           "" if row["removal"] == "retracted" else row["body"],
                                           own_withdrawn=row["own_withdrawn"])
                              or row.get("attachment_name") or "Untitled dossier")
                      for root, row in sources.items()}
            for summary in waiting.values():
                first = summary["first"]
                first["dossier_title"] = titles.get(first["root_id"], "")
                source = sources.get(first["root_id"], {})
                if "title_from" in source:
                    first["title_from"] = source["title_from"]
        return waiting

    def _team_wait_row(self, db, actor, source, wait, preview, *, for_you=False):
        if preview is not None:
            return {"kind": "preview", "message_id": source["id"],
                    "text": preview["text"][:280] or "Preview ready for your OK"}
        row = {"kind": "message", "message_id": source["id"], "author_id": source["author_id"],
               "sent_ms": source["sent_ms"], "can_thumb": source["author_id"] != actor}
        if not wait.get("ask_id"):
            row["can_thumb"] = source["message_author_id"] != actor
            row["text"] = wait["text"]
            if wait.get("default"):
                row["text"] += " (default: %s)" % wait["default"]
            return row
        edit_time = "," + edited() + " AS edited_ms" if for_you else ""
        result = db.execute("SELECT " + ASK_COLUMNS + edit_time + "," + revision() + " AS revision," + words("m", chars=280, plain=True) + " AS prompt "
                            "FROM messages m WHERE m.id=?", (source["id"],)).fetchone()
        prompt = mark(source["id"], result["revision"], " ".join((result["prompt"] or "").split()))
        row["text"] = wait.get("text") or prompt or "Open the message"
        action = next((answer for answer in ask_rows(db, actor, source["id"], [actor])
                       if answer["actor_id"] == actor and answer["answer"] is None), {})
        row.update(action, kind="go-ahead" if result["go_ahead"] else "ask",
                   ask_id=source["id"], actor_id=actor)
        if not action and not result["go_ahead"] and self._actor_kind(db, result["author_id"]) == "human":
            from .no_response import close_fields
            topic = db.execute("SELECT id,kind,workspace_id FROM topics WHERE id=?", (result["topic_id"],)).fetchone()
            if self._ask_waits(db, topic, result, actor):
                fields = close_fields(db, actor, result, topic)
                if fields:
                    row.update(fields, revision=result["revision"])
        if result["go_ahead"]:
            reaction = db.execute("SELECT revision FROM message_reactions WHERE message_id=? AND actor_id=? "
                                  "AND kind='answer'", (source["id"], actor)).fetchone()
            row.update(go_ahead=True, revision=1, go_ahead_changed=result["revision"] != 1,
                       answer_revision=reaction[0] if reaction else 0)
        if edit_time and result["edited_ms"] is not None:
            row.update(edited_ms=result["edited_ms"], text=prompt or row["text"])
        elif not row.get("options") and not row.get("go_ahead"):
            row["text"] = prompt or row["text"]
        return row

    def _team_workspace_waits(self, db, actor, workspace, members):
        if not members or self._closed(db, workspace) is not None or self._actor_kind(db, actor) != "human":
            return {}
        waits = {}
        for dossier, authors, kind in self._counted_waiting_dossiers(db, actor, workspace_id=workspace,
                                                                   public_only=True):
            if withheld(dossier["message_id"]):
                continue
            order = [dossier["seq"], 0]
            for author in authors.keys() & members:
                summary = waits.setdefault(author, {"count": 0, "first": None,
                                                    "wait_counts": {"questions": 0, "to_accept": 0}})
                summary["count"] += 1
                summary["wait_counts"][kind] += 1
                if summary["first"] is None or order < summary["first"]["order"]:
                    summary["first"] = {"root_id": dossier["message_id"], "order": order}
        return waits

    def _view_workspace_team(self, db, actor, args):
        with record_asks_read(db):
            return self._workspace_team(db, actor, args)

    def _workspace_team(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))
        topic = self._topic(db, actor, args["topic_id"]) if "topic_id" in args else None
        if topic is not None and topic["workspace_id"] != workspace["id"]:
            raise Refusal("FORBIDDEN", "Open the Agents grid from a topic on its Team")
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
        answer = {"instance_id": self.instance_id, "workspace_id": workspace["id"], "title": title,
                'workspace_revision': workspace['version'], 'can_add_agent': organises(workspace, actor),
                'can_add_hosted': workspace['owner_id'] == actor and self._actor_kind(db, actor) == 'human',
                "retired_revision": self._retired_roster_revision(db, workspace["id"]),
                "owner_id": workspace["owner_id"], "coordinator_id": workspace["coordinator_id"],
                "workspace_revision": workspace["version"],
                "may_add_members": organises(workspace, actor) and self._closed(db, workspace["id"]) is None,
                "hosted_seats": {"in_use": in_use, "limit": ACTIVE_LIMIT}, "items": items}
        if args.get("directory_count") is True:
            answer["directory_agents"] = db.execute(
                "SELECT count(*) FROM actors a WHERE kind='agent' AND enabled=1 AND NOT " + ACTOR_SEAT_ENDED).fetchone()[0]
        if topic is not None or args.get("workspace_waits"):
            members = {item["actor_id"] for item in items if item["kind"] != "person" and item["seat_state"] != "ended"}
        if topic is not None:
            answer["topic_id"] = topic["id"]
            answer["waiting_on_you"] = self._team_waits_for_viewer(db, actor, topic, members)
        elif args.get("workspace_waits"):
            answer["waiting_on_you"] = self._team_workspace_waits(db, actor, workspace["id"], members)
        return answer
