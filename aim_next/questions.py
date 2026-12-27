from __future__ import annotations

"""Question closure, separate from answers and withdrawal (docs/question-resolution-932.md)."""

import json

from . import snoozes
from .cover_values import stored_value
from .contract import Refusal
from .delivery import _now_ms
from .outcome_asks import record_ask
from .stacks import MEMBERS, StackRoots
from .standing_conversation import is_conversation
from .stale_asks import AskReview

QUESTION_SCHEMA = [
    "CREATE TABLE question_closures (message_id TEXT PRIMARY KEY REFERENCES messages(id), "
    "kind TEXT NOT NULL CHECK(kind IN ('resolved','superseded')), by TEXT NOT NULL REFERENCES actors(id), "
    "at_ms INTEGER NOT NULL, superseded_by TEXT REFERENCES messages(id), "
    "CHECK((kind='resolved' AND superseded_by IS NULL) OR (kind='superseded' AND superseded_by IS NOT NULL)))",
    "CREATE TRIGGER question_closures_stay_u BEFORE UPDATE ON question_closures BEGIN SELECT RAISE(ABORT, 'immutable question closure'); END",
    "CREATE TRIGGER question_closures_stay_d BEFORE DELETE ON question_closures BEGIN SELECT RAISE(ABORT, 'immutable question closure'); END",
]
QUESTION_DOWN = ("DROP TABLE question_closures",)
QUESTION_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM question_closures)"


from .removal import value as removal_value


EXACT_REPLY_START = "ask_reply_from_seq.62"
QUESTION_BACK = "ask_question_back.v1:"


def record_exact_reply_start(db, seq):
    db.execute("INSERT OR IGNORE INTO metadata(key,value) VALUES (?,?)", (EXACT_REPLY_START, str(seq)))


def exact_reply_start(db):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (EXACT_REPLY_START,)).fetchone()
    return int(row[0]) if row else 9223372036854775807


def record_question_back(db, message_id, parent, actor, private, intent, addressees):
    if (parent is None or parent["intent"] != "ask" or parent["private_to"] is not None
            or private is not None or intent != "ask" or actor == parent["author_id"]
            or parent["author_id"] not in addressees or actor not in json.loads(parent["addressees"])):
        return False
    # Keep the decision made at publication so reads agree with the stored
    # waits and replies sent under the previous rule keep their effect.
    db.execute("INSERT INTO metadata VALUES (?, '1')", (QUESTION_BACK + message_id,))
    return True


class Questions(AskReview):
    def _command_ask_snooze(self, db, actor, envelope):
        return snoozes.set_timer(self, db, actor, envelope)

    def _command_ask_unsnooze(self, db, actor, envelope):
        return snoozes.set_timer(self, db, actor, envelope, remove=True)

    def _reply_settles_ask(self, db, topic, parent, actor, private, part, decision):
        from .stale_asks import silence_closed

        if (parent is None or parent["intent"] != "ask" or parent["private_to"] is not None or part
                or actor == parent["author_id"] or actor not in json.loads(parent["addressees"])
                or private is not None and private != parent["author_id"]):
            return False
        from .outside_agents import cannot_settle_decision
        if cannot_settle_decision(db, actor, parent):
            return False
        if parent["go_ahead"] and not decision and self._actor(db, actor)["kind"] == "human":
            return False
        return not (self._question_closed(db, parent["id"]) or self._withdrawal_value(db, parent["id"])
                    or removal_value(db, parent["id"]) or silence_closed(db, parent["id"], actor)
                    or record_ask(db, parent["id"], topic["workspace_id"], topic["id"]))

    def _question_closed(self, db, message_id):
        return db.execute("SELECT kind,by,at_ms,superseded_by FROM question_closures WHERE message_id=?", (message_id,)).fetchone()

    def _question_value(self, db, actor, message_id):
        # Callers have already established message visibility. Never read words.
        message = db.execute("SELECT id,topic_id,seq,author_id,private_to,intent,addressees,sent_ms,go_ahead FROM messages WHERE id=?", (message_id,)).fetchone()
        if message is None or message['intent'] != 'ask' or message['private_to'] is not None or removal_value(db, message_id):
            return None
        topic = db.execute("SELECT t.*,w.coordinator_id AS coordinator FROM topics t JOIN workspaces w "
                           "ON w.id=t.workspace_id WHERE t.id=?", (message['topic_id'],)).fetchone()
        value = dict(state='answered', waiting_on=[], may_resolve=False, by=None, at_ms=None, superseded_by=None,
                     archived=bool(topic['archived']))
        closed = self._question_closed(db, message_id)
        if closed:
            value.update(state=closed['kind'], by=closed['by'], at_ms=closed['at_ms'], superseded_by=closed['superseded_by'])
            if closed['kind'] == 'resolved' and db.execute(
                    "SELECT 1 FROM messages m JOIN operations o ON o.actor_id=m.author_id AND o.id=m.operation_id "
                    "WHERE m.id=? AND o.kind='for_you.check'", (message_id,)).fetchone():
                value['check_closed'] = True
            return value
        withdrawn = self._withdrawal_value(db, message_id)
        if withdrawn:
            return dict(value, state='withdrawn', **withdrawn)
        if self._closed(db, topic['workspace_id']) is not None:
            return value
        waiting = [who for who in json.loads(message['addressees']) if self._ask_waits(db, topic, message, who)]
        may_resolve = bool(waiting) and actor in (message['author_id'], topic['coordinator'])
        now = _now_ms()
        timers = {}
        for pair, until, woke in snoozes.for_pairs(db, ((who, message_id) for who in waiting)):
            if until > now:
                timers[pair] = until
            elif pair[0] == actor and woke is not None:
                value["snooze"] = {"until_ms": until, "woke_ms": woke}
        if timers:
            value["snoozed"] = [{"actor_id": who, "until_ms": timers[who, message_id]}
                                for who in waiting if (who, message_id) in timers]
        may_reply = actor in waiting and not message['go_ahead']
        if (may_resolve or may_reply) and record_ask(db, message_id, topic['workspace_id'], topic['id']):
            may_resolve = may_reply = False
        if may_reply:
            value['can_answer_by_reply'] = True
            from .no_response import close_fields
            value.update(close_fields(db, actor, message, topic))
        if not message["go_ahead"] and self._actor_kind(db, message["author_id"]) == "human":
            from .no_response import closed_fields
            value.update(closed_fields(db, actor, message, topic, waiting))
        return dict(value, state='waiting' if waiting else 'answered', waiting_on=waiting, may_resolve=may_resolve)

    def _question_fields(self, db, actor, items):
        # The caller's bounded page, not unrelated messages.
        for item in items:
            item['question'] = self._read_question(db, actor, item['id']) if item.get('intent') == 'ask' else None

    def _read_question(self, db, actor, message_id):
        from .ask_choice_views import ask_rows
        from .message_edit import withheld
        from .stale_asks import ask_actions_available, card_checks, check_guidance
        question = self._question_value(db, actor, message_id)
        if question is not None:
            rows = ask_rows(db, actor, message_id, question["waiting_on"])
            if rows:
                question["choice_rows"] = rows
            if actor in question["waiting_on"] and self._actor_kind(db, actor) == "agent" and not withheld(message_id):
                guidance = check_guidance(db, message_id, actor)
                if guidance:
                    question["check_guidance"] = guidance
            message = db.execute("SELECT id,topic_id,author_id,go_ahead FROM messages WHERE id=?", (message_id,)).fetchone()
            if self._actor_kind(db, message["author_id"]) == "agent":
                can_act = ask_actions_available(db, actor, message["topic_id"])
                checks = card_checks(db, actor, message, question, can_act)
                if checks:
                    question["checks"] = checks
        return question

    def _close_question(self, db, actor, topic, message, kind, successor=None):
        db.execute("INSERT INTO question_closures VALUES (?,?,?,?,?)", (message['id'], kind, actor, _now_ms(), successor))
        members = [who for who in json.loads(message['addressees']) if who != message['author_id']]
        affected = []
        for member in members:
            affected.extend(self._set_linked_wait(db, member, message['id'], False, by=actor))
        # Older hand-written covers may name the public question as message_id.
        # Examine current cover candidates in this topic, never cover history or other topics.
        covers = db.execute("SELECT c.message_id,a.value FROM cover_waiting c INDEXED BY topic_cover_waiting "
            "JOIN message_acts a ON a.message_id=c.message_id AND a.kind='cover' AND a.owner='' "
            "AND a.revision=(SELECT max(b.revision) FROM message_acts b WHERE b.message_id=c.message_id AND b.kind='cover' AND b.owner='') "
            "WHERE c.topic_id=? AND EXISTS (SELECT 1 FROM json_each(a.value,'$.waiting') q "
            "WHERE json_extract(q.value,'$.message_id')=? OR json_extract(q.value,'$.ask_id')=?)",
            (topic['id'], message['id'], message['id'])).fetchall()
        for cover in covers:
            before = stored_value(cover['value'])
            waiting = [wait for wait in before['waiting'] if (wait.get('ask_id') or wait.get('message_id')) != message['id']]
            root = db.execute("SELECT id,topic_id,seq,author_id,private_to FROM messages WHERE id=?", (cover['message_id'],)).fetchone()
            affected += self._write_linked_cover(db, actor, root, before, dict(before, waiting=waiting))
        if is_conversation(topic):
            db.execute("DELETE FROM conversation_waits WHERE ask_id=?", (message['id'],))
            self._sync_waits(db, topic, members)
        else:
            for member in members:
                self._topic_ask_answered(db, topic, member, message)
                self._sync_linked_attention(db, topic, member)
        # The command touches once, after all closure/publication effects.
        return affected

    def _question_changed(self, db, actor, message, version):
        for reader in self._message_readers(db, message, actor):
            self._change(db, 'actor', reader, 'question', message['id'], version)

    def _command_message_resolve(self, db, actor, envelope):
        message = self._reacted_message(db, actor, envelope['target'])
        if envelope['args']:
            raise Refusal('INVALID_ARGUMENT', 'Resolve one question without changing its words')
        topic = self._topic(db, actor, message['topic_id'])
        coordinator = db.execute("SELECT coordinator_id FROM workspaces WHERE id=?", (topic['workspace_id'],)).fetchone()[0]
        if actor not in (message['author_id'], coordinator):
            raise Refusal('FORBIDDEN', 'Only the asker or the outcome coordinator can resolve this question')
        closed_outcome = self._closed(db, topic['workspace_id'])
        if closed_outcome is not None:
            raise self._closed_refusal(db, actor, topic['workspace_id'], closed_outcome)
        if message['intent'] != 'ask' or message['private_to'] is not None:
            raise Refusal('NOT_A_QUESTION', 'Only a public question can be resolved')
        if record_ask(db, message['id'], topic['workspace_id'], topic['id']):
            raise Refusal('RECORD_OWNS_QUESTION', 'This question is settled by its target or stage record')
        value = self._question_value(db, actor, message['id'])
        result = dict(message_id=message['id'], topic_id=topic['id'], question=value, changed=False)
        closed = self._question_closed(db, message['id'])
        if closed and closed['kind'] == 'resolved':
            return result, []
        if closed or self._withdrawal_value(db, message['id']) or removal_value(db, message['id']):
            raise Refusal('QUESTION_CLOSED', 'This question was already closed', recorded=False)
        affected = self._close_question(db, actor, topic, message, 'resolved')
        self._sync_blocked_piece_for_message(db, message['id'])
        version = self._touch_topic(db, topic)
        self._question_changed(db, actor, message, version)
        for member in set(json.loads(message['addressees'])) - {message['author_id']}:
            self._change(db, 'actor', member, 'waiting', topic['id'], version)
        return dict(result, question=self._question_value(db, actor, message['id']), changed=True), affected + [
            {'kind': 'topic', 'id': topic['id'], 'version': version}]

    def _supersede_questions(self, db, actor, topic, message_id, label_key):
        message = db.execute("SELECT id,author_id,addressees,intent,private_to FROM messages WHERE id=?", (message_id,)).fetchone()
        if message['intent'] != 'ask' or message['private_to'] is not None:
            return [], [], []
        root = StackRoots(db, actor).root(message_id)
        if root == message_id:
            return [], [], []
        recipients = set(json.loads(message['addressees'])) - {actor}
        # Start with this dossier and seek each message by id. Starting with
        # the author's index visits all their other dossiers on every Ask.
        candidates = db.execute(MEMBERS + " SELECT m.id,m.seq,m.topic_id,m.author_id,m.addressees,m.private_to,m.intent,m.sent_ms,e.label "
            "FROM members p CROSS JOIN messages m ON m.id=p.id "
            "LEFT JOIN message_exchanges e ON e.id=(SELECT latest.id FROM message_exchanges latest "
            "WHERE latest.message_id=m.id ORDER BY latest.revision DESC LIMIT 1) "
            "WHERE m.id<>:new AND m.author_id=:actor AND m.intent='ask' AND m.private_to IS NULL "
            "AND e.label_key IS :label_key "
            "AND NOT EXISTS (SELECT 1 FROM operations o WHERE o.actor_id=m.author_id AND o.id=m.operation_id "
            "AND o.kind='for_you.check') ORDER BY m.seq",
            {'root': root, 'actor': actor, 'new': message_id, 'label_key': label_key}).fetchall()
        affected, closed, replaced = [], [], []
        for older in candidates:
            if set(json.loads(older['addressees'])) - {actor} != recipients:
                continue
            if record_ask(db, older['id'], topic['workspace_id'], topic['id']):
                continue
            if not self._question_closed(db, older['id']) and not self._withdrawal_value(db, older['id']):
                question = self._question_value(db, actor, older['id'])
                if question and question['waiting_on']:
                    replaced.append({"message_id": older['id'], "seq": older['seq'], "label": older['label']})
                affected += self._close_question(db, actor, topic, older, 'superseded', message_id)
                closed.append(older)
        return affected, closed, replaced
