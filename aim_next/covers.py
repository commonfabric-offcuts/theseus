from __future__ import annotations

"""A dossier's cover (item 624, docs/dossier-covers.md): the folder's face, written by the agent working the dossier and
read by everyone who reads its first message.

`stack.cover` sets or clears the cover's fields on a dossier's first message, as a `cover` act (message_acts, the
topic's), fenced on `cover_revision`, so a write sent on a revision someone has moved past is refused, never lost.
Its payload names the message in the dossier that delivered it. Done is never written: it is read from the outcome
owner's record (cover_values.done_of) when a cover is written, from their 👍 on the payload's message or their own
reply to it that the writer names as done_by, and settled again, as a new row of the owner's own, whenever the owner
gives or takes back that 👍 (_cover_settle). A reply nobody names settles nothing. The cover is
shown to whoever reads its first message and to nobody else, so a whispered dossier's cover stays between its two
people, as its messages do.

`dossier_cover` reads the cover of the dossier a message is in, with its first message and the revision a write is
fenced on.
"""

import json
import re

from . import cover_echo, snoozes
from .ask_choice_views import cover_decision_words
from .blocking import ASK_COLUMNS, WAITS_FROM_AN_ASK, ask_waits
from .contract import READABLE, Refusal, _bounded_page, _page_size
from .cover_runs import CoverRuns
from .cover_values import (
    COVER_SECTIONS, DONE_REFUSED, STANDS_CHARS, _line, changed_cover_fields, cover_actions, cover_nature, cover_pictures,
    cover_wait_open, done_of, has_cover_words, item_shipment_payload, owners_word, payload_images, payload_wait,
    pending_preview, section_written_times, stored_value, written,
)
from .delivery import _now_ms
from .dossier_feed import VisibleWaitDossiers
from .for_you_checks import pending_checks
from .message_edit import revision, withheld
from .operation_records import NOT_RUN_NOTICE
from .prediction_miss import remember_cover
from .stacks import EMPTY, MEMBERS, NOT_THE_NAMER, StackRoots, _value, current_acts, dossier_namer, dossier_unread_by_author, first_public_agent_reply
from .standing_conversation import is_conversation
from .whispers import STAYS, VISIBLE
from .removal import ACTIVE
from .workspace_waits import CoverSources
from .visual_parts import VisualParts, has_rendered_now, parts_written, record_part_use


COVER_WAIT_SCHEMA = [
    "CREATE TABLE cover_waiting (message_id TEXT PRIMARY KEY REFERENCES messages(id), topic_id TEXT NOT NULL REFERENCES topics(id), workspace_id TEXT NOT NULL REFERENCES workspaces(id))",
    "CREATE INDEX outcome_cover_waiting ON cover_waiting(workspace_id,topic_id,message_id)",
    "CREATE INDEX topic_cover_waiting ON cover_waiting(topic_id,message_id)",
]
COVER_WAIT_BACKFILL = [
    "INSERT INTO cover_waiting SELECT a.message_id,a.topic_id,t.workspace_id FROM message_acts a JOIN topics t ON t.id=a.topic_id "
    "WHERE a.kind='cover' AND a.owner='' AND json_array_length(a.value,'$.waiting')>0 "
    "AND a.revision=(SELECT max(b.revision) FROM message_acts b WHERE b.message_id=a.message_id AND b.kind='cover' AND b.owner='')"
]
COVER_WAIT_DOWN = ["DROP TABLE cover_waiting"]
_MET_OWNER_KEY = "cover_waiting_met_owner:"
_MET_COUNTS_READY = "cover_waiting_met_counts_v1"
# Use the global expression index only when its useful range is small. The
# capped probe bounds the cost even if other owners have many old revisions.
_GLOBAL_PAYLOAD_LIMIT = 1024
_TOPIC_PAYLOAD_LIMIT = 32
_INDEXED_PAYLOAD = "a.kind='cover' AND json_extract(a.value,'$.payload.message_id') > ''"

_CURRENT_COVER_ACT = ("(SELECT b.id FROM message_acts b WHERE b.message_id=m.id "
                      "AND b.kind='cover' AND b.owner='' ORDER BY b.revision DESC LIMIT 1)")


# Within active owned topics each indexed step jumps past all revisions
# for the last message. Only the owner can accept a payload.
_OWNED_ACTS = (
    "WITH RECURSIVE owned_acts(topic_id,seq) AS ("
    "SELECT t.id,(SELECT min(k.seq) FROM message_acts k INDEXED BY topic_acts WHERE k.topic_id=t.id) "
    "FROM workspaces w CROSS JOIN topics t INDEXED BY workspace_topic_order ON t.workspace_id=w.id "
    "WHERE w.owner_id=:actor AND t.archived=0 AND t.replaced_by IS NULL UNION ALL "
    "SELECT c.topic_id,(SELECT min(k.seq) FROM message_acts k INDEXED BY topic_acts "
    "WHERE k.topic_id=c.topic_id AND k.seq>c.seq) FROM owned_acts c WHERE c.seq IS NOT NULL) ")


def _met_candidates(waiting):
    from .source_item_covers import wait_reference

    # Manual waits are addressed to the current owner. Explicit asks retain
    # their own answer lifecycle, including on a mixed cover.
    words = [wait for wait in waiting if not wait.get("ask_id") and wait.get("actor_id") is None]
    return words if all(wait_reference(wait["text"]) is not None for wait in words) else []


def dossier_question_ids(authors):
    return (source_id for sources in authors.values()
            for source_id, (_, _, payload) in sources.items() if payload is None)


def dossier_wait_kind(authors):
    """One dossier, with questions taking precedence over acceptance."""
    return "questions" if next(dossier_question_ids(authors), None) is not None else "to_accept"


class Covers(VisualParts, CoverRuns):
    def _validate_cover_quote(self, db, actor, topic_id, reply_to, quote, private_to):
        from .whispers import quote_allowed

        ref = quote["source"]
        revision, part = ref.get("revision"), ref.get("part")
        if (set(ref) != {"kind", "id", "revision", "part"} or not reply_to or ref["id"] != reply_to
                or type(revision) is not int or not 1 <= revision <= 2**63 - 1
                or not isinstance(part, str)):
            raise Refusal("INVALID_QUOTE", "Name this reply's dossier cover, revision and field")
        message, _ = self._acted_message(db, actor, {"message_id": reply_to})
        if message["topic_id"] != topic_id or StackRoots(db, actor).root(reply_to) != reply_to:
            raise Refusal("INVALID_QUOTE", "The cover must belong to this reply's dossier")
        row = db.execute("SELECT value,at_ms FROM message_acts "
                         "WHERE message_id=? AND kind='cover' AND owner='' AND revision=?",
                         (reply_to, revision)).fetchone()
        if row is None:
            raise Refusal("INVALID_QUOTE", "No such cover revision")
        value = stored_value(row["value"])
        if part == "stands":
            body = value["stands"]
        elif part == "payload":
            body = (value["payload"] or {}).get("text")
        elif part == "done_when":
            body = (value.get("birth") or {}).get("done_when")
        elif part.startswith("action."):
            body = next((a["text"] for a in value.get("actions", ()) if a["id"] == part[7:]), None)
        elif part.startswith("section.") and part[8:] in COVER_SECTIONS:
            body = value.get("sections", {}).get(part[8:])
        elif part.startswith("decision.") and 9 < len(part) <= 209:
            now = _now_ms() if self._actor_kind(db, actor) == "agent" else None
            # Clearing the final linked wait records a cover revision even
            # without authored words. Its saved decisions can be quoted at once.
            decision_only = not has_cover_words(value) and "reply_id" not in (value.get("birth") or {})
            body = cover_decision_words(db, actor, reply_to, part[9:], row["at_ms"],
                                        decision_only_revision=revision if decision_only else None, agent_now=now)
        else:
            wait = re.fullmatch(r"(wait|default)\.(0|[1-9][0-9]{0,5})", part)
            if not wait:
                raise Refusal("INVALID_QUOTE", "Name an authored cover field")
            index = int(wait[2])
            waiting = value["waiting"]
            body = waiting[index].get("text" if wait[1] == "wait" else "default") if index < len(waiting) else None
        start, end = quote.get("start"), quote.get("end")
        section = quote.get("section")
        if (not isinstance(section, str) or not 1 <= len(section) <= 160 or section != " ".join(section.split())):
            raise Refusal("INVALID_QUOTE", "Name the quoted cover section in one short line")
        if (not isinstance(body, str) or type(start) is not int or type(end) is not int
                or not 0 <= start < end <= len(body) or body[start:end] != quote.get("excerpt")
                or not body[start:end].strip()):
            raise Refusal("INVALID_QUOTE", "The excerpt must match the selected words of the cover revision")
        quote_allowed(db, actor, {"author": message["author_id"], "private_to": message["private_to"],
                                 "whisper": message["private_to"] is not None}, private_to)

    def _index_cover_wait(self, db, message, value):
        """One current candidate per cover, changed with its immutable act, never from a read."""
        db.execute("DELETE FROM cover_waiting WHERE message_id=?", (message["id"],))
        if value.get("waiting"):
            db.execute("INSERT INTO cover_waiting SELECT ?,id,workspace_id FROM topics WHERE id=?",
                       (message["id"], message["topic_id"]))
        self._index_met_owner(db, message["id"], self._cover_owner(db, message["topic_id"]),
                              _met_candidates(value.get("waiting", [])))

    def _index_met_owner(self, db, root, owner, waiting, *, relations=None):
        from .source_item_covers import project

        key = _MET_OWNER_KEY + root
        if waiting:
            projected = project(db, owner, root, {"waiting": waiting}, relations=relations)["waiting"]
            if all(wait.get("met") for wait in projected):
                db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET "
                           "value=excluded.value WHERE value<>excluded.value", (key, owner))
                return
        db.execute("DELETE FROM metadata WHERE key=?", (key,))

    def _cover_wait_roots(self, db, source_ids, *, owner=None):
        """Resolve only affected source keys to the current cover reader's roots."""
        rows = db.execute("SELECT m.id,w.owner_id FROM json_each(:sources) s CROSS JOIN messages m ON m.id=s.value "
                          "JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
                          "WHERE (:owner IS NULL OR w.owner_id=:owner) AND EXISTS "
                          "(SELECT 1 FROM cover_waiting c WHERE c.topic_id=m.topic_id) AND "
                          + VISIBLE.replace(":actor", "w.owner_id"),
                          {"sources": json.dumps(list(dict.fromkeys(source_ids))), "owner": owner})
        roots = {}
        affected = set()
        for row in rows:
            reader = row["owner_id"]
            if reader not in roots:
                roots[reader] = StackRoots(db, reader)
            affected.add(roots[reader].root(row["id"]))
        return affected

    def _refresh_cover_wait_roots(self, db, roots=None, *, workspace=None):
        if roots is not None and not roots:
            return
        scope = ""
        params = ()
        if roots is not None:
            scope = " WHERE c.message_id IN (SELECT value FROM json_each(?))"
            params = (json.dumps(sorted(roots)),)
        elif workspace is not None:
            scope = " WHERE c.workspace_id=?"
            params = (workspace,)
        from .source_item_covers import sources_by_root

        rows = db.execute("SELECT c.message_id,c.topic_id,w.owner_id,(SELECT a.value FROM message_acts a "
                          "WHERE a.message_id=c.message_id AND a.kind='cover' AND a.owner='' "
                          "ORDER BY a.revision DESC LIMIT 1) AS words "
                          "FROM cover_waiting c JOIN workspaces w ON w.id=c.workspace_id" + scope, params)
        by_owner_topic = {}
        for row in rows:
            root, owner = row["message_id"], row["owner_id"]
            candidates = _met_candidates(stored_value(row["words"])["waiting"])
            if candidates:
                by_owner_topic.setdefault((owner, row["topic_id"]), {})[root] = candidates
            else:
                self._index_met_owner(db, root, owner, [])
        for (owner, topic), requested in by_owner_topic.items():
            sources = sources_by_root(db, owner, topic, requested, StackRoots(db, owner))
            for root, candidates in requested.items():
                self._index_met_owner(db, root, owner, candidates, relations=sources.get(root, []))

    def _met_wait_backfill_fence(self, db):
        # On the first release, keep the existing change boundary so backfill
        # can reuse a refresh already sent by the item transitions.
        row = db.execute("SELECT coalesce((SELECT max(seq) FROM changes),0) "
                         "WHERE NOT EXISTS (SELECT 1 FROM metadata WHERE key=?)", (_MET_COUNTS_READY,)).fetchone()
        return row[0] if row else None

    def _initialize_met_wait_counts(self, db, release_fence):
        # The ordinary release record provides a transactional rollout point
        # for old covers, without a schema step or request-time backfill.
        topics_by_owner = {}
        for row in db.execute("SELECT DISTINCT w.owner_id,c.topic_id FROM cover_waiting c "
                              "JOIN topics t ON t.id=c.topic_id JOIN workspaces w ON w.id=c.workspace_id "
                              "WHERE t.archived=0 ORDER BY w.owner_id,c.topic_id"):
            topics_by_owner.setdefault(row["owner_id"], []).append(row["topic_id"])
        before = {owner: self._cover_wait_counts(db, owner, topics=topics)
                  for owner, topics in topics_by_owner.items()}
        self._refresh_cover_wait_roots(db)
        # Use the rendered count so an open Ask or dormant cover does not
        # produce a refresh when only its stored met entry changes.
        for owner, topics in topics_by_owner.items():
            after = self._cover_wait_counts(db, owner, topics=topics)
            for topic in topics:
                if before[owner].get(topic, 0) == after.get(topic, 0):
                    continue
                announced = db.execute("SELECT 1 FROM changes INDEXED BY source_cover_changes "
                                       "WHERE scope_kind='actor' AND scope_id=? AND resource_kind='source_cover' "
                                       "AND resource_id=? AND seq>? LIMIT 1", (owner, topic, release_fence)).fetchone()
                if announced is None:
                    self._change(db, "actor", owner, "source_cover", topic, 1)
        db.execute("INSERT INTO metadata(key,value) VALUES (?,'1')", (_MET_COUNTS_READY,))

    def _pending_cover_waits(self, db, actor, workspace_id=None, topics=None, *, roots=None, asks_only=False):
        """Read current wait candidates from the cover index, never act history."""
        if topics is not None and not topics:
            return
        prefix, scope, candidates = "", "", "cover_waiting c "
        if topics is not None:
            scope = "AND c.topic_id IN (SELECT value FROM json_each(:topics)) "
            candidates += "INDEXED BY topic_cover_waiting "
        elif workspace_id is not None:
            scope = "AND c.workspace_id=:workspace "
            candidates += "INDEXED BY outcome_cover_waiting "
        else:
            # Only seek waits inside the reader's scopes. Separate indexed
            # branches keep the query from scanning covers after ANALYZE.
            prefix = (
                "WITH reader_outcomes(id) AS (SELECT id FROM workspaces WHERE owner_id=:actor "
                "UNION SELECT workspace_id FROM workspace_members WHERE actor_id=:actor), "
                "reader_topics(id) AS (SELECT id FROM topics WHERE creator_id=:actor "
                "UNION SELECT topic_id FROM topic_participants WHERE actor_id=:actor AND active=1), "
                "wait_keys(id) AS ("
                "SELECT c.message_id FROM reader_outcomes r "
                "CROSS JOIN cover_waiting c INDEXED BY outcome_cover_waiting ON c.workspace_id=r.id "
                "UNION SELECT c.message_id FROM reader_topics r "
                "CROSS JOIN cover_waiting c INDEXED BY topic_cover_waiting ON c.topic_id=r.id) ")
            candidates = "wait_keys k CROSS JOIN cover_waiting c ON c.message_id=k.id "
        outcome = ("CROSS JOIN workspaces w INDEXED BY sqlite_autoindex_workspaces_1"
                   if asks_only or (topics is not None and workspace_id is not None) else "JOIN workspaces w")
        if asks_only:
            cover = ("CROSS JOIN message_acts a INDEXED BY sqlite_autoindex_message_acts_1 "
                     "ON a.message_id=m.id AND a.kind='cover' AND a.owner='' "
                     "AND a.revision=(SELECT max(b.revision) FROM message_acts b "
                     "WHERE b.message_id=m.id AND b.kind='cover' AND b.owner='') ")
        else:
            cover = "CROSS JOIN message_acts a ON a.id=" + _CURRENT_COVER_ACT + " "
        ask_filter = "AND json_extract(wait.value,'$.ask_id') IS NOT NULL " if asks_only else ""
        params = {"actor": actor, "workspace": workspace_id, "topics": json.dumps(topics), "met_key": _MET_OWNER_KEY}
        rows = db.execute(prefix +
                          "SELECT c.message_id,c.topic_id,c.workspace_id,m.seq,m.private_to,a.value,a.actor_id AS cover_by,w.owner_id,"
                          "met.key IS NOT NULL AS met FROM " + candidates
                          + "CROSS JOIN topics t ON t.id=c.topic_id " + outcome + " ON w.id=c.workspace_id "
                          "JOIN messages m ON m.id=c.message_id "
                          + cover + "LEFT JOIN metadata met ON met.key=:met_key||c.message_id AND met.value=:actor "
                          "WHERE t.archived=0 AND t.replaced_by IS NULL " + scope + "AND EXISTS ("
                          "SELECT 1 FROM json_each(a.value, '$.waiting') wait "
                          "WHERE coalesce(json_extract(wait.value,'$.actor_id'),w.owner_id)=:actor "
                          + ask_filter + "AND (json_extract(wait.value,'$.ask_id') IS NOT NULL "
                          "OR json_extract(wait.value,'$.actor_id') IS NOT NULL OR met.key IS NULL)) "
                          "AND " + VISIBLE + " AND " + ACTIVE + " AND " + READABLE,
                          params)
        roots = roots if roots is not None else StackRoots(db, actor)
        if topics is None:
            rows = rows.fetchall()
            roots.prefetch((row["message_id"] for row in rows), minimum=1)
        for row in rows:
            if roots.root(row["message_id"]) == row["message_id"]:
                yield row

    def _cover_wait_counts(self, db, actor, workspace_id=None, topics=None, *, snoozed=(), batch=None):
        if batch is not None:
            roots, rows = batch.roots, batch.covers
        else:
            roots = StackRoots(db, actor)
            visibility = VisibleWaitDossiers(db, actor, roots)
            rows = [(row, stored_value(row["value"])) for row in self._pending_cover_waits(db, actor, workspace_id, topics, roots=roots)
                    if visibility.includes_root(row["topic_id"], row["message_id"])]
        settled = self._settled_wait_payloads(db, actor, rows, roots, evidence=batch.sources if batch else None)
        counts = {}
        for row, value in rows:
            root, owner = row["message_id"], row["owner_id"]
            waits = [wait for wait in value["waiting"] if (wait.get("actor_id") or owner) == actor
                     and wait.get("ask_id") not in snoozed
                     and (not wait.get("message_id") or (batch.sources.open(wait) if batch else cover_wait_open(db, wait, owner)))
                     and (wait.get("ask_id") or wait.get("actor_id") or not row["met"])
                     and (not wait.get("ask_id") or roots.root(wait["ask_id"]) == root)]
            payload = value["payload"] if actor == owner else None
            if payload and (payload.get("kind") == "release" or root in settled or payload["message_id"] in snoozed):
                waits = [wait for wait in waits if not payload_wait(wait, payload, root, owner)]
            if waits:
                counts[row["topic_id"]] = counts.get(row["topic_id"], 0) + 1
        return counts

    def _settled_wait_payloads(self, db, actor, rows, roots, *, timers=False, evidence=None):
        from .preview_answers import preview_answers, settled_timer_previews
        from .source_item_covers import payload_releases
        deliveries, previews = {}, {}
        for row, value in rows:
            if row["owner_id"] != actor:
                continue
            payload = value["payload"]
            if item_shipment_payload(payload):
                deliveries.setdefault(row["topic_id"], {})[row["message_id"]] = payload
            if pending_preview(payload):
                # Like timer reads, the outline can batch preview answers once
                # it has verified the visible source still belongs to this root.
                if evidence and not evidence.preview_in(payload["message_id"], row, roots):
                    continue
                previews.setdefault(row["topic_id"], {})[row["message_id"]] = payload
        shipped = payload_releases(db, actor, deliveries, roots).keys()
        if timers or evidence:
            return shipped | settled_timer_previews(db, actor, previews)
        return shipped | preview_answers(db, actor, previews).keys()

    def _snooze_waits(self, db, topic, message, reader):
        return self._snooze_wait_kind(db, topic, message, reader) is not None

    def _snooze_wait_kind(self, db, topic, message, reader):
        # A preview can point at a question for this reader or someone else.
        # As in For you, a question still waiting on this reader takes priority.
        if message["private_to"] is None:
            if self._ask_waits(db, topic, message, reader):
                return "ask"
            if message["id"] in self._payload_waits(db, reader, [message["id"]]):
                return "preview"
        return None

    def _payload_waits(self, db, reader, messages, *, roots=None):
        """Current deliverables for one timer command or a bounded page of reader timers."""
        # Probe the payload index once per timer, then seek the latest act on
        # the current root. A single delivery may have many old cover revisions.
        sources = [mid for (mid,) in db.execute(
            "SELECT s.value FROM json_each(:sources) s CROSS JOIN messages m ON m.id=s.value "
            "WHERE " + VISIBLE + " AND " + ACTIVE + " AND EXISTS ("
            "SELECT 1 FROM message_acts a INDEXED BY cover_payloads "
            "WHERE a.kind='cover' AND json_extract(a.value,'$.payload.message_id')=s.value) "
            "AND NOT EXISTS (SELECT 1 FROM message_withdrawals WHERE message_id=s.value)",
            {"sources": json.dumps(list(messages)), "actor": reader}) if not withheld(mid)]
        if not sources:
            return {}
        if roots is None:
            roots = StackRoots(db, reader)
        roots.prefetch(sources, minimum=1)
        requested = {mid: roots.root(mid) for mid in sources}
        rows = db.execute(
            "SELECT a.message_id,a.topic_id,a.value,w.owner_id,s.key AS source_id "
            "FROM json_each(?) s CROSS JOIN messages m ON m.id=s.value "
            "CROSS JOIN message_acts a ON a.id=" + _CURRENT_COVER_ACT +
            " CROSS JOIN topics t ON t.id=a.topic_id CROSS JOIN workspaces w ON w.id=t.workspace_id "
            "WHERE w.owner_id=? AND t.archived=0 AND t.replaced_by IS NULL AND m.private_to IS NULL AND " + ACTIVE +
            " AND json_extract(a.value,'$.payload.message_id')=s.key "
            "AND json_extract(a.value,'$.payload.kind') IS NOT 'release' "
            "AND json_extract(a.value,'$.payload.done') IS NULL", (json.dumps(requested), reader))
        current = [(row, stored_value(row["value"])) for row in rows]
        settled = self._settled_wait_payloads(db, reader, current, roots, timers=True)
        return {row["source_id"]: value["payload"] for row, value in current if row["message_id"] not in settled}

    def _clear_answered_preview_timer(self, db, reader, ask_id, *, decision_id=None):
        # A writer's question can accept their preview without writing a new
        # payload. Check the same answer projection only for a timed delivery.
        from .preview_answers import preview_answers
        prefix = snoozes.record_key(reader, "")
        if not db.execute("SELECT 1 FROM metadata WHERE key>=? AND key<? LIMIT 1",
                          (prefix, prefix[:-1] + ";")).fetchone():
            return
        root = StackRoots(db, reader).root(ask_id)
        row = db.execute(
            "SELECT m.id,m.topic_id,a.value FROM messages m "
            "CROSS JOIN message_acts a ON a.id=" + _CURRENT_COVER_ACT +
            " CROSS JOIN metadata timer ON timer.key=?||json_extract(a.value,'$.payload.message_id') "
            "WHERE m.id=?", (prefix, root)).fetchone()
        if row:
            payload = stored_value(row["value"])["payload"]
            requested = {row["topic_id"]: {row["id"]: payload}}
            if pending_preview(payload) and preview_answers(db, reader, requested, decision_id=decision_id):
                snoozes.clear(db, reader, payload["message_id"])

    def _pending_payload_covers(self, db, actor, workspace_id, topics, *, roots=None):
        # An unaccepted payload is actionable even on a cover with no explicit waiting row.
        prefix = ""
        # A Conversation can have thousands of starred messages and no
        # payloads. Keep the index probe small for a scoped rail request.
        limit = _GLOBAL_PAYLOAD_LIMIT if topics is None else _TOPIC_PAYLOAD_LIMIT
        owned = None
        if workspace_id is None and topics is None:
            if not db.execute("SELECT 1 FROM message_acts a INDEXED BY cover_payloads WHERE " +
                              _INDEXED_PAYLOAD + " LIMIT 1").fetchone():
                return
            # Probe distinct acted-on messages, not all the owner's posts.
            # A sparse inbox never has to visit another owner's covers.
            owned = [seq for seq, in db.execute(
                _OWNED_ACTS + "SELECT seq FROM owned_acts WHERE seq IS NOT NULL LIMIT :limit",
                {"actor": actor, "limit": _TOPIC_PAYLOAD_LIMIT + 1})]
            if not owned:
                return
        if owned is not None and len(owned) <= _TOPIC_PAYLOAD_LIMIT:
            candidates = ("json_each(:owned) k CROSS JOIN messages m ON m.seq=k.value "
                          "CROSS JOIN topics t ON t.id=m.topic_id CROSS JOIN workspaces w ON w.id=t.workspace_id "
                          "CROSS JOIN message_acts a ON a.id=" + _CURRENT_COVER_ACT + " ")
            scope = ""
        elif workspace_id is None and db.execute(
            "SELECT 1 FROM message_acts a INDEXED BY cover_payloads WHERE " + _INDEXED_PAYLOAD
            + " LIMIT 1 OFFSET ?", (limit,),
        ).fetchone() is None:
            # Cover writers have always required a nonempty message ID, even
            # before newer payload fields existed. Seek those indexed entries.
            candidates = ("message_acts a INDEXED BY cover_payloads "
                          "CROSS JOIN messages m ON m.id=a.message_id AND m.seq=a.seq "
                          "CROSS JOIN topics t ON t.id=a.topic_id JOIN workspaces w ON w.id=t.workspace_id ")
            scope = ("AND " + _INDEXED_PAYLOAD + " "
                     "AND a.id=" + _CURRENT_COVER_ACT + " ")
            if topics is not None:
                scope += "AND a.topic_id IN (SELECT value FROM json_each(:topics)) "
        elif workspace_id is None and topics is None and db.execute(
                "SELECT 1 FROM cover_writers LIMIT 1 OFFSET ?", (_GLOBAL_PAYLOAD_LIMIT,)).fetchone() is None:
            # Repeated edits can fill the payload index with old revisions.
            # One writer key per authored cover avoids walking every personal
            # act in long topics. Automatic settlement can follow the writer.
            candidates = ("cover_writers k CROSS JOIN messages m ON m.id=k.message_id "
                          "CROSS JOIN topics t ON t.id=m.topic_id CROSS JOIN workspaces w ON w.id=t.workspace_id "
                          "CROSS JOIN message_acts a ON a.id=" + _CURRENT_COVER_ACT + " ")
            scope = ""
        elif workspace_id is None and topics is None:
            prefix = _OWNED_ACTS
            candidates = ("owned_acts c CROSS JOIN messages m ON m.seq=c.seq "
                          "CROSS JOIN topics t ON t.id=c.topic_id JOIN workspaces w ON w.id=t.workspace_id "
                          "CROSS JOIN message_acts a ON a.id=" + _CURRENT_COVER_ACT + " ")
            scope = ""
        elif workspace_id is None:
            # Every authored payload has a cover_writers key, including
            # migrated covers. Automatic settlement leaves that key in place,
            # so always read the latest act rather than the writer's revision.
            if db.execute("SELECT 1 FROM cover_writers LIMIT 1 OFFSET ?", (limit,)).fetchone() is None:
                # A handful of covers can account for thousands of revisions.
                # Start with those keys even in a very long Conversation.
                keys = "cover_writers c "
                scope = "AND m.topic_id IN (SELECT value FROM json_each(:topics)) "
            else:
                # Intersect scoped openings with indexed cover keys. Personal
                # acts never pick candidates. Include joined replies since a
                # move and split can leave a reply heading its own dossier.
                prefix = (
                    "WITH owned_topics(id) AS ("
                    "SELECT t.id FROM json_each(:topics) requested CROSS JOIN topics t ON t.id=requested.value "
                    "CROSS JOIN workspaces w ON w.id=t.workspace_id "
                    "WHERE w.owner_id=:actor AND t.archived=0 AND t.replaced_by IS NULL), "
                    "cover_candidates(message_id) AS ("
                    "SELECT k.message_id FROM owned_topics s CROSS JOIN messages r INDEXED BY stack_replies "
                    "ON r.reply_to IS NULL AND r.topic_id=s.id "
                    "CROSS JOIN cover_writers k ON k.message_id=r.id "
                    "UNION SELECT k.message_id FROM owned_topics s CROSS JOIN message_acts j INDEXED BY topic_join_acts "
                    "ON j.topic_id=s.id AND j.kind='join' "
                    "CROSS JOIN cover_writers k ON k.message_id=j.message_id) ")
                keys = "cover_candidates c "
                scope = ""
            candidates = (keys + "CROSS JOIN messages m ON m.id=c.message_id "
                          "CROSS JOIN message_acts a ON a.id=" + _CURRENT_COVER_ACT + " "
                          "CROSS JOIN topics t ON t.id=m.topic_id CROSS JOIN workspaces w ON w.id=t.workspace_id ")
        else:
            if topics is not None:
                candidates = ("json_each(:topics) requested "
                              "CROSS JOIN topics t INDEXED BY sqlite_autoindex_topics_1 ON t.id=requested.value "
                              "CROSS JOIN workspaces w INDEXED BY sqlite_autoindex_workspaces_1 ON w.id=t.workspace_id ")
                scope = "AND t.workspace_id=:workspace "
            else:
                candidates = "topics t JOIN workspaces w ON w.id=t.workspace_id "
                scope = "AND t.workspace_id=:workspace "
            candidates += ("CROSS JOIN message_acts a INDEXED BY topic_acts JOIN messages m ON m.id=a.message_id "
                           "AND a.revision=(SELECT max(b.revision) FROM message_acts b "
                           "WHERE b.message_id=a.message_id AND b.kind='cover' AND b.owner='') ")
        rows = db.execute(prefix +
                          "SELECT a.message_id,a.topic_id,t.workspace_id,m.seq,m.private_to,a.value,a.actor_id AS cover_by,w.owner_id,"
                          "EXISTS(SELECT 1 FROM metadata met WHERE met.key=:met_key||a.message_id AND met.value=w.owner_id) AS met "
                          "FROM " + candidates
                          + "WHERE w.owner_id=:actor AND t.archived=0 AND t.replaced_by IS NULL AND a.topic_id=t.id " + scope +
                          "AND m.private_to IS NULL AND a.kind='cover' AND a.owner='' "
                          "AND json_type(a.value,'$.payload')='object' "
                          "AND json_extract(a.value,'$.payload.kind') IS NOT 'release' "
                          "AND json_extract(a.value,'$.payload.done') IS NULL AND " + ACTIVE,
                          {"actor": actor, "workspace": workspace_id, "topics": json.dumps(topics),
                           "owned": json.dumps(owned), "met_key": _MET_OWNER_KEY})
        roots = roots if roots is not None else StackRoots(db, actor)
        if topics is None:
            rows = rows.fetchall()
            roots.prefetch((row["message_id"] for row in rows), minimum=1)
        for row in rows:
            if not withheld(row["message_id"]) and roots.root(row["message_id"]) == row["message_id"]:
                yield row

    def _waiting_dossiers(self, db, actor, *, topic_id=None, workspace_id=None, topics=None, public_only=False,
                          ask_authors=None, asks_only=False, snoozed=None, batch=None):
        """One current dossier per root, with sources by author and a shared category."""
        if topic_id is not None:
            topics = [topic_id]
        if topics == []:
            return
        if snoozed is None:
            snoozed = snoozes.read(db, actor).active
        outcome_topics = topics is not None and workspace_id is not None
        ancestry = batch.roots if batch else StackRoots(db, actor)
        visibility = batch.visibility if batch else VisibleWaitDossiers(db, actor, ancestry)
        asks_only = asks_only or ask_authors is not None
        rows = {row["message_id"]: row for row in self._pending_cover_waits(
            db, actor, workspace_id=workspace_id, topics=topics, roots=ancestry, asks_only=asks_only)}
        wait_roots = set(rows) if batch else set()
        if not asks_only:
            for row in self._pending_payload_covers(db, actor, workspace_id, topics, roots=ancestry):
                rows.setdefault(row["message_id"], row)
        if batch:
            visibility.prefetch(rows)
        groups, active, current = {}, {}, []
        for root, row in rows.items():
            workspace = row["workspace_id"]
            if workspace not in active:
                active[workspace] = self._closed(db, workspace) is None
            visible = active[workspace] and not withheld(root) and (not public_only or row["private_to"] is None)
            # Cover counts also include visible read-only prompts on closed
            # outcomes. Only actionable dossiers contribute to Needs you.
            if not visible and root not in wait_roots:
                continue
            if not visibility.includes_root(row["topic_id"], root):
                continue
            cover = stored_value(row["value"])
            if root in wait_roots:
                batch.covers.append((row, cover))
            if visible:
                current.append((row, cover))
        evidence = None
        if batch:
            covers = batch.covers + [(row, value) for row, value in current if row["message_id"] not in wait_roots]
            evidence = batch.sources = CoverSources(db, actor, covers, ancestry)
        settled = set() if asks_only else self._settled_wait_payloads(db, actor, current, ancestry, evidence=evidence)
        for row, cover in current:
            root = row["message_id"]
            authors = self._waiting_cover_sources(db, actor, row, cover, ancestry,
                                                  settled=root in settled, public_only=public_only,
                                                  ask_authors=ask_authors, asks_only=asks_only, snoozed=snoozed,
                                                  evidence=evidence)
            if authors:
                groups[root] = (row, authors)

        # Older asks may have no cover link. Start from the reader's current
        # waiting topics, then apply the same answer rule as their question view.
        scope = "" if workspace_id is None else " AND t.workspace_id=:workspace"
        if topics is not None:
            scope = " AND t.id IN (SELECT value FROM json_each(:topics))"
        if outcome_topics:
            waiting_topics = (
                "json_each(:topics) requested "
                "CROSS JOIN topics t INDEXED BY sqlite_autoindex_topics_1 ON t.id=requested.value "
                "CROSS JOIN topic_waiting INDEXED BY sqlite_autoindex_topic_waiting_1 ON topic_waiting.topic_id=t.id")
            scope = " AND t.workspace_id=:workspace"
        elif asks_only and workspace_id is not None:
            waiting_topics = (
                "topics t INDEXED BY workspace_topic_order CROSS JOIN topic_waiting "
                "INDEXED BY sqlite_autoindex_topic_waiting_1 ON topic_waiting.topic_id=t.id")
        elif topics is None:
            waiting_topics = "topic_waiting INDEXED BY reader_waiting CROSS JOIN topics t ON t.id=topic_waiting.topic_id"
        else:
            waiting_topics = "topics t CROSS JOIN topic_waiting ON topic_waiting.topic_id=t.id"
        # Rail topic batches can include the full set of open Build topics
        # or a long-running Conversation. Skip settled history as For you does.
        current_asks = asks_only or (workspace_id is None and topic_id is None)
        conversation_start = (", (SELECT m.seq FROM messages m WHERE m.id=topic_waiting.ask_message_id) AS oldest_seq"
                              if current_asks else "")
        outcome = ("CROSS JOIN workspaces w INDEXED BY sqlite_autoindex_workspaces_1"
                   if asks_only or outcome_topics else "JOIN workspaces w")
        places = db.execute(
            "SELECT t.id,t.kind,t.workspace_id" + conversation_start + " FROM " + waiting_topics
            + " " + outcome + " ON w.id=t.workspace_id WHERE topic_waiting.actor_id=:actor AND " + WAITS_FROM_AN_ASK
            + " AND t.archived=0 AND t.replaced_by IS NULL" + scope + " AND " + READABLE,
            {"actor": actor, "workspace": workspace_id, "topics": json.dumps(topics)}).fetchall()
        for topic in places:
            workspace = topic["workspace_id"]
            if workspace not in active:
                active[workspace] = self._closed(db, workspace) is None
            if not active[workspace]:
                continue
            if batch:
                asks = batch.asks.get(topic["id"], ())
            elif current_asks:
                # Conversation keeps the earliest open Ask here. In an
                # ordinary topic a held decision can take that position.
                after = (topic["oldest_seq"] or 1) - 1 if is_conversation(topic) else 0
                asks = self._iter_waiting_asks(db, topic, actor, after=after, skip_settled=True,
                                                authors=ask_authors, with_revision=asks_only, snoozed=snoozed)
            else:
                asks = self._iter_waiting_asks(db, topic, actor, with_revision=topic_id is not None, snoozed=snoozed)
            for ask in asks:
                source_id = ask["id"]
                if withheld(source_id) or (public_only and ask["private_to"] is not None):
                    continue
                root = ancestry.root(source_id)
                if withheld(root) or not visibility.includes_root(topic["id"], root):
                    continue
                if root not in groups:
                    row = batch.root_rows[root] if batch else db.execute(
                                     "SELECT m.id AS message_id,m.topic_id,t.workspace_id,m.seq,m.private_to "
                                     "FROM messages m JOIN topics t ON t.id=m.topic_id WHERE m.id=?",
                                     (root,)).fetchone()
                    if public_only and row["private_to"] is not None:
                        continue
                    groups[root] = (row, {})
                sources = groups[root][1].setdefault(ask["author_id"], {})
                # Keep the cover's question options when it links this Ask.
                if source_id not in sources or sources[source_id][2] is not None:
                    sources[source_id] = (ask, {"ask_id": source_id}, None)

        for row, authors in sorted(groups.values(), key=lambda group: group[0]["seq"]):
            yield row, authors, dossier_wait_kind(authors)

    def _waiting_cover_sources(self, db, actor, row, value, ancestry, *, settled, public_only, ask_authors, asks_only,
                               snoozed, evidence=None):
        root, owner = row["message_id"], row["owner_id"]
        payload = value["payload"] if actor == owner and not asks_only else None
        authors = {}
        writer = None
        for wait in value["waiting"]:
            if (wait.get("actor_id") or owner) != actor:
                continue
            ask_id, message_id = wait.get("ask_id"), wait.get("message_id")
            if ask_id in snoozed or (asks_only and not ask_id):
                continue
            if not (evidence.open(wait) if evidence else cover_wait_open(db, wait, owner)):
                continue
            if row["met"] and not (ask_id or wait.get("actor_id")):
                continue
            # A joined Ask is projected at its current dossier by the Ask loop.
            if ask_id and ancestry.root(ask_id) != root:
                continue
            source_id = ask_id or message_id or root
            source = evidence.sources.get(source_id) if evidence else self._waiting_source(db, actor, source_id)
            if source is None or (public_only and source["private_to"] is not None):
                continue
            if not ask_id and payload and payload["message_id"] == source_id:
                # A linked payload already has its own acceptance below.
                continue
            if message_id and not ask_id:
                read = source_id in evidence.read if evidence else self._cover_message_read(db, actor, source)
                if read:
                    continue
            if not ask_id:
                # Accepting a separate payload changes the revision actor, not
                # the writer. The linked message still owns the thumb action.
                if evidence:
                    writer = evidence.writers.get(root, row["cover_by"])
                elif writer is None:
                    saved = db.execute("SELECT actor_id FROM cover_writers WHERE message_id=?", (root,)).fetchone()
                    writer = saved[0] if saved else row["cover_by"]
                source = dict(source, message_author_id=source["author_id"], author_id=writer)
            author = source["author_id"]
            if ask_authors is not None and author not in ask_authors:
                continue
            sources = authors.setdefault(author, {})
            if source_id not in sources or ask_id:
                sources[source_id] = (source, wait, None)
        if (payload and payload.get("kind") != "release" and not settled and not payload.get("done")
                and row["private_to"] is None and payload["message_id"] not in snoozed):
            mid = payload["message_id"]
            source = evidence.sources.get(mid) if evidence else self._waiting_source(db, actor, mid)
            if source is not None and source["private_to"] is None:
                withdrawn = mid in evidence.withdrawn if evidence else db.execute(
                    "SELECT 1 FROM message_withdrawals WHERE message_id=?", (mid,)).fetchone()
                if not withdrawn:
                    authors.setdefault(source["author_id"], {}).setdefault(source["id"], (source, {}, payload))
        return authors

    def _dossier_list_waits(self, db, actor, topic, question_counts=None):
        # Use one clock snapshot for both the badge and the wake time, even
        # when a timer expires partway through assembling a long list.
        timers = snoozes.read(db, actor)
        active = timers.active if timers.human else {}
        wakes = {}
        # A timer can survive archival. Only a current Ask can set the stage.
        if (active and not topic["archived"] and topic["replaced_by"] is None
                and self._closed(db, topic["workspace_id"]) is None):
            candidates = db.execute(
                "SELECT " + ASK_COLUMNS + " FROM messages m WHERE m.id IN (SELECT value FROM json_each(?)) "
                "AND m.topic_id=? AND m.private_to IS NULL AND " + ACTIVE,
                (json.dumps(list(active)), topic["id"]))
            asks = [row["id"] for row in candidates
                    if not withheld(row["id"]) and self._ask_waits(db, topic, row, actor)]
            ancestry = StackRoots(db, actor)
            ancestry.prefetch(asks, minimum=1)
            for ask in asks:
                root = ancestry.root(ask)
                wakes[root] = min(wakes.get(root, active[ask]), active[ask])
        return self._dossier_wait_kinds(db, actor, topic["id"], question_counts, snoozed=active), wakes

    def _dossier_wait_kinds(self, db, actor, topic_id, question_counts=None, *, snoozed=None):
        kinds = {}
        for row, authors, kind in self._dossiers_with_checking(db, actor, topic_id=topic_id, snoozed=snoozed):
            root = row["message_id"]
            kinds[root] = kind
            if question_counts is not None and kind == "questions":
                question_counts[root] = len(set(dossier_question_ids(authors)))
        return kinds

    def _counted_waiting_dossiers(self, db, actor, *, topic_id=None, workspace_id=None, topics=None, public_only=False,
                                   snoozed=None, batch=None):
        """Project the reader's actionable waits, retaining other sources in a Checking dossier."""
        for row, authors, kind in self._dossiers_with_checking(
                db, actor, topic_id=topic_id, workspace_id=workspace_id, topics=topics, public_only=public_only,
                snoozed=snoozed, batch=batch):
            if authors:
                yield row, authors, kind

    def _dossiers_with_checking(self, db, actor, *, topic_id=None, workspace_id=None, topics=None, public_only=False,
                                snoozed=None, batch=None):
        dossiers = list(self._waiting_dossiers(db, actor, topic_id=topic_id, workspace_id=workspace_id,
                                              topics=topics, public_only=public_only, snoozed=snoozed, batch=batch))
        asks = {wait["ask_id"] for _, authors, _ in dossiers for sources in authors.values()
                for _, wait, _ in sources.values() if wait.get("ask_id")}
        pending = pending_checks(db, actor, asks)
        if not pending:
            yield from dossiers
            return
        for row, authors, _ in dossiers:
            remaining = {}
            for author, sources in authors.items():
                active = {source_id: entry for source_id, entry in sources.items()
                          if entry[1].get("ask_id") not in pending}
                if active:
                    remaining[author] = active
            yield row, remaining, dossier_wait_kind(remaining) if remaining else "checking"

    def _reader_wait_counts(self, db, actor, *, topic_id=None, workspace_id=None, topics=None,
                            routes=None, uncovered=None, counted_asks=None, snoozed=None, batch=None):
        counts = {}
        # Reuse the rail's actionable dossiers. Checking, hidden and settled
        # questions have already been removed, just as on the For you page.
        quiet = routes is not None and workspace_id in routes.quiet
        if quiet:
            uncovered["uncovered_waiting"] = 0
        dossiers = self._counted_waiting_dossiers(db, actor, topic_id=topic_id, workspace_id=workspace_id,
                                                   topics=topics, snoozed=snoozed, batch=batch)
        if quiet:
            dossiers = list(dossiers)
            covered = routes.covered_asks({wait["ask_id"]: workspace_id for _, authors, _ in dossiers
                                           for sources in authors.values() for _, wait, _ in sources.values()
                                           if wait.get("ask_id")})
        for row, authors, kind in dossiers:
            if quiet and any(wait.get("ask_id") and wait["ask_id"] not in covered
                             for sources in authors.values() for _, wait, _ in sources.values()):
                uncovered["uncovered_waiting"] += 1
            if counted_asks is not None:
                counted_asks.update(wait["ask_id"] for sources in authors.values()
                                    for _, wait, _ in sources.values() if wait.get("ask_id"))
            total = counts.setdefault(row["topic_id"], {"questions": 0, "to_accept": 0})
            total[kind] += 1
        return counts

    def _waiting_source(self, db, actor, source_id):
        if withheld(source_id):
            return None
        return db.execute("SELECT m.id,m.author_id,m.seq,m.sent_ms,m.private_to," + revision() + " AS revision "
                          "FROM messages m WHERE m.id=:source AND " + VISIBLE + " AND " + ACTIVE,
                          {"source": source_id, "actor": actor}).fetchone()

    def _cover_message_read(self, db, actor, source):
        # Reading a linked message settles a read-only prompt. A linked Ask
        # instead follows its answer record, and a preview follows its payload.
        return db.execute(
            "SELECT 1 FROM deliveries INDEXED BY ordinary_message_delivery WHERE message_id=? AND recipient_id=? "
            "AND revision=? AND answer_id IS NULL AND state='acknowledged' UNION ALL "
            "SELECT 1 FROM messages m INDEXED BY message_reply_links WHERE m.reply_to=? AND m.author_id=? AND "
            + ACTIVE + " LIMIT 1",
            (source["id"], actor, source["revision"], source["id"], actor),
        ).fetchone() is not None

    def _agent_outgoing_cover_waits(self, db, actor, workspace, agent):
        rows = db.execute(
            "SELECT m.id,m.topic_id,a.actor_id,a.value,w.owner_id,EXISTS "
            "(SELECT 1 FROM metadata WHERE key=:met_key||m.id AND value=w.owner_id) AS met "
            "FROM cover_waiting c INDEXED BY outcome_cover_waiting "
            "CROSS JOIN topics t ON t.id=c.topic_id JOIN workspaces w ON w.id=c.workspace_id "
            "JOIN messages m ON m.id=c.message_id JOIN message_acts a ON a.message_id=m.id "
            "AND a.kind='cover' AND a.owner='' AND a.revision=(SELECT max(b.revision) FROM message_acts b "
            "WHERE b.message_id=m.id AND b.kind='cover' AND b.owner='') "
            "WHERE c.workspace_id=:workspace AND t.archived=0 AND m.private_to IS NULL AND " + VISIBLE +
            " AND " + READABLE + " ORDER BY a.at_ms DESC,m.seq DESC",
            {"actor": actor, "workspace": workspace, "met_key": _MET_OWNER_KEY})
        roots, found = StackRoots(db, actor), []
        for row in rows:
            if withheld(row["id"]) or roots.root(row["id"]) != row["id"]:
                continue
            for wait in stored_value(row["value"])["waiting"]:
                recipient = wait.get("actor_id") or row["owner_id"]
                if recipient in (actor, agent) or not cover_wait_open(db, wait):
                    continue
                source = wait.get("ask_id") or wait.get("message_id")
                if source:
                    if withheld(source) or not db.execute(
                            "SELECT 1 FROM messages m WHERE m.id=:id AND m.author_id=:agent AND m.private_to IS NULL "
                            "AND " + VISIBLE, {"id": source, "actor": actor, "agent": agent}).fetchone():
                        continue
                elif row["actor_id"] != agent or row["met"] and not wait.get("actor_id"):
                    continue
                found.append({"root_id": row["id"], "topic_id": row["topic_id"],
                              "actor_id": recipient, "text": wait["text"]})
                if len(found) == 6:
                    return found
        return found

    def _topic_agent_attention(self, db, actor, topic_id, *, unread_rows=None, preview_waits=None):
        by_author, first_seqs = {}, {}
        counts = {"questions": 0, "to_accept": 0}
        roots = {}
        first_ask = None
        for row, authors, kind in self._counted_waiting_dossiers(db, actor, topic_id=topic_id):
            counts[kind] += 1
            entries = [entry for sources in authors.values() for entry in sources.values()]
            if preview_waits is not None and row["message_id"] in preview_waits:
                preview_waits[row["message_id"]] = [
                    (source["seq"], source["id"]) for source, wait, _ in entries if wait.get("ask_id")
                ]
            answers = None
            if kind == "questions" and all(wait.get("ask_id") or payload is not None for _, wait, payload in entries):
                answers = {"asks": [[source["id"], source["revision"]]
                                    for source, wait, _ in entries if wait.get("ask_id")],
                           "acceptance": any(payload is not None for _, _, payload in entries)}
            roots[row["message_id"]] = answers
            for author, sources in authors.items():
                summary = by_author.setdefault(author, {"count": 0, "first": row["message_id"],
                                                         "wait_counts": {"questions": 0, "to_accept": 0}})
                summary["count"] += 1
                summary["wait_counts"][kind] += 1
                for source, wait, _ in sources.values():
                    if wait.get("ask_id") and (first_ask is None or source["seq"] < first_ask["seq"]):
                        first_ask = source
                first, wait, _ = min(sources.values(), key=lambda entry: entry[0]["seq"])
                if author not in first_seqs or first["seq"] < first_seqs[author]:
                    # The card uses the oldest dossier; the badge jumps to the oldest source.
                    if author in first_seqs:
                        summary.setdefault("first_dossier_source_id", summary["first_message_id"])
                    first_seqs[author] = first["seq"]
                    summary.update(first_message_id=first["id"], first_is_question=bool(wait.get("ask_id")))
        waiting_roots = []
        if roots:
            # A single statement seeks the newest shared cover revision for each counted root.
            waiting_roots = [dict(row, answers=roots[row["root_id"]]) for row in db.execute(
                "SELECT r.value AS root_id, coalesce((SELECT max(revision) FROM message_acts "
                "WHERE message_id=r.value AND kind='cover' AND owner=''), 0) AS cover_revision "
                "FROM json_each(?) r ORDER BY r.key", (json.dumps(list(roots)),))]
        return {"unread_by_author": dossier_unread_by_author(db, actor, topic_id, eligible=unread_rows),
                "waiting_by_author": by_author, "wait_counts": counts,
                "waiting_roots": waiting_roots,
                "first_ask_id": first_ask["id"] if first_ask is not None else None}

    def _cover_owner(self, db, topic_id):
        """The owner of the topic's outcome: the one whose 👍 or word gives a payload Done."""
        return db.execute("SELECT w.owner_id FROM topics t JOIN workspaces w ON w.id=t.workspace_id WHERE t.id=?", (topic_id,)).fetchone()[0]

    def _cover_payload(self, db, actor, root, message_id, what="payload"):
        """The message a payload names, as its writer reads it: one of the dossier root heads, which everyone who reads
        the cover can read. Refused as one that is not there otherwise, so no refusal names a whisper."""
        message = db.execute("SELECT m.id,m.seq,m.topic_id,m.author_id,m.private_to FROM messages m WHERE m.id=:id AND " + VISIBLE,
                             {"id": message_id, "actor": actor}).fetchone()
        member = message is not None and message["topic_id"] == root["topic_id"] and db.execute(
            MEMBERS + " SELECT 1 FROM members WHERE id=:payload", {"root": root["id"], "actor": actor, "payload": message_id}).fetchone()
        if not member:
            raise Refusal("INVALID_ARGUMENT", "A %s names a message of this dossier; nothing was changed" % what)
        # A cover is read by everyone who reads the dossier's first message: a whisper is a payload only on a whispered
        # dossier between the same two people.
        if message["private_to"] is not None and (root["private_to"] is None or
                                                  {message["author_id"], message["private_to"]} != {root["author_id"], root["private_to"]}):
            raise Refusal(STAYS, "A whisper stays between the two people in it: it is never a cover's %s on the record; nothing was changed" % what)
        return message

    def _cover_done_by(self, db, actor, owner, payload):
        """A payload's done_by, checked: the owner's own reply to the payload's message, as its writer reads it.
        Anything else claims Done without the owner's record, and is refused as such; a whisper the writer is outside
        is refused the same way, so no refusal names it."""
        if payload["done_by"] is None:
            return
        word = owners_word(db, owner, payload["message_id"], payload["done_by"])
        seen = word is not None and db.execute("SELECT 1 FROM messages m WHERE m.id=:id AND " + VISIBLE
                                               + " AND " + NOT_RUN_NOTICE.format(m="m"),
                                               {"id": word["id"], "actor": actor}).fetchone()
        if not seen:
            raise Refusal("DONE_BY_OWNER", DONE_REFUSED)

    def _chart_ask_ref(self, db, actor, ref, release_by_workspace):
        """Check the chart writer's source, the open wait and its item association."""
        from .pipeline import chart_ask_matches_item

        try:
            source = self._message_access(db, actor, ref["message_id"])
        except Refusal:
            return False
        if source["private_to"] is not None:
            return False
        ask = db.execute("SELECT " + ASK_COLUMNS + ",t.kind AS topic_kind,t.workspace_id "
                         "FROM messages m JOIN topics t ON t.id=m.topic_id WHERE m.id=?",
                         (source["id"],)).fetchone()
        workspace = ask["workspace_id"]
        topic = {"id": ask["topic_id"], "kind": ask["topic_kind"], "workspace_id": workspace}
        return (ask_waits(db, topic, ask, ref["actor_id"])
                and chart_ask_matches_item(db, workspace, ask["id"], ref["number"], release_by_workspace))

    def _record_cover(self, db, actor, message, before, value, revision, note=None, *, tell=True, section_patch=None, credit=None):
        # All cover writes, including a thumb settlement, pass through here.
        # A text-only edit of the same delivery keeps the reader's timer.
        old, new = before.get("payload"), value.get("payload")
        if (item_shipment_payload(old) and not old.get("done")
                and (not item_shipment_payload(new) or new.get("done") or new["message_id"] != old["message_id"])):
            snoozes.clear(db, self._cover_owner(db, message["topic_id"]), old["message_id"])
        entry = {"changed_fields": changed_cover_fields(before, value)}
        if credit:
            entry["credit"] = credit
        if note is not None:
            entry["note"] = note
        if section_patch:
            restated = ["section." + key for key in COVER_SECTIONS
                        if section_patch.get(key) and section_patch[key] == before.get("sections", {}).get(key)]
            if restated:
                entry["restated_fields"] = restated
        if before.get("stands") != value.get("stands"):
            remember_cover(self, db, message["id"], before.get("stands"), value.get("stands"), revision)
        at_ms = None
        recorded = dict(value, revision_entry=entry)
        if sections := value.get("sections"):
            times = section_written_times(db, message["id"], before)
            if section_patch:
                at_ms = _now_ms()
                times.update((key, at_ms) for key in section_patch if key in sections)
            recorded["section_written_ms"] = {key: stamp for key, stamp in times.items() if key in sections}
        else:
            recorded.pop("section_written_ms", None)
        return self._record_act(db, "cover", message, "", actor, recorded, revision, tell=tell, at_ms=at_ms)

    def _cover_receipt_acts(self, db, actor, root, *, include_payload=True):
        acts = current_acts(db, actor, [root]).get(root, EMPTY)
        cover = acts["cover"] or {}
        if include_payload:
            payload_images(db, actor, [cover])
        # Command receipts bypass the view exposure boundary. Account for both
        # pictures they actually return, including a shared source only once.
        ids = sorted({part["message_id"] for part in (cover.get("hero"), cover.get("payload"))
                      if part and part.get("image")})
        if ids:
            from .message_edit import growing
            from .removal import first_exposures
            db.executemany("INSERT INTO message_first_exposures VALUES (?,?,?)",
                           [(mid, actor, _now_ms()) for mid in first_exposures(db, actor, ids)])
            if self._actor_kind(db, actor) == "agent":
                pairs = db.execute("SELECT m.id," + revision() + " FROM messages m "
                                   "WHERE m.id IN (SELECT value FROM json_each(?))", (json.dumps(ids),)).fetchall()
                db.executemany("INSERT INTO message_exposures(actor_id,message_id,revision) VALUES (?,?,?) "
                               "ON CONFLICT(actor_id,message_id) DO UPDATE SET revision=max(revision,excluded.revision)",
                               [(actor, mid, number) for mid, number in growing(db, actor, pairs)])
        return acts

    def _cover_advice(self, db, actor, result, before, value):
        # Advisory failures must not undo a valid write or change the cover itself.
        try:
            from .cover_quality import suggestion
            warning = suggestion(before, value, result["cover"])
            if warning and self._actor_kind(db, actor) == "agent":
                result["warnings"] = [warning]
        except Exception:
            pass

    def _command_stack_birth(self, db, actor, envelope):
        root, topic = self._acted_message(db, actor, envelope["target"])
        args, expected = envelope["args"], envelope["expected"]
        if "reply_id" not in args or set(args) - {"reply_id", "name", "nature", "done_when", "stands"}:
            raise Refusal("INVALID_ARGUMENT", "Name the first reply and optional name, nature, completion criterion and rough cover")
        if "cover_revision" not in expected:
            raise Refusal("INVALID_ARGUMENT", "An explicit cover_revision is required")
        reply, _ = self._acted_message(db, actor, {"message_id": args["reply_id"]})
        if root["private_to"] is not None or reply["private_to"] is not None:
            raise Refusal(STAYS, "Birth facts require a dossier and reply on the record")
        roots = StackRoots(db, actor)
        if roots.root(root["id"]) != root["id"] or roots.root(reply["id"]) != root["id"]:
            raise Refusal("STACK_CHANGED", "This reply's dossier changed; read its root again")
        closed = self._closed(db, topic["workspace_id"])
        if closed is not None:
            raise self._closed_refusal(db, actor, topic["workspace_id"], closed)
        revisions = {kind + "_revision": self._act_revision(db, root["id"], kind, "") for kind in ("name", "cover")}
        if any(expected[key] != revision for key, revision in revisions.items()):
            raise Refusal("REVISION_CONFLICT", "The name or cover changed; read both again", revisions)

        before = stored_value(self._act_value(db, root["id"], "cover", ""))
        old_birth = before.get("birth", {})
        if "reply_id" in old_birth:
            raise Refusal("BIRTH_RECORDED", "The dossier already has its birth facts")
        if reply["author_id"] != actor or first_public_agent_reply(db, root["id"]) != reply["id"]:
            raise Refusal("NOT_FIRST_RESPONDER", "The first agent to reply on the record writes the birth facts")

        new_nature = cover_nature(args["nature"]) if "nature" in args else None
        birth = dict(old_birth)
        if "done_when" in args:
            birth["done_when"] = _line(args["done_when"], "What counts as completion", 500)
        stands = written({"stands": args["stands"]})["stands"] if "stands" in args else None
        if new_nature is None and "done_when" not in args and stands is None:
            raise Refusal("INVALID_ARGUMENT", "Supply a nature, completion criterion or rough cover")
        birth["nature"] = old_birth.get("nature") or cover_nature(new_nature)
        birth["reply_id"] = reply["id"]
        value = dict(before, birth=birth, stands=before["stands"] or stands)

        if "name" in args and revisions["name_revision"] == 0:
            namer, why = dossier_namer(db, root["id"])
            if namer != actor:
                code, words = NOT_THE_NAMER[why]
                raise Refusal(code, words % namer if "%s" in words else words)
            name = _value("name", {"name": args["name"], "minted": True})
            self._record_act(db, "name", root, "", actor, name, 1, tell=False)
            revisions["name_revision"] = 1
        if stands and not before["stands"]:
            record_part_use(db, topic["workspace_id"], actor, parts_written({"stands": stands}))
        revisions["cover_revision"] += 1
        version = self._record_cover(db, actor, root, before, value, revisions["cover_revision"])
        version = self._cover_refreshed(db, actor, root, before, value, revisions["cover_revision"], version)
        cover = self._cover_receipt_acts(db, actor, root["id"], include_payload=False)["cover"]
        result = dict(revisions, message_id=root["id"], topic_id=root["topic_id"], cover=cover, acts_version=version)
        self._cover_advice(db, actor, result, before, value)
        return result, [{"kind": "acts", "id": root["topic_id"], "version": version}]

    def _command_stack_cover(self, db, actor, envelope):
        message, topic = self._acted_message(db, actor, envelope["target"])
        args = dict(envelope["args"])
        note = _line(args.pop("note"), "The revision note", 300) if "note" in args else None
        steps = args.pop("steps", None)
        if "steps" in envelope["args"] and (not isinstance(steps, dict) or not steps or
                                             set(steps) - {"now", "next"} or
                                             any(not isinstance(words, str) for words in steps.values())):
            raise Refusal("INVALID_ARGUMENT", "Cover steps name Now or Next with text")
        fields = written(args) if args or (note is None and not steps) else {}
        changes_cover = bool(fields or steps)
        # A cover is the dossier's, on its first message as the writer's Core finds it.
        if StackRoots(db, actor).root(message["id"]) != message["id"]:
            raise Refusal("STACK_CHANGED", "This is not the first message of its dossier now; read it again")
        closed = self._closed(db, topic["workspace_id"])
        if closed is not None:
            raise self._closed_refusal(db, actor, topic["workspace_id"], closed)
        current = self._act_revision(db, message["id"], "cover", "")
        if envelope["expected"]["cover_revision"] != current:
            raise Refusal("REVISION_CONFLICT", "This cover changed since it was read; nothing was changed", {"cover_revision": current})
        before = stored_value(self._act_value(db, message["id"], "cover", ""))
        if "actions" in fields and before.get("actions"):
            from .action_confirmations import definitions_changed
            definitions_changed(self, db, message["id"], before["actions"], fields["actions"])
            current = self._act_revision(db, message["id"], "cover", "")
            before = stored_value(self._act_value(db, message["id"], "cover", ""))
        if note is not None and not changes_cover and current == 0:
            raise Refusal("INVALID_ARGUMENT", "Write the first cover before adding a note on its own")
        if "waiting" in fields:
            fields["waiting"] += [w for w in before["waiting"] if w.get("ask_id")]
        authored_sections = fields.pop("sections", None)
        section_patch = authored_sections
        if steps:
            section_patch = dict(authored_sections or {})
            how = section_patch.get("how", before.get("sections", {}).get("how")) or ""
            try:
                how = cover_echo.write_cover_steps(how, steps.get("now"), steps.get("next"))
            except ValueError as error:
                raise Refusal("INVALID_ARGUMENT", str(error)) from error
            section_patch["how"] = written({"sections": {"how": how}})["sections"]["how"]
        nature = fields.pop("nature", None)
        if "chart_asks" in fields:
            release_by_workspace = {}
            fields["chart_asks"] = [ref for ref in fields["chart_asks"]
                                    if self._chart_ask_ref(db, actor, ref, release_by_workspace)]
        value = dict(before, **fields)
        if "actions" in fields:
            if fields["actions"]:
                value["actions"] = cover_actions(db, fields["actions"], before.get("actions", ()))
            else:
                value.pop("actions", None)
        if "hero_from" in fields:
            source_id = value.pop("hero_from")
            if source_id is None:
                value.pop("hero", None)
            else:
                self._cover_payload(db, actor, message, source_id, what="hero picture")
                picture = next(cover_pictures(db, actor, [source_id]), None)
                if not picture:
                    raise Refusal("INVALID_ARGUMENT", "Choose a dossier message with an available picture")
                value["hero"] = {"message_id": source_id, "media_id": picture[1]["id"]}
        if "stands" in fields and not fields.get("chart_asks"):
            value.pop("chart_asks", None)
        if nature is not None:
            value["birth"] = dict(before.get("birth", {}), nature=nature)
        if section_patch is not None:
            combined = dict(before.get("sections", {}), **section_patch)
            sections = {key: combined[key] for key in COVER_SECTIONS if combined.get(key)}
            if sum(map(len, sections.values())) > STANDS_CHARS:
                raise Refusal("INVALID_ARGUMENT", "Cover sections are at most %d characters together" % STANDS_CHARS)
            if sections:
                value["sections"] = sections
            else:
                value.pop("sections", None)
        owner = self._cover_owner(db, message["topic_id"])
        if "waiting" in fields:
            for wait in fields["waiting"]:
                if wait.get("message_id") is not None:
                    source = self._cover_payload(db, actor, message, wait["message_id"], what="wait source")
                    if not wait.get("ask_id") and source["author_id"] == (wait.get("actor_id") or owner):
                        raise Refusal("INVALID_ARGUMENT", "A manual wait cannot link to the reader's own message. "
                                                         "Send them an Ask instead.")
        # A section patch leaves the stored acceptance in place unless it also sets the payload.
        if value["payload"] is not None and changes_cover and (section_patch is None or "payload" in fields):
            payload = value["payload"]
            if "payload" in fields:
                if payload["message_id"] == message["id"] and actor == message["author_id"]:
                    raise Refusal("PAYLOAD_SELF", "Use --settled to close this dossier. "
                                                  "For acceptance, point --from at the reply that delivered it.")
                payload = dict(payload, seq=self._cover_payload(db, actor, message, payload["message_id"])["seq"])
                if payload["link"] is not None:
                    workspace = self._topic(db, actor, message["topic_id"])["workspace_id"]
                    payload["link"] = self._payload_link(db, actor, payload["link"], workspace)
                self._cover_done_by(db, actor, owner, payload)
            # Done is the owner's record, read now, whoever writes: never what the writer says.
            value["payload"] = dict(payload, done=done_of(db, owner, payload["message_id"], payload.get("done_by")))
        if has_cover_words(value) and not has_cover_words(before) and not value.get("birth", {}).get("nature"):
            cover_nature(None)
        result = {"message_id": message["id"], "topic_id": message["topic_id"], "seq": message["seq"]}
        restates_section = section_patch and any(section_patch.values())
        if value == before and note is None and not restates_section:
            acts = self._cover_receipt_acts(db, actor, message["id"])
            if "cover_nature" in acts:
                result["nature"] = acts["cover_nature"]
            return dict(result, cover=acts["cover"], cover_revision=current, changed=False), []
        version = self._record_cover(db, actor, message, before, value, current + 1, note, section_patch=section_patch)
        version = self._cover_refreshed(db, actor, message, before, value, current + 1, version)
        acts = self._cover_receipt_acts(db, actor, message["id"])
        if "cover_nature" in acts:
            result["nature"] = acts["cover_nature"]
        if message["private_to"] is None:
            authorship = dict(authored_sections or {})
            if steps and "how" in authorship:
                authorship["how"] = section_patch["how"]
            if "stands" in fields:
                authorship["stands"] = fields["stands"]
            cover = acts["cover"] or {}
            payload = cover.get("payload") if "payload" in fields else None
            hero = cover.get("hero") or {}
            used = parts_written(authorship, payload_image=payload.get("image") if payload else None,
                                 hero_image=hero.get("image"), hero_written="hero_from" in fields)
            if steps and "how" not in authorship:
                # The patch changes the one aligned Slot table accepted by the step editor.
                used |= parts_written({"how": section_patch["how"]}, aligned_slots=True) & {"now-next"}
            record_part_use(db, topic["workspace_id"], actor, used)
        result.update(cover=acts["cover"], cover_revision=current + 1, changed=True, acts_version=version)
        self._cover_advice(db, actor, result, before, value)
        return result, [{"kind": "acts", "id": message["topic_id"], "version": version}]

    def _cover_settle(self, db, actor, message_id):
        """The owner gave or took back a 👍 on message_id: each cover whose payload it delivered takes Done as the
        owner's record now gives it, as a new row of the owner's own, in the same transaction, and everyone who reads it
        is told. Anyone else's 👍 settles nothing. Returns what it affected."""
        rows = db.execute(
            "SELECT a.message_id,a.topic_id,a.seq,a.value,a.revision FROM message_acts a INDEXED BY cover_payloads "
            "WHERE json_extract(a.value,'$.payload.message_id')=? AND a.kind='cover' AND a.owner='' "
            "AND a.revision=(SELECT max(b.revision) FROM message_acts b WHERE b.message_id=a.message_id AND b.kind='cover' AND b.owner='')",
            (message_id,)).fetchall()
        affected = []
        for row in rows:
            if self._cover_owner(db, row["topic_id"]) != actor:
                continue
            value = stored_value(row["value"])
            done = done_of(db, actor, message_id, value["payload"].get("done_by"))
            if value["payload"].get("done") == done:
                continue
            before = value
            value = dict(before, payload=dict(before["payload"], done=done))
            # The cover is on its dossier's first message, which the owner reads to have acted on its payload.
            root = db.execute("SELECT m.id,m.topic_id,m.seq,m.author_id,m.private_to FROM messages m WHERE m.id=:id AND " + VISIBLE,
                              {"id": row["message_id"], "actor": actor}).fetchone()
            if root is None:
                continue
            version = self._record_cover(db, actor, root, before, value, row["revision"] + 1)
            affected.append({"kind": "acts", "id": row["topic_id"], "version": version})
        return affected

    def _view_cover_review(self, db, actor, args):
        """Sample the visible Feed without handing out any message or cover content."""
        from .dossier_feed import PAGE_SIZE, page_roots
        topic = self._topic(db, actor, args.get("topic_id"))
        result = {"instance_id": self.instance_id, "workspace_id": topic["workspace_id"],
                  "more": False, "covers": []}
        if topic["archived"]:
            return result
        roots, _, _ = page_roots(db, actor, topic, PAGE_SIZE, binding=self.binding)
        result["more"] = len(roots) > PAGE_SIZE
        ids = [row["id"] for row in roots[:PAGE_SIZE] if not withheld(row["id"])]
        public = {row[0] for row in db.execute(
            "SELECT m.id FROM messages m WHERE m.id IN (SELECT value FROM json_each(?)) "
            "AND m.private_to IS NULL AND " + ACTIVE, (json.dumps(ids),))}
        acts = current_acts(db, actor, public, section_times=False, page_lookup=True)
        for root in ids:
            cover = acts.get(root, {}).get("cover")
            if not cover or not cover["writer"]:
                continue
            payload = cover.get("payload")
            acceptance = (actor == cover["owner"] and item_shipment_payload(payload)
                          and not payload.get("done") and not payload.get("shipment") and payload.get("message_id"))
            if acceptance or any(not wait.get("met") for wait in cover["waiting"]):
                target = "wait"
            else:
                target = "Now" if has_rendered_now(cover) else "missing"
            result["covers"].append({"root": root, "writer": cover["writer"],
                                     "revision": cover["revision"], "target": target})
        return result

    def _view_dossier_cover(self, db, actor, args):
        """The cover of the dossier a message is in, for the agent about to write it: the dossier's first message, its
        cover as the reader reads it (None when none is written), the revision a write is fenced on, and the outcome's
        owner, whose 👍 or word gives Done."""
        message, _ = self._acted_message(db, actor, {"message_id": args.get("message_id")})
        root = StackRoots(db, actor).root(message["id"])
        acts = current_acts(db, actor, [root]).get(root, EMPTY)
        payload_images(db, actor, [acts["cover"]])
        return {"instance_id": self.instance_id, "message_id": message["id"], "topic_id": message["topic_id"], "root_id": root,
                **{field: acts[field] for field in ("answered_choices", "answered_choices_at_ms") if field in acts},
                **({"nature": acts["cover_nature"]} if "cover_nature" in acts else {}),
                "cover": acts["cover"], "cover_revision": acts["cover_revision"], "owner": self._cover_owner(db, message["topic_id"]),
                "refresh": acts.get("cover_refresh"), "refresh_revision": acts.get("cover_refresh_revision", 0)}

    def _cover_history_root(self, db, actor, message_id):
        message, _ = self._acted_message(db, actor, {"message_id": message_id})
        if StackRoots(db, actor).root(message["id"]) != message["id"]:
            raise Refusal("STACK_CHANGED", "This is not the first message of its dossier now; read it again")
        return message

    def _view_dossier_cover_revisions(self, db, actor, args):
        message = self._cover_history_root(db, actor, args.get("message_id"))
        root = message["id"]
        cursor = args.get("cursor")
        if cursor is not None and (type(cursor) is not int or not 1 <= cursor <= 2**63 - 1):
            raise Refusal("INVALID_ARGUMENT", "Invalid cover revision cursor")
        limit = min(_page_size(args), 40)
        # The unique act index seeks to this root and revision. One older row
        # supplies the preceding value for the last legacy row on the page.
        boundary = "" if cursor is None else "AND revision<? "
        params = (root, limit + 1) if cursor is None else (root, cursor, limit + 1)
        rows = db.execute("SELECT revision,at_ms,actor_id,value FROM message_acts "
                          "WHERE message_id=? AND kind='cover' AND owner='' " + boundary +
                          "ORDER BY revision DESC LIMIT ?", params).fetchall()
        values = [json.loads(row["value"]) for row in rows]

        def item(index):
            row = rows[index]
            value = values[index]
            entry = value.get("revision_entry")
            if entry is None:
                contiguous = index + 1 < len(rows) and rows[index + 1]["revision"] == row["revision"] - 1
                changed = changed_cover_fields(stored_value(values[index + 1]), stored_value(value)) if contiguous else []
                if row["revision"] == 1:
                    changed = changed_cover_fields(stored_value(None), stored_value(value))
                entry = {"changed_fields": changed}
            return dict(entry, revision=row["revision"], at_ms=row["at_ms"], by=row["actor_id"])

        return _bounded_page({"instance_id": self.instance_id, "topic_id": message["topic_id"], "root_id": root},
                             range(len(rows)), limit, item, "revision")

    def _view_dossier_cover_revision(self, db, actor, args):
        message = self._cover_history_root(db, actor, args.get("message_id"))
        revision = args.get("revision")
        if type(revision) is not int or not 1 <= revision <= 2**63 - 1:
            raise Refusal("INVALID_ARGUMENT", "Invalid cover revision")
        root = message["id"]
        rows = db.execute(
            "SELECT revision,value FROM message_acts WHERE message_id=? AND kind='cover' AND owner='' "
            "AND revision IN (?,?) ORDER BY revision DESC", (root, revision, revision - 1),
        ).fetchall()
        if not rows or rows[0]["revision"] != revision:
            raise Refusal("COVER_REVISION_NOT_FOUND", "This cover revision is unavailable")

        def words(row):
            value = stored_value(row["value"] if row else None)
            birth, sections = value.get("birth", {}), value.get("sections", {})
            waits = []
            for wait in value["waiting"]:
                lines = [wait["text"]]
                if wait.get("options"):
                    lines.append("Options: " + ", ".join(wait["options"]))
                if wait.get("default"):
                    lines.append("Default: " + wait["default"])
                if wait.get("reason"):
                    lines.append("Reason: " + wait["reason"])
                waits.append("\n\n".join(lines))
            return {
                "stands": value["stands"],
                "waiting": "\n\n".join(waits) or None,
                "actions": "\n\n".join("\n".join(filter(None, (a["text"], a.get("risky"))))
                                        for a in value.get("actions", ())) or None,
                "payload": (value["payload"] or {}).get("text"),
                **{key: birth.get(key) for key in ("nature", "done_when")},
                **{"section." + key: sections.get(key) for key in COVER_SECTIONS},
            }

        before, after = words(rows[1] if len(rows) == 2 else None), words(rows[0])
        # A stored wait or payload can carry message, actor and answer references.
        # Expose only the authored cover words of the permitted dossier.
        answer = {"instance_id": self.instance_id, "topic_id": message["topic_id"], "root_id": root, "revision": revision}
        if revision > 1 and len(rows) == 1:
            entry = json.loads(rows[0]["value"]).get("revision_entry") or {}
            answer["before_available"] = False
            answer["fields"] = [{"field": key, "before": None, "after": after[key]}
                                for key in entry.get("changed_fields", ()) if key in after]
        else:
            answer["fields"] = [{"field": key, "before": before[key], "after": value}
                                for key, value in after.items() if before[key] != value]
        return answer
