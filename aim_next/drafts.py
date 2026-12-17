from __future__ import annotations

import json
import uuid
from .reply_intent import DEFAULT_REPLY
from . import delegation
from .authority import AuthorityError

from .contract import LIMITS, Refusal, _body, _identifier, _json, _page_size, _revision
from .conversation import INTENT_REQUIRED
from .data_subjects import DATA_DRAFT_KINDS, check_subject
from . import addressing, message_design, reply_draft_history, reply_passages, whispers
from .root_posts import reason
from .topic_reading import DISCARDED_COUNT, DISCARDED_OPS, DISCARDED_SAVED, SENT_MESSAGE, writing_version


DRAFT_SCHEMA = [
    "CREATE TABLE drafts (id TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES actors(id), source_key TEXT NOT NULL, topic_id TEXT NOT NULL, revision INTEGER NOT NULL, generation TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(actor_id,id), UNIQUE(actor_id,source_key,topic_id))",
    "CREATE TABLE notes (id TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES actors(id), source_key TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(actor_id,id), UNIQUE(actor_id,source_key))",
    "CREATE TABLE submissions (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES actors(id), source_key TEXT NOT NULL, topic_id TEXT NOT NULL, prepare_operation_id TEXT NOT NULL, send_operation_id TEXT NOT NULL, send_kind TEXT NOT NULL, authority_id TEXT NOT NULL, authority_epoch TEXT NOT NULL, metadata TEXT NOT NULL, snapshot TEXT NOT NULL, UNIQUE(actor_id,id), UNIQUE(actor_id,send_operation_id))",
    "CREATE INDEX actor_submissions ON submissions(actor_id,seq)",
    "CREATE INDEX editor_submissions ON submissions(actor_id,source_key,topic_id,seq)",
    "CREATE TRIGGER immutable_submissions_update BEFORE UPDATE ON submissions BEGIN SELECT RAISE(ABORT, 'immutable submission'); END",
    "CREATE TRIGGER immutable_submissions_delete BEFORE DELETE ON submissions BEGIN SELECT RAISE(ABORT, 'immutable submission'); END",
]

MOVED_REPLY_DRAFTS = (
    "SELECT d.actor_id,d.id,d.revision FROM json_each(:people) p CROSS JOIN json_each(:keys) k "
    "CROSS JOIN drafts d ON d.actor_id=p.value AND d.source_key=k.value AND d.topic_id=:source "
    "WHERE NOT EXISTS (SELECT 1 FROM drafts taken WHERE taken.actor_id=d.actor_id "
    "AND taken.source_key=d.source_key AND taken.topic_id=:destination)"
)


# Until item 281 the page showed writing that names one agent in a topic, with no choice of the person's, as a
# Whisper, and sent it so; since, a new message starts as a Tell (docs/whispers.md). Every draft saved since carries
# TELL_FIRST, so a draft saved before keeps the Whisper it showed: _as_shown reads it, and prepares it, as one.
TELL_FIRST = "tell_first"

# A reply set aside (item 548, docs/replies-in-doubt.md): the submissions table
# is immutable, so the person's own committed submission.set_aside operations
# record it, the latest of them saying whether it is aside now and whether its
# words went back into the writing. Their ids begin with ASIDE_PREFIX, the
# submission id and ":", so a read finds them through the operations key alone,
# however long the person's history.
ASIDE_PREFIX = "aside:"
ASIDE_LATEST = ("(SELECT a.outcome FROM operations a WHERE a.actor_id=s.actor_id"
                " AND a.id>='" + ASIDE_PREFIX + "'||s.id||':' AND a.id<'" + ASIDE_PREFIX + "'||s.id||';'"
                " AND a.kind='submission.set_aside' AND json_extract(a.outcome,'$.status')='committed'"
                " AND json_extract(a.outcome,'$.result.submission_id')=s.id ORDER BY a.rowid DESC LIMIT 1)")
ASIDE = "COALESCE(json_extract(" + ASIDE_LATEST + ",'$.result.aside'),0)"
NOT_SENT = "(o.outcome IS NULL OR json_extract(o.outcome,'$.status')<>'committed')"
DISCARDED_PREFIX = "discarded:"
DISCARDED_DOSSIER = "json_type(o.outcome,'$.result.discarded_dossier_draft')='object'"


def _distinct_reply(writing, *versions):
    def contents(value):
        return (value.get("body", ""), value.get("attachments", []), value.get("quotes", []),
                value.get("wiki_subject"))
    current = contents(writing)
    return any(current) and all(current != contents(version) for version in versions if version is not None)


def _reply_attachment_ids(writing):
    return dict(writing, attachments=[ref["id"] for ref in writing.get("attachments", [])])


def _source_key(ref):
    if not isinstance(ref, dict):
        raise Refusal("INVALID_ARGUMENT", "A source reference is required")
    if ref.get("kind") in ("topic", *DATA_DRAFT_KINDS) and set(ref) != {"kind", "id"}:
        raise Refusal("INVALID_ARGUMENT", "A composer reference contains only kind and id")
    return _json([_identifier(ref.get("kind")), _identifier(ref.get("id"))])


def _holds_writing(payload):
    return bool(payload.get("body") or payload.get("attachments") or payload.get("quotes") or payload.get("addressees") or payload.get("wiki_subject") or payload.get("pencil_destination") or
                any(payload.get(name) is not None for name in ("reply_to", "exchange_id", "opening", "divergence_reason")))


def _topic_composition(ref, topic_id):
    # This is a private editor identity, not a quotable content source.
    if ref["kind"] != "topic":
        return False
    if ref["id"] != _identifier(topic_id, "topic_id"):
        raise Refusal("INVALID_ARGUMENT", "The topic composer must keep its own destination")
    return True


def _check_topic_composition(writing):
    if any(name in writing for name in ("opening", "reply_to", "exchange_id")) or writing["quotes"]:
        raise Refusal("INVALID_ARGUMENT", "A topic composer starts a source-free message")


class Drafts:
    def _move_reply_drafts(self, db, source, destination, message_ids, readers):
        keys = [_source_key({"kind": "message", "id": message_id}) for message_id in message_ids]
        rows = db.execute(MOVED_REPLY_DRAFTS, {
            "people": _json(sorted(readers)), "keys": _json(keys),
            "source": source, "destination": destination,
        }).fetchall()
        for row in rows:
            db.execute("UPDATE drafts SET topic_id=?,revision=revision+1 WHERE actor_id=? AND id=?",
                       (destination, row["actor_id"], row["id"]))
            self._change(db, "actor", row["actor_id"], "draft", row["id"], row["revision"] + 1)

    def _tell_writing(self, db, actor, ref, *, pending_version=0):
        """The person's private writing on a message changed: their own changes say so, keyed by the message, so a
        page showing its card reads whether it now has their note or saved reply (docs/topic-reading.md, item 127)."""
        if isinstance(ref, dict) and ref.get("kind") == "message":
            self._change(db, "actor", actor, "yours", ref["id"], writing_version(db, actor, ref["id"]) + pending_version)

    def _as_shown(self, db, actor, topic_id, payload):
        """A draft's writing as its person last saw it: one saved before TELL_FIRST that names exactly one agent in a
        topic, by its addressees or its leading @names, and says neither whisper, ask nor tell, is their Whisper."""
        writing = dict(payload)
        # An earlier page could save Whisper with its only recipient carried
        # in a leading @name. Preserve that recipient when reopening the draft.
        if writing.get("whisper") is True and not writing.get("addressees") and "mention_exclusions" not in writing:
            names = addressing.leading_names(writing.get("body") or "", addressing.topic_members(db, topic_id, actor))
            if len(names) == 1:
                writing["addressees"] = names
        if (writing.pop(TELL_FIRST, False) or writing.get("whisper") is not None or writing.get("intent") is not None
                or writing.get("opening") is not None or (writing.get("source_ref") or {}).get("kind") == "new_topic"):
            return writing
        place = db.execute("SELECT kind FROM topics WHERE id=?", (topic_id,)).fetchone()
        if place is None or place["kind"] != "topic" or whispers.actor_kind(db, actor) != "human":
            return writing
        names = addressing.leading_names(writing.get("body") or "", addressing.topic_members(db, topic_id, actor))
        names = names or writing.get("addressees", [])
        if len(names) == 1 and whispers.actor_kind(db, names[0]) == "agent":
            writing["whisper"] = True
            writing["addressees"] = names
        return writing

    def _check_send_reservation(self, db, actor, envelope, *, delegated=None):
        operation = envelope['operation_id']
        stored_op = delegation.storage_id(delegated.writer if delegated is not None else None, operation)
        owner = delegated.writer if delegated is not None else actor
        row = db.execute("SELECT id,topic_id,send_kind,send_operation_id,authority_id,authority_epoch,metadata FROM submissions WHERE actor_id=? AND send_operation_id=?",
                         (owner, stored_op)).fetchone()
        if not row and envelope["kind"] in ("message.send", "topic.create_and_send"):
            submission_id = envelope.get("args", {}).get("submission_id")
            if isinstance(submission_id, str):
                row = db.execute("SELECT id,topic_id,send_kind,send_operation_id,authority_id,authority_epoch,metadata FROM submissions WHERE actor_id=? AND id=?", (owner, submission_id)).fetchone()
        if row and envelope["expected"]["authority"] != {"authority_id": row["authority_id"], "authority_epoch": row["authority_epoch"]}:
            raise AuthorityError("AUTHORITY_CHANGED", "This prepared act belongs to an earlier authority epoch; reconcile its original operation")
        if row and (stored_op != row["send_operation_id"] or envelope["kind"] != row["send_kind"] or
                    envelope.get("target", {}) != {"topic_id": row["topic_id"]} or
                    envelope.get("args", {}) != {"submission_id": row["id"]} or
                    set(envelope["expected"]) != {"authority"}):
            raise Refusal("OPERATION_PAYLOAD_MISMATCH", "This operation is reserved for its exact prepared send")
        if row:
            delegation.check_prepared_send(db, actor, row, operation, delegated)

    def _validate_source_ref(self, db, actor, ref, topic_id=None):
        key = _source_key(ref)
        if ref["kind"] == "new_topic":
            self._workspace(db, actor, ref.get("workspace_id"))
        elif ref["kind"] == "topic":
            self._topic(db, actor, ref["id"])
        elif ref["kind"] in DATA_DRAFT_KINDS:
            if topic_id is None:
                raise Refusal("INVALID_SOURCE", "A data draft needs its subject’s topic")
            check_subject(db, actor, self._topic(db, actor, topic_id), ref["kind"], ref["id"])
        elif ref["kind"] == "message":
            self._message_access(db, actor, ref.get("id"))
        else:
            self._source(db, actor, ref)
        return key

    def _keeps_source(self, db, actor, stored, ref):
        # Writing keeps the exact Notebook revision it was written against. A
        # slot with nothing in it, as a sent reply leaves its place, holds no
        # such claim: its next writing is about the revision the person reads.
        if stored["source_ref"] == ref:
            return True
        if stored["source_ref"].get("kind") != "memory" or ref.get("kind") != "memory" or _holds_writing(stored):
            return False
        self._validate_source_ref(db, actor, ref)
        return True

    def _writing(self, args, *, mail=False):
        result = {"body": _body(args.get("body", ""))}
        for name in ("attachments", "quotes", "addressees"):
            value = args.get(name, [])
            if not isinstance(value, list):
                raise Refusal("INVALID_ARGUMENT", "%s must be a list" % name)
            result[name] = value
        if not mail and len(result["attachments"]) > LIMITS["attachment_count"]:
            raise Refusal("TOO_MANY_ATTACHMENTS", "Attachment count exceeds the limit")
        if len(result["addressees"]) > LIMITS["recipients"]:
            raise Refusal("TOO_MANY_RECIPIENTS", "Explicit recipients exceed the limit")
        for recipient in result["addressees"]:
            _identifier(recipient, "addressee")
        result["addressees"] = list(dict.fromkeys(result["addressees"]))
        for name in ("reply_to", "exchange_id", "caret", "opening", "intent", "whisper", "part", "ask_wait", "reply_passage", "reply_without_quote", "no_tldr"):
            if name in args:
                result[name] = args[name]
        exclusions = args.get("mention_exclusions")
        if exclusions is not None:
            if isinstance(exclusions, list) and len(exclusions) <= LIMITS["workspace_members"] + LIMITS["topic_participants"]:
                result["mention_exclusions"] = list(dict.fromkeys(_identifier(name, "excluded mention") for name in exclusions))
            else:
                raise Refusal("INVALID_ARGUMENT", "Give the excluded mention names")
        wiki_subject = args.get("wiki_subject")
        if wiki_subject is not None:
            if not isinstance(wiki_subject, dict) or set(wiki_subject) not in ({"wiki_id"}, {"wiki_id", "page_id"}):
                raise Refusal("INVALID_ARGUMENT", "Give the Wiki, or the Wiki and page, for this message")
            result["wiki_subject"] = {key: _identifier(value, key) for key, value in wiki_subject.items()}
        if "divergence_reason" in args:
            result["divergence_reason"] = reason(args["divergence_reason"])
        whispers.whispering(result)
        # Whether a message to someone asks or tells; none means the sender has not said.
        if result.get("intent") not in (None, "ask", "tell", DEFAULT_REPLY):
            raise Refusal("INVALID_ARGUMENT", "A message asks or tells")
        return result

    def _command_draft_save(self, db, actor, envelope):
        args, target = envelope.get("args", {}), envelope.get("target", {})
        draft_id = _identifier(target.get("draft_id"), "draft_id")
        ref = args.get("source_ref")
        source_key = _source_key(ref)
        topic_id = _identifier(args.get("topic_id"), "topic_id")
        topic_composition = _topic_composition(ref, topic_id)
        generation = _identifier(args.get("generation"), "generation")
        row = db.execute("SELECT * FROM drafts WHERE actor_id=? AND id=?", (actor, draft_id)).fetchone()
        if row is None or ref["kind"] in DATA_DRAFT_KINDS:
            self._validate_source_ref(db, actor, ref, topic_id)
            if ref["kind"] not in ("new_topic", "topic", *DATA_DRAFT_KINDS):
                self._topic(db, actor, topic_id)
        revision = row["revision"] if row else 0
        _revision(envelope.get("expected", {}), "draft_revision", revision)
        if row is None:
            occupied = db.execute("SELECT revision FROM drafts WHERE actor_id=? AND source_key=? AND topic_id=?", (actor, source_key, topic_id)).fetchone()
            if occupied:
                raise Refusal("REVISION_CONFLICT", "This editor already has a draft; reopen its existing identity", {"draft_revision": occupied["revision"]})
        if row and (row["source_key"] != source_key or row["topic_id"] != topic_id or row["generation"] != generation or
                    not self._keeps_source(db, actor, json.loads(row["payload"]), ref)):
            raise Refusal("REVISION_CONFLICT", "The draft source or generation has changed")
        payload = self._writing(args)
        destination = args.get("pencil_destination")
        if destination is not None:
            if (not topic_composition or not isinstance(destination, dict) or
                    set(destination) != {"kind", "topicId", "workspaceId", "outcome", "topic"} or
                    destination["kind"] not in ("topic", "outcome") or
                    any(not isinstance(destination[name], str) or not 1 <= len(destination[name]) <= 512
                        for name in ("outcome", "topic"))):
                raise Refusal("INVALID_ARGUMENT", "Choose a topic or Conversation for the pencil draft")
            _identifier(destination["topicId"], "destination topic")
            _identifier(destination["workspaceId"], "destination outcome")
            payload["pencil_destination"] = destination
        if "wiki_subject" in payload and not topic_composition:
            raise Refusal("INVALID_ARGUMENT", "Open the topic composer to write about a Wiki page")
        if topic_composition or ref["kind"] in DATA_DRAFT_KINDS:
            _check_topic_composition(payload)
        # Writing that opens a topic is never a whisper, whatever its source.
        if ref["kind"] == "new_topic" or payload.get("opening") is not None:
            whispers.refuse_opening(payload)
        payload["attachments"] = self._attachment_refs(db, actor, payload["attachments"])
        payload["source_ref"] = ref
        payload[TELL_FIRST] = True
        if row:
            db.execute("UPDATE drafts SET revision=?,payload=? WHERE actor_id=? AND id=?", (revision + 1, _json(payload), actor, draft_id))
        else:
            db.execute("INSERT INTO drafts VALUES (?,?,?,?,?,?,?)",
                       (draft_id, actor, source_key, topic_id, 1, generation, _json(payload)))
        self._change(db, "actor", actor, "draft", draft_id, revision + 1)
        self._tell_writing(db, actor, ref)
        return {"draft_id": draft_id, "draft_revision": revision + 1, "generation": generation}, [
            {"kind": "draft", "id": draft_id, "version": revision + 1}]

    def _command_note_save(self, db, actor, envelope):
        args = envelope.get("args", {})
        note_id = _identifier(envelope.get("target", {}).get("note_id"), "note_id")
        ref = args.get("source_ref")
        key = _source_key(ref)
        if ref["kind"] == "topic":
            raise Refusal("INVALID_SOURCE", "A topic composer has no source for a private note")
        row = db.execute("SELECT * FROM notes WHERE actor_id=? AND id=?", (actor, note_id)).fetchone()
        if row is None:
            self._validate_source_ref(db, actor, ref)
        revision = row["revision"] if row else 0
        _revision(envelope.get("expected", {}), "note_revision", revision)
        if row is None:
            occupied = db.execute("SELECT revision FROM notes WHERE actor_id=? AND source_key=?", (actor, key)).fetchone()
            if occupied:
                raise Refusal("REVISION_CONFLICT", "This source already has a private note", {"note_revision": occupied["revision"]})
        if row and (row["source_key"] != key or not self._keeps_source(db, actor, json.loads(row["payload"]), ref)):
            raise Refusal("REVISION_CONFLICT", "An existing note retains its source revision")
        payload = {"source_ref": ref, "body": _body(args.get("body", "")), "caret": args.get("caret")}
        if row:
            db.execute("UPDATE notes SET revision=?,payload=? WHERE actor_id=? AND id=?", (revision + 1, _json(payload), actor, note_id))
        else:
            db.execute("INSERT INTO notes VALUES (?,?,?,?,?)", (note_id, actor, key, 1, _json(payload)))
        self._change(db, "actor", actor, "note", note_id, revision + 1)
        self._tell_writing(db, actor, ref)
        return {"note_id": note_id, "note_revision": revision + 1}, [{"kind": "note", "id": note_id, "version": revision + 1}]

    def _command_submission_prepare(self, db, actor, envelope):
        args = envelope.get("args", {})
        _identifier(args.get("draft_id"), "draft_id")
        act = delegation.current_act.get()
        writer = act.writer if act is not None else actor
        visible = "reply_through" in envelope["expected"]
        if visible != ("visible_reply" in args):
            raise Refusal("INVALID_ARGUMENT", "Visible reply writing needs its source's submission sequence")
        discarded = previous_reply = dossier_cycle = None
        if visible:
            if act is not None or self._actor(db, actor)["kind"] != "human":
                raise Refusal("FORBIDDEN", "Visible reply preparation belongs to the person sending")
            row, snapshot, discarded, reply_through, previous_reply, dossier_cycle = self._prepare_visible_reply(db, actor, envelope)
        else:
            row = db.execute("SELECT * FROM drafts WHERE id=? AND actor_id=?", (args["draft_id"], writer)).fetchone()
            if not row:
                raise Refusal("FORBIDDEN", "No private draft for this actor")
            _revision(envelope["expected"], "draft_revision", row["revision"])
            if envelope["target"].get("topic_id") != row["topic_id"]:
                raise Refusal("INVALID_ARGUMENT", "The prepared destination must match the saved draft")
            snapshot = self._as_shown(db, writer, row["topic_id"], json.loads(row["payload"]))
            if snapshot["source_ref"]["kind"] == "topic":
                latest = self._latest_dossier_submission(db, writer, row["source_key"], row["topic_id"])
                if latest and latest["status"] is None and not latest["aside"] and latest["visible"]:
                    raise Refusal("REPLY_ALREADY_PREPARED", "Another device is already sending this open draft")
        if snapshot.get("pencil_destination") is not None:
            raise Refusal("INVALID_ARGUMENT", "Send to the selected destination or clear it in the pencil. Your draft is kept.")
        source = snapshot["source_ref"]
        if source["kind"] in DATA_DRAFT_KINDS:
            self._validate_source_ref(db, writer, source, row["topic_id"])
        if act is not None:
            self._refuse_if_closed(db, actor, act.workspace)
            self._resolve_reply(db, snapshot, row["topic_id"])
            delegation.check_writing(self, db, actor, self._topic(db, writer, row["topic_id"]), snapshot)
        # The already selected snapshot is the act. A legacy caller can echo
        # the saved version but cannot override it with top-level fields.
        for name in ("body", "attachments", "quotes", "addressees", "mention_exclusions", "reply_to", "exchange_id", "opening", "intent", "whisper", "part", "ask_wait", "reply_passage", "reply_without_quote", "no_tldr", "divergence_reason", "wiki_subject"):
            if name in args and args[name] != snapshot.get(name):
                raise Refusal("REVISION_CONFLICT", "Save this exact writing before preparing it")
        kept = None
        if "agent_page_addressee" in args:
            kept = _identifier(args["agent_page_addressee"], "agent_page_addressee")
            if (act is not None or self._actor_kind(db, actor) != "human"
                    or not _topic_composition(snapshot["source_ref"], row["topic_id"]) or snapshot.get("whisper")
                    or kept not in snapshot["addressees"]):
                raise Refusal("INVALID_ARGUMENT", "An agent-page send keeps an agent named in its topic draft")
            _check_topic_composition(snapshot)
            topic = self._topic(db, actor, row["topic_id"])
            agent = self._team_card_members(db, actor, topic["workspace_id"], [kept])[0]
            if not agent["enabled"] or agent["seat_state"] not in (None, "ready"):
                raise Refusal("FORBIDDEN", "This agent is no longer addressable from the topic")
        # Resolve prose names when the writing freezes. A new topic's
        # opening names its people as it is made.
        if "opening" not in snapshot:
            snapshot["addressees"] = addressing.addressed(db, row["topic_id"], actor, snapshot)
        if kept is not None:
            snapshot["addressees"] = [kept, *(name for name in snapshot["addressees"] if name != kept)]
        if "whisper_addressee" in args:
            shown = _identifier(args["whisper_addressee"], "whisper_addressee")
            if snapshot.get("whisper") is not True or snapshot["addressees"] != [shown]:
                raise Refusal("WHISPER_RECIPIENT_CHANGED", "The whisper recipient changed. Review who will receive it before sending.")
        if args.get("design") is not None:
            design = message_design.validated(args["design"])
            resolved = dict(snapshot)
            self._resolve_reply(db, resolved, row["topic_id"])
            topic_kind = "topic" if "opening" in snapshot else self._topic(db, actor, row["topic_id"])["kind"]
            message_design.require_opening(topic_kind, reply=bool(resolved.get("reply_to")),
                                           private=whispers.whispering(snapshot), delegated=act is not None)
            snapshot["design"] = design
        # A message to someone says whether it asks or tells; a person's that
        # says neither is a tell, frozen as one. An agent's is refused here, so
        # the writing stays in its draft to be corrected; frozen without it, it
        # could only be refused at its send.
        default_reply = snapshot.get("intent") == DEFAULT_REPLY
        if default_reply:
            self._resolve_reply(db, snapshot, row["topic_id"])
        intent = self._intent(db, actor, snapshot)
        if snapshot.get("addressees") and intent is None and not whispers.whispering(snapshot):
            raise Refusal("INTENT_REQUIRED", INTENT_REQUIRED)
        if not default_reply and intent is not None:
            snapshot["intent"] = intent
        if self._actor(db, writer)["kind"] == "agent":
            self._resolve_reply(db, snapshot, row["topic_id"])
            parent = None
            if snapshot.get("reply_to"):
                self._topic(db, writer, row["topic_id"])
                parent = self._message_access(db, writer, snapshot["reply_to"])
                if parent["topic_id"] != row["topic_id"]:
                    raise Refusal("INVALID_REPLY", "Reply context must belong to the destination topic")
            whispers.check_publish(db, actor, snapshot, parent)
            reply_passages.validate(self, db, writer, snapshot)
        if "cover_check" in args:
            from .cover_trial import check_values
            check_values(args["cover_check"])
            if (writer != actor or self._actor_kind(db, actor) != "agent" or "opening" in snapshot
                    or snapshot.get("whisper")):
                raise Refusal("INVALID_ARGUMENT", "A cover check belongs to an enrolled agent's public reply")
            self._resolve_reply(db, snapshot, row["topic_id"])
            if not snapshot.get("reply_to"):
                raise Refusal("INVALID_ARGUMENT", "A cover check needs a public reply target")
            snapshot["cover_check"] = args["cover_check"]
        snapshot["attachments"] = self._attachment_refs(db, writer, snapshot["attachments"], ready=True)
        if previous_reply is not None and not _distinct_reply(
                _reply_attachment_ids(snapshot), _reply_attachment_ids(previous_reply)):
            raise Refusal("REPLY_ALREADY_PREPARED", "Another device already prepared this open reply",
                          {"reply_through": reply_through})
        submission_id = _identifier(args.get("submission_id"), "submission_id")
        send_op = _identifier(args.get("send_operation_id"), "send_operation_id")
        if db.execute("SELECT 1 FROM submissions WHERE actor_id=? AND id=?", (writer, submission_id)).fetchone():
            raise Refusal("REVISION_CONFLICT", "This submission identity already holds another frozen act")
        if send_op == envelope["operation_id"] or delegation.future_id_taken(db, writer, send_op):
            raise Refusal("SEND_ID_UNAVAILABLE", "The future send needs an unused operation identity", recorded=False)
        snapshot.update(id=submission_id, topic_id=row["topic_id"], draft_id=row["id"],
                        draft_revision=row["revision"], draft_generation=row["generation"],
                        prepare_operation_id=envelope["operation_id"], send_operation_id=send_op,
                        authority=dict(envelope["expected"]["authority"]))
        metadata = {k: snapshot[k] for k in ("id", "source_ref", "topic_id", "draft_id", "draft_revision", "draft_generation", "prepare_operation_id", "send_operation_id", "authority")}
        if visible:
            metadata["reply_through"] = reply_through
        if dossier_cycle is not None:
            metadata["dossier_cycle"] = dossier_cycle
        if discarded is not None:
            metadata["discarded_reply"] = discarded
        if act is not None:
            delegation.reserve_send(db, act, submission_id, send_op)
            metadata['delegated_send'] = list(act)
        archive_confirmed = envelope["expected"].get("reply_archive_confirmed")
        if archive_confirmed is not None and snapshot["source_ref"]["kind"] == "message":
            metadata["reply_archive_confirmed"] = archive_confirmed
        send_kind = "topic.create_and_send" if "opening" in snapshot else "message.send"
        journal_writer = act.writer if act is not None else None
        stored_prepare = delegation.storage_id(journal_writer, envelope['operation_id'])
        stored_send = delegation.storage_id(journal_writer, send_op)
        seq = db.execute("INSERT INTO submissions(id,actor_id,source_key,topic_id,prepare_operation_id,send_operation_id,send_kind,authority_id,authority_epoch,metadata,snapshot) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                         (submission_id, writer, row["source_key"], row["topic_id"], stored_prepare, stored_send, send_kind,
                          snapshot["authority"]["authority_id"], snapshot["authority"]["authority_epoch"], _json(metadata), _json(snapshot))).lastrowid
        successor_identity = {key: row[key] for key in ("id", "revision", "generation")}
        affected = [{"kind": "submission", "id": submission_id, "version": 1}]
        if dossier_cycle is None:
            successor_identity = self._clear_draft(db, writer, row, snapshot["source_ref"])
            affected.insert(0, {"kind": "draft", "id": row["id"], "version": successor_identity["revision"]})
        self._change(db, "actor", writer, "submission", submission_id, 1)
        self._tell_writing(db, writer, snapshot["source_ref"])
        # seq places the reply in its source's list of replies (see _view_submissions).
        if visible:
            successor_identity["reply_through"] = seq
        return {"submission_id": submission_id, "send_operation_id": send_op, "phase": "prepared", "seq": seq,
                "draft_id": row["id"], "draft_revision": row["revision"],
                **({"draft_generation": row["generation"]} if visible else {}),
                "next_draft": successor_identity}, affected

    def _pencil_post_draft(self, db, actor, identity, destination, snapshot):
        row = db.execute("SELECT * FROM drafts WHERE actor_id=? AND id=?", (actor, identity["id"])).fetchone()
        if row is None or (row["revision"], row["generation"]) != (identity["revision"], identity["generation"]):
            raise Refusal("PENCIL_DRAFT_CHANGED", "This draft changed. Reopen the pencil to check your saved writing.")
        saved = json.loads(row["payload"])
        target = saved.get("pencil_destination")
        if (not target or target["topicId"] != destination["id"] or target["workspaceId"] != destination["workspace_id"]
                or saved.get("whisper") or saved.get("wiki_subject")
                or saved["body"] != snapshot["body"] or saved["quotes"] != snapshot["quotes"]
                or saved["attachments"] != self._attachment_refs(db, actor, snapshot["attachments"])):
            raise Refusal("PENCIL_DRAFT_CHANGED", "The writing or its destination changed. Reopen the pencil to check your saved writing.")
        latest = self._latest_dossier_submission(db, actor, row["source_key"], row["topic_id"])
        if latest and latest["status"] is None and not latest["aside"] and latest["visible"]:
            raise Refusal("REPLY_ALREADY_PREPARED", "Another device is already sending this open draft")
        return row, saved["source_ref"]

    def _clear_draft(self, db, actor, row, ref):
        generation, revision = "g-" + uuid.uuid4().hex, row["revision"] + 1
        successor = {"source_ref": ref, "body": "", "attachments": [], "quotes": [], "addressees": [], TELL_FIRST: True}
        draft_id = row["id"]
        if row["revision"] == 0:
            if db.execute("SELECT 1 FROM drafts WHERE actor_id=? AND id=?", (actor, draft_id)).fetchone():
                draft_id = "draft-" + uuid.uuid4().hex
            db.execute("INSERT INTO drafts VALUES (?,?,?,?,?,?,?)",
                       (draft_id, actor, row["source_key"], row["topic_id"], revision, generation, _json(successor)))
        else:
            db.execute("UPDATE drafts SET revision=?,generation=?,payload=? WHERE actor_id=? AND id=?",
                       (revision, generation, _json(successor), actor, draft_id))
        self._change(db, "actor", actor, "draft", draft_id, revision)
        return {"id": draft_id, "revision": revision, "generation": generation}

    def _finish_visible_dossier(self, db, actor, submission, snapshot, metadata, result, affected):
        row = db.execute("SELECT * FROM drafts WHERE actor_id=? AND source_key=? AND topic_id=?",
                         (actor, submission["source_key"], submission["topic_id"])).fetchone()
        if row is not None:
            if snapshot["draft_revision"] and (row["id"], row["generation"]) != (snapshot["draft_id"], snapshot["draft_generation"]):
                raise Refusal("REVISION_CONFLICT", "The prepared draft slot has changed")
            prior = self._as_shown(db, actor, row["topic_id"], json.loads(row["payload"]))
            if _distinct_reply(prior, snapshot, metadata.get("discarded_reply")):
                result["discarded_dossier_draft"] = prior
        else:
            row = {"id": snapshot["draft_id"], "source_key": submission["source_key"],
                   "topic_id": submission["topic_id"], "revision": 0}
        successor = self._clear_draft(db, actor, row, snapshot["source_ref"])
        result["next_draft"] = dict(successor, reply_through=submission["seq"])
        affected.append({"kind": "draft", "id": successor["id"], "version": successor["revision"]})
        self._change(db, "actor", actor, "dossier_draft", submission["topic_id"], result["reply_commit_seq"])

    def _reply_through(self, db, actor, source_key, topic_id):
        return db.execute(
            "SELECT COALESCE(MAX(seq),0) FROM submissions WHERE actor_id=? AND source_key=? AND topic_id=?",
            (actor, source_key, topic_id)).fetchone()[0]

    def _latest_dossier_submission(self, db, actor, source_key, topic_id):
        return db.execute(
            "SELECT s.seq,s.metadata,json_extract(o.outcome,'$.status') AS status," + ASIDE + " AS aside,"
            " json_type(s.metadata,'$.reply_through')='integer' AS visible"
            " FROM submissions s LEFT JOIN operations o ON o.actor_id=" + delegation.SUBMISSION_AUTHOR +
            " AND o.id=s.send_operation_id WHERE s.actor_id=? AND s.source_key=? AND s.topic_id=? ORDER BY s.seq DESC LIMIT 1",
            (actor, source_key, topic_id)).fetchone()

    def _prepare_visible_reply(self, db, actor, envelope):
        args, expected = envelope["args"], envelope["expected"]
        writing = args["visible_reply"]
        ref = writing.get("source_ref") if isinstance(writing, dict) else None
        if not isinstance(ref, dict) or ref.get("kind") not in ("message", "topic") or "opening" in writing:
            raise Refusal("INVALID_ARGUMENT", "Visible writing must belong to a message or topic composer")
        topic_id = _identifier(envelope["target"].get("topic_id"), "topic_id")
        source_key = self._validate_source_ref(db, actor, ref)
        topic_composition = _topic_composition(ref, topic_id)
        if not topic_composition:
            self._topic(db, actor, topic_id)
        latest = self._latest_dossier_submission(db, actor, source_key, topic_id) if topic_composition else None
        through = (latest["seq"] if latest else 0) if topic_composition else self._reply_through(db, actor, source_key, topic_id)
        snapshot = self._writing(writing)
        snapshot["source_ref"] = ref
        if topic_composition:
            _check_topic_composition(snapshot)
        elif "wiki_subject" in snapshot:
            raise Refusal("INVALID_ARGUMENT", "Open the topic composer to write about a Wiki page")
        elif snapshot.get("reply_to") not in (None, ref["id"]):
            raise Refusal("INVALID_REPLY", "The reply must name its source message")
        if not (snapshot["body"].strip() or snapshot["attachments"]):
            raise Refusal("EMPTY_WRITING", "Write something before sending")
        prior_attempt = None
        dossier_cycle = through if topic_composition else None
        if latest:
            if latest["status"] is None and not latest["aside"]:
                raise Refusal("REPLY_ALREADY_PREPARED", "Another device is already sending this open draft",
                              {"reply_through": through})
            if latest["status"] != "committed":
                prior_attempt = json.loads(latest["metadata"])
                dossier_cycle = prior_attempt.get("dossier_cycle", through)
        previous_reply = None
        same_dossier_cycle = prior_attempt is not None and dossier_cycle == expected["reply_through"]
        if through != expected["reply_through"] and not same_dossier_cycle:
            # A device can still show the preceding editor after its peer
            # sent. Only writing begun after the device saw that commit can
            # follow it. Writing begun earlier still belongs to the old cycle.
            seen = expected.get("reply_edit_commit")
            authority = expected["authority"]
            previous = db.execute(
                "SELECT s.snapshot FROM submissions s"
                " JOIN messages m ON m.author_id=s.actor_id AND m.operation_id=s.send_operation_id"
                " JOIN operations o ON o.actor_id=s.actor_id AND o.id=s.send_operation_id"
                " WHERE s.seq=? AND s.actor_id=? AND s.source_key=? AND s.topic_id=?"
                " AND s.authority_id=? AND s.authority_epoch=?"
                " AND COALESCE(json_extract(s.metadata,'$.dossier_cycle'),json_extract(s.metadata,'$.reply_through'))=?"
                " AND json_type(o.outcome,'$.result.reply_commit_seq')='integer'"
                " AND json_extract(o.outcome,'$.result.reply_commit_seq')<=?"
                " AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id)",
                (through, actor, source_key, topic_id, authority["authority_id"], authority["authority_epoch"],
                 expected["reply_through"], seen),
            ).fetchone() if seen is not None and seen <= self._commit_seq(db) else None
            if previous is None:
                raise Refusal("REPLY_ALREADY_PREPARED", "Another device already prepared this open reply",
                              {"reply_through": through})
            previous_reply = json.loads(previous["snapshot"])
        row = db.execute("SELECT * FROM drafts WHERE actor_id=? AND source_key=? AND topic_id=?",
                         (actor, source_key, topic_id)).fetchone()
        discarded = None
        if row is None:
            draft_id = args["draft_id"]
            if db.execute("SELECT 1 FROM drafts WHERE actor_id=? AND id=?", (actor, draft_id)).fetchone():
                raise Refusal("REVISION_CONFLICT", "This draft identity belongs to a different reply")
            generation = "g-" + uuid.uuid4().hex
            if topic_composition:
                # The first save can still arrive from another device before Send commits.
                row = {"id": draft_id, "source_key": source_key, "topic_id": topic_id,
                       "revision": 0, "generation": generation}
            else:
                db.execute("INSERT INTO drafts VALUES (?,?,?,?,?,?,?)",
                           (draft_id, actor, source_key, topic_id, 1, generation, _json(dict(snapshot, **{TELL_FIRST: True}))))
                row = db.execute("SELECT * FROM drafts WHERE actor_id=? AND id=?", (actor, draft_id)).fetchone()
        else:
            prior = self._as_shown(db, actor, topic_id, json.loads(row["payload"]))
            if prior.get("pencil_destination") is not None:
                raise Refusal("PENCIL_DRAFT_CHANGED", "This draft has a selected destination. Reopen the pencil to check your saved writing.")
            if _distinct_reply(prior, snapshot):
                discarded = prior
        if discarded is None and prior_attempt:
            retained = prior_attempt.get("discarded_reply")
            if retained is not None and _distinct_reply(retained, snapshot):
                discarded = retained
        return row, snapshot, discarded, through, previous_reply, dossier_cycle

    def _submission(self, db, actor, submission_id, unconfirmed=False):
        _identifier(submission_id, "submission_id")
        row = db.execute("SELECT * FROM submissions WHERE actor_id=? AND id=?", (actor, submission_id)).fetchone()
        if not row:
            raise Refusal("FORBIDDEN", "No private submission for this actor", recorded=not unconfirmed)
        return row, json.loads(row["snapshot"])

    def _view_submission(self, db, actor, args):
        row, snapshot = self._submission(db, actor, args.get("submission_id"))
        author = delegation.submission_author(row)
        if db.execute("SELECT 1 FROM messages m JOIN message_removals r ON r.message_id=m.id WHERE m.author_id=? AND m.operation_id=? AND r.kind='unsent'", (author, row['send_operation_id'])).fetchone():
            raise Refusal('FORBIDDEN', 'No private submission for this actor')
        receipt = db.execute("SELECT outcome FROM operations WHERE actor_id=? AND id=?", (author, row["send_operation_id"])).fetchone()
        # Its shape stays as it was: a page checks it field for field (cleanup.mjs), so whether the reply is set
        # aside is said only by the unsent list leaving it out.
        if self._actor_kind(db, actor) != "human":
            snapshot.pop("design", None)
        return dict(snapshot, instance_id=self.instance_id, send_receipt=json.loads(receipt[0]) if receipt else None)

    # Whether the reply is set aside now, and whether its words went back into the writing.
    def _aside(self, db, actor, submission_id):
        outcome = db.execute("SELECT " + ASIDE_LATEST + " FROM submissions s WHERE s.actor_id=? AND s.id=?", (actor, submission_id)).fetchone()[0]
        result = json.loads(outcome)["result"] if outcome else {}
        return bool(result.get("aside")), bool(result.get("restored"))

    # The person sets one of their own replies aside, or puts it back (aside
    # false, the Undo), so a reply prepared and never sent stops being in doubt
    # (docs/replies-in-doubt.md). Its record and its words stay as they were.
    # A reply whose send is recorded committed went, so it is refused; a send
    # under way is the page's to wait for. Setting aside twice changes nothing.
    # restored true says its words went back into the writing; without it they
    # are kept on its line in the Review list, which the unsent page lists
    # under aside, so they are never on no part of the page.
    def _command_submission_set_aside(self, db, actor, envelope):
        args = envelope.get("args", {})
        if not {"submission_id", "aside"} <= set(args) <= {"submission_id", "aside", "restored"} or envelope.get("target"):
            raise Refusal("INVALID_ARGUMENT", "A reply is set aside by its submission_id, aside and restored alone")
        if not isinstance(args["aside"], bool) or not isinstance(args.get("restored", False), bool):
            raise Refusal("INVALID_ARGUMENT", "aside and restored are true or false")
        if args.get("restored") and not args["aside"]:
            raise Refusal("INVALID_ARGUMENT", "Only a reply set aside has its words back in the writing")
        row, _ = self._submission(db, actor, args["submission_id"])
        prefix = ASIDE_PREFIX + row["id"] + ":"
        if not envelope["operation_id"].startswith(prefix) or envelope["operation_id"] == prefix:
            raise Refusal("INVALID_ARGUMENT", "Setting a reply aside takes an operation id beginning " + prefix)
        sent = db.execute("SELECT outcome FROM operations WHERE actor_id=? AND id=?", (delegation.submission_author(row), row["send_operation_id"])).fetchone()
        if sent and json.loads(sent[0])["status"] == "committed":
            raise Refusal("ALREADY_SENT", "This reply was sent, so there is nothing to set aside")
        state = (args["aside"], args.get("restored", False))
        changed = self._aside(db, actor, row["id"]) != state
        version = 1 + db.execute("SELECT count(*) FROM operations WHERE actor_id=? AND id>=? AND id<? AND kind='submission.set_aside'",
                                 (actor, prefix, prefix[:-1] + ";")).fetchone()[0]
        self._change(db, "actor", actor, "submission", row["id"], version + 1)
        return {"submission_id": row["id"], "aside": args["aside"], "restored": state[1], "changed": changed}, [
            {"kind": "submission", "id": row["id"], "version": version + 1}]

    # The person's own replies, oldest first. With unsent, only those whose send
    # is not recorded as committed: the replies that may be in doubt, a short
    # list however many went. through is the last seq this read could see, so
    # once every page is read, a reply whose prepare answered a seq up to it
    # and that is not listed is recorded sent (docs/replies-in-doubt.md).
    def _view_submissions(self, db, actor, args, *, byte_budget=None):
        limit = _page_size(args)
        unsent = args.get("unsent", False)
        if not isinstance(unsent, bool):
            raise Refusal("INVALID_ARGUMENT", "unsent is true or false")
        where, values = "s.actor_id=?", [actor]
        where += " AND NOT EXISTS (SELECT 1 FROM messages m JOIN message_removals r ON r.message_id=m.id WHERE m.author_id=" + delegation.SUBMISSION_AUTHOR + " AND m.operation_id=s.send_operation_id AND r.kind='unsent')"
        if "source_ref" in args:
            key = _source_key(args["source_ref"])
            _topic_composition(args["source_ref"], args.get("topic_id"))
            where += " AND s.source_key=? AND s.topic_id=?"
            values += [key, args.get("topic_id")]
        through = db.execute("SELECT COALESCE(MAX(s.seq),0) FROM submissions s WHERE " + where, values).fetchone()[0]
        reply_through = None
        source_kind = (args.get("source_ref") or {}).get("kind")
        if source_kind == "message":
            reply_through = self._reply_through(db, actor, key, args.get("topic_id"))
        elif source_kind == "topic":
            latest = self._latest_dossier_submission(db, actor, key, args.get("topic_id"))
            reply_through = latest["seq"] if latest else 0
            if latest and latest["visible"] and latest["status"] != "committed":
                # Preparing, refusing or setting aside a send leaves the draft in its original cycle.
                reply_through = json.loads(latest["metadata"]).get("dossier_cycle", reply_through)
        writing, writing_values = where, list(values)
        # A reply set aside is not in doubt (item 548), so the unsent list leaves it out.
        where += " AND s.seq>?" + (" AND " + NOT_SENT + " AND NOT " + ASIDE if unsent else "")
        rows = db.execute("SELECT s.seq,s.metadata,o.outcome FROM submissions s LEFT JOIN operations o ON o.actor_id=" + delegation.SUBMISSION_AUTHOR + " AND o.id=s.send_operation_id WHERE " + where + " ORDER BY s.seq LIMIT ?", values + [args.get("cursor", 0), limit + 1]).fetchall()
        items = []
        for row in rows[:limit]:
            item = json.loads(row["metadata"])
            item.pop("reply_archive_confirmed", None)
            item.pop("delegated_send", None)
            item.pop("discarded_reply", None)
            if "dossier_cycle" in item:
                item["seq"] = row["seq"]
            item.update(send_status=json.loads(row["outcome"])["status"] if row["outcome"] else "unknown", snapshot_available=True)
            items.append(item)
        page = {"instance_id": self.instance_id, "items": items, "next_cursor": rows[limit - 1]["seq"] if len(rows) > limit else None,
                "through": through}
        if reply_through is not None:
            page["reply_through"] = reply_through
            if reply_through:
                dossier_history = " OR " + DISCARDED_DOSSIER if source_kind == "topic" else ""
                mark = reply_draft_history.read_mark(db, actor, key, args["topic_id"])
                if db.execute(
                        "SELECT 1 FROM submissions s JOIN operations o ON o.actor_id=" + delegation.SUBMISSION_AUTHOR +
                        " AND o.id=s.send_operation_id JOIN messages m ON " + SENT_MESSAGE +
                        " WHERE s.actor_id=? AND s.source_key=? AND s.topic_id=? AND (s.seq>? OR m.seq>?)"
                        " AND (" + DISCARDED_SAVED + " OR " + DISCARDED_COUNT + ">0" + dossier_history + ") LIMIT 1",
                        (actor, key, args["topic_id"], mark.cleared_through, mark.published_through)).fetchone():
                    page["discarded_reply"] = True
        if unsent and "source_ref" in args:
            # The writing's replies set aside and not sent, oldest first, each
            # with its words and whether they went back into the writing: a
            # page keeps them in reach on their lines (item 548), after a
            # reload and on another device too.
            human = self._actor_kind(db, actor) == "human"
            page["aside"] = []
            used = len(_json(page).encode("utf-8")) if byte_budget is not None else 0
            for row in db.execute(
                "SELECT s.snapshot,json_extract(" + ASIDE_LATEST + ",'$.result.restored') AS restored FROM submissions s"
                " LEFT JOIN operations o ON o.actor_id=" + delegation.SUBMISSION_AUTHOR + " AND o.id=s.send_operation_id WHERE " + writing +
                    " AND " + NOT_SENT + " AND " + ASIDE + " ORDER BY s.seq", writing_values):
                item = dict(json.loads(row["snapshot"]), restored=bool(row["restored"]))
                if not human:
                    item.pop("design", None)
                if byte_budget is not None:
                    used += len(_json(item).encode("utf-8")) + bool(page["aside"])
                    if used > byte_budget:
                        raise Refusal("VIEW_TOO_LARGE", "The editor's submissions do not fit in this projection")
                page["aside"].append(item)
        return page

    def _command_submission_keep_discarded_reply(self, db, actor, envelope):
        args = envelope["args"]
        if set(args) != {"submission_id", "writing"} or envelope["target"] or not isinstance(args["writing"], dict):
            raise Refusal("INVALID_ARGUMENT", "Name the sent reply and the discarded writing")
        row, sent = self._submission(db, actor, args["submission_id"])
        metadata = json.loads(row["metadata"])
        through = metadata.get("reply_through")
        prefix = DISCARDED_PREFIX + row["id"] + ":"
        if not envelope["operation_id"].startswith(prefix) or envelope["operation_id"] == prefix:
            raise Refusal("INVALID_ARGUMENT", "Discarded writing needs an operation identity for this reply")
        if (through is None or envelope["expected"]["reply_through"] != through or
                delegation.current_act.get() is not None or self._actor(db, actor)["kind"] != "human"):
            raise Refusal("FORBIDDEN", "This reply did not replace that open writing")
        self._validate_source_ref(db, actor, sent["source_ref"])
        self._topic(db, actor, row["topic_id"])
        receipt = db.execute("SELECT outcome FROM operations WHERE actor_id=? AND id=?", (actor, row["send_operation_id"])).fetchone()
        if receipt is None or json.loads(receipt[0])["status"] != "committed":
            raise Refusal("NOT_SENT", "The replacement reply has yet to send", recorded=False)
        writing = self._writing(args["writing"])
        if sent["source_ref"]["kind"] == "topic":
            _check_topic_composition(writing)
        elif "opening" in writing or writing.get("reply_to") not in (None, sent["source_ref"]["id"]):
            raise Refusal("INVALID_REPLY", "Discarded writing must belong to the sent reply's source")
        writing["attachments"] = self._attachment_refs(db, actor, writing["attachments"], ready=True)
        result = {"submission_id": row["id"]}
        last_saved = json.loads(receipt[0])["result"].get("discarded_dossier_draft")
        if _distinct_reply(writing, sent, metadata.get("discarded_reply"), last_saved):
            result["writing"] = writing
            # The operation holding these words is journaled after this handler.
            self._tell_writing(db, actor, sent["source_ref"], pending_version=1)
            if sent["source_ref"]["kind"] == "topic":
                self._change(db, "actor", actor, "dossier_draft", row["topic_id"], self._commit_seq(db) + 1)
        return result, []

    def _reply_draft_history_scope(self, db, actor, args):
        ref = args.get("source_ref")
        if not isinstance(ref, dict) or ref.get("kind") not in ("message", "topic"):
            raise Refusal("INVALID_ARGUMENT", "Draft history needs the reply source or topic composer")
        source_key = self._validate_source_ref(db, actor, ref)
        topic_id = _identifier(args.get("topic_id"), "topic_id")
        if not _topic_composition(ref, topic_id):
            self._topic(db, actor, topic_id)
        return source_key, topic_id

    def _change_reply_draft_history(self, db, actor, args, scope, previous, mark):
        source_key, topic_id = scope
        reply_draft_history.save_mark(db, actor, source_key, topic_id, mark)
        ref = args["source_ref"]
        self._tell_writing(db, actor, ref)
        if ref["kind"] == "topic":
            self._change(db, "actor", actor, "dossier_draft", topic_id, self._commit_seq(db) + 1)
        return {"source_ref": {"kind": ref["kind"], "id": ref["id"]}, "topic_id": topic_id,
                "cleared_through": mark.cleared_through, "previous_cleared_through": previous.cleared_through,
                "published_through": mark.published_through, "previous_published_through": previous.published_through,
                "history_revision": mark.revision}, []

    def _command_reply_draft_history_clear(self, db, actor, envelope):
        args = envelope["args"]
        if envelope["target"] or set(args) != {"source_ref", "topic_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name the source and destination whose Draft history to clear")
        scope = self._reply_draft_history_scope(db, actor, args)
        previous = reply_draft_history.read_mark(db, actor, *scope)
        submitted, published = db.execute(
            "SELECT COALESCE(MAX(s.seq),0),COALESCE(MAX(m.seq),0)"
            " FROM submissions s JOIN messages m ON " + SENT_MESSAGE +
            " WHERE s.actor_id=? AND s.source_key=? AND s.topic_id=?", (actor, *scope)).fetchone()
        # A preparation at or below the cutoff can publish after this clear.
        mark = reply_draft_history.HistoryMark(max(previous.cleared_through, submitted),
                                              max(previous.published_through, published), previous.revision + 1)
        return self._change_reply_draft_history(db, actor, args, scope, previous, mark)

    def _command_reply_draft_history_restore(self, db, actor, envelope):
        args = envelope["args"]
        if envelope["target"] or set(args) != {"source_ref", "topic_id", "clear_operation_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name the original clear operation, source and destination")
        scope = self._reply_draft_history_scope(db, actor, args)
        clear_id = _identifier(args["clear_operation_id"], "clear_operation_id")
        row = db.execute("SELECT outcome FROM operations WHERE actor_id=? AND id=? AND kind='reply_draft_history.clear'",
                         (actor, clear_id)).fetchone()
        clear = json.loads(row[0]).get("result") if row else None
        if clear is None or (_source_key(clear["source_ref"]), clear["topic_id"]) != scope:
            raise Refusal("FORBIDDEN", "There is no clear operation for this actor and Draft history")
        previous = reply_draft_history.read_mark(db, actor, *scope)
        if previous.revision != clear["history_revision"]:
            raise Refusal("REVISION_CONFLICT", "This Draft history has changed since it was cleared",
                          current_versions={"history_revision": previous.revision})
        mark = reply_draft_history.HistoryMark(clear["previous_cleared_through"],
                                              clear["previous_published_through"], previous.revision + 1)
        return self._change_reply_draft_history(db, actor, args, scope, previous, mark)

    def _view_reply_draft_history(self, db, actor, args):
        source_key, topic_id = self._reply_draft_history_scope(db, actor, args)
        mark = reply_draft_history.read_mark(db, actor, source_key, topic_id)
        scope = (" FROM submissions s JOIN operations o ON o.actor_id=s.actor_id AND o.id=s.send_operation_id"
                 " JOIN messages m ON m.id=json_extract(o.outcome,'$.result.message_id')"
                 " WHERE s.actor_id=? AND s.source_key=? AND s.topic_id=? AND s.seq>?"
                 " AND (s.seq>? OR m.seq>?)"
                 " AND json_extract(o.outcome,'$.status')='committed'"
                 " AND (" + DISCARDED_SAVED + " OR " + DISCARDED_DOSSIER +
                 " OR EXISTS (SELECT 1 FROM operations a WHERE " + DISCARDED_OPS + "))")
        requested = {"instance_id": self.instance_id, "source_ref": args["source_ref"], "topic_id": topic_id}
        bounds = actor, source_key, topic_id, args.get("cursor", 0), mark.cleared_through, mark.published_through
        limit = _page_size(args)
        rows = db.execute(
            "SELECT s.seq,s.id,json_extract(s.metadata,'$.discarded_reply') AS writing,"
            " json_extract(o.outcome,'$.result.discarded_dossier_draft') AS last_saved,"
            " m.id AS message_id,m.topic_id,m.sent_ms" + scope + " ORDER BY s.seq LIMIT ?",
            bounds + (limit + 1,)).fetchall()
        items = []
        attachment_labels = {}
        for row in rows[:limit]:
            versions = [dict(json.loads(row["writing"]), saved=True)] if row["writing"] else []
            if row["last_saved"]:
                versions.append(dict(json.loads(row["last_saved"]), saved=True))
            for entry in db.execute("SELECT json_extract(a.outcome,'$.result.writing') FROM submissions s"
                                    " JOIN operations a ON " + DISCARDED_OPS +
                                    " WHERE s.actor_id=? AND s.id=? ORDER BY a.rowid", (actor, row["id"])):
                writing = json.loads(entry[0])
                if _distinct_reply(writing, *versions):
                    versions.append(dict(writing, saved=False))
            for version in versions:
                for ref in version.get("attachments", ()):
                    if "content_type" not in ref:
                        attachment_labels.setdefault(ref["id"], []).append(ref)
            items.append({"id": row["id"], "versions": versions,
                          "replaced_by": {"id": row["message_id"], "topic_id": row["topic_id"], "sent_ms": row["sent_ms"]}})
        if attachment_labels:
            # Older saves kept only media IDs. Resolve this page's labels for
            # its writer in one lookup, without opening any attachment bytes.
            labels = db.execute("SELECT id,name,content_type FROM media_intents WHERE actor_id=?"
                                " AND id IN (SELECT value FROM json_each(?))",
                                (actor, _json(sorted(attachment_labels)))).fetchall()
            for label in labels:
                for ref in attachment_labels[label["id"]]:
                    ref.update(name=label["name"], content_type=label["content_type"])
        return dict(requested, items=items, next_cursor=rows[limit - 1]["seq"] if len(rows) > limit else None)

    def _view_editor_state(self, db, actor, args, *, submission_budget=None):
        key = _source_key(args.get("source_ref"))
        topic_composition = _topic_composition(args["source_ref"], args.get("topic_id"))
        note_only = args["source_ref"]["kind"] != "new_topic" and args.get("topic_id") is None
        row = None if note_only else db.execute("SELECT * FROM drafts WHERE actor_id=? AND source_key=? AND topic_id=?", (actor, key, args.get("topic_id"))).fetchone()
        draft = dict(self._as_shown(db, actor, row["topic_id"], json.loads(row["payload"])), id=row["id"], revision=row["revision"],
                     generation=row["generation"]) if row else None
        row = None if topic_composition or args["source_ref"]["kind"] in DATA_DRAFT_KINDS else db.execute("SELECT * FROM notes WHERE actor_id=? AND source_key=?", (actor, key)).fetchone()
        note = dict(json.loads(row["payload"]), id=row["id"], revision=row["revision"]) if row else None
        source_available = True
        try:
            self._validate_source_ref(db, actor, args["source_ref"], args.get("topic_id"))
        except Refusal as exc:
            if exc.code not in ("FORBIDDEN", "PAGE_DELETED") or (draft is None and note is None):
                raise
            source_available = False
        destination_available = source_available and not note_only
        if not note_only and args["source_ref"]["kind"] not in ("new_topic", "topic", *DATA_DRAFT_KINDS):
            try:
                self._topic(db, actor, args.get("topic_id"))
            except Refusal as exc:
                if exc.code != "FORBIDDEN":
                    raise
                destination_available = False
        submissions = ({"instance_id": self.instance_id, "items": [], "next_cursor": None} if note_only
                       else self._view_submissions(db, actor, args, byte_budget=submission_budget))
        # A message the person can mark carries its mark; any other source has none.
        mark = self._mark_state(db, actor, args["source_ref"]["id"]) if source_available and args["source_ref"]["kind"] == "message" else None
        return {"instance_id": self.instance_id, "source_ref": args["source_ref"], "destination": {"topic_id": args.get("topic_id")},
                "source_available": source_available, "destination_available": destination_available,
                "draft": draft, "note": note, "reading_place": None, "submissions": submissions, "limits": dict(LIMITS),
                "mark": mark}
