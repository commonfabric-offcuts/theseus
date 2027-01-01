from __future__ import annotations

"""Question-bound cover waits. All effects run inside the caller's Core transaction."""

import json

from . import dossier_order
from .ask_guidance import missing_choices
from .delegation import writer_for
from .contract import Refusal, _body, _identifier, _json, _revision
from .cover_values import stored_value
from .stacks import StackRoots, _new_done

ASK_COVER_SCHEMA = [
    "CREATE TABLE ask_cover_links (ask_id TEXT NOT NULL REFERENCES messages(id), actor_id TEXT NOT NULL REFERENCES actors(id), "
    "root_id TEXT NOT NULL REFERENCES messages(id), topic_id TEXT NOT NULL REFERENCES topics(id), "
    "ask_seq INTEGER NOT NULL REFERENCES messages(seq), value TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)), PRIMARY KEY(ask_id,actor_id))",
    "CREATE INDEX public_actor_writing ON messages(topic_id,author_id,seq) WHERE private_to IS NULL",
    "CREATE INDEX linked_topic_waits ON ask_cover_links(topic_id,actor_id,active,ask_seq)",
]
ASK_COVER_DOWN = ("DROP INDEX public_actor_writing", "DROP TABLE ask_cover_links")
ASK_COVER_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM ask_cover_links)"
LINKED_WAIT_TEXT_CHARS = 2000
CORRECTION = ('Supply ask_wait with root_id, cover_revision and questions: each asked person needs actor_id, text, '
              'options, default and reason. Use [] and null for no choices/no default, with a reason; nothing was sent')


def literal(value, limit, name):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise Refusal('ASK_WAIT_REQUIRED', '%s needs nonempty words, at most %d characters. %s' % (name, limit, CORRECTION), recorded=False)
    return value


def answer_writing(args, label):
    """Only the published reply includes the reader's note. The decision keeps its label."""
    note = _body(args.get("note", "")).strip()
    attachments = args.get("attachments", [])
    if not note and not attachments and ("note" in args or "attachments" in args):
        raise Refusal("INVALID_ARGUMENT", "Add a note or an attachment, or omit both fields")
    # _publish checks the attachment references against their ready media intents.
    return {"body": _body(label + "\n\n" + note) if note else label, "attachments": attachments}


def has_stale_choices(ask, question):
    return bool(question["default"] if ask["go_ahead"] else question["options"])


def is_closed_as_stale(db, ask_id, member):
    return db.execute(
        "SELECT 1 FROM ask_cover_links WHERE ask_id=? AND actor_id=? AND active=0 AND json_extract(value,'$.choice.kind')='stale'",
        (ask_id, member)).fetchone() is not None


class AskCover:
    def _done_aside_for_acknowledgement(self, db, asker, parent, topic):
        """Find a Mark done archive the original asker can acknowledge without returning it."""
        # A generated choice reply has one immutable addressee, the asker.
        # The linked choice below proves this is that reply.
        if parent["reply_to"] is None or json.loads(parent["addressees"]) != [asker]:
            return None
        reader = parent["author_id"]
        link = db.execute(
            "SELECT root_id FROM ask_cover_links WHERE ask_id=? AND actor_id=? AND active=0 "
            "AND json_extract(value,'$.choice.reply_id')=?",
            (parent["reply_to"], reader, parent["id"])).fetchone()
        if link is None:
            return None
        root = link["root_id"]
        aside = self._act_value(db, root, "aside", reader)
        if not aside or aside["through"] is None or (self._act_value(db, root, "trash", reader) or {}).get("trashed"):
            return None
        done = aside.get("done") or {}
        manual = done.get("manual") and parent["seq"] <= aside["through"]
        if not manual and done != {"ask_id": parent["reply_to"], "reply_id": parent["id"]}:
            return None
        roots = StackRoots(db, reader)
        try:
            if roots.root(parent["id"]) != root:
                return None
            message, _ = self._acted_message(db, reader, {"message_id": root})
        except Refusal as error:
            if error.code in ("STACK_CHANGED", "FORBIDDEN"):
                return None
            raise
        from .dossier_feed import _archived
        # A directed reply or a new Ask may already have returned the dossier
        # without replacing the stored aside. An acknowledgement must leave it open.
        if not _archived(db, reader, topic["id"], root, aside["through"], {"roots": roots, "human_reader": True}):
            return None
        return message, aside

    def _command_message_choose(self, db, actor, envelope):
        args = envelope["args"]
        if (args.keys() - {"ordinal", "note", "attachments"} or
                type(args.get("ordinal")) is not int or args["ordinal"] < 0):
            raise Refusal("INVALID_ARGUMENT", "Name the displayed position of one choice")
        return self._answer_linked_choice(db, actor, envelope, args["ordinal"])

    def _command_message_no_response(self, db, actor, envelope):
        from .no_response import plain_ask

        if envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Mark one Ask as needing no reply without adding words")
        ask = self._reacted_message(db, actor, envelope["target"], with_revision=True)
        person = self._actor(db, actor)
        if person["kind"] != "human" or actor == ask["author_id"] or actor not in json.loads(ask["addressees"]):
            raise Refusal("NOT_ASKED", "Only a person this question asks can close their wait")
        topic = self._topic(db, actor, ask["topic_id"])
        self._refuse_if_closed(db, actor, topic["workspace_id"])
        _revision(envelope["expected"], "message_revision", ask["message_revision"])
        if (not plain_ask(db, ask, actor) or topic["replaced_by"] is not None
                or not self._ask_waits(db, topic, ask, actor)
                or not self._reply_settles_ask(db, topic, ask, actor, None, False, True)):
            raise Refusal("QUESTION_NOT_WAITING", "This Ask cannot be marked as needing no reply")
        reply, affected = self._publish(db, actor, envelope["operation_id"], topic["id"], {
            "body": f"{person['name']} marked this as needing no reply. Reopen if that's wrong.",
            "reply_to": ask["id"], "intent": "tell", "addressees": [], "quotes": [], "attachments": [],
        }, decision_reply=True, fold_answered=False, no_response=True)
        return {"message_id": ask["id"], "topic_id": topic["id"], "reply_id": reply["message_id"],
                "reply_commit_seq": self._commit_seq(db) + 1}, affected

    def _command_message_close_stale(self, db, actor, envelope):
        args = envelope["args"]
        if set(args) != {"generation"} or type(args["generation"]) is not int or args["generation"] < 0:
            raise Refusal("INVALID_ARGUMENT", "Close one displayed Ask with its waiting generation")
        return self._answer_linked_choice(db, actor, envelope, None, args["generation"])

    def _answer_linked_choice(self, db, actor, envelope, ordinal, generation=None):
        stale = ordinal is None
        ask = self._reacted_message(db, actor, envelope["target"], with_revision=True)
        person = self._actor(db, actor)
        if person["kind"] != "human" or actor not in json.loads(ask["addressees"]):
            raise Refusal("NOT_ASKED", "Only a person this question asks can choose")
        ask_id, topic_id = ask["id"], ask["topic_id"]
        topic = self._topic(db, actor, topic_id)
        self._refuse_if_closed(db, actor, topic["workspace_id"])
        link = db.execute("SELECT root_id,active,value FROM ask_cover_links WHERE ask_id=? AND actor_id=?",
                          (ask_id, actor)).fetchone()
        if (link is None or not link["active"] or topic["replaced_by"] is not None
                or not self._reply_settles_ask(db, topic, ask, actor, None, False, stale)
                or not self._ask_waits(db, topic, ask, actor)):
            raise Refusal("QUESTION_NOT_WAITING", "This choice no longer answers an active question")

        current = ask["message_revision"]
        _revision(envelope["expected"], "message_revision", current)
        question = json.loads(link["value"])
        if question["revision"] != current:
            raise Refusal("CHOICE_REVISION_STALE", "The question was edited; answer its current words in a reply")
        if stale:
            if not has_stale_choices(ask, question):
                raise Refusal("INVALID_ARGUMENT", "This Ask does not offer choices to close")
            if question.get("stale_generation", 0) != generation:
                raise Refusal("REVISION_CONFLICT", "This Ask started waiting again. Review the choices before closing it.")
            option = f"{person['name']} thinks these choices are stale. Reopen if that’s wrong."
        elif ordinal >= len(question["options"]):
            raise Refusal("INVALID_ARGUMENT", "That position is not a choice for this question")
        else:
            option = question["options"][ordinal]
        from . import action_confirmations, reminder_proposals
        confirmation = action_confirmations.receipt(db, ask_id)
        proposal = reminder_proposals.receipt(db, ask_id)
        from .imessage_chats import ASK, _metadata
        group = _metadata(db, ASK + ask_id)
        if group and envelope["kind"] != "imessage_chat.change":
            raise Refusal("FORBIDDEN", "Review this group chat before choosing")
        if group and envelope["args"]["greet"]:
            # The checked and unchecked buttons share the approval ordinal.
            # Record the owner's choice independently of later delivery.
            option = "Read and say hello"
        generated = confirmation or proposal or group
        # Publishing a reply can itself grant writer status.
        if confirmation and ordinal == 0 and not self._may_say(db, topic, actor):
            raise Refusal("FORBIDDEN", "You can no longer run this scheduled action")
        writing = answer_writing(envelope["args"], option)
        batch, changes = None, []
        if not stale and self._record_option(option):
            batch, changes = self._record_choice(db, actor, envelope, topic, question, ordinal)
        # Generated choices record consent inside Core. Do not send the
        # label or an optional note to an agent as a new instruction.
        reply, affected = self._publish(db, actor, envelope["operation_id"], topic_id, {
            **writing, "quotes": [], "addressees": [] if generated else [ask["author_id"]],
            "reply_to": ask_id, "intent": None if generated else "tell",
        }, decision_reply=stale, fold_answered=not stale, own_attachments_only=True,
            settled_for=(ask["author_id"],) if generated else ())
        choice = {"reply_id": reply["message_id"], "option": option, "ordinal": ordinal}
        question.pop("record_undone", None)
        if stale:
            choice["kind"] = "stale"
        changed = db.execute("UPDATE ask_cover_links SET value=? WHERE ask_id=? AND actor_id=? AND active=0",
                             (_json(dict(question, choice=choice)), ask_id, actor)).rowcount
        if changed != 1:
            raise Refusal("QUESTION_NOT_WAITING", "The reply could not settle this question")
        result = {"message_id": ask_id, "topic_id": topic_id, "choice": choice,
                  "reply_commit_seq": self._commit_seq(db) + 1}
        if batch:
            result["wiki_record"] = batch
            affected.extend(changes)
        if confirmation and not stale:
            affected.extend(action_confirmations.choose(self, db, actor, ask, ordinal, confirmation))
        if proposal:
            affected.extend(reminder_proposals.choose(self, db, actor, ask, question, choice, proposal))
        if not stale and ordinal == question.get("closes"):
            roots = StackRoots(db, actor)
            root = roots.root(reply["message_id"])
            # The choice was offered in the linked dossier. A later join
            # can move the reply under an unrelated root.
            if root == link["root_id"] and not (self._act_value(db, root, "trash", actor) or {}).get("trashed"):
                message, _ = self._acted_message(db, actor, {"message_id": root}, topic=topic)
                through = reply["seq"]
                # A directed reply can return a dossier without replacing its aside.
                # Read the old boundary and revision together before recording Done.
                from .dossier_feed import _archived
                prior = db.execute(
                    "SELECT revision,json_extract(value,'$.through') FROM message_acts "
                    "WHERE message_id=? AND kind='aside' AND owner=? ORDER BY revision DESC LIMIT 1",
                    (root, actor)).fetchone()
                previous_revision, boundary = prior or (0, None)
                before = {"below": _archived(db, actor, topic_id, root, boundary, {"roots": roots, "human_reader": True}),
                          "order_key": dossier_order.rank(db, actor, topic_id, root)["key"]}
                revision = previous_revision + 1
                self._clear_archive_new(db, actor, message, through)
                done = {"ask_id": ask_id, "reply_id": reply["message_id"]}
                value = _new_done(through, done)
                version = self._record_act(db, "aside", message, actor, actor, value, revision, at_ms=value["done_ms"])
                result["archived"] = {"root_id": root, "through": through, "aside_revision": revision, "before": before}
                affected.append({"kind": "acts", "id": topic_id, "version": version})
                result.update(self._wiki_dossier_marked_done(db, actor, topic, message, done))
        return result, affected

    def _undo_record_choice(self, db, actor, envelope, result, recorded):
        """Retract just the unchanged generated answer and reopen its own wait."""
        ask_id, reply_id = result["message_id"], result["choice"]["reply_id"]
        ask = self._reacted_message(db, actor, {"message_id": ask_id}, with_revision=True)
        topic = self._topic(db, actor, ask["topic_id"])
        reply = self._message_access(db, actor, reply_id)
        link = db.execute(
            "SELECT q.value FROM ask_cover_links q JOIN messages m ON m.id=? AND m.reply_to=q.ask_id "
            "AND m.author_id=q.actor_id AND m.topic_id=q.topic_id AND m.private_to IS NULL "
            "WHERE q.ask_id=? AND q.actor_id=? AND q.active=0 AND json_extract(q.value,'$.choice.reply_id')=m.id "
            "AND NOT EXISTS (SELECT 1 FROM message_removals WHERE message_id=m.id) "
            "AND NOT EXISTS (SELECT 1 FROM message_revisions WHERE message_id=m.id AND revision>1)",
            (reply_id, ask_id, actor)).fetchone()
        question = json.loads(link["value"]) if link else {}
        action = question.get("record_proposal")
        if (not action or action["fact_id"] != recorded["fact_id"] or topic["archived"]
                or topic["replaced_by"] is not None or ask["message_revision"] != question["revision"]):
            raise Refusal("FACT_STATE", "The question or its answer changed. Nothing was undone.")
        if db.execute("SELECT 1 FROM message_edit_sessions WHERE message_id IN (?,?) AND state='open'",
                      (ask_id, reply_id)).fetchone():
            raise Refusal("MESSAGE_HELD", "Finish editing the question or answer before Undo.", recorded=False)
        # The batch has already restored this exact revision. Other Asks
        # about the same fact must keep their old revision and refuse.
        action["fact_revision"] = recorded["fact_revision"] + 1
        question["record_undone"] = True
        db.execute("UPDATE ask_cover_links SET value=? WHERE ask_id=? AND actor_id=?",
                   (_json(question), ask_id, actor))
        removed, changes = self._record_message_removal(db, actor, reply, envelope["operation_id"], "retracted")
        if not db.execute("SELECT active FROM ask_cover_links WHERE ask_id=? AND actor_id=?",
                          (ask_id, actor)).fetchone()[0]:
            raise Refusal("FACT_STATE", "Another answer settles this question. Nothing was undone.")
        return removed, changes

    def _command_message_reopen_stale(self, db, actor, envelope):
        from .no_response import generated

        if set(envelope["args"]) != {"reply_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name the closing reply to reopen")
        ask = self._reacted_message(db, actor, envelope["target"])
        reply_id = _identifier(envelope["args"]["reply_id"], "reply_id")
        reply = self._message_access(db, actor, reply_id)
        member = reply["author_id"]
        if actor not in (ask["author_id"], member):
            raise Refusal("FORBIDDEN", "Only the asker or the person who closed the Ask can reopen it")
        topic = self._topic(db, actor, ask["topic_id"])
        self._refuse_if_closed(db, actor, topic["workspace_id"])
        link = db.execute(
            "SELECT 1 FROM ask_cover_links q JOIN messages m ON m.id=? AND m.reply_to=q.ask_id "
            "AND m.author_id=q.actor_id AND m.topic_id=q.topic_id AND m.private_to IS NULL "
            "WHERE q.ask_id=? AND q.actor_id=? AND q.active=0 AND json_extract(q.value,'$.choice.kind')='stale' "
            "AND json_extract(q.value,'$.choice.reply_id')=m.id "
            "AND NOT EXISTS (SELECT 1 FROM message_removals WHERE message_id=m.id) "
            "AND NOT EXISTS (SELECT 1 FROM message_revisions WHERE message_id=m.id AND revision>1)",
            (reply_id, ask["id"], member)).fetchone()
        if (not (link or generated(db, ask, member, reply_id)) or topic["archived"] or topic["replaced_by"] is not None
                or not self._reply_settles_ask(db, topic, ask, member, None, False, True)):
            raise Refusal("STALE_ANSWER_CHANGED", "This reply no longer reopens the Ask")
        if db.execute("SELECT 1 FROM message_edit_sessions WHERE message_id=? AND state='open'", (reply_id,)).fetchone():
            raise Refusal("MESSAGE_HELD", "Finish editing the closing reply before reopening this Ask.",
                          recorded=False)
        removed, affected = self._record_message_removal(db, actor, reply, envelope["operation_id"], "retracted")
        if link:
            restored = db.execute("SELECT active FROM ask_cover_links WHERE ask_id=? AND actor_id=?",
                                  (ask["id"], member)).fetchone()[0]
        else:
            restored = self._ask_waits(db, topic, ask, member)
            self._question_changed(db, actor, ask, topic["version"] + 1)
        if not restored:
            raise Refusal("STALE_ANSWER_CHANGED", "Another answer already settles this Ask")
        return {"message_id": ask["id"], "topic_id": topic["id"], "reply_id": reply_id,
                "removal": removed["removal"]}, affected

    def _check_ask_wait(self, db, actor, topic, snapshot, intent, private):
        # Notices use the existing internal publication boundary with a disabled
        # author. Only a public Ask needs the author/recipient kind lookup.
        # Validate recipients through their own contract before resolving kinds.
        recipients = self._recipients(db, snapshot['addressees']) if intent == 'ask' and private is None else []
        people = [p for p in recipients if p != actor and self._actor(db, p)['kind'] == 'human']
        required = bool(people) and self._actor(db, writer_for(actor) or actor)['kind'] == 'agent'
        if not required:
            if 'ask_wait' in snapshot:
                raise Refusal('INVALID_ARGUMENT', 'ask_wait belongs to an agent Ask to people; nothing was sent')
            return None
        data = snapshot.get('ask_wait')
        if data is None and not snapshot.get('go_ahead'):
            raise missing_choices()
        if not isinstance(data, dict) or set(data) != {'root_id', 'cover_revision', 'questions'}:
            raise Refusal('ASK_WAIT_REQUIRED', CORRECTION, recorded=False)
        questions = data['questions']
        if not isinstance(questions, list) or not 1 <= len(questions) <= 4:
            raise Refusal('ASK_WAIT_REQUIRED', CORRECTION, recorded=False)
        checked = []
        for question in questions:
            if not isinstance(question, dict) or set(question) - {'closes'} != {'actor_id', 'text', 'options', 'default', 'reason'}:
                raise Refusal('ASK_WAIT_REQUIRED', CORRECTION, recorded=False)
            options, default, reason = question['options'], question['default'], question['reason']
            if not isinstance(options, list) or len(options) > 4:
                raise Refusal('ASK_WAIT_REQUIRED', CORRECTION, recorded=False)
            for option in options:
                literal(option, 200, 'Each option')
            if 'closes' in question:
                closes = question['closes']
                if (type(closes) is not int or not 0 <= closes < len(options)
                        or 'mark done' not in options[closes].casefold() or snapshot.get('go_ahead')):
                    raise Refusal('ASK_WAIT_REQUIRED', 'The option that closes the dossier says Mark done', recorded=False)
            if default is not None:
                literal(default, 200, 'The default')
            if not options and not snapshot.get('go_ahead'):
                raise missing_choices()
            if not options or default is None or reason is not None:
                literal(reason, 300, 'The reason')
            literal(question['text'], LINKED_WAIT_TEXT_CHARS, 'The question')
            if not isinstance(question['actor_id'], str):
                raise Refusal('ASK_WAIT_REQUIRED', CORRECTION, recorded=False)
            checked.append(dict(question))
        if sorted(q['actor_id'] for q in checked) != sorted(people):
            raise Refusal('ASK_WAIT_REQUIRED', 'Name each asked person exactly once. ' + CORRECTION, recorded=False)
        parent = snapshot.get('reply_to')
        root_id = StackRoots(db, actor).root(parent) if parent else None
        if data['root_id'] != root_id:
            raise Refusal('STACK_CHANGED', 'The dossier changed; read its cover and supply its current root and revision; nothing was sent')
        revision = self._act_revision(db, root_id, 'cover', '') if root_id else 0
        if type(data['cover_revision']) is not int or data['cover_revision'] < 0:
            raise Refusal('ASK_WAIT_REQUIRED', CORRECTION, recorded=False)
        if data['cover_revision'] != revision:
            raise Refusal('REVISION_CONFLICT', 'This cover changed; read it and supply its current revision; nothing was sent', {'cover_revision': revision})
        return root_id, checked

    def _link_ask_cover(self, db, actor, topic, message_id, checked):
        if checked is None:
            return []
        root_id, questions = checked
        root_id = root_id or message_id
        root = db.execute('SELECT id,topic_id,seq,private_to,author_id FROM messages WHERE id=?', (root_id,)).fetchone()
        # Private asks are forbidden; a public question must never be attached to a private cover.
        if root['private_to'] is not None:
            raise Refusal('WHISPER_STAYS_PRIVATE', 'A public ask needs a public dossier; nothing was sent')
        before = stored_value(self._act_value(db, root_id, 'cover', ''))
        value = dict(before, waiting=list(before['waiting']))
        sequence = db.execute('SELECT seq FROM messages WHERE id=?', (message_id,)).fetchone()[0]
        for question in questions:
            wait = dict(question, ask_id=message_id, revision=1)
            db.execute('INSERT INTO ask_cover_links VALUES (?,?,?,?,?,?,1)',
                       (message_id, question['actor_id'], root_id, topic['id'],
                        sequence, _json(wait)))
            value['waiting'].append(wait)
        return self._write_linked_cover(db, actor, root, before, value)

    def _write_linked_cover(self, db, actor, root, before, value, *, notify_writer=True):
        current = self._act_revision(db, root['id'], 'cover', '')
        if current == 0:
            value = dict(value, birth={'nature': 'Question'})
        version = self._record_cover(db, actor, root, before, value, current + 1, tell=notify_writer)
        if not notify_writer:
            # Administrative work can settle a cover the operator cannot read.
            for reader in self._message_readers(db, root, None):
                if reader is not None:
                    self._change(db, 'actor', reader, 'acts', root['topic_id'], version)
        return [{'kind': 'acts', 'id': root['topic_id'], 'version': version}]

    def _revise_linked_ask(self, db, actor, ask_id, revision, completion_question=None):
        links = db.execute('SELECT root_id,actor_id FROM ask_cover_links WHERE ask_id=? AND active=1',
                           (ask_id,)).fetchall()
        if not links:
            return []
        if completion_question is not None:
            # Core owns the choices on scheduled Wiki completions. Keep any
            # existing wait generation and its public cover in sync.
            db.execute("UPDATE ask_cover_links SET value=json_set(value,'$.text',?,'$.options',json(?)) "
                       "WHERE ask_id=? AND actor_id=? AND active=1",
                       (completion_question["text"], _json(completion_question["options"]), ask_id,
                        completion_question["actor_id"]))
        db.execute("UPDATE ask_cover_links SET value=json_set(value,'$.revision',?) WHERE ask_id=? AND active=1",
                   (revision, ask_id))
        root = db.execute('SELECT id,topic_id,seq,private_to,author_id FROM messages WHERE id=?',
                          (links[0]['root_id'],)).fetchone()
        readers = {link['actor_id'] for link in links}
        before = stored_value(self._act_value(db, root['id'], 'cover', ''))
        waiting = []
        for wait in before['waiting']:
            if wait.get('ask_id') == ask_id and wait.get('actor_id') in readers:
                wait = dict(wait, revision=revision)
                if completion_question and wait['actor_id'] == completion_question['actor_id']:
                    wait.update(completion_question)
            waiting.append(wait)
        return self._write_linked_cover(db, actor, root, before, dict(before, waiting=waiting))

    def _set_linked_wait(self, db, actor, ask_id, active, *, by=None, notify_writer=True):
        from .stale_asks import silence_closed

        # Replies, choices, withdrawals, removals and global closure all release
        # this reader's wait here, even for an Ask without a linked cover.
        if not active:
            from . import snoozes
            snoozes.clear(db, actor, ask_id)
        # actor identifies the person asked. Withdrawal is the asker's act,
        # while the ordinary answer/recovery path belongs to that person.
        row = db.execute('SELECT * FROM ask_cover_links WHERE ask_id=? AND actor_id=?', (ask_id, actor)).fetchone()
        if active and (self._question_closed(db, ask_id) or self._withdrawal_value(db, ask_id)
                       or silence_closed(db, ask_id, actor)):
            return []
        if row is None or bool(row['active']) == active:
            return []
        question = row['value']
        if active:
            waiting = json.loads(question)
            waiting.pop('choice', None)
            if waiting["options"] or waiting["default"]:
                waiting["stale_generation"] = waiting.get("stale_generation", 0) + 1
            waiting['revision'] = db.execute('SELECT coalesce(max(revision),1) FROM message_revisions WHERE message_id=?',
                                             (ask_id,)).fetchone()[0]
            question = _json(waiting)
        db.execute('UPDATE ask_cover_links SET active=?,value=? WHERE ask_id=? AND actor_id=?',
                   (int(active), question, ask_id, actor))
        root = db.execute('SELECT id,topic_id,seq,private_to,author_id FROM messages WHERE id=?', (row['root_id'],)).fetchone()
        before = stored_value(self._act_value(db, root['id'], 'cover', ''))
        value = dict(before, waiting=[w for w in before['waiting'] if not (w.get('ask_id') == ask_id and w.get('actor_id') == actor)])
        if active:
            # Keep the revision fence on the link, outside the public cover.
            waiting.pop("record_proposal", None)
            value['waiting'].append(waiting)
        # Only the public question and the person appear here, never a private answer's identity or words.
        return self._write_linked_cover(db, actor if by is None else by, root, before, value, notify_writer=notify_writer)

    def _sync_linked_attention(self, db, topic, actor):
        """Keep the topic projection on its earliest open linked question."""
        oldest = db.execute('SELECT m.id,m.seq,m.sent_ms,m.author_id FROM ask_cover_links q JOIN messages m ON m.id=q.ask_id '
                            'WHERE q.topic_id=? AND q.actor_id=? AND q.active=1 ORDER BY q.ask_seq LIMIT 1', (topic['id'], actor)).fetchone()
        if oldest is None:
            return
        current = db.execute('SELECT m.seq FROM topic_waiting q LEFT JOIN messages m ON m.id=q.ask_message_id '
                             'WHERE q.topic_id=? AND q.actor_id=?', (topic['id'], actor)).fetchone()
        if current is None or current['seq'] is None:
            self._ask(db, topic, oldest['author_id'], oldest['id'], oldest['sent_ms'], [actor])
        elif oldest['seq'] < current['seq']:
            self._wait_from(db, topic, actor, oldest)
