from __future__ import annotations

from .people import reader_title
from .reply_intent import AMBIGUOUS, DEFAULT_REPLY, reply_words, words_intent
from .outside_agents import (PREFIX as OUTSIDE_PREFIX, card as outside_card, record_for as outside_record,
                             records_for as outside_records, require_admission, local_path_notes)
from . import delegation, dossier_defaults, dossier_exchanges, image_dimensions, mail_delivery, media_removal, message_design
from . import agent_prose, agent_tldr, ask_guidance, reply_passages
from . import action_notices, addressing, dossier_wakes, pulse_cadence
from .dossier_positions import pack_positions, position_of, remove_preview_items
from .dossier_attachment_titles import AttachmentTitles, IMAGE_TYPES
from . import data_subjects, wiki_done
from .wiki_notes import NOTES_PREFIX, visible_notes_quote

import json
import uuid
from collections import Counter
from itertools import islice

from .contract import ACTOR_SEAT_ENDED, LIMITS, Refusal, manages_topic, _body, _identifier, _json, _page_size, _prefix, _revision
from .delivery import _now_ms
from .health import HEALTH_ACTOR
from .outcome_asks import record_asks_read
from .responsibility import responsibility_note
from .work import OTHER_MESSAGE, work_by_topic
from . import whispers, root_posts, owner_signal
from .standing_conversation import open_items_clause
from .query_links import _might_link
from .topic_state import derived_conversation
from .topic_open_timing import begin_cache_pass
from .opening_budget import OpeningPage
from .reactions import GO_AHEAD_NEEDS_ASK, go_ahead_flag
from .removal import REPLY_TO, value as removal_value
from .questions import record_exact_reply_start, record_question_back
from . import cover_trial
from .topic_reading import reading_fields, unread_groups, writing_fields
from .stacks import (
    MEMBERS, StackRoots, act_fields, awaiting_fields, current_acts, human_reader,
    record_wait_start, source_dossier, topic_stars,
)
from .message_edit import (current_words, edit_echo_for_source, edit_echo_summaries, edit_history_diff, edit_history_page, edited, is_held, mark, plain, quoted_revision, reading, record_agent_exposure_start, revision,
                           struck, words, withheld)


def _json_bytes(value):
    return len(_json(value).encode("utf-8"))


def _trim_topic_messages(answer, byte_limit, *, named, backwards, dossier, preview_ids):
    items = answer["items"]
    measured = plain(answer)
    item_bytes = [_json_bytes(item) for item in measured["items"]]
    envelope = dict(measured, items=[])
    positions = answer.get("positions")
    position_bytes = {}
    if positions is not None:
        # Count each retained table entry once. If its last card is dropped,
        # drop the entry too so no off-page cover reaches the reader.
        refs = Counter(item["stack_position_ref"] for item in items)
        position_bytes = {root: _json_bytes({root: value}) - 2
                          for root, value in measured["positions"].items()}
        envelope["positions"] = {}
    table_bytes = sum(position_bytes.values()) + max(0, len(position_bytes) - 1)
    envelope_bytes = _json_bytes(envelope) + table_bytes
    # The compact JSON envelope includes the empty list's brackets. Every
    # additional item beyond the first contributes one comma.
    list_bytes = sum(item_bytes) + max(0, len(items) - 1)

    while envelope_bytes + list_bytes > byte_limit:
        if named:
            raise Refusal("VIEW_TOO_LARGE", "The named messages cannot fit in one bounded response")
        if len(items) <= 1:
            raise Refusal("VIEW_TOO_LARGE", "A preview cannot fit in the bounded response")
        if preview_ids is not None:
            farthest = next(mid for mid in reversed(preview_ids) if any(item["id"] == mid for item in items))
            drop = next(index for index, item in enumerate(items) if item["id"] == farthest)
        elif dossier is not None:
            drop = next(index for index, item in enumerate(items) if item["id"] != dossier)
        else:
            drop = 0 if backwards else -1
        removed = items.pop(drop)
        list_bytes -= item_bytes.pop(drop) + 1
        if positions is not None:
            root = removed["stack_position_ref"]
            refs[root] -= 1
            if refs[root] == 0:
                del positions[root]
                freed = position_bytes[root] + bool(positions)
                table_bytes -= freed
                envelope_bytes -= freed
        if preview_ids is None:
            if dossier is not None:
                cursor = next((item["seq"] for item in items if item["id"] != dossier), items[0]["seq"])
            else:
                cursor = items[0 if backwards else -1]["seq"]
            answer["next_cursor"] = envelope["next_cursor"] = cursor
            envelope_bytes = _json_bytes(envelope) + table_bytes


def _bounded_topic_messages(answer, args, byte_limit, **scope):
    packed = pack_positions(answer, args)
    if packed is answer:
        _trim_topic_messages(answer, byte_limit, **scope)
        return answer

    complete = len(answer["items"])
    try:
        _trim_topic_messages(packed, byte_limit, **scope)
    except Refusal as error:
        if error.code != "VIEW_TOO_LARGE":
            raise
        packed = None
    if packed is not None and len(packed["items"]) == complete:
        return packed

    # For sparse pages the table can add bytes. Try the inline encoding
    # when packing cuts the page, and keep whichever returns more messages.
    try:
        _trim_topic_messages(answer, byte_limit, **scope)
    except Refusal as error:
        if packed is None or error.code != "VIEW_TOO_LARGE":
            raise
        return packed
    return answer if packed is None or len(answer["items"]) > len(packed["items"]) else packed


CONVERSATION_SCHEMA = [
    "CREATE TABLE topic_participants (topic_id TEXT NOT NULL REFERENCES topics(id), actor_id TEXT NOT NULL REFERENCES actors(id), active INTEGER NOT NULL, epoch INTEGER NOT NULL, responsibility TEXT NOT NULL DEFAULT '', PRIMARY KEY(topic_id,actor_id))",
    "CREATE INDEX participant_topics ON topic_participants(actor_id,active,topic_id)",
    "CREATE TABLE messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, topic_id TEXT NOT NULL REFERENCES topics(id), author_id TEXT NOT NULL REFERENCES actors(id), body TEXT NOT NULL, attachments TEXT NOT NULL, quotes TEXT NOT NULL, addressees TEXT NOT NULL, reply_to TEXT, exchange_id TEXT, operation_id TEXT NOT NULL, UNIQUE(author_id,operation_id))",
    "CREATE INDEX topic_messages ON messages(topic_id,seq)",
    "CREATE INDEX unaddressed_messages ON messages(topic_id,seq) WHERE addressees='[]'",
    "CREATE TABLE message_addressees (topic_id TEXT NOT NULL REFERENCES topics(id), actor_id TEXT NOT NULL REFERENCES actors(id), seq INTEGER NOT NULL REFERENCES messages(seq), PRIMARY KEY(topic_id,actor_id,seq))",
    "CREATE TABLE topic_summaries (topic_id TEXT PRIMARY KEY REFERENCES topics(id), message_count INTEGER NOT NULL, latest_message_id TEXT REFERENCES messages(id))",
    "CREATE TABLE deliveries (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, message_id TEXT NOT NULL REFERENCES messages(id), recipient_id TEXT NOT NULL REFERENCES actors(id), group_id INTEGER NOT NULL REFERENCES delivery_groups(id), state TEXT NOT NULL DEFAULT 'pending', UNIQUE(message_id,recipient_id))",
    "CREATE INDEX recipient_deliveries ON deliveries(recipient_id,state,seq)",
    "CREATE INDEX pending_group_deliveries ON deliveries(group_id,seq) WHERE state='pending'",
    "CREATE TABLE delivery_reasons (delivery_id TEXT NOT NULL REFERENCES deliveries(id), reason TEXT NOT NULL, topic_id TEXT NOT NULL REFERENCES topics(id), participant_epoch INTEGER, PRIMARY KEY(delivery_id,reason))",
    "CREATE TRIGGER immutable_messages_update BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT, 'immutable message'); END",
    "CREATE TRIGGER immutable_messages_delete BEFORE DELETE ON messages BEGIN SELECT RAISE(ABORT, 'immutable message'); END",
]

# When a message was sent, in milliseconds since the epoch. Messages sent
# before this column existed have none.
MESSAGE_TIME_SCHEMA = ["ALTER TABLE messages ADD COLUMN sent_ms INTEGER"]
MESSAGE_TIME_DOWN = ("ALTER TABLE messages DROP COLUMN sent_ms",)
MESSAGE_TIME_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM messages WHERE sent_ms IS NOT NULL)"


# Version 14: a message sent to someone by name says whether it asks them
# something or tells them something. Messages sent before have none.
MESSAGE_INTENT_SCHEMA = ["ALTER TABLE messages ADD COLUMN intent TEXT CHECK(intent IN ('ask','tell'))"]
MESSAGE_INTENT_DOWN = ("ALTER TABLE messages DROP COLUMN intent",)
MESSAGE_INTENT_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM messages WHERE intent IS NOT NULL)"
INTENTS = ("ask", "tell")
INTENT_REQUIRED = ("A message to someone says whether it asks or tells: post with --asks NAMES or --tells NAMES "
                   "(args.intent \"ask\" or \"tell\" on message.post or draft.save); nothing was sent")


# Version 16 found what a reader had not replied to: each reader's horizon in a
# topic was a sequence below which every message was theirs, answered by a
# reply of theirs, or older than a post of theirs to the whole topic, and an
# index found each message's replies by author. Version 18's New line follows
# what the reader has read instead (Delivery._oldest_unread), so it drops the
# index. It keeps the table as the record of who has written in each topic,
# which TopicState._may_say reads: a row for every (topic, author), its seq one
# past the author's newest message there. The 15->16 step adds both and the
# 18->17 step works the horizons out again from the messages.
UNANSWERED_SCHEMA = [
    "CREATE TABLE reply_horizons (topic_id TEXT NOT NULL REFERENCES topics(id), actor_id TEXT NOT NULL REFERENCES actors(id), "
    "seq INTEGER NOT NULL, PRIMARY KEY(topic_id,actor_id))",
    "CREATE INDEX message_replies ON messages(reply_to,author_id) WHERE reply_to IS NOT NULL",
]
# The upgrade works out every author's horizon from the messages already there:
# just below the oldest message after their last post to the whole topic that
# is someone else's and that no reply of theirs names, else past the newest.
UNANSWERED_BACKFILL = [
    "INSERT INTO reply_horizons(topic_id,actor_id,seq) SELECT a.topic_id,a.author_id,coalesce("
    "(SELECT min(m.seq) FROM messages m WHERE m.topic_id=a.topic_id AND m.author_id<>a.author_id "
    "AND m.seq>coalesce((SELECT max(p.seq) FROM messages p WHERE p.topic_id=a.topic_id AND p.author_id=a.author_id AND p.reply_to IS NULL),0) "
    "AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.reply_to=m.id AND r.author_id=a.author_id)),"
    "(SELECT max(t.seq)+1 FROM messages t WHERE t.topic_id=a.topic_id)) "
    "FROM (SELECT DISTINCT topic_id,author_id FROM messages) a",
]
UNANSWERED_DOWN = ("DROP INDEX message_replies", "DROP TABLE reply_horizons")
# Horizons are worked out from the messages, which stay: the step back loses
# no record, and the next upgrade works them out again.
UNANSWERED_OCCUPIED = "SELECT 0"
# A fresh instance at version 18 has the table without the index.
WRITTEN_SCHEMA = UNANSWERED_SCHEMA[:1]
# The upgrade to 18 drops the index and makes every row say one past its
# author's newest message in the topic, as each publish then writes it.
WRITTEN_UPGRADE = ("DROP INDEX message_replies",
                   "UPDATE reply_horizons SET seq=coalesce((SELECT max(m.seq)+1 FROM messages m WHERE m.topic_id=reply_horizons.topic_id "
                   "AND m.author_id=reply_horizons.actor_id),seq)")
# The step back to 17 puts the index back and works out each horizon again.
WRITTEN_DOWN = (UNANSWERED_SCHEMA[1], "DELETE FROM reply_horizons") + tuple(UNANSWERED_BACKFILL)


# The images a writer may pick with #img (docs/conversation.md, "Images to
# pick"): those carried by the newest IMAGE_WINDOW messages the reader may see
# in the topic and in its outcome's conversation, newest first.
IMAGE_WINDOW = 200


POST_FIELDS = {"reply_passage", "reply_without_quote", "body", "attachments", "addressees", "reply_to", "quotes", "intent", "whisper", "part", "subjects", "go_ahead", "blocks", "ask_wait", "divergence_reason", "no_decision"}
POST_FIELDS |= {"exchange", "no_exchange", "continues", "mail_delivery", "design", "no_tldr", "long_reason", "cover_check", "wiki_done"}


def _opening_reply(feed):
    # Match Clew’s initial thread by activity, independently of the reader’s
    # saved dossier order. Work only on the already authorized, bounded page.
    items = feed["items"]
    newest = max(items, key=lambda item: item["seq"], default=None)
    if not newest:
        return None
    root = position_of(feed, newest)["root_id"]
    public = (item for item in items if position_of(feed, item)["root_id"] == root
              and not (item["whisper"] or item["withheld"] or item["removal"] or item.get("withdrawal")))
    target = max(public, key=lambda item: item["seq"], default=None)
    return target["id"] if target else None


def _preview(value, size=1024):
    return value.encode("utf-8")[:size].decode("utf-8", errors="ignore")


def _reply_words_preview(whole, cut, basis):
    prefix = reply_passages.prefix(basis)
    if not whole.startswith(prefix):
        return None
    words = whole[len(prefix):]
    if not words:
        return None
    body = _preview(words)
    # The card already carries any authored text that fit after the prefix.
    # Send only the continuation of the author's bounded excerpt.
    visible = max(0, len(cut) - len(prefix))
    return {"tail": body[visible:], "partial": len(body) < len(words)}


def _topic_display_title(db, actor, topic):
    if topic["kind"] == "conversation":
        return db.execute("SELECT title FROM workspaces WHERE id=?", (topic["workspace_id"],)).fetchone()[0]
    return reader_title(db, actor, topic["workspace_id"], topic["id"], topic["title"])


class Conversation:
    def _topic(self, db, actor, topic_id, manage=False):
        _identifier(topic_id, "topic_id")
        if self._outside_access is not None and topic_id != self._outside_access[3]:
            raise Refusal("FORBIDDEN", "No permission for this topic")
        # Reading is as READABLE says. Being coordinator alone grants no reading.
        row = db.execute("SELECT t.*,w.owner_id,w.coordinator_id FROM topics t JOIN workspaces w ON w.id=t.workspace_id WHERE t.id=?",
                         (topic_id,)).fetchone()
        allowed = row and (manages_topic(db, row, actor) if manage else actor in (row["owner_id"], row["creator_id"]))
        if row and not allowed and not manage:
            allowed = db.execute("SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?", (row["workspace_id"], actor)).fetchone() or db.execute(
                "SELECT 1 FROM topic_participants WHERE topic_id=? AND actor_id=? AND active=1", (topic_id, actor)).fetchone()
        if not allowed:
            raise Refusal("FORBIDDEN", "No permission for this topic")
        return row

    def _recipients(self, db, recipients, require_enabled=True):
        if not isinstance(recipients, list):
            raise Refusal("INVALID_ARGUMENT", "Recipients must be a list")
        for member in recipients:
            _identifier(member, "recipient")
            row = db.execute("SELECT enabled FROM actors WHERE id=?", (member,)).fetchone()
            if not row or (require_enabled and not row["enabled"]):
                raise Refusal("INVALID_RECIPIENT", "Recipient %s is unavailable in this instance" % member)
        return list(dict.fromkeys(recipients))

    def _touch_topic(self, db, topic):
        topic = db.execute("SELECT * FROM topics WHERE id=?", (topic["id"],)).fetchone()
        repaired = self._repair_conversation_waiting(db, topic)
        db.execute("UPDATE topics SET version=version+1 WHERE id=?", (topic["id"],))
        version = db.execute("SELECT version FROM topics WHERE id=?", (topic["id"],)).fetchone()[0]
        db.execute("UPDATE workspaces SET version=version+1 WHERE id=?", (topic["workspace_id"],))
        self._change(db, "topic", topic["id"], "topic", topic["id"], version)
        self._change(db, "workspace", topic["workspace_id"], "topic", topic["id"], version)
        for member in repaired:
            self._change(db, "actor", member, "waiting", topic["id"], version)
        return version

    def _command_participation_set(self, db, actor, envelope):
        args = envelope.get("args", {})
        # Adding someone needs reading, never an owner/coordinator role. Removal keeps its management rule.
        topic = self._topic(db, actor, envelope.get("target", {}).get("topic_id"), manage=args.get("present") is not True)
        self._conversation_participation_refused(topic)
        _revision(envelope.get("expected", {}), "topic_revision", topic["version"])
        present = args.get("present")
        if not isinstance(present, bool):
            raise Refusal("INVALID_ARGUMENT", "Participation must be explicitly true or false")
        member = self._recipients(db, [args.get("actor_id")], require_enabled=present)[0]
        if present:
            require_admission(db, actor, member, topic["id"])
            from .reminder_proposals import check_readers
            check_readers(db, topic["workspace_id"], [member])
        old = db.execute("SELECT * FROM topic_participants WHERE topic_id=? AND actor_id=?", (topic["id"], member)).fetchone()
        joined = present and (not old or not old["active"])
        if joined:
            count = db.execute("SELECT count(*) FROM topic_participants WHERE topic_id=? AND active=1", (topic["id"],)).fetchone()[0]
            if count + self._retirement_reservations(db, topic['id']) >= LIMITS["topic_participants"]:
                raise Refusal("TOO_MANY_PARTICIPANTS", "Topic participant limit includes its creator")
        # Every actual transition advances this member's fence. Re-adding them
        # cannot make an earlier subscription reason eligible again.
        epoch = old["epoch"] if old else 0
        if old is None or bool(old["active"]) != present:
            epoch += 1
            if old is not None and old["active"]:
                self._cancel_subscription(db, member, topic["id"], old["epoch"])
        elif not present:
            self._retirement_topic_removed(db, member, topic['id'])
        responsibility = responsibility_note(args.get("responsibility", old["responsibility"] if old else ""))
        # A changed note takes a new revision, so a request built on the old one is refused.
        revision = (old["responsibility_revision"] if old else 0) + (responsibility != (old["responsibility"] if old else ""))
        db.execute("INSERT INTO topic_participants(topic_id,actor_id,active,epoch,responsibility,responsibility_revision) VALUES (?,?,?,?,?,?) "
                   "ON CONFLICT(topic_id,actor_id) DO UPDATE SET active=excluded.active,epoch=excluded.epoch,"
                   "responsibility=excluded.responsibility,responsibility_revision=excluded.responsibility_revision",
                   (topic["id"], member, int(present), epoch, responsibility, revision))
        if old is None or bool(old["active"]) != present:
            self._refresh_tag_access(db, member, topic=topic["id"])
        unwaited = [] if present else self._unwait(db, actor, member, "id", topic["id"])
        if not present:
            self._cancel_dossier_deliveries(db, member, topic_id=topic["id"])
            # Ordinary removal ends the Wiki reading mode too. Rejoining as a
            # participant requires a fresh mode choice before the keeper reads.
            db.execute("UPDATE knowledge_reading_modes SET mode='off' "
                       "WHERE topic_id=? AND keeper_id=? AND mode<>'off'", (topic["id"], member))
            # Leaving the topic may take messages from them: corrections of those go too (message_edit.py).
            self._settle_unreadable_corrections(db, member)
            self._sync_blocked_pieces_in_topic(db, topic["id"])
        version = self._touch_topic(db, topic)
        self._change(db, "actor", member, "participation", topic["id"], version)
        if joined:
            self._change(db, "actor", member, "participation_added", topic["id"], epoch)
        for _, question in unwaited:
            self._change(db, "actor", member, "waiting", topic["id"], version)
            if question is not None:
                self._question_changed(db, actor, question, version)
        return {"topic_id": topic["id"], "actor_id": member, "present": present, "epoch": epoch,
                "responsibility": responsibility, "responsibility_revision": revision, "version": version}, [{"kind": "topic", "id": topic["id"], "version": version}]

    def _command_topic_create_and_send(self, db, actor, envelope):
        return self._send(db, actor, envelope, opening=True)

    def _command_message_send(self, db, actor, envelope):
        return self._send(db, actor, envelope, opening=False)

    def _send(self, db, actor, envelope, opening):
        args = envelope.get("args", {})
        if set(args) != {"submission_id"}:
            raise Refusal("INVALID_ARGUMENT", "A send accepts only its frozen submission identity")
        draft_owner = delegation.writer_for(actor) or actor
        submission, snapshot = self._submission(db, draft_owner, args.get("submission_id"), unconfirmed=True)
        if not opening and self._aside(db, draft_owner, submission["id"])[0]:
            # Undo can release the reserved send, so this refusal stays unrecorded.
            raise Refusal("REPLY_SET_ASIDE", "This reply is set aside. Put it back before sending.", recorded=False)
        topic_id = snapshot["topic_id"]
        placement = None
        if opening:
            existing = db.execute("SELECT version FROM topics WHERE id=?", (topic_id,)).fetchone()
            if existing is not None:
                versions = None
                try:
                    self._topic(db, actor, topic_id)
                    versions = {"topic_revision": existing["version"]}
                except Refusal:
                    pass
                raise Refusal("REVISION_CONFLICT", "This preallocated topic identity is already in use", versions)
            creation = snapshot.get("opening")
            if not isinstance(creation, dict) or snapshot["source_ref"]["kind"] != "new_topic":
                raise Refusal("INVALID_ARGUMENT", "This submission is not a topic opening")
            workspace_id = creation.get("workspace_id")
            self._workspace(db, actor, workspace_id)
            if workspace_id != snapshot["source_ref"].get("workspace_id"):
                raise Refusal("INVALID_ARGUMENT", "The opening belongs to a different workspace")
            self._open_topic(db, actor, topic_id, workspace_id, creation.get("title", ""), creation.get("participants", []),
                             Refusal("INVALID_ARGUMENT", "A topic needs a title"))
            folder_id = creation.get("folder_id")
            if folder_id is not None:
                placement = self._place_opened_topic(db, workspace_id, topic_id, folder_id, envelope["operation_id"])
        source = snapshot["source_ref"]
        metadata = json.loads(submission["metadata"])
        visible_dossier = source["kind"] == "topic" and "reply_through" in metadata
        if visible_dossier and self._reply_through(db, draft_owner, submission["source_key"], topic_id) != submission["seq"]:
            raise Refusal("REPLY_ALREADY_PREPARED", "Another send has taken this open draft")
        if not opening and source["kind"] == "message" and metadata.get("reply_archive_confirmed") is False:
            if self._topic(db, actor, topic_id)["archived"]:
                raise Refusal("REPLY_TOPIC_ARCHIVED", "The reply’s topic was archived. Review the destination before sending again.")
        data_topic = None
        if source["kind"] in data_subjects.DATA_DRAFT_KINDS:
            data_topic = self._topic(db, actor, topic_id)
            if data_topic["archived"]:
                raise Refusal("REPLY_TOPIC_ARCHIVED", "The discussion’s topic was archived. Your writing is kept.")
        self._resolve_reply(db, snapshot, topic_id)
        wiki_subject = snapshot.get("wiki_subject")
        if wiki_subject:
            wiki = self._wiki(db, draft_owner, wiki_subject["wiki_id"])
            if "page_id" in wiki_subject:
                self._wiki_frame_page(db, draft_owner, wiki["id"], wiki_subject["page_id"])
            keeper = self._wiki_message_keeper(db, wiki)
            if wiki["topic_id"] != topic_id or not keeper or keeper["id"] not in snapshot["addressees"] or snapshot.get("whisper"):
                raise Refusal("INVALID_RECIPIENT", "Address the Wiki’s current keeper or remove the Wiki subject")
        result, affected = self._publish(db, actor, envelope["operation_id"], topic_id, snapshot,
                                         cover_check=snapshot.get("cover_check"))
        if wiki_subject:
            topic = db.execute("SELECT id,workspace_id FROM topics WHERE id=?", (topic_id,)).fetchone()
            self._record_subjects(db, actor, topic, result["message_id"], [
                *([{"kind": "page", "ref": wiki_subject["page_id"]}] if "page_id" in wiki_subject else []),
                {"kind": "wiki", "ref": wiki_subject["wiki_id"]},
            ])
        if placement is not None:
            result["placement"], folder_affected = placement
            affected.extend(folder_affected)
        if data_topic is not None:
            self._record_subjects(db, actor, data_topic, result["message_id"], [
                {"kind": source["kind"], "ref": source["id"]},
            ])
        if not result.get("whisper"):
            from .ordinary_landing import review_verdict_advance
            topic = db.execute("SELECT * FROM topics WHERE id=?", (topic_id,)).fetchone()
            review_verdict_advance(self, db, actor, topic, result["message_id"], _now_ms())
        self._change(db, "actor", draft_owner, "submission", snapshot["id"], 2)
        # The reply is sent: its message's card no longer marks it as the writer's unsent reply (topic_reading.py).
        self._tell_writing(db, draft_owner, source)
        if "reply_through" in metadata:
            # This command's final commit advances the same sequence the Live
            # feed shows. A device can use it to fence the next writing.
            result["reply_commit_seq"] = self._commit_seq(db) + 1
            if visible_dossier:
                self._finish_visible_dossier(db, draft_owner, submission, snapshot, result, affected)
        return dict(result, submission_id=snapshot["id"]), affected

    def _resolve_reply(self, db, snapshot, topic_id):
        """Resolve the frozen source in the same way at prepare and send."""
        source = snapshot["source_ref"]
        snapshot.pop("about_id", None)
        if source.get("kind") != "message" or snapshot.get("reply_to") is not None:
            return
        parent = db.execute("SELECT id,topic_id,author_id,private_to FROM messages WHERE id=?", (source.get("id"),)).fetchone()
        if parent is None:
            return
        if parent["topic_id"] == topic_id:
            if parent["private_to"] is None or whispers.whispering(snapshot) or whispers.keeps_private_reply(db, snapshot, parent):
                snapshot["reply_to"] = source["id"]
            return
        if parent["private_to"] is None and not whispers.whispering(snapshot):
            # Writing sent to an outcome's conversation links back to its source.
            destination = db.execute("SELECT kind FROM topics WHERE id=?", (topic_id,)).fetchone()
            if destination is not None and destination["kind"] == "conversation":
                snapshot["about_id"] = source["id"]
                return
        # A reply to a dossier moved out of this topic must never become a new root here.
        if db.execute(
            "SELECT 1 FROM dossier_move_members p CROSS JOIN dossier_moves m ON m.id=p.move_id "
            "WHERE p.message_id=? AND m.from_topic_id=? LIMIT 1", (source["id"], topic_id),
        ).fetchone():
            raise Refusal("INVALID_REPLY", "The dossier moved to another topic. Your unsent reply is kept.")

    def _command_message_post(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        expected = envelope.get("expected") or {}
        fields = POST_FIELDS | {"mention_exclusions"} if "pencil_draft" in expected else POST_FIELDS
        if set(target) != {"topic_id"} or "body" not in args or set(args) - fields:
            raise Refusal("INVALID_ARGUMENT", "A post names one topic and carries its body, and optionally attachments, addressees, intent, reply_to, quotes and whisper")
        if "cover_check" in args and not isinstance(args["cover_check"], dict):
            raise Refusal("INVALID_ARGUMENT", "cover_check is an object")
        delivery = mail_delivery.validate(actor, self._actor_kind(db, actor), args) if "mail_delivery" in args else None
        subjects, blocks = args.get("subjects"), args.get("blocks")
        confirmation = args.get("no_decision")
        if "no_decision" in args and (args.get("intent") != "tell" or args.get("whisper")
                or not isinstance(confirmation, str) or not confirmation.strip() or len(confirmation) > 300):
            raise Refusal("INVALID_ARGUMENT", "A no-decision confirmation names a reason of up to 300 characters for a public Tell")
        snapshot = self._writing({key: value for key, value in args.items()
                                  if key not in ("subjects", "go_ahead", "blocks", "no_decision", "exchange", "no_exchange", "continues", "mail_delivery", "design", "cover_check", "wiki_done")},
                                 mail=delivery is not None)
        # An Ask that asks for a go-ahead offers its people ✅ and 🚫 (reactions.py); only a post says so.
        snapshot["go_ahead"] = go_ahead_flag(args)
        if args.get("design") is not None:
            snapshot["design"] = message_design.validated(args["design"])
        if snapshot.get("reply_to") is not None:
            _identifier(snapshot["reply_to"], "reply_to")
        topic_id = _identifier(target["topic_id"], "topic_id")
        pencil_draft = None
        if "open_destination" in expected or "pencil_draft" in expected:
            destination_kind = expected.get("open_destination")
            if (destination_kind is None or "pencil_draft" not in expected or snapshot.get("reply_to")
                    or whispers.whispering(snapshot)):
                raise Refusal("INVALID_ARGUMENT", "An open destination is for a new public dossier")
            destination = self._topic(db, actor, topic_id)
            self._refuse_if_closed(db, actor, destination["workspace_id"])
            if (destination["archived"] or destination["replaced_by"] or destination["kind"] != destination_kind
                    or (destination_kind == "conversation" and destination["coordinator_id"] is None)):
                raise Refusal("DESTINATION_UNAVAILABLE", "This destination is unavailable. Your draft is kept.")
            pencil_draft = self._pencil_post_draft(db, actor, expected["pencil_draft"], destination, snapshot)
            if addressing.addressed(db, topic_id, actor, snapshot) != snapshot["addressees"]:
                raise Refusal("DESTINATION_AUDIENCE_CHANGED",
                              "The selected destination has different people named in the writing. Your draft is kept.")
        exchange = dossier_exchanges.write_value(self, db, actor, snapshot, args)
        receipt = wiki_done.count(self, db, actor, args["wiki_done"]) if "wiki_done" in args else None
        deferred_superseded = [] if blocks is not None else None
        deferred_reopened = [] if blocks is not None else None
        result, affected = self._publish(db, actor, envelope["operation_id"], topic_id, snapshot,
                                         mail=delivery is not None, label_key=dossier_exchanges.label_key(exchange),
                                         check_exchange=exchange is None and "no_exchange" not in args,
                                         cover_check=args.get("cover_check"), wiki_receipt=receipt,
                                         deferred_superseded_blocks=deferred_superseded,
                                         deferred_reopened_topics=deferred_reopened)
        if delivery is not None:
            mail_delivery.record(db, result["message_id"], delivery)
        if exchange is not None:
            if "continues" in exchange:
                dossier_exchanges.check_continuation(self, db, actor, result["message_id"], exchange["continues"])
            dossier_exchanges.write_label(db, result["message_id"], actor, exchange)
        if subjects is not None:
            # A post's subjects are written with it, so an ask and its subject never come apart (pipeline.py).
            topic = db.execute("SELECT id,workspace_id FROM topics WHERE id=?", (topic_id,)).fetchone()
            self._record_subjects(db, actor, topic, result["message_id"], subjects)
            if args.get("ask_wait") and not snapshot["go_ahead"]:
                self._bind_proposal_choices(db, actor, topic, result["message_id"], subjects)
        if blocks is not None:
            # What an ask holds is written with it, so the ask and the piece or release it holds never come apart (blocking.py).
            result = dict(result, blocks=self._record_blocks(db, result["message_id"], blocks))
            for question_id in deferred_superseded:
                self._sync_blocked_piece_for_message(db, question_id)
            for reopened_topic_id in deferred_reopened:
                self._sync_blocked_pieces_in_topic(db, reopened_topic_id)
        if not result.get("whisper"):
            from .ordinary_landing import review_verdict_advance
            topic = db.execute("SELECT * FROM topics WHERE id=?", (topic_id,)).fetchone()
            review_verdict_advance(self, db, actor, topic, result["message_id"], _now_ms())
            notes = local_path_notes(db, actor, topic_id, args["body"])
            if notes:
                result["warnings"] = [*result.get("warnings", []), *notes]
        if confirmation is not None:
            result = dict(result, no_decision=confirmation)
        if "no_exchange" in args:
            result["no_exchange"] = args["no_exchange"].strip()
        if pencil_draft is not None:
            row, ref = pencil_draft
            next_draft = self._clear_draft(db, actor, row, ref)
            result["next_draft"] = next_draft
            affected.append({"kind": "draft", "id": next_draft["id"], "version": next_draft["revision"]})
        return result, affected

    def _command_message_design(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"message_id"} or set(args) != {"design"}:
            raise Refusal("INVALID_ARGUMENT", "Name one message and its design or null")
        record = message_design.validated(args["design"])
        message = self._editable(db, actor, target["message_id"], people=False)
        topic = self._topic(db, actor, message["topic_id"])
        mid = message["id"]
        if self._withdrawal_value(db, mid) is not None:
            raise Refusal("INVALID_ARGUMENT", "A withdrawn opening cannot be redesigned")
        message_design.require_message(db, topic, message)
        current = db.execute("SELECT coalesce(max(revision),0) FROM message_designs WHERE message_id=?", (mid,)).fetchone()[0]
        _revision(envelope["expected"], "design_revision", current)
        number = current + 1
        message_design.append(db, mid, number, actor, envelope["operation_id"], record, _now_ms())
        for reader in self._message_readers(db, message, actor):
            if self._actor_kind(db, reader) == "human":
                self._change(db, "actor", reader, "message_design", mid, number)
        return ({"message_id": mid, "design_revision": number},
                [{"kind": "message_design", "id": mid, "version": number}])

    def _command_topic_read_through(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"topic_id"} or "seq" not in args or set(args) - {"seq", "from_seq", "seen_revisions"}:
            raise Refusal("INVALID_ARGUMENT", "Name one topic and the sequence read through")
        through, start = args["seq"], args.get("from_seq", 0)
        if any(type(value) is not int or not 0 <= value <= 9223372036854775807 for value in (through, start)) or start > through:
            raise Refusal("INVALID_ARGUMENT", "The sequences read are nonnegative integers, from_seq at most seq")
        topic = self._topic(db, actor, target["topic_id"])
        # Subscription groups are kept per topic and participation epoch. Every
        # join or leave advances the epoch and only the epoch left is cancelled,
        # so the current epoch's group is the live one and only its pending rows
        # are visited; addressed deliveries share one direct group.
        rows = db.execute("SELECT d.* FROM topic_participants p CROSS JOIN delivery_groups g INDEXED BY sqlite_autoindex_delivery_groups_1 "
                          "ON g.recipient_id=p.actor_id AND g.kind='subscription' AND g.topic_id=p.topic_id AND g.participant_epoch=p.epoch "
                          "CROSS JOIN deliveries d INDEXED BY pending_group_deliveries ON d.group_id=g.id AND d.state='pending' "
                          "CROSS JOIN messages m ON m.id=d.message_id WHERE p.topic_id=? AND p.actor_id=? "
                          "AND g.pending_count>0 AND m.seq>=? AND m.seq<=?",
                          (topic["id"], actor, start, through)).fetchall()
        agent = self._actor_kind(db, actor) == "agent"
        if agent:
            rows.extend(db.execute("SELECT d.* FROM delivery_groups g "
                                   "CROSS JOIN deliveries d INDEXED BY pending_group_deliveries "
                                   "ON d.group_id=g.id AND d.state='pending' CROSS JOIN messages m ON m.id=d.message_id "
                                   "WHERE g.recipient_id=? AND g.kind='dossier' AND g.topic_id=? AND g.active=1 "
                                   "AND g.pending_count>0 AND m.seq BETWEEN ? AND ?",
                                   (actor, topic["id"], start, through)))
        rows = sorted(rows + self._pending_addressed(db, actor, topic["id"], start, through), key=lambda row: row["seq"])
        seen = None
        if "seen_revisions" in args or "from_seq" in args:
            # Older browser tabs cannot prove that they saw an edit. Their
            # ranged sightings can still settle messages at the first revision.
            versions = args["seen_revisions"] if "seen_revisions" in args else {row["message_id"]: 1 for row in rows}
            if not isinstance(versions, dict) or any(type(value) is not int or not 1 <= value <= 9223372036854775807
                                                     for value in versions.values()):
                raise Refusal("INVALID_ARGUMENT", "Give the message ids and positive revisions seen")
            versions = {_identifier(identity, "message_id"): value for identity, value in versions.items()}
            # Sightings apply only to the exact words still current in this
            # transaction. An edit can reopen the delivery at the same seq.
            seen = dict(db.execute("SELECT m.id,v.value FROM json_each(:versions) v CROSS JOIN messages m ON m.id=v.key "
                                   "WHERE m.topic_id=:topic AND m.seq BETWEEN :start AND :through AND " + whispers.VISIBLE +
                                   " AND " + revision() + "=v.value",
                                   {"versions": _json(versions), "topic": topic["id"], "start": start,
                                    "through": through, "actor": actor}))
        if seen is not None:
            rows = [row for row in rows if row["message_id"] in seen]
        for row in rows:
            self._acknowledge(db, actor, row)
        result = {"topic_id": topic["id"], "seq": through, "acknowledged": len(rows)}
        if "from_seq" in args:
            result["from_seq"] = start
        if "seen_revisions" in args:
            result["seen_revisions"] = seen
        affected = []
        if not agent:
            affected = action_notices.read_through(self, db, actor, topic["id"], start, through,
                                                   seen if "seen_revisions" in args else None,
                                                   original_only="from_seq" in args and "seen_revisions" not in args)
        return result, affected

    def _pending_addressed(self, db, actor, topic_id, start, through):
        """Find pending first deliveries in the active direct group for this message range.

        Step through this topic's pending direct rows and the range's messages
        together. Either walk gives the entire answer, so we can stop at the
        shorter one. Retirement copies need not have an address and may be
        corrections. Thumb answers can share a message with a direct delivery.
        """
        group = db.execute("SELECT id FROM delivery_groups WHERE recipient_id=? AND kind='direct' AND topic_id='' AND participant_epoch=0 "
                           "AND active=1 AND pending_count>0", (actor,)).fetchone()
        if group is None:
            return []
        # Test the message sequence, not the delivery sequence. A handoff
        # can enqueue a new delivery for an older message.
        pending = db.execute("SELECT d.*,m.seq AS message_seq FROM deliveries d INDEXED BY pending_group_topic_deliveries "
                             "CROSS JOIN messages m ON m.id=d.message_id AND m.topic_id=d.topic_id "
                             "WHERE d.group_id=? AND d.topic_id=? AND d.state='pending' AND d.recipient_id=? ORDER BY d.seq",
                             (group["id"], topic_id, actor))
        # Keep one step per message, including misses, so a sparse range
        # cannot make a single fetch scan the whole topic.
        messages = db.execute("SELECT d.* FROM (SELECT id,topic_id,seq,? AS actor_id FROM messages INDEXED BY topic_messages "
                              "WHERE topic_id=? AND seq BETWEEN ? AND ?) a "
                              "LEFT JOIN deliveries d INDEXED BY ordinary_message_delivery "
                              "ON d.message_id=a.id AND d.recipient_id=a.actor_id AND d.revision=1 "
                              "AND d.answer_id IS NULL AND d.group_id=? AND d.topic_id=a.topic_id ORDER BY a.seq",
                              (actor, topic_id, start, through, group["id"]))

        def in_range(row):
            # Check each row here so a backlog of corrections also yields
            # control after each step of the pending walk.
            return row["revision"] == 1 and row["answer_id"] is None and start <= row["message_seq"] <= through

        walks = ((pending, in_range, []), (messages, lambda row: row["state"] == "pending", []))
        try:
            while True:
                for cursor, keep, kept in walks:
                    row = cursor.fetchone()
                    if row is None:
                        return kept
                    if keep(row):
                        kept.append(row)
        finally:
            pending.close()
            messages.close()

    def _open_topic(self, db, actor, topic_id, workspace_id, title, participants, untitled):
        """Create a topic with its author and chosen participants, ready for its first message."""
        participants = self._recipients(db, participants)
        participants = list(dict.fromkeys([actor] + participants))
        from .reminder_proposals import check_readers
        check_readers(db, workspace_id, participants)
        for member in participants:
            require_admission(db, actor, member, topic_id)
        if len(participants) > LIMITS["topic_participants"]:
            raise Refusal("TOO_MANY_PARTICIPANTS", "Topic participant limit includes its creator")
        title = _body(title)
        if not title.strip():
            raise untitled
        db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES (?,?,?,?,0)", (topic_id, workspace_id, title, actor))
        db.executemany("INSERT INTO topic_participants(topic_id,actor_id,active,epoch) VALUES (?,?,1,1)", [(topic_id, member) for member in participants])
        for member in participants:
            self._change(db, "actor", member, "participation_added", topic_id, 1)
        db.execute("INSERT INTO topic_summaries(topic_id,message_count,latest_message_id) VALUES (?,0,NULL)", (topic_id,))

    def _intent(self, db, actor, snapshot):
        """Whether writing to someone asks or tells. The rule exists to make
        agents choose, so an agent saying neither gets None, to be refused; a
        person naming someone and saying neither tells them. A person's page
        left open from an earlier release, or a preparation it froze, says
        neither, and its writing still goes."""
        intent = snapshot.get("intent")
        if intent == DEFAULT_REPLY:
            if not snapshot.get("reply_to") or self._actor_kind(db, actor) != "human" or whispers.whispering(snapshot):
                raise Refusal("INVALID_ARGUMENT", "Default reply intent belongs to a person's public reply")
            if not snapshot["addressees"]:
                return None
            # Resolve this only at publication, against the writer's current wait.
            return DEFAULT_REPLY
        # A whisper neither asks nor tells.
        if whispers.whispering(snapshot):
            return intent
        if intent is None and snapshot.get("addressees") and self._actor(db, actor)["kind"] == "human":
            return "tell"
        return intent

    def _publish(self, db, actor, operation_id, topic_id, snapshot, topic=None, settled_for=(), record_only=False,
                 decision_reply=False, fold_answered=True, *, mail=False, owner_wait_notice=False, private_agent_notice=False,
                 supersede_questions=True, own_words=None, deferred_superseded_blocks=None, deferred_reopened_topics=None,
                 message_id=None, addressed_only=False, label_key=None, cover_check=None, run_notice=False,
                 wiki_receipt=None, own_attachments_only=False, check_exchange=False, action_confirmation=False,
                 no_response=False):
        """Publish frozen writing as one message with its deliveries; every send shares this path.

        topic, the topic's row, and settled_for are given only by Theseus's own
        notices (health.py), written into an outcome's conversation by no member
        of it: whoever a notice is about gets it settled, so it is never work
        that wakes them. record_only retains the message and freshness without
        work-state or subscription wakes. addressed_only skips even settled
        subscription deliveries for a generated record-only Tell.
        No public message command accepts these flags."""
        if addressed_only and not record_only:
            raise ValueError("Addressed-only audience requires a record-only message")
        internal_notice = topic is not None
        topic = self._topic(db, actor, topic_id) if topic is None else topic
        writer = delegation.check_writing(self, db, actor, topic, snapshot)
        parent = None
        if snapshot.get("reply_to"):
            # A message the writer cannot see is refused as one that does not exist.
            parent = db.execute("SELECT id,seq,topic_id,author_id,private_to,intent,addressees,go_ahead,reply_to FROM messages WHERE id=?",
                                (snapshot["reply_to"],)).fetchone()
            from .removal import unsent
            if not parent or parent["topic_id"] != topic_id or not whispers.visible(parent, actor) or unsent(db, snapshot['reply_to']):
                # A state check, not a shape error: it is recorded like the others.
                raise Refusal("INVALID_REPLY", "Reply context must belong to the destination topic")
        if owner_wait_notice:
            owner = self._cover_owner(db, topic_id)
            if (actor != HEALTH_ACTOR or not internal_notice or not record_only
                    or parent is not None or snapshot.get("intent") is not None or snapshot["addressees"] != [owner]
                    or self._actor_kind(db, owner) != "human"):
                raise Refusal("FORBIDDEN", "A private Health notice belongs to the outcome owner")
            private = owner
        elif private_agent_notice:
            addressees = snapshot["addressees"]
            if (not internal_notice or not record_only or parent is not None
                    or snapshot.get("intent") is not None or not whispers.whispering(snapshot)
                    or len(addressees) != 1 or self._actor_kind(db, addressees[0]) != "agent"):
                raise Refusal("FORBIDDEN", "A private notice belongs to one agent")
            if actor != HEALTH_ACTOR:
                from .imessage_intake import check_notice
                check_notice(self, db, actor, operation_id, topic_id, snapshot)
            private = addressees[0]
        else:
            private = whispers.check_publish(db, actor, snapshot, parent)
        if private is not None and (outside_record(db, private) is not None or outside_record(db, actor) is not None):
            raise Refusal("FORBIDDEN", "Outside agents participate only in public writing in their invited topic")
        design = snapshot.get("design")
        if design is not None:
            message_design.require_opening(topic["kind"],
                                           reply=parent is not None, private=private is not None,
                                           delegated=writer != actor)
        # Core can put its recovery below its own outage. Public agent replies
        # still validate a passage or an explicit reason.
        health_recovery = (internal_notice and topic["kind"] == "conversation" and private is None
                           and actor == writer == HEALTH_ACTOR and parent is not None
                           and parent["author_id"] == actor and parent["reply_to"] is None
                           and not any(field in snapshot for field in reply_passages.FIELDS))
        # Core generates a Run notice directly from a fenced cover definition.
        # It is neither authored prose nor a take on the Conversation item.
        if run_notice and not (internal_notice and record_only and addressed_only and parent is not None):
            raise ValueError("A cover Run notice must be a generated, addressed-only reply")
        # A scheduled confirmation quotes the fenced action on the cover,
        # not the dossier's opening message. It must never answer that message.
        if action_confirmation and not (internal_notice and record_only and addressed_only and parent is not None
                                        and snapshot.get("intent") == "ask" and snapshot["quotes"]):
            raise ValueError("A scheduled confirmation must be a generated, addressed Ask")
        basis = None if health_recovery or run_notice or action_confirmation else reply_passages.validate(
            self, db, writer, snapshot, decision_reply=decision_reply)
        intent = self._intent(db, actor, snapshot)
        # Only authored questions keep the default from answering a waiting
        # asker. Check that exact wait before publication can affect it.
        words = reply_words(snapshot["body"]) if intent == DEFAULT_REPLY else None
        answers_wait = ((intent == "tell" or words is not None and "?" not in words) and not record_only and private is None
                        and parent is not None and parent["intent"] == "ask"
                        and parent["author_id"] in snapshot["addressees"] and self._actor_kind(db, actor) == "human"
                        and self._reply_settles_ask(db, topic, parent, actor, private, snapshot.get("part", False), decision_reply)
                        and self._ask_waits(db, topic, parent, actor))
        ambiguous = False
        if words is not None:
            inferred = "tell" if answers_wait else words_intent(words, snapshot["attachments"])
            ambiguous = inferred is None
            intent = inferred or "ask"
        authored = snapshot['body'] if own_words is None else own_words
        reply_passages.insert(snapshot, basis)
        agent_post = not internal_notice and self._actor(db, actor)["kind"] == "agent"
        divergence = root_posts.check(db, actor, topic, snapshot) if agent_post else None
        # In an outcome's conversation an agent answers only the items it answers (standing_conversation.py).
        if not run_notice and not action_confirmation:
            self._conversation_check_publish(db, actor, topic, snapshot, snapshot.get("reply_to"), private)
        self._check_unread_answers(db, actor, topic, snapshot, intent)
        if snapshot["addressees"] and intent is None and private is None:
            raise Refusal("INTENT_REQUIRED", INTENT_REQUIRED, recorded=False)
        # The generated closure belongs in the stack, without an addressed Signal.
        if (intent is not None and not snapshot["addressees"]
                and not (no_response and decision_reply and parent is not None and intent == "tell")):
            raise Refusal("INVALID_ARGUMENT", "Only a message to someone asks or tells; name who it is to")
        if snapshot.get("go_ahead") and (intent != "ask" or private is not None):
            raise Refusal("INVALID_ARGUMENT", GO_AHEAD_NEEDS_ASK)
        linked = self._check_ask_wait(db, actor, topic, snapshot, intent, private) if cover_check is None else None
        snapshot["attachments"] = self._attachment_refs(
            db, writer, snapshot["attachments"], ready=True, mail=mail,
            workspace_id=None if mail or own_attachments_only else topic["workspace_id"])
        if not snapshot["body"].strip() and not snapshot["attachments"]:
            raise Refusal("EMPTY_MESSAGE", "A message needs writing or a ready attachment")
        if snapshot.get("exchange_id"):
            raise Refusal("INVALID_EXCHANGE", "No matching exchange is available")
        for quote in snapshot["quotes"]:
            if not isinstance(quote, dict):
                raise Refusal("INVALID_ARGUMENT", "Invalid quote reference")
            ref = quote.get("source")
            if isinstance(ref, dict) and ref.get("kind") == "cover":
                self._validate_cover_quote(db, writer, topic_id, snapshot.get("reply_to"), quote, private)
                continue
            source = self._source(db, writer, ref, for_quote=True)
            if writer != actor and source.get('withheld'):
                raise Refusal('MESSAGE_HELD', 'Read the message again before quoting it')
            excerpt = _body(quote.get("excerpt", ""))
            if not excerpt:
                raise Refusal("INVALID_QUOTE", "The excerpt must preserve the referenced source's words")
            if source["source_ref"]["kind"] == "message":
                # A message's quote is checked against the revision it names, or any revision when it names none
                # (docs/message-edit.md, "Quotes"); the quote is kept as written, naming what it named.
                quoted_revision(db, source["source_ref"]["id"], quote["source"], excerpt)
            elif excerpt not in source["body"]:
                raise Refusal("INVALID_QUOTE", "The excerpt must preserve the referenced source's words")
            whispers.quote_allowed(db, actor, source, private)
        audience = {}
        unavailable = []
        outside_subscribers = set()
        subscribed_agents = set()
        # Whispers and addressed-only notices have no subscription audience.
        participants = () if private or addressed_only else db.execute(
            dossier_wakes.SUBSCRIBERS, (OUTSIDE_PREFIX, topic_id))
        for row in participants:
            if row["enabled"] and row["revoked_at"] is None:
                audience[row["actor_id"]] = {"subscription": row["epoch"]}
                if row["kind"] == "agent":
                    subscribed_agents.add(row["actor_id"])
                if row["outside"]:
                    outside_subscribers.add(row["actor_id"])
            else:
                unavailable.append(row["actor_id"])
        addressees = self._recipients(db, snapshot["addressees"])
        if (intent == "tell" and private is None and not (internal_notice or record_only or mail)
                and addressees and "?" in authored
                and (agent_post if writer == actor else self._actor_kind(db, writer) == "agent")):
            ask_guidance.check_tell_question(self, db, actor, addressees, authored)
        for recipient in addressees:
            if recipient in unavailable:
                continue
            # Opening participants already exist in this effect savepoint.
            # A source-only delivery grant cannot support an ordinary reply.
            try:
                self._topic(db, recipient, topic_id)
            except Refusal as error:
                if error.code != "FORBIDDEN":
                    raise
                raise Refusal("REPLY_PATH_UNAVAILABLE",
                              "Recipient %s cannot reply in this topic; nobody was sent this message" % recipient)
            audience.setdefault(recipient, {})["addressed"] = None
        if not run_notice:
            audience.pop(actor, None)
        dossier = None
        if private is None and dossier_wakes.enabled(db, topic["workspace_id"]):
            routes_by_dossier = not internal_notice and not record_only
            broadcast = (routes_by_dossier and addressing.broadcasts(authored)
                         and actor not in outside_subscribers and outside_record(db, writer) is None)
            dossier = dossier_wakes.DossierAudience(
                db, topic["workspace_id"], parent["id"] if parent else None, resolve=routes_by_dossier and not broadcast)
            if broadcast:
                for recipient in outside_subscribers - set(addressees):
                    audience.pop(recipient, None)
            elif routes_by_dossier:
                agents, coordinator = dossier_wakes.public_audience(db, actor, topic, dossier.people)
                if not addressees and coordinator is not None:
                    agents.add(coordinator)
                for recipient in subscribed_agents - agents - set(addressees):
                    audience.pop(recipient, None)
                for recipient in agents - audience.keys():
                    audience[recipient] = {"dossier": None}
        if private is None and not record_only and addressees:
            from .unfollow import route_public
            route_public(db, topic["workspace_id"], actor, addressees, audience)
        if len(audience) > LIMITS["recipients"]:
            raise Refusal("TOO_MANY_RECIPIENTS", "Resolved recipients exceed the limit; nobody was sent a partial message")
        self._recipients(db, list(audience))
        # The disabled system author publishes generated notices without topic membership.
        if not (internal_notice and actor == HEALTH_ACTOR):
            protected = len(reply_passages.prefix(basis)) if basis is not None else 0
            if _might_link(snapshot["body"], protected):
                readers = ()
                if self._actor_kind(db, writer) == "agent":
                    readers = (private,) if private is not None else addressees or audience
                snapshot["body"] = self._checked_message_words(
                    db, writer, readers, snapshot["body"], topic["workspace_id"], protected=protected)
        check = cover_trial.check_reply(
            self, db, actor, topic, parent, cover_check,
            eligible=agent_post and parent is not None and private is None and actor == writer and not record_only)
        if cover_check is not None:
            # Report the current cover when an explicit check is stale, even
            # if the same reply also supplied an outdated wait revision.
            linked = self._check_ask_wait(db, actor, topic, snapshot, intent, private)
        if check_exchange and agent_post and parent is not None and private is None:
            dossier_exchanges.require_label(db, parent["id"])
        checked_cover, cover_affected, cover_warnings = cover_trial.apply_reply_check(self, db, actor, check)
        # A person's whisper counts as their Tell; an agent's only answers one (whispers.py).
        if owner_wait_notice or private_agent_notice:
            counts = False
        else:
            counts = private is None or self._actor(db, actor)["kind"] == "human"
        done_aside = (self._done_aside_for_acknowledgement(db, actor, parent, topic)
                      if intent == "tell" and private is None and parent is not None and not record_only else None)
        reserved_root = message_id is not None and internal_notice and record_only and parent is None and private is None
        message_id = message_id or "m-" + uuid.uuid4().hex
        sent_ms = _now_ms()
        advisory = {}
        if (actor != HEALTH_ACTOR and not (internal_notice or record_only or run_notice)
                and (agent_post if writer == actor else self._actor_kind(db, writer) == "agent")):
            agent_prose.enforce(db, [private] if private else addressees, authored, snapshot.get("long_reason"), sent_ms)
        if (actor != HEALTH_ACTOR and (len(authored) > agent_tldr.BODY_LIMIT or "no_tldr" in snapshot)
                and self._actor_kind(db, writer) == "agent"):
            advisory = agent_tldr.publication(db, writer, operation_id, authored, snapshot.get("no_tldr"), sent_ms)
        stored_op = delegation.storage_id(writer if writer != actor else None, operation_id)
        # health_watch_written closes a watch on any public direct reply.
        # A generated Run leaves the existing watch, deadline and notice intact.
        keep_watch = run_notice and private is None and db.execute(
            "SELECT 1 FROM health_watches WHERE source_id=? AND agent_id=? AND kind='owner_post' AND closed=0",
            (parent["id"], actor)).fetchone()
        sequence = db.execute("INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,reply_to,exchange_id,operation_id,sent_ms,intent,private_to,about_id,go_ahead,writer_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                   (message_id, topic_id, actor, snapshot["body"], _json(snapshot["attachments"]), _json(snapshot["quotes"]),
                    _json(snapshot["addressees"]), snapshot.get("reply_to"), snapshot.get("exchange_id"), stored_op, sent_ms, intent, private, snapshot.get("about_id"),
                    1 if snapshot.get("go_ahead") else 0, writer if writer != actor else None)).lastrowid
        if agent_post and private is None and parent is not None and parent["author_id"] == HEALTH_ACTOR and parent["reply_to"]:
            action_notices.watch_reply(self, db, parent, sequence, message_id)
        if wiki_receipt is not None:
            wiki_done.record(db, message_id, sent_ms, wiki_receipt)
        if keep_watch:
            db.execute("UPDATE health_watches SET closed=0 WHERE source_id=? AND agent_id=?", (parent["id"], actor))
        if dossier is not None:
            dossier.record_post(db, message_id, actor, snapshot["addressees"])
        if design is not None:
            message_design.append(db, message_id, 1, actor, stored_op, design, sent_ms)
        from .message_links import write_message_links
        links_changed = write_message_links(db, message_id, snapshot["body"])
        if ambiguous:
            db.execute("INSERT INTO metadata VALUES (?, '1')", (AMBIGUOUS + message_id,))
        if snapshot["attachments"]:
            self._refresh_file_tags(db, [item["id"] for item in snapshot["attachments"]], topics=[topic_id])
            if not counts:
                self._announce_file_carriers(db, [(topic_id, actor, private)])
        if basis is not None and not record_only and not snapshot.get('part'):
            from . import answer_recovery
            answer_recovery.record(db, actor, message_id, basis)
        if divergence is not None:
            root = db.execute("SELECT id,topic_id,seq,author_id,private_to FROM messages WHERE id=?", (message_id,)).fetchone()
            cover_version = self._record_cover(db, actor, root, {},
                                               {"stands": divergence, "waiting": [], "payload": None,
                                                "birth": {"nature": "Question" if intent == "ask" else "Tracking"}}, 1)
            cover_affected = [{"kind": "acts", "id": topic_id, "version": cover_version}]
        covered, superseded, replaced = [], [], []
        replying_to_check = (intent == "ask" and parent is not None and parent["reply_to"] is not None
                            and db.execute(
                                "SELECT 1 FROM messages m JOIN operations o ON o.actor_id=m.author_id AND o.id=m.operation_id "
                                "WHERE m.id=? AND o.kind='for_you.check'", (parent["id"],)).fetchone() is not None)
        if not record_only and supersede_questions and not replying_to_check:
            covered, superseded, replaced = self._supersede_questions(db, actor, topic, message_id, label_key)
        covered += self._link_ask_cover(db, actor, topic, message_id, linked)
        # Positions are part of publication, not a browser observation (item 731).
        from .dossier_order import published, published_root
        answers = parent["author_id"] if parent else None
        if parent is not None and private is None and not run_notice:
            from .health_watchers import edit_answered
            if edit_answered(db, parent["id"], actor):
                self._change(db, "actor", parent["author_id"], "answered_in", parent["id"], 1)
        positioned = {"id": message_id, "topic_id": topic_id, "seq": sequence, "author_id": actor, "private_to": private,
                      "addressees": snapshot["addressees"], "answers": answers}
        readers = set(self._message_readers(db, positioned, actor)) | set(audience)
        if done_aside is not None:
            root, aside = done_aside
            revision = self._act_revision(db, root["id"], "aside", answers) + 1
            # An agent's delegated archive ends at the boundary they observed.
            # Done Undo still has that proof if it restores the old boundary.
            aside.pop("request", None)
            version = self._record_act(db, "aside", root, answers, answers, dict(aside, through=sequence), revision)
            cover_affected.append({"kind": "acts", "id": topic_id, "version": version})
            readers.discard(answers)
            settled_for = (*settled_for, answers)
        if reserved_root:
            published_root(db, readers, topic_id, message_id, sequence)
        else:
            # Reuse the reader's canonical archive decision before queueing any delivery.
            quiet = published(db, readers, positioned, audience)
            if quiet:
                settled_for = quiet.union(settled_for)
        db.executemany("INSERT INTO message_addressees VALUES (?,?,?)", [(topic_id, recipient, sequence) for recipient in snapshot["addressees"]])
        # The first post of a release that holds item 475 says where its waiting dots begin (stacks.py).
        record_wait_start(db, sequence)
        record_exact_reply_start(db, sequence)
        # And where agents' messages begin to be recorded as handed to other agents, who are corrected when one is edited (item 614).
        record_agent_exposure_start(db, sequence)
        # The author has written in this topic (TopicState._may_say); an agent's whisper is not writing in it.
        if counts and not record_only:
            db.execute("INSERT INTO reply_horizons VALUES (?,?,?) ON CONFLICT(topic_id,actor_id) DO UPDATE SET seq=excluded.seq",
                       (topic_id, actor, sequence + 1))
        # A person replying to a message has read it: their delivery of it, if
        # still pending where it counts, is settled as reading it on screen
        # would. An agent's deliveries are its work, which it acknowledges
        # itself (delivery.ack), so its replies settle nothing.
        # A scheduled Run can be authored by the disabled internal notice agent.
        if parent is not None and not health_recovery and self._actor_kind(db, actor) == "human":
            if actor == writer:
                action_notices.read_through(self, db, actor, topic_id, parent["seq"], parent["seq"])
            # A human cannot receive the synthetic answer delivery for an agent's Ask.
            answered = db.execute("SELECT d.* FROM deliveries d INDEXED BY ordinary_message_delivery "
                                  "CROSS JOIN delivery_groups g ON g.id=d.group_id "
                                  "WHERE d.message_id=? AND d.recipient_id=? AND d.answer_id IS NULL "
                                  "AND d.revision=1 AND d.state='pending' AND g.active=1",
                                  (snapshot["reply_to"], actor)).fetchone()
            if answered is not None:
                self._acknowledge(db, actor, answered)
        # A message sent by name to others is not for a person who is neither
        # named nor the author of the message it answers: their delivery is
        # recorded settled, so it counts nowhere and holds no New line. An
        # agent's deliveries are its work, queued as ever.
        for recipient, reasons in audience.items():
            between = bool(snapshot["addressees"]) and "addressed" not in reasons and recipient != answers
            settled = recipient in settled_for or record_only and "addressed" not in reasons or between and self._actor(db, recipient)["kind"] == "human"
            delivery_id = self._queue_delivery(db, message_id, recipient, topic_id, reasons, settled=settled)
            self._change(db, "actor", recipient, "delivery", delivery_id, 1)
        if private is not None:
            # Each of the two learns of it in their own scope, readable by them alone (whispers.py).
            for member in (actor, private):
                self._change(db, "actor", member, "whisper", topic_id, sequence)
                if not counts and links_changed:
                    self._change(db, "actor", member, "topic_links", topic_id, sequence)
            if not counts:
                # An agent's whisper answers a person's whisper and changes nothing shared about the topic.
                return {"message_id": message_id, "seq": sequence, "topic": {"id": topic_id, "version": topic["version"]},
                        "delivery": {"queued": len(audience), "unavailable_subscribers": []}, "whisper": True, "reply_basis": basis, **advisory}, [
                            {"kind": "message", "id": message_id, "version": 1}]
        else:
            # Who wrote the latest message before this one decides whether it is now the latest by someone else (work.py).
            # A whisper never moves these: they point at the message, which nobody else can open.
            db.execute("UPDATE topic_summaries SET message_count=message_count+1," + OTHER_MESSAGE + ",latest_message_id=?2 WHERE topic_id=?3",
                       (actor, message_id, topic_id))
            pulse_cadence.published(db, topic_id, topic["workspace_id"], sent_ms)
        question_back = not record_only and record_question_back(
            db, message_id, parent, actor, private, intent, snapshot["addressees"])
        settles = not record_only and not question_back and self._reply_settles_ask(
            db, topic, parent, actor, private, snapshot.get("part", False), decision_reply)
        reopened = False
        if not record_only:
            if settles:
                covered += self._set_linked_wait(db, actor, parent["id"], False)
                self._clear_answered_preview_timer(db, actor, parent["id"],
                                                   decision_id=message_id if decision_reply else None)
            reopened = self._message_activity(db, topic, actor, message_id, sent_ms)
        if action_confirmation:
            # Register only the new wait, never a Conversation take, a
            # superseding question or an answer to an unrelated parent.
            waited = snapshot["addressees"]
            if topic["kind"] == "conversation":
                db.execute("INSERT INTO conversation_waits(ask_id,actor_id) VALUES (?,?)", (message_id, waited[0]))
                self._sync_waits(db, topic, waited)
            else:
                self._ask(db, topic, actor, message_id, sent_ms, waited)
        elif record_only:
            waited = []
        elif topic["kind"] == "conversation":
            # A conversation keeps its items, what became of each, and its waits ask by ask.
            waited = self._conversation_record(db, actor, topic, message_id, snapshot, intent, private,
                                               settles_ask=settles, ambiguous_reply=ambiguous)
        else:
            waited = []
            if settles:
                self._topic_ask_answered(db, topic, actor, parent)
                waited.append(actor)
            if intent == "ask":
                waited += self._ask(db, topic, actor, message_id, sent_ms, snapshot["addressees"])
        if not record_only:
            if settles and parent is not None:
                self._sync_blocked_piece_for_message(db, parent["id"], now=sent_ms)
            if deferred_superseded_blocks is not None:
                deferred_superseded_blocks.extend(question["id"] for question in superseded)
            else:
                for question in superseded:
                    self._sync_blocked_piece_for_message(db, question["id"], now=sent_ms)
            if reopened:
                if deferred_reopened_topics is not None:
                    deferred_reopened_topics.append(topic["id"])
                else:
                    self._sync_blocked_pieces_in_topic(db, topic["id"], now=sent_ms)
        if not record_only:
            if intent == "ask":
                owner_signal.record_ask(db, topic_id, message_id, actor, snapshot["addressees"], sent_ms,
                                        db_path=self.path, instance_id=self.instance_id)
            elif private is None and snapshot["addressees"] and self._actor_kind(db, writer) == "human":
                owner_signal.record_mention(db, topic_id, message_id, actor, snapshot["addressees"], sent_ms,
                                            db_path=self.path, instance_id=self.instance_id)
            self._sync_linked_attention(db, topic, actor)
        version = self._touch_topic(db, topic)
        for question in superseded:
            self._question_changed(db, actor, question, version)
            waited += [member for member in json.loads(question['addressees']) if member != question['author_id']]
        if (not record_only and parent is not None and parent['intent'] == 'ask' and parent['private_to'] is None
                and parent['id'] not in {question['id'] for question in superseded}):
            self._question_changed(db, actor, parent, version)
            if private is None and parent["reply_to"]:
                from .for_you_checks import checking_records
                original = parent["reply_to"]
                marker = checking_records(db, parent["author_id"], {original}).get(original)
                if marker and marker["question_id"] == parent["id"]:
                    source = db.execute("SELECT * FROM messages WHERE id=? AND author_id=? AND private_to IS NULL",
                                        (original, actor)).fetchone()
                    if source is not None:
                        self._question_changed(db, actor, source, version)
        for member in dict.fromkeys(waited + ([actor] if covered else [])):
            self._change(db, "actor", member, "waiting", topic_id, version)
        result = {"message_id": message_id, "seq": sequence, "topic": {"id": topic_id, "version": version},
                  "delivery": {"queued": len(audience), "unavailable_subscribers": sorted(unavailable)}, **advisory}
        if checked_cover is not None:
            result["cover_check"] = checked_cover
            if cover_warnings:
                result["warnings"] = [*result.get("warnings", []), *cover_warnings]
        if replaced:
            result["replaced_questions"] = replaced
        if answers_wait and settles:
            result["answered_ask"] = {"id": parent["id"], "at_ms": sent_ms}
        if basis is not None:
            result["reply_basis"] = basis
        if private is not None:
            result["whisper"] = True
        # A person's reply folds the other writer's message for the person replying.
        folded = []
        if fold_answered and not question_back and not health_recovery:
            folded = self._fold_answered(db, actor, snapshot["reply_to"]) if snapshot.get("reply_to") else []
        return result, [{"kind": "topic", "id": topic_id, "version": version}, {"kind": "message", "id": message_id, "version": 1}] + cover_affected + folded + covered

    def _message_access(self, db, actor, message_id, removal=False):
        row = db.execute("SELECT id,topic_id,author_id,private_to FROM messages WHERE id=?", (_identifier(message_id),)).fetchone()
        # A whisper is readable by its two people only, and refused to anyone else exactly as an unknown id.
        from .removal import unsent
        # Removal verbs alone can recover an author's own terminal receipt.
        # Reads and edits still treat an unsent identity as unknown.
        if (not row or not whispers.visible(row, actor)
                or unsent(db, message_id) and not (removal and row['author_id'] == actor)):
            raise Refusal("FORBIDDEN", "No readable source")
        if self._outside_access is not None and row["topic_id"] != self._outside_access[3]:
            raise Refusal("FORBIDDEN", "No readable source")
        try:
            self._topic(db, actor, row["topic_id"])
        except Refusal:
            # An addressed recipient can read precisely the delivered source;
            # this does not enroll them or grant all of the topic's history.
            if not db.execute("SELECT 1 FROM deliveries d INDEXED BY ordinary_message_delivery "
                              "CROSS JOIN delivery_reasons r ON r.delivery_id=d.id "
                              "WHERE d.message_id=? AND d.recipient_id=? AND d.answer_id IS NULL AND r.reason='addressed'",
                              (row["id"], actor)).fetchone():
                raise Refusal("FORBIDDEN", "No readable source")
        return row

    def _source(self, db, actor, ref, *, include_edit_echo=False, for_quote=False, for_attachment=False):
        if isinstance(ref, dict) and ref.get("kind") == "memory":
            return self._memory_source(db, actor, ref)
        if not isinstance(ref, dict) or ref.get("kind") != "message":
            raise Refusal("INVALID_SOURCE", "Unsupported source reference")
        # Reach comes first, so a reader who may not read it is refused FORBIDDEN, held or not.
        identity = self._message_access(db, actor, ref.get("id"))
        message_id = identity["id"]
        # A message its author has open in Edit is held from agents: its words, attachments and quotes are left out
        # (docs/message-edit.md). The hold is decided here, before any words are read, so commands and open_media,
        # which run outside a view, are held too.
        if reading.get() is not None:
            held = withheld(message_id)
        else:
            from .delivery import _now_ms
            held = self._actor(db, actor)["kind"] == "agent" and is_held(db, message_id, _now_ms())
        # The latest words, their revision (1 when never edited) and when they were edited (message_edit.py).
        body, current, edited_ms = current_words(db, message_id)
        echo_number = ref.get("edit_echo_revision")
        if "edit_echo_revision" in ref and (type(echo_number) is not int or not 2 <= echo_number <= current):
            raise Refusal("INVALID_ARGUMENT", "Choose an existing edited revision")
        if for_attachment:
            # Media uses the admitted source identity, hold and attachment list.
            # The final media result still passes through the exposure boundary.
            attachments = [] if held else json.loads(db.execute(
                "SELECT attachments FROM messages WHERE id=?", (message_id,)).fetchone()[0])
            return {"source_ref": {"kind": "message", "id": message_id},
                    "attachments": attachments, "withheld": held}
        if for_quote:
            # Sending needs source words and access, without projecting reader state inside the write.
            return {"source_ref": {"kind": "message", "id": message_id}, "author": identity["author_id"],
                    "body": "" if held else body, "revision": current, "withheld": held,
                    **whispers.whisper_fields(identity)}
        row = db.execute("SELECT m.id,m.seq,m.topic_id,m.author_id,m.attachments,m.quotes,m.addressees,"
                         + REPLY_TO + " AS reply_to,m.exchange_id,m.sent_ms,m.intent,"
                         "m.private_to,m.go_ahead,m.writer_id,a.kind AS author_kind FROM messages m JOIN actors a ON a.id=m.author_id WHERE m.id=?", (message_id,)).fetchone()
        quotes = [] if held else self._source_quotes(db, actor, json.loads(row["quotes"]))
        # For a person who had read words its agent author has since changed, those words, struck through (item 614).
        seen = None if held or current <= 1 else struck(db, actor, message_id, current, current_words(db, message_id, plain=True)[0])
        echo = (edit_echo_for_source(db, actor, row, current, echo_number)
                if include_edit_echo and current > 1 and not held and not removal_value(db, row["id"]) else None)
        result = {"instance_id": self.instance_id, "source_ref": {"kind": "message", "id": row["id"]},
                "owner_scope": {"kind": "topic", "id": row["topic_id"]}, "topic_id": row["topic_id"],
                "author": row["author_id"], "author_kind": row["author_kind"], "seq": row["seq"], "title": "", "body": "" if held else body,
                "attachments": [] if held else json.loads(row["attachments"]), "withheld": held,
                "reply_basis": None if held else reply_passages.for_reader(self, db, actor, row["id"]),
                "quotes": quotes, "addressees": json.loads(row["addressees"]),
                "reply_to": row["reply_to"], "exchange_id": row["exchange_id"], "sent_ms": row["sent_ms"], "intent": row["intent"],
                "version": current, "current_revision": current, "revision": current, "edited_ms": edited_ms, "struck": seen,
                "withdrawal": self._withdrawal_value(db, row["id"]),
                "question": self._read_question(db, actor, row["id"]) if row["intent"] == "ask" else None,
                "allowed_actions": ["quote", "note.save"], "dossier": self._source_dossier(db, actor, row),
                "acts": self._source_acts(db, actor, row),
                **whispers.whisper_fields(row), **self._source_reactions(db, actor, row)}
        outside = outside_record(db, row["author_id"]) if row["author_kind"] == "agent" else None
        if outside is not None:
            result.update(outside=True, outside_owner=outside["owner_label"])
        if row["writer_id"] is not None:
            result["writer_id"] = row["writer_id"]
        author_history = self._historical_agent(db, row['author_id'])
        if author_history is not None:
            result['author_history'] = author_history
        if echo is not None:
            result["edit_echo"] = echo
        self._removal_fields(db, actor, [result])
        dossier = result["dossier"]
        if dossier and dossier["root_id"] == message_id:
            result.update({field: dossier["first"][field] for field in ("title_from", "attachment_name")
                           if field in dossier["first"]})
        from .message_edit import edit_ask_fields
        edit_ask_fields(db, [result], actor)
        self._answered_in_fields(db, actor, [result])
        if row["author_id"] == mail_delivery.WATCHER:
            mail_delivery.add_to_read(db, actor, message_id, result)
        from .release_cards import enrich
        enrich(db, [result])
        return result


    def _answered_in_fields(self, db, actor, items):
        from .health_watchers import answer_links

        posts = [item for item in items if item.get("author_kind") == "human"
                 and not (item.get("whisper") or item.get("removal") or item.get("withheld"))]
        ids = [item["id"] if "id" in item else item["source_ref"]["id"] for item in posts]
        links = answer_links(db, actor, ids)
        for message_id, item in zip(ids, posts):
            if message_id in links:
                item["answered_in"] = links[message_id]

    def _source_acts(self, db, actor, row):
        if self._outside_access is not None and row["topic_id"] != self._outside_access[3]:
            raise Refusal("FORBIDDEN", "No readable source")
        try:
            self._topic(db, actor, row["topic_id"])
        except Refusal:
            return {}
        return current_acts(db, actor, [row["id"]]).get(row["id"], {})

    def _source_dossier(self, db, actor, row):
        """The dossier the message is in (stacks.source_dossier), for a reader of its topic; None for one who reads only
        this message, sent to them by name, as that grants nothing more of the topic."""
        if self._outside_access is not None and row["topic_id"] != self._outside_access[3]:
            raise Refusal("FORBIDDEN", "No readable source")
        try:
            self._topic(db, actor, row["topic_id"])
        except Refusal:
            return None
        return source_dossier(db, actor, row["id"])

    def _source_quotes(self, db, actor, stored):
        """A message's stored quotes as the actor reads them (whispers.redact_quotes). A quote of a
        message is marked as that message's words at the revision it names (1 when it names none), from its source as
        stored, before redaction, so handing it records the quoted message; a quote of a held message comes with no
        excerpt and withheld: true, and every other quote is as stored, with no withheld key."""
        quotes = []
        for kept, quote in zip(stored, whispers.redact_quotes(db, actor, stored)):
            source = kept.get("source") if isinstance(kept, dict) else None
            from .removal import unsent
            if isinstance(source, dict) and source.get('kind') in ('message', 'cover') and unsent(db, source.get('id')):
                continue
            if (isinstance(source, dict) and source.get("kind") == "memory"
                    and isinstance(source.get("id"), str) and source["id"].startswith(NOTES_PREFIX)
                    and not visible_notes_quote(db, actor, source["id"])):
                quotes.append(dict(quote, source=None, excerpt="", withheld=True))
                continue
            if not isinstance(quote, dict) or not isinstance(source, dict) or source.get("kind") != "message":
                quotes.append(quote)
            elif withheld(source.get("id")):
                quotes.append(dict(quote, excerpt="", withheld=True))
            else:
                number = source.get("revision")
                number = number if isinstance(number, int) and not isinstance(number, bool) and number > 0 else 1
                from .removal import value
                terminal = value(db, source.get('id'))
                quotes.append(dict(quote, excerpt=mark(source.get("id"), number, quote.get("excerpt")), **({'removal': terminal} if terminal else {})))
        return quotes

    def _view_source(self, db, actor, args):
        from .ask_choice_views import reply_choice
        ref = args.get("source_ref", args)
        source = self._source(db, actor, ref, include_edit_echo=True)
        if ref.get("kind") == "message" and not (source.get("withheld") or source.get("removal")):
            self._source_image_stars(db, actor, source)
        if ref.get("kind") == "message" and not (source.get("withheld") or source.get("removal") or source.get("withdrawal")):
            if self._outside_access is None:
                wiki_done.enrich(db, actor, {source["source_ref"]["id"]: source})
            current = source["revision"]
            if "edit_history_before" in ref:
                before = ref["edit_history_before"]
                if type(before) is not int or not 2 <= before <= current + 1:
                    raise Refusal("INVALID_ARGUMENT", "Choose a revision in the message's edit history")
                source["edit_history"] = edit_history_page(db, source["source_ref"]["id"], before)
            if "edit_history_revision" in ref:
                number = ref["edit_history_revision"]
                if type(number) is not int or not 2 <= number <= current:
                    raise Refusal("INVALID_ARGUMENT", "Choose an existing edited revision")
                diff = edit_history_diff(db, actor, source["source_ref"]["id"], source["author"], current, number)
                if diff is not None:
                    source["edit_history_diff"] = diff
        if source.get("reply_to") and not (source.get("withheld") or source.get("removal") or source.get("whisper")):
            choice = reply_choice(db, actor, source["source_ref"]["id"], source["reply_to"], source["author"])
            if choice is not None:
                source["ask_choice"] = choice
        from .cover_values import payload_images
        payload_images(db, actor, [(source.get("acts") or {}).get("cover")])
        return source

    def _view_reply_destination(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        return {"instance_id": self.instance_id, "topic": {"id": topic["id"], "title": _topic_display_title(db, actor, topic),
                "archived": bool(topic["archived"])}}

    def _view_topic(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        # Each participant's note on what they are responsible for, whole up to its bound.
        participants = []
        rows = db.execute("SELECT p.actor_id,p.active,p.epoch,substr(CAST(p.responsibility AS BLOB),1,1025) AS note_prefix,p.responsibility_revision,a.enabled,a.kind,substr(CAST(a.name AS BLOB),1,1025) AS name_prefix, "
                              + ACTOR_SEAT_ENDED + " AS seat_ended FROM topic_participants p JOIN actors a ON a.id=p.actor_id WHERE p.topic_id=? AND p.active=1 ORDER BY p.actor_id LIMIT ?",
                              (topic["id"], LIMITS["workspace_members" if topic["kind"] == "conversation" else "topic_participants"])).fetchall()
        outside_by_id = outside_records(db, (row["actor_id"] for row in rows if row["kind"] == "agent"))
        for row in rows:
            item = dict(row, enabled=bool(row["enabled"]), receiving=bool(row["enabled"]))
            if item.pop("seat_ended"):
                item["seat_ended"] = True
            item["responsibility"], item["responsibility_truncated"] = _prefix(item.pop("note_prefix") or b"")
            # The name the page matches a leading @name against, as workspace_members gives it (addressing.py).
            item["name"], item["name_truncated"] = _prefix(item.pop("name_prefix") or b"")
            outside = outside_by_id.get(row["actor_id"])
            if outside is not None:
                item.update(outside_card(outside))
                item["receiving"] = item["receiving"] and outside["revoked_at"] is None
            participants.append(item)
        summary = dict(db.execute("SELECT topic_id,message_count,latest_message_id FROM topic_summaries WHERE topic_id=?", (topic["id"],)).fetchone())
        waits = self._waits_by_topic(db, [topic["id"]], reader=actor)
        waiting_on, asks = waits[topic["id"]]
        manager = manages_topic(db, topic, actor)
        # reader_may_say: whether the reader may say where it stands, so a page offers its form.
        # The message that reopened or started it is named only to a reader who may see it (whispers.py).
        topic = dict(whispers.redact_topic(db, actor, topic), archived=bool(topic["archived"]), waiting_on=waiting_on, asks=asks, work=work_by_topic(db, waits, actor)[topic["id"]],
                     reader_manages=manager, reader_may_say=self._may_say(db, topic, actor, manager=manager),
                     build=topic["id"] in self._build_topics(db, topic["workspace_id"]))
        topic["dossier_wake"] = dossier_wakes.enabled(db, topic["workspace_id"])
        if topic["dossier_wake"] and self._outside_access is None:
            _, fallback = dossier_wakes.public_audience(db, actor, topic, set())
            topic["dossier_wake_coordinator"] = fallback
            if actor == topic["owner_id"] or db.execute(
                    "SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?",
                    (topic["workspace_id"], actor)).fetchone():
                topic["dossier_wake_team"] = dossier_wakes.team_revision(db, topic["workspace_id"])
        retired_revision = self._retired_label_revision(db, topic)
        if retired_revision is not None:
            topic['retired_revision'] = retired_revision
        topic = derived_conversation(topic, asks)
        field = "outcome_title" if topic["kind"] == "conversation" else "title"
        topic[field] = _topic_display_title(db, actor, topic)
        # D10: the outcome's target, closed, above the conversation; None for an outcome to keep with no target and no checks.
        target = None if self._outside_access is not None else self._outcome_target_line(db, actor, topic["workspace_id"])
        return {"instance_id": self.instance_id, "topic": topic, "participants": participants, "summary": summary,
                "outcome_target": target, "relevant_versions": {"topic": topic["version"]}, "allowed_actions": ["draft.save", "message.send"]}

    def _view_topic_author_history(self, db, actor, args):
        topic = self._topic(db, actor, args.get('topic_id'))
        messages = args.get('message_ids')
        if not isinstance(messages, list) or not 1 <= len(messages) <= 32:
            raise Refusal('INVALID_ARGUMENT', 'Name up to 32 visible messages')
        identities = dict.fromkeys(_identifier(identity, 'message_id') for identity in messages)
        authors = set()
        for identity in identities:
            try:
                source = self._message_access(db, actor, identity)
            except Refusal:
                continue
            if source['topic_id'] != topic['id']:
                continue
            authors.add(source['author_id'])
            reply = db.execute('SELECT reply_to FROM messages WHERE id=?', (identity,)).fetchone()[0]
            if reply is not None:
                try:
                    authors.add(self._message_access(db, actor, reply)['author_id'])
                except Refusal:
                    continue
        return {'instance_id': self.instance_id, 'topic_id': topic['id'],
                'items': [{'actor_id': identity, 'history': self._historical_agent(db, identity)}
                          for identity in sorted(authors)]}

    def _view_topic_opening(self, db, actor, args):
        with record_asks_read(db):
            return self._topic_opening(db, actor, args)

    def _topic_opening(self, db, actor, args):
        landing = reply = None
        if "message_id" in args:
            # A message can be readable by address alone. Require its own
            # visibility (including whispers and unsends) AND topic access below.
            message = self._message_access(db, actor, args["message_id"])
            if message["topic_id"] != args.get("topic_id"):
                # Let the ordinary source lookup follow a moved message.
                raise Refusal("INVALID_ARGUMENT", "The message does not belong to this topic")
            args = {key: value for key, value in args.items() if key != "message_id"}
            landing = message["id"]
            if (message["private_to"] is None and not withheld(landing)
                    and not removal_value(db, landing) and not self._withdrawal_value(db, landing)):
                reply = landing
        header = self._view_topic(db, actor, args)
        topic_id = header["topic"]["id"]
        answer = {
            "instance_id": self.instance_id,
            "topic_id": topic_id,
            "header": header,
            "feed": None,
            "commit_seq": self._commit_seq(db),
            "topic_changes": self._view_changes(db, actor, {"scope": {"kind": "topic", "id": topic_id}}),
            "actor_changes": self._view_changes(db, actor, {"scope": {"kind": "actor", "id": actor}}),
            "editor": None,
        }
        if landing is not None:
            # Reserve only the position used by the existing landing code.
            # The Reader still obtains its own authorized words when needed.
            answer["landing"] = {
                "instance_id": self.instance_id, "topic_id": topic_id,
                "source_ref": {"kind": "message", "id": landing},
                "seq": db.execute("SELECT seq FROM messages WHERE id=?", (landing,)).fetchone()[0],
                "dossier": {"root_id": StackRoots(db, actor).root(landing)},
            }
        feed_budget = LIMITS["summary_utf8_bytes"] - _json_bytes(plain(answer)) + len("null")
        page = OpeningPage()
        attention_bytes = page.attention
        feed = self._view_topic_dossiers(db, actor, args, opening_budget=feed_budget, opening_page=page)
        answer["feed"] = feed
        # Only sparse previews need an earlier pass to decide which rows
        # to give up for the topic editor. The header is already budgeted.
        submission_budget = None
        if attention_bytes:
            counts = feed["counts"]
            waiting_roots = counts.pop("waiting_roots")
            left = feed_budget - _json_bytes(plain(feed))
            counts["waiting_roots"] = waiting_roots
            optional_bytes = sum(attention_bytes.values())
            # Even without previews the counts can overflow the reserve.
            # The same final page cut handles both kinds of overflow.
            submission_budget = max(0, left + optional_bytes + len("null"))
        try:
            answer["editor"] = self._view_editor_state(db, actor, {
                "source_ref": {"kind": "topic", "id": topic_id},
                "topic_id": topic_id, "limit": 20, "unsent": True,
            }, submission_budget=submission_budget)
        except Refusal as exc:
            if exc.code != "VIEW_TOO_LARGE":
                raise
        if attention_bytes:
            media_removal.project(db, answer["editor"])
            over = _json_bytes(plain(answer["editor"])) - len("null") - left
            if 0 < over <= optional_bytes:
                # Preserve the combined editor when the ordinary feed left
                # enough room. Discard sparse rows from the end of the preview.
                drop = set()
                for mid, size in reversed(attention_bytes.items()):
                    drop.add(mid)
                    over -= size
                    if over <= 0:
                        break
                remove_preview_items(feed, drop)
        # Reuse the standalone projections in this snapshot. A participant can
        # read the topic without being a member of the pipeline's workspace.
        # Pack both before the speculative reply editor.
        for name, view, scope in (
            ("marks", self._view_marks, {"topic_id": topic_id, "limit": 50}),
            ("pipeline_row", self._view_pipeline_row, {"workspace_id": header["topic"]["workspace_id"]}),
        ):
            try:
                answer[name] = view(db, actor, scope)
            except Refusal as exc:
                if exc.code not in ("FORBIDDEN", "VIEW_TOO_LARGE"):
                    raise
        reply = reply or _opening_reply(feed)
        if reply and answer["editor"] is not None:
            try:
                answer["reply_editor"] = self._view_editor_state(db, actor, {
                    "source_ref": {"kind": "message", "id": reply},
                    "topic_id": topic_id, "limit": 1, "unsent": True,
                })
            except Refusal as exc:
                if exc.code not in ("FORBIDDEN", "VIEW_TOO_LARGE"):
                    raise
        # Size actual attachment annotations, while the words still carry
        # their revision markers. Only the final page reaches message_edit.handed.
        media_removal.project(db, answer)
        answer = page.fit(answer)
        if args.get("remembered_message_ids"):
            self._add_remembered(db, actor, answer, args["remembered_message_ids"], page.remaining)
        return answer

    def _add_remembered(self, db, actor, answer, ids, remaining):
        """Only supplement the final preview. Keep its cursors and editor budget intact."""
        budget = remaining - len(b',"remembered":')
        if budget <= 0:
            return
        feed, topic = answer["feed"], answer["topic_id"]
        known = {row["id"] for row in feed["items"]}
        missing = set(ids) - known
        if feed["newest_seq"] and not any(row["seq"] == feed["newest_seq"] for row in feed["items"]):
            missing.add(db.execute("SELECT id FROM messages WHERE seq=?", (feed["newest_seq"],)).fetchone()[0])
        if not missing:
            return
        # Filter before walking ancestry. The normal named read then checks
        # access again and projects the same reader-specific words and positions.
        rows = db.execute("SELECT m.id FROM json_each(:ids) hints CROSS JOIN messages m ON m.id=hints.value "
                          "WHERE m.topic_id=:topic AND " + whispers.VISIBLE,
                          {"topic": topic, "actor": actor, "ids": _json(sorted(missing))})
        visible = [mid for mid, in rows]
        roots = StackRoots(db, actor)
        roots.prefetch_paths(visible)
        wanted = set()
        for mid in visible:
            try:
                root = roots.root(mid)
            except Refusal as exc:
                if exc.code != "STACK_CHANGED":
                    raise
                continue
            wanted.update((mid, root))
        if not wanted:
            return
        try:
            answer["remembered"] = self._view_topic_messages(
                db, actor, {"topic_id": topic, "message_ids": sorted(wanted - known)},
                dossier_context={"roots": roots}, opening_budget=budget)
        except Refusal as exc:
            if exc.code not in ("VIEW_TOO_LARGE", "FORBIDDEN", "STACK_CHANGED"):
                raise

    def _view_topic_dossier_counts(self, db, actor, args):
        from .dossier_feed import page_roots, window_scope
        topic = self._topic(db, actor, args.get("topic_id"))
        window = window_scope(args["window"]) if "window" in args else None
        _, counts, gaps = page_roots(db, actor, topic, window=window, binding=self.binding)
        counts.update(self._topic_agent_attention(db, actor, topic["id"]))
        counts["knowledge_unread"] = data_subjects.knowledge_unread(db, actor, topic)
        dismissed = data_subjects.answer_dismissals(args)
        if counts["knowledge_unread"] and self._actor_kind(db, actor) == "human":
            counts.update(data_subjects.discussion_answers(db, actor, topic=topic["id"], dismissed=dismissed))
        commit = db.execute("SELECT value FROM metadata WHERE key='commit_seq'").fetchone()[0]
        result = {"instance_id": self.instance_id, "topic_id": topic["id"], "counts": counts, "commit_seq": int(commit)}
        if window is not None:
            result["gaps"] = gaps
        return result

    def _view_topic_dossiers(self, db, actor, args, *, opening_budget=None, opening_page=None):
        with record_asks_read(db):
            return self._topic_dossiers(db, actor, args, opening_budget=opening_budget,
                                        opening_page=opening_page)

    def _topic_dossiers(self, db, actor, args, *, opening_budget, opening_page):
        from .dossier_feed import (
            ATTENTION_PREVIEW_BYTES, ATTENTION_REPLIES, OPENING_CARDS, PAGE_SIZE, REPLIES,
            attention_preview_ids, collect_unread_preview,
            cursor_key, key, page_roots,
        )
        from .edit_placement import latest_moved_reply, reply_previews
        topic = self._topic(db, actor, args.get("topic_id"))
        limit = min(PAGE_SIZE, _page_size(args))
        context = {}
        cache_pass = begin_cache_pass() if opening_budget is not None else None
        roots, counts, _ = page_roots(db, actor, topic, limit, cursor_key(args.get("cursor")),
                                     cursor_key(args.get("through")), context=context, binding=self.binding,
                                     cache_pass=cache_pass)
        counts["knowledge_unread"] = data_subjects.knowledge_unread(db, actor, topic)
        dismissed = data_subjects.answer_dismissals(args)
        if "cursor" not in args and counts["knowledge_unread"] and self._actor_kind(db, actor) == "human":
            counts.update(data_subjects.discussion_answers(db, actor, topic=topic["id"], dismissed=dismissed))
        page = [row["id"] for row in roots[:limit]]
        sends = {root: [root] for root in page} if page and human_reader(db, actor, context) else None
        unread_ids = set() if sends is not None else None
        members, summaries = reply_previews(db, actor, page, context, REPLIES + 1, sends=sends)
        sent = {root: row for root, row in summaries.items() if row["id"] is not None}
        required = {}
        for root, replies in members.items():
            group = required[root] = [root, *(row["id"] for row in replies[:REPLIES])]
            if replies:
                moved = latest_moved_reply(db, actor, root, context)
                if moved is not None and moved not in group:
                    group.append(moved)
            if root in sent and sent[root]["id"] not in group:
                group.append(sent[root]["id"])
        known = {mid for group in required.values() for mid in group}
        preview_waits = dict.fromkeys(members, ())
        preview_unread = {root: set() for root in members}
        ancestry = context.setdefault("roots", StackRoots(db, actor))
        followups = {}
        unread_rows = (collect_unread_preview(db, actor, topic["id"], ancestry, known, preview_unread,
                                              sent=sent, followups=followups, unread_ids=unread_ids)
                       if members else None)
        counts.update(self._topic_agent_attention(db, actor, topic["id"], unread_rows=unread_rows,
                                                  preview_waits=preview_waits))
        # Admit a dossier together with its sent row, landing target and
        # newest new replies before optional attention or exchange cards.
        # Stop at a root boundary so the next page can take the whole group.
        row_limit = min(OPENING_CARDS, LIMITS["page_max"]) if opening_budget is not None else LIMITS["page_max"]
        preview_ids = []
        admitted = {}
        for root, group in required.items():
            if root in followups:
                _, first, newest = followups[root]
                extra = dict.fromkeys(mid for _, mid in [*newest, first] if mid not in known)
                group.extend(extra)
                remaining = sorted(row for row in preview_unread[root] if row[1] not in extra)
                preview_unread[root] = remaining[:ATTENTION_REPLIES - len(extra)]
            if len(preview_ids) + len(group) > row_limit:
                break
            preview_ids.extend(group)
            admitted[root] = members[root]
        members = admitted
        preview_waits = {root: preview_waits[root] for root in members}
        known = set(preview_ids)
        room = max(0, row_limit - len(preview_ids))
        attention_ids = dict.fromkeys(islice(attention_preview_ids(preview_waits, preview_unread, known), room))
        # Only Cards groups exchange labels. Expanding those groups for a
        # Chat would bypass the reader's chosen tail and erase its cursor.
        sequences = {row["id"]: row["seq"] for row in roots[:limit]}

        def use_exchange_layout(root):
            acts = current_acts(db, actor, [root], context=context, page_lookup=True).get(root, {})
            view = acts.get("view") or dossier_defaults.resolve(
                dossier_defaults.preferences(db, actor, topic["id"], context), sequences[root])
            return view == "cards"

        layouts = (dossier_exchanges.feed_layouts(
            self, db, actor, topic, members, preview_ids, attention_ids, row_limit,
            cache_pass=cache_pass, include=use_exchange_layout)
                   if self._actor_kind(db, actor) == "human" else {})
        expanded_ids = preview_ids + list(attention_ids) + [
            mid for extras, _ in layouts.values() for mid in extras if mid not in attention_ids
        ]
        states = {}
        if sends is not None:
            from .thread_hands import page_hands
            states = page_hands(db, actor, topic, {root: sends[root] for root in members}, unread_ids)
            # Reserve the added fields before the preview is trimmed, keeping
            # the existing allowance for cursors, counts and positions intact.
            budget = opening_budget if opening_budget is not None else LIMITS["summary_utf8_bytes"]
            opening_budget = budget - sum(_json_bytes(state) for state in states.values())
        preview_args = {"topic_id": topic["id"]}
        if "position_format" in args:
            preview_args["position_format"] = args["position_format"]
        answer = self._view_topic_messages(db, actor, preview_args, dossier_preview_ids=expanded_ids,
                                           dossier_context=context, dossier_layouts=layouts, opening_budget=opening_budget,
                                           opening_floor=opening_page is not None)
        handed = {item["id"]: item for item in answer["items"]}
        complete_extras, partial = set(), set()
        for extras, _ in layouts.values():
            if all(mid in handed for mid in extras):
                complete_extras.update(extras)
            else:
                partial.update(mid for mid in extras if mid not in attention_ids)
        attention_bytes = Counter()
        for mid in attention_ids:
            item = handed.get(mid)
            if item is not None and mid not in complete_extras:
                item.pop("dossier_layout_extra", None)
                root = position_of(answer, item)["root_id"]
                # Removing an optional reply leaves its root and any shared cover.
                size = _json_bytes(plain(item)) + 1
                if attention_bytes[root] + size > ATTENTION_PREVIEW_BYTES:
                    partial.add(mid)
                else:
                    attention_bytes[root] += size
                    if opening_page is not None:
                        opening_page.attention[mid] = size
        if partial:
            remove_preview_items(answer, partial)
        dossiers = []
        for root, replies in members.items():
            if root not in handed:
                break
            # The byte bound trims the end of preview_ids. Defer a split
            # group to the next page, unless it is the only root that fit.
            # In that case keep its ordinary history cursor for progress.
            if dossiers and root in sent and not all(mid in handed for mid in required[root]):
                remove_preview_items(answer, {item["id"] for item in answer["items"]
                                              if position_of(answer, item)["root_id"] == root})
                break
            # Derive the cursor from the contiguous send preview. A moved
            # reply added for display may also be the one lookahead row.
            shown = [row["seq"] for row in replies[:REPLIES] if row["id"] in handed]
            complete = (root in layouts and len(shown) == min(REPLIES, len(replies)) and
                        all(mid in handed for mid in layouts[root][0]))
            dossiers.append({"root_id": root, "message_cursor": None,
                             "view": position_of(answer, handed[root])["view"]})
            if len(shown) < len(replies):
                total = summaries[root]["reply_total"]
                history = {"message_cursor": min(shown) if shown else replies[0]["seq"] + 1,
                           "reply_total": total}
                if dossiers[-1]["view"] == "chat":
                    history["earlier_count"] = total - len(shown)
                # The preview may omit the middle of a long unread run.
                # Keep its size and landing target, never the omitted text.
                if root in followups and followups[root][0] > 3 and sent[root]["id"] in handed:
                    count, (_, first), _ = followups[root]
                    history["new_after_sent"] = {"sent_id": sent[root]["id"], "count": count,
                                                 "first_id": first, "through": replies[0]["seq"]}
                if not complete:
                    dossiers[-1].update(history)
                elif opening_page is not None and layouts[root][0]:
                    # Restore ordinary paging if the expansion is peeled.
                    opening_page.exchanges[root] = (layouts[root][0], history)
            if states:
                dossiers[-1].update(states[root])
        if roots and not dossiers:
            raise Refusal("VIEW_TOO_LARGE", "A dossier preview cannot fit in the bounded response")
        newest = db.execute("SELECT max(m.seq) FROM messages m WHERE m.topic_id=:topic AND " + whispers.VISIBLE,
                            {"topic": topic["id"], "actor": actor}).fetchone()[0]
        unread = answer["oldest_unread"]
        if opening_page is not None and dossiers:
            # Rank and tie are reader-specific. The displayed cards alone
            # cannot reconstruct this snapshot's page boundaries.
            opening_page.cursors = [list(key(row)) for row in roots[:len(dossiers)]]
            first = dossiers[0]["root_id"]
            if members[first]:
                opening_page.before_replies = members[first][0]["seq"] + 1
                opening_page.reply_total = summaries[first]["reply_total"]
        through = list(key(roots[len(dossiers) - 1])) if dossiers else None
        answer.update(topic_id=topic["id"], counts=counts, dossiers=dossiers, newest_seq=newest or 0,
                      unread_dossier_id=StackRoots(db, actor).root(unread["id"]) if unread else None,
                      next_cursor=through if len(dossiers) < len(roots) else None)
        return answer

    def _view_topic_open_dossiers(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        return self._open_dossier_page(db, actor, topic, args)

    def _open_dossier_page(self, db, actor, topic, args):
        from .dossier_feed import OPEN_LIST_SIZE, cursor_key, key, notice_read_counts, open_list_items, page_roots, sleeping_rows

        limit = min(OPEN_LIST_SIZE, _page_size(args))
        before = cursor_key(args.get("cursor"))
        sleeping = [] if before is None else None
        notice_summary = [] if before is None and args.get("include_notices") and not args.get("one_dossier") else None
        context = {}
        roots, counts, _ = page_roots(db, actor, topic, limit, before,
                                     include_kept=True, context=context, binding=self.binding,
                                     collect_open=notice_summary, collect_snoozed=sleeping)
        stars = topic_stars(db, actor, topic["id"], context) if roots else None
        question_counts = {} if args.get("one_dossier") else None
        waits, wakes = self._dossier_list_waits(db, actor, topic, question_counts) if roots or sleeping else ({}, {})
        items = open_list_items(db, actor, topic, roots[:limit], waits, wakes,
                                include_placement=True, include_notices=args.get("include_notices", False),
                                newest_unread=question_counts is not None, stars=stars)
        if question_counts is not None:
            visible = [item for item in items if "placement" in item]
            writing = [{"id": item["root_id"]} for item in visible]
            writing_fields(db, actor, writing, reply_topic=topic["id"])
            for item, source in zip(visible, writing):
                item["reply_draft"] = source["yours"]["reply"]
                if item["root_id"] in question_counts:
                    item["wait_counts"]["questions"] = question_counts[item["root_id"]]
        commit = db.execute("SELECT value FROM metadata WHERE key='commit_seq'").fetchone()[0]
        result = {"instance_id": self.instance_id, "topic_id": topic["id"], "items": items, "counts": counts,
                  "commit_seq": int(commit), "next_cursor": list(key(roots[limit - 1])) if len(roots) > limit else None}
        if sleeping and not topic["archived"] and topic["replaced_by"] is None and self._closed(db, topic["workspace_id"]) is None:
            result["snoozed"] = sleeping_rows(db, actor, topic, sleeping)
        if notice_summary is not None:
            if len(roots) > limit:
                result.update(notice_read_counts(db, actor, topic, notice_summary, waits, wakes,
                                                 moving=args.get("include_moving", False)))
            else:
                visible_notices = [row for row in items if "notice" in row]
                result.update(notice_count=len(visible_notices), notice_unread=sum(row["unread"] for row in visible_notices))
        return result

    def _view_topic_messages(self, db, actor, args, *, dossier_preview_ids=None, dossier_context=None,
                             dossier_layouts=None, opening_budget=None, sent_placement=False, opening_floor=False):
        topic = self._topic(db, actor, args.get("topic_id"))
        # Named messages are read alone: a page's position, size or form would be a second question.
        if args.get("message_ids") is not None and set(args) & {"cursor", "direction", "limit", "items", "audience"}:
            raise Refusal("INVALID_ARGUMENT", "message_ids goes with topic_id alone")
        limit = _page_size(args)
        backwards = args.get("direction", "after") == "before"
        relation, order = ("<", "DESC") if backwards else (">", "ASC")
        cursor = args.get("cursor", 9223372036854775807 if backwards else 0)
        # A reply says whose message it answers, and how that message begins;
        # every message says whether a person or an agent wrote it, and what it carries.
        # Every message reads as its latest words, with their revision and when they were edited, and so does the
        # beginning of the message a reply answers (message_edit.py).
        # The body is read plain, cut and measured here, and only the cut is marked as handed (message_edit.py); the
        # beginning of the message a reply answers is cut and marked by the helper.
        columns = ("m.seq,m.id,m.topic_id,m.author_id,m.writer_id,w.kind AS author_kind," + words("m", plain=True) + " AS body,"
                   + revision("m") + " AS revision," + edited("m") + " AS edited_ms,p.id AS reply_to,m.exchange_id,m.addressees,m.attachments,m.sent_ms,m.intent,m.private_to,"
                   "p.author_id AS reply_to_author,p.sent_ms AS reply_to_sent_ms,pw.kind AS reply_to_author_kind,"
                   "px.message_id IS NOT NULL AS reply_to_withdrawn,"
                   + words("p", chars=120) + " AS reply_to_excerpt,p.private_to AS reply_to_private,"
                   "CASE WHEN p.id IS NOT NULL AND m.quotes<>'[]' THEN "
                   "(SELECT json_extract(q.value,'$.section') FROM json_each(m.quotes) q "
                   "WHERE json_extract(q.value,'$.source.kind')='cover' AND json_extract(q.value,'$.source.id')=m.reply_to "
                   "AND json_type(q.value,'$.section')='text' LIMIT 1) END AS reply_cover_section,"
                   + data_subjects.FEED_SUBJECTS)
        parent = (" JOIN actors w ON w.id=m.author_id LEFT JOIN messages p ON p.id=" + REPLY_TO +
                  " LEFT JOIN actors pw ON pw.id=p.author_id LEFT JOIN message_withdrawals px ON px.message_id=p.id")
        # Every form reads only what the reader may see (whispers.VISIBLE), so a
        # page never stalls on, counts or folds a whisper between others.
        values = {"topic": topic["id"], "actor": actor, "cursor": cursor, "limit": limit + 1}
        dossier = args.get("dossier_id")
        branch = args.get("dossier_branch", dossier)
        exchanges = None
        if dossier_preview_ids is not None:
            records = db.execute("SELECT " + columns + " FROM messages m" + parent +
                                 " WHERE m.id IN (SELECT value FROM json_each(:ids))",
                                 {"ids": _json(dossier_preview_ids), "actor": actor})
            by_id = {record["id"]: record for record in records}
            rows, limit = [by_id[mid] for mid in dossier_preview_ids], len(dossier_preview_ids)
        elif dossier is not None:
            root = self._message_access(db, actor, dossier)
            roots = StackRoots(db, actor)
            if root["topic_id"] != topic["id"] or roots.root(dossier) != dossier:
                raise Refusal("INVALID_ARGUMENT", "Name the canonical root of a dossier in this topic")
            if branch != dossier:
                descendant = self._message_access(db, actor, branch)
                if descendant["topic_id"] != topic["id"] or roots.root(branch) != dossier:
                    raise Refusal("INVALID_ARGUMENT", "The message must belong to the named dossier")
            if args.get("exchanges") or args.get("exchange_layout"):
                dossier_context = {"roots": roots}
                bounds = {}
                ids, exchanges, limit = dossier_exchanges.page(
                    self, db, actor, topic, dossier, args.get("cursor"), limit + 1,
                    layout=args.get("exchange_layout", False), bounds=bounds)
                rows = db.execute("SELECT " + columns + " FROM json_each(:ids) window "
                                  "CROSS JOIN messages m ON m.id=window.value" + parent +
                                  " ORDER BY window.key", {"ids": _json(ids), "actor": actor}).fetchall()
            else:
                # Admit the root even when the newest members fill the rest of
                # the page. Unrelated topic messages never enter the walk.
                before = args.get("cursor")
                rows = db.execute(MEMBERS + " SELECT " + columns + " FROM members"
                                  " JOIN messages m ON m.id=members.id" + parent +
                                  " WHERE :before IS NULL OR (m.id<>:root AND m.seq<:before)"
                                  " ORDER BY (m.id<>:root), m.seq DESC LIMIT :limit",
                                  {"root": branch, "actor": actor, "before": before, "limit": limit + 1}).fetchall()
        elif args.get("message_ids") is not None:
            # Named messages of this topic, in page shape (a page refreshing one it holds, docs/message-edit.md).
            ids = self._named_messages(db, actor, topic, args["message_ids"])
            values.update(("id%d" % n, mid) for n, mid in enumerate(ids))
            rows = db.execute("SELECT " + columns + " FROM messages m" + parent + " WHERE m.topic_id=:topic AND m.id IN (" + ",".join(
                ":id%d" % n for n in range(len(ids))) + ") AND " + whispers.VISIBLE + " ORDER BY m.seq", values).fetchall()
            backwards, limit = False, len(rows)
        elif args.get("items") is not None:
            if args["items"] != "open" or topic["kind"] != "conversation":
                raise Refusal("INVALID_ARGUMENT", "items is \"open\", and only in an outcome's conversation")
            rows = db.execute("SELECT " + columns + " FROM messages m" + parent + " WHERE m.topic_id=:topic AND m.seq" + relation + ":cursor AND "
                              + whispers.VISIBLE + open_items_clause() + " ORDER BY m.seq " + order + " LIMIT :limit", values).fetchall()
        elif args.get("audience", "all") == "reader":
            unaddressed = db.execute("SELECT " + columns + " FROM messages m" + parent + " WHERE m.topic_id=:topic AND m.addressees='[]' AND m.seq" + relation + ":cursor AND " + whispers.VISIBLE + " ORDER BY m.seq " + order + " LIMIT :limit", values).fetchall()
            addressed = db.execute("SELECT " + columns + " FROM message_addressees a JOIN messages m ON m.seq=a.seq" + parent + " WHERE a.topic_id=:topic AND a.actor_id=:actor AND a.seq" + relation + ":cursor AND " + whispers.VISIBLE + " ORDER BY a.seq " + order + " LIMIT :limit", values).fetchall()
            rows = sorted(unaddressed + addressed, key=lambda row: row["seq"], reverse=backwards)[:limit + 1]
        else:
            rows = db.execute("SELECT " + columns + " FROM messages m" + parent + " WHERE m.topic_id=:topic AND m.seq" + relation + ":cursor AND " + whispers.VISIBLE + " ORDER BY m.seq " + order + " LIMIT :limit", values).fetchall()
        human = self._actor_kind(db, actor) == "human"
        items, size, last = [], 1024, None
        wordless = []
        histories = {}
        designs = message_design.latest(db, [row["id"] for row in rows[:limit]]) if human else {}
        for row in rows[:limit]:
            item = dict(row)
            if item["writer_id"] is None:
                del item["writer_id"]
            # A reply says how its parent begins only to a reader who may see the parent.
            hidden = item.pop("reply_to_private") not in (None, actor) and item["reply_to_author"] != actor
            if hidden:
                item["reply_to_author"] = item["reply_to_excerpt"] = None
            # A message its author has open in Edit is held from agents: its item stays, without its words or images,
            # and a reply to it says so in place of its line (docs/message-edit.md).
            item["withheld"] = withheld(item["id"])
            data_subjects.feed_fields(item)
            item["reply_to_withheld"] = not hidden and item["reply_to"] is not None and withheld(item["reply_to"])
            if item["reply_to_withheld"]:
                item["reply_to_excerpt"] = None
            if item["reply_to_author"] is None or item["reply_to_withheld"]:
                for key in ("reply_to_sent_ms", "reply_to_author_kind", "reply_to_withdrawn"):
                    item.pop(key)
            else:
                item["reply_to_withdrawn"] = bool(item["reply_to_withdrawn"])
            for actor_field, history_field in (('author_id', 'author_history'), ('reply_to_author', 'reply_to_author_history')):
                identity = item[actor_field]
                if identity is not None:
                    if identity not in histories:
                        histories[identity] = self._historical_agent(db, identity)
                    if histories[identity] is not None:
                        item[history_field] = histories[identity]
            item['reply_to_removal'] = (removal_value(db, item['reply_to'])
                                        if item['reply_to'] and not hidden and not item['reply_to_withheld'] else None)
            cover_section = item.pop("reply_cover_section")
            if cover_section and not (hidden or item["withheld"] or item["reply_to_withheld"]
                                      or (item["reply_to_removal"] or {}).get("kind") == "unsent"):
                item["reply_cover_section"] = cover_section
            item.update(whispers.whisper_fields(row))
            if not item["whisper"]:
                item.pop("private_to")
            elif item["author_id"] == actor:
                item["no_answer"] = whispers.no_answer(db, item)
            elif item["author_kind"] == "agent" and not item["reply_to"]:
                from .imessage_intake import mark_wake
                mark_wake(db, item, item["body"])
            item["reply_basis"] = None if item["withheld"] else reply_passages.for_reader(self, db, actor, item["id"])
            item["addressees"] = json.loads(item["addressees"])
            item["attachments"] = [] if item["withheld"] else json.loads(item["attachments"])
            whole = item["body"]
            cut = _preview(whole)
            item["preview"] = len(cut.encode("utf-8")) < len(whole.encode("utf-8"))
            item["body"] = mark(item["id"], item["revision"], cut)
            if human and item["preview"] and item["reply_basis"]:
                reply_preview = _reply_words_preview(whole, cut, item["reply_basis"])
                if reply_preview is not None:
                    item["reply_words_preview"] = reply_preview
            # For a person who had read words its agent author has since changed, those within what the card shows,
            # struck through (item 614); measured with the item.
            item["struck"] = None if item["withheld"] else struck(db, actor, item["id"], item["revision"], whole, cut if item["preview"] else None)
            if item["revision"] > 1 and not item["withheld"] and not removal_value(db, item["id"]):
                echoes = edit_echo_summaries(db, item["id"], item["revision"])
                if echoes:
                    item["edit_echo"] = echoes[0]
                if len(echoes) > 1:
                    item["previous_edit_echoes"] = echoes[1:]
            if item["id"] in designs and not item["withheld"]:
                item["design_revision"], item["design"] = designs[item["id"]]
            encoded = len(_json(plain(item)).encode("utf-8")) + 1
            if size + encoded > LIMITS["summary_utf8_bytes"]:
                if args.get("message_ids") is not None:
                    raise Refusal("VIEW_TOO_LARGE", "The named messages cannot fit in one bounded response")
                break
            items.append(item)
            if item["attachments"] and not whole.strip():
                wordless.append(item)
            size += encoded
            last = row["seq"]
        if dossier is not None or dossier_preview_ids is not None:
            items.sort(key=lambda item: item["seq"])
        elif backwards:
            items.reverse()
        outside_authors = outside_records(db, (item["author_id"] for item in items if item["author_kind"] == "agent"))
        for item in items:
            outside = outside_authors.get(item["author_id"])
            if outside is not None:
                item.update(outside=True, outside_owner=outside["owner_label"])
        self._item_fields(db, actor, topic, items)
        self._reaction_fields(db, actor, items)
        self._block_fields(db, items)
        self._withdrawal_fields(db, items)
        self._removal_fields(db, actor, items)
        if self._outside_access is None:
            wiki_done.enrich(db, actor, {item["id"]: item for item in items
                                         if not (item["withheld"] or item["removal"] or item["withdrawal"])})
        self._answered_in_fields(db, actor, items)
        self._mark_message_files(db, actor, items)
        self._question_fields(db, actor, items)
        from .message_edit import edit_ask_fields
        edit_ask_fields(db, items, actor)
        from .ask_choice_views import reply_choice
        for item in items:
            if item["author_id"] == mail_delivery.WATCHER:
                mail_delivery.add_to_read(db, actor, item["id"], item)
            if item["reply_to"] and not (item["withheld"] or item["removal"] or item["whisper"]):
                choice = reply_choice(db, actor, item["id"], item["reply_to"], item["author_id"])
                if choice is not None:
                    item["ask_choice"] = choice
        from .release_cards import enrich
        enrich(db, items)
        reading_fields(db, actor, unread_groups(db, actor, topic["id"]), items, human=human)
        if args.get("read_marks") is True:
            revisions = dict(db.execute(
                "SELECT k.message_id,k.revision FROM json_each(?) page CROSS JOIN message_marks k "
                "ON k.actor_id=? AND k.message_id=page.value",
                (_json([item["id"] for item in items]), actor)))
            for item in items:
                item["mark_revision"] = revisions.get(item["id"], 0)
        # The reader's own private note and saved, unsent reply on each message (docs/topic-reading.md, item 127).
        writing_fields(db, actor, items)
        # What the reader and the topic recorded about each message in its stack (stacks.py).
        act_fields(db, actor, items, batch_roots=dossier_preview_ids is not None, context=dossier_context)
        if args.get("include_dossier_title"):
            # The question can belong to an unnamed dossier beyond the Feed
            # page. Its position already holds this reader's canonical root.
            from .dossier_feed import dossier_openings
            questions = [item for item in items if item["intent"] == "ask" and
                         not (item["withheld"] or item["removal"] or item.get("withdrawal"))]
            positions = {item["stack_position"]["root_id"]: item["stack_position"] for item in questions}
            _, labels = dossier_openings(db, actor, topic, list(positions), positions)
            for item in questions:
                item["dossier_title"] = labels[item["stack_position"]["root_id"]]["title"]
        wordless = [item for item in wordless if not item["removal"] and not (
            item["stack_position"]["root_id"] == item["id"] and item["stack_position"].get("name"))]
        titles = AttachmentTitles(db, (item["attachments"] for item in wordless))
        for item in wordless:
            item.update(titles.fields(topic["workspace_id"], item["author_id"], item["sent_ms"], item["attachments"]))
        for item in items:
            if "design_revision" in item and item["stack_position"]["root_id"] != item["id"]:
                del item["design_revision"], item["design"]
        from .cover_values import payload_images
        payload_images(db, actor, (fields.get("cover") for item in items
                                   for fields in (item["acts"], item["stack_position"])))
        dossier_exchanges.add_labels(db, items)
        if exchanges is not None and args.get("exchange_layout"):
            dossier_exchanges.add_layout_fields(db, items, exchanges)
        elif exchanges is not None:
            dossier_exchanges.add_fields(db, items, exchanges)
        elif dossier_layouts:
            extras = {mid for ids, _ in dossier_layouts.values() for mid in ids}
            for item in items:
                if item["id"] in extras:
                    item["dossier_layout_extra"] = True
            dossier_exchanges.add_feed_fields(self, db, actor, topic, items, dossier_layouts)
        elif (dossier_preview_ids is None and dossier is None and
              (not backwards or args.get("message_ids") is not None) and self._actor_kind(db, actor) == "human"):
            dossier_exchanges.add_feed_fields(self, db, actor, topic, items)
        from .edit_placement import edit_placement_fields
        edit_placement_fields(db, actor, items, dossier_context if dossier_context is not None else {})
        # Whether each of the reader's own messages still waits for a reply (item 475), until the first reply from anyone else.
        awaiting_fields(db, actor, topic, items)
        from .dossier_move import membership_revision
        answer = {"membership_revision": membership_revision(db, topic["id"], actor), "instance_id": self.instance_id, "items": items, "next_cursor": last if len(rows) > len(items) else None,
                  "relevant_versions": {"topic": topic["version"]}, **self._new_line(db, actor, topic["id"])}
        if exchanges is not None and args.get("exchange_layout"):
            # A dossier switched from Cards may not have a count yet. This
            # is the same reader-visible membership already used for paging.
            answer["reply_total"] = bounds["total"]
            # Count from this page's own upper bound. Newer arrivals can
            # change the total without moving anything before this cursor.
            answer["earlier_count"] = bounds["end"] - sum(item["id"] != dossier for item in items)
        if sent_placement and len(rows) > 1:
            # The normal limit+1 lookahead already found the previous visible
            # message. Global sequence numbers alone cannot prove continuity.
            answer["previous"] = {"id": rows[1]["id"], "seq": rows[1]["seq"]}
        if args.get("window_snapshot"):
            from .stacks import _seen_seq
            answer.update(topic_id=topic["id"], topic_title=_topic_display_title(db, actor, topic),
                          newest_seq=_seen_seq(db, actor, topic["id"]))
        # The early body bound cannot account for reaction, removal, reading,
        # private-writing and act fields added afterward. Bound the final plain
        # envelope too, dropping only the far end of this traversal. Markers
        # from dropped rows never reach the shared exposure boundary.
        if dossier_preview_ids is not None:
            # Positions and this summary share one preference read, including
            # on an empty feed. Charge the public fields to the preview budget.
            defaults = dossier_defaults.preferences(db, actor, topic["id"], dossier_context)
            answer.update(dossier_defaults.public(defaults))
        # Size exactly what handover annotates, including a page that mixes
        # measured pictures and removed files.
        if dossier_preview_ids is not None or any(item["attachments"] for item in items):
            media_removal.project(db, items)
        total_budget = min(LIMITS["summary_utf8_bytes"], opening_budget) if opening_budget is not None else LIMITS["summary_utf8_bytes"]
        byte_limit = total_budget - (4096 if dossier_preview_ids is not None else 0)
        try:
            return _bounded_topic_messages(answer, args, byte_limit, named=args.get("message_ids") is not None,
                                           backwards=backwards, dossier=branch, preview_ids=dossier_preview_ids)
        except Refusal as exc:
            # Both encodings leave at most the first root in place before
            # refusing. Only a full opening can replace the 4 KiB estimate
            # with its actual metadata and enforce the exact limit later.
            if not opening_floor or exc.code != "VIEW_TOO_LARGE" or len(items) > 1:
                raise
            return pack_positions(answer, args)

    def _mark_message_files(self, db, actor, items):
        from .file_tags import file_carrier_pairs

        pairs = [(item["id"], attachment["id"]) for item in items for attachment in item["attachments"]]
        visible = file_carrier_pairs(db, actor, pairs)
        for item in items:
            unavailable = [attachment["id"] for attachment in item["attachments"]
                           if (item["id"], attachment["id"]) not in visible]
            if unavailable:
                item["unavailable_file_ids"] = unavailable

    def _named_messages(self, db, actor, topic, ids):
        """The ids topic_messages was asked for, each once: one to 100 messages of this topic the actor can see, or a
        refusal, as stack_positions refuses them. A whisper the actor is not in is refused as an unknown id."""
        if not isinstance(ids, list) or not 1 <= len(ids) <= 100 or any(not isinstance(mid, str) for mid in ids):
            raise Refusal("INVALID_ARGUMENT", "Name one to 100 message ids")
        ids = list(dict.fromkeys(_identifier(mid, "message_id") for mid in ids))
        for mid in ids:
            # Reach first, as stack_positions does: a message the actor cannot read, wherever it is, is refused
            # exactly as an unknown id, so its existence and its topic never show.
            row = self._message_access(db, actor, mid)
            if row["topic_id"] != topic["id"]:
                raise Refusal("INVALID_ARGUMENT", "Messages must be in the named topic")
        return ids

    def _view_topic_links(self, db, actor, args):
        from .message_links import link_page

        topic = self._topic(db, actor, args.get("topic_id"))
        return link_page(self, db, actor, topic["id"], _page_size(args), args.get("cursor"))

    def _view_topic_images(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        limit = args.get("limit", 24)
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 50:
            raise Refusal("INVALID_ARGUMENT", "Invalid image count")
        include_pdfs = args.get("include_pdfs", False)
        if type(include_pdfs) is not bool:
            raise Refusal("INVALID_ARGUMENT", "include_pdfs is true or false")
        include_files = args.get("include_files", False)
        if type(include_files) is not bool or include_files and limit > 24:
            raise Refusal("INVALID_ARGUMENT", "The Files rail reads at most 24 files")
        topics = [topic]
        if not include_files and topic["kind"] != "conversation":
            conversation = db.execute("SELECT id FROM topics WHERE workspace_id=? AND kind='conversation'", (topic["workspace_id"],)).fetchone()
            if conversation:
                try:
                    topics.append(self._topic(db, actor, conversation["id"]))
                except Refusal:
                    pass
        found = []
        for place in topics:
            # The Files rail only paints the requested topic. PDFs in another
            # scope must not spend that topic's share of the result limit.
            pdfs_here = include_files or include_pdfs and place["id"] == topic["id"]
            # Each topic's newest messages only, through the (topic_id, seq)
            # index: the window bounds the read however long the topic is.
            rows = db.execute("SELECT m.seq,m.id,m.topic_id,m.author_id,m.sent_ms,m.attachments FROM "
                              "(SELECT m.seq,m.id,m.topic_id,m.author_id,m.sent_ms,m.attachments FROM messages m WHERE m.topic_id=:topic AND " + whispers.VISIBLE + " ORDER BY m.seq DESC LIMIT :window) m "
                              "WHERE (:files OR m.attachments<>'[]') ORDER BY m.seq DESC",
                              {"topic": place["id"], "actor": actor, "window": IMAGE_WINDOW, "files": include_files}).fetchall()
            for index, row in enumerate(rows):
                if row["attachments"] == "[]":
                    continue
                # A held message's images are left out for agents, as its words are (docs/message-edit.md).
                if withheld(row["id"]):
                    continue
                for attachment in json.loads(row["attachments"]):
                    content_type = attachment.get("content_type")
                    download = include_files and index < LIMITS["page_default"] and not attachment.get("inline") and content_type != "application/pdf"
                    if (download or (attachment.get("inline") is True and content_type in IMAGE_TYPES)
                            or (pdfs_here and content_type == "application/pdf")):
                        item = {"source_ref": {"kind": "message", "id": row["id"]}, "topic_id": row["topic_id"],
                                "author_id": row["author_id"], "sent_ms": row["sent_ms"], "attachment": attachment}
                        if download:
                            item["download"] = True
                        found.append((row["seq"], item))
        from .file_tags import file_carrier_pairs
        visible = file_carrier_pairs(db, actor, [
            (item["source_ref"]["id"], item["attachment"]["id"]) for _, item in found
        ])
        items, seen = [], set()
        # The Files rail belongs to the requested topic. Its results use
        # topic-local identity and eligible carriers. The writing picker
        # still draws from both topics and deduplicates the image itself.
        found.sort(key=lambda pair: (include_pdfs and pair[1]["topic_id"] != topic["id"], -pair[0]))
        for _, item in found:
            media = item["attachment"]["id"]
            ident = (item["topic_id"], media) if include_pdfs else media
            carrier = (item["source_ref"]["id"], media)
            if ident in seen or carrier not in visible:
                continue
            seen.add(ident)
            items.append(item)
            if not include_files and len(items) == limit:
                break
        if include_files:
            # Keep the thumbnail window's sequence boundary before merging downloads.
            thumbnails = [item for item in items if not item.get("download")][:limit]
            downloads = [item for item in items if item.get("download")]
            items = sorted(thumbnails + downloads, key=lambda item: -item["sent_ms"])[:limit]
        answer = {"instance_id": self.instance_id, "topic_id": topic["id"], "items": items,
                  "topics": [place["id"] for place in topics], "window": IMAGE_WINDOW}
        if include_files:
            image_dimensions.measure_page(db, items)
            size = len(_json(answer).encode("utf-8"))
            while items and size > LIMITS["summary_utf8_bytes"]:
                size -= len(_json(items.pop()).encode("utf-8")) + bool(items)
        return answer

    def _effective_reasons(self, db, delivery):
        rows = db.execute("SELECT r.reason,r.participant_epoch,p.active,p.epoch FROM delivery_reasons r LEFT JOIN topic_participants p ON p.topic_id=r.topic_id AND p.actor_id=? WHERE r.delivery_id=? ORDER BY r.reason", (delivery["recipient_id"], delivery["id"])).fetchall()
        return [r["reason"] for r in rows if r["reason"] != "subscription" or delivery["state"] != "pending" or (r["active"] and r["epoch"] == r["participant_epoch"])]
