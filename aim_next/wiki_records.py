from __future__ import annotations

import json
import re
import uuid

from . import wiki_cadence, wiki_done
from .changes import latest_workspace_resource_change
from .contract import LIMITS, Refusal, _bounded_page, _identifier, _json, _page_size, _revision, manages_topic
from .invite import name_key
from .knowledge import RESEARCH_AGENT_KEY, _knowledge_text
from .delivery import _now_ms
from .operation_records import committed_result
from .research_wikis import wiki_question_counts
from .wiki_recording import require_person_to_disable, require_person_to_enable, require_wiki_recording


PURPOSES = ('keeps', 'learns')
CADENCES = (*wiki_cadence.SCHEDULED, 'on_request', 'paused')
READING_MODES = ('off', 'nightly', 'live')
SETTINGS = {'name', 'keeps', 'keeper_id', 'cadence', 'schedule', 'approve_first'}
SETUP_KEEPER_LIMIT = 10
KEEPER_TELL_KEY = "wiki-keeper-tell:"
WIKI_REQUEST_KEY = "wiki-request:"

READY_AGENT = """a.kind='agent' AND a.enabled=1
    AND (s.id IS NULL OR (s.state='ready' AND s.end_state IS NULL))"""

SETUP_KEEPERS = """
    SELECT a.id,substr(a.name,1,128) AS name
    FROM topics t INDEXED BY workspace_topics
    CROSS JOIN knowledge_wikis wiki INDEXED BY knowledge_wiki_topic ON wiki.topic_id=t.id
    CROSS JOIN actors a ON a.id=wiki.keeper_id
    LEFT JOIN hosted_seats s ON s.agent_id=a.id
    WHERE t.workspace_id=:workspace AND wiki.workspace_id=:workspace
      AND wiki.mode='keeps' AND wiki.state='current'
      AND (a.id=:owner OR EXISTS (
          SELECT 1 FROM workspace_members m WHERE m.workspace_id=:workspace AND m.actor_id=a.id))
      AND """ + READY_AGENT + """
    GROUP BY a.id
    ORDER BY MIN(CASE WHEN t.id=:topic THEN 0 ELSE 1 END),a.id
    LIMIT :limit
"""


SETUP_RESEARCHERS = """
    SELECT a.id,substr(a.name,1,128) AS name
    FROM (SELECT actor_id FROM workspace_members WHERE workspace_id=:workspace
          UNION SELECT :owner) team
    CROSS JOIN actors a ON a.id=team.actor_id
    LEFT JOIN hosted_seats s ON s.agent_id=a.id
    WHERE """ + READY_AGENT + """
    ORDER BY a.id LIMIT :limit
"""


# Owners are in the same indexed membership set. Reading one outcome
# at a time lets SQLite stream the topic order and stop at the page limit.
KEEPER_OUTCOMES = """
    SELECT m.workspace_id,r.value AS researcher
    FROM workspace_members m INDEXED BY actor_workspaces
    LEFT JOIN metadata r ON r.key=:research_key || m.workspace_id
    WHERE m.actor_id=:actor AND m.workspace_id>=:workspace
      AND EXISTS (
          SELECT 1 FROM actors a LEFT JOIN hosted_seats s ON s.agent_id=a.id
          WHERE a.id=:actor AND a.kind='agent' AND a.enabled=1
            AND (s.id IS NULL OR (s.state='ready' AND s.end_state IS NULL))
      )
    ORDER BY m.workspace_id
"""

KEPT_WIKIS = """
    SELECT k.id,k.workspace_id,k.topic_id,k.name,k.mode AS purpose,k.purpose AS keeps,k.cadence,k.last_run_ms
    FROM topics t INDEXED BY workspace_topics
    CROSS JOIN knowledge_wikis k INDEXED BY knowledge_wiki_topic ON k.topic_id=t.id AND k.workspace_id=:workspace
      AND k.id>=CASE WHEN t.id=:topic THEN :wiki ELSE '' END
    WHERE t.workspace_id=:workspace AND t.id>=:topic AND (t.id,k.id)>(:topic,:wiki)
      AND k.state='current'
      AND CASE WHEN k.mode='learns' THEN coalesce(k.keeper_id,:researcher) ELSE k.keeper_id END=:actor
    ORDER BY t.id,k.id LIMIT :limit
"""

KEPT_TOPICS = """
    SELECT p.topic_id,t.workspace_id,substr(t.title,1,:title_limit) AS title,r.mode
    FROM topic_participants p INDEXED BY participant_topics
    CROSS JOIN topics t ON t.id=p.topic_id
    CROSS JOIN knowledge_reading_modes r ON r.topic_id=p.topic_id AND r.keeper_id=p.actor_id
    WHERE p.actor_id=:actor AND p.active=1 AND p.topic_id>:topic AND r.mode IN ('nightly','live')
      AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=t.workspace_id AND m.actor_id=:actor)
    ORDER BY p.topic_id LIMIT :limit
"""


def kept_cursor(section, cursor):
    if section == 'topics':
        _identifier(cursor, 'reading topic cursor')
        return
    if section != 'wikis' or not isinstance(cursor, list) or len(cursor) != 3:
        raise Refusal('INVALID_ARGUMENT', 'Use a cursor from the preceding page and its section')
    for key, value in zip(('outcome', 'topic', 'Wiki'), cursor):
        _identifier(value, key + ' cursor')


class WikiRecords:
    def _wiki_may_create(self, db, topic, actor):
        return manages_topic(db, topic, actor) and not self._closed(db, topic['workspace_id'])

    def _wiki(self, db, actor, wiki_id, *, include_archived=False, include_schedule=False):
        wiki_id = _identifier(wiki_id, 'wiki_id')
        if include_schedule:
            wiki = db.execute(
                "SELECT w.*,s.value AS cadence_schedule FROM knowledge_wikis w "
                "LEFT JOIN metadata s ON s.key=? || w.id WHERE w.id=?",
                (wiki_cadence.STATE, wiki_id),
            ).fetchone()
        else:
            wiki = db.execute("SELECT * FROM knowledge_wikis WHERE id=?", (wiki_id,)).fetchone()
        if wiki is None or (wiki['state'] != 'current' and not (include_archived and wiki['state'] == 'archived')):
            raise Refusal('FORBIDDEN', 'No permission for this wiki')
        self._workspace(db, actor, wiki['workspace_id'])
        return wiki

    def _wiki_topic(self, db, actor, topic_id, *, manage=False):
        topic = self._topic(db, actor, topic_id, manage=manage)
        self._workspace(db, actor, topic['workspace_id'])
        return topic

    def _wiki_keeper(self, db, keeper, workspace_id):
        _identifier(keeper, 'keeper_id')
        available = db.execute(
            "SELECT a.id,substr(a.name,1,128) AS name "
            "FROM actors a LEFT JOIN hosted_seats s ON s.agent_id=a.id "
            "WHERE a.id=? AND " + READY_AGENT,
            (keeper,),
        ).fetchone()
        if available is None:
            raise Refusal('INVALID_RECIPIENT', 'Choose an available keeper agent')
        self._workspace(db, keeper, workspace_id)
        return available

    @staticmethod
    def _wiki_keeper_name(db, keeper):
        if keeper is None:
            return None
        name = db.execute("SELECT substr(name,1,128) FROM actors WHERE id=?", (keeper,)).fetchone()
        return name[0] if name else None

    def _available_wiki_keeper(self, db, keeper, workspace_id):
        if keeper is None:
            return None
        try:
            return self._wiki_keeper(db, keeper, workspace_id)
        except Refusal as refusal:
            if refusal.code not in ('INVALID_RECIPIENT', 'FORBIDDEN'):
                raise
            return None

    def _wiki_keeper_id(self, db, wiki):
        keeper = wiki['keeper_id']
        if keeper is None and wiki['mode'] == 'learns':
            return self._research_agent(db, wiki['workspace_id'])
        return keeper

    def _wiki_researcher(self, db, wiki):
        keeper = wiki['keeper_id']
        if keeper is None:
            keeper = self._research_agent(db, wiki['workspace_id'])
        return self._available_wiki_keeper(db, keeper, wiki['workspace_id'])

    def _wiki_message_keeper(self, db, wiki):
        return self._available_wiki_keeper(db, self._wiki_keeper_id(db, wiki), wiki['workspace_id'])

    def _wiki_settings(self, db, topic, args, wiki=None):
        values = {
            'name': _knowledge_text(args.get('name', wiki['name'] if wiki else None), 'Wiki name', required=True).strip(),
            'purpose': _knowledge_text(args.get('keeps', wiki['purpose'] if wiki else ''), 'Keeps'),
            'keeper_id': args.get('keeper_id', wiki['keeper_id'] if wiki else None),
            'cadence': args.get('cadence', wiki['cadence'] if wiki else None),
            'approve_first': args.get('approve_first', bool(wiki['approve_first']) if wiki else False),
        }
        if values['cadence'] not in (None, *CADENCES):
            raise Refusal('INVALID_ARGUMENT', 'Choose a known Wiki cadence')
        if type(values['approve_first']) is not bool:
            raise Refusal('INVALID_ARGUMENT', 'Choose whether the keeper asks before recording')
        if values['keeper_id'] is not None and (wiki is None or 'keeper_id' in args):
            self._wiki_keeper(db, values['keeper_id'], topic['workspace_id'])
        return values

    def _signal_wiki_record(self, db, topic, wiki_id, version):
        self._change(db, 'workspace', topic['workspace_id'], 'knowledge_wiki', wiki_id, version)
        self._signal_knowledge_topic(db, topic['id'])

    def _wiki_changed(self, db, topic, wiki_id):
        version = self._touch_topic(db, topic)
        self._signal_wiki_record(db, topic, wiki_id, version)
        return version, [{'kind': 'topic', 'id': topic['id'], 'version': version}]

    def _wiki_requested_by(self, db, actor, topic, message_id):
        request_id = _identifier(message_id, 'asked_in')
        refused = Refusal('WIKI_NOT_ASKED', 'Name a message in this topic sent to you by a person who can make a Wiki here')
        if self._actor_kind(db, actor) != 'agent':
            raise refused
        request = db.execute(
            "SELECT m.author_id FROM messages m JOIN actors a ON a.id=m.author_id "
            "WHERE m.id=? AND m.topic_id=? AND a.kind='human' AND a.enabled=1 AND m.private_to IS NULL AND m.writer_id IS NULL "
            "AND NOT EXISTS (SELECT 1 FROM message_removals x WHERE x.message_id=m.id) "
            "AND NOT EXISTS (SELECT 1 FROM message_withdrawals x WHERE x.message_id=m.id) "
            "AND EXISTS (SELECT 1 FROM deliveries d INDEXED BY ordinary_message_delivery "
            "JOIN delivery_groups g ON g.id=d.group_id "
            "WHERE d.message_id=m.id AND d.recipient_id=? AND d.revision=1 AND d.answer_id IS NULL "
            "AND (d.state='acknowledged' OR (d.state='pending' AND g.active=1)) "
            "AND (m.addressees='[]' OR EXISTS (SELECT 1 FROM delivery_reasons r "
            "WHERE r.delivery_id=d.id AND r.reason='addressed')))",
            (request_id, topic['id'], actor),
        ).fetchone()
        if request is None:
            raise refused
        try:
            self._wiki_topic(db, request['author_id'], topic['id'], manage=True)
        except Refusal:
            raise refused
        self._refuse_if_closed(db, actor, topic['workspace_id'])
        return request_id

    def _command_wiki_create(self, db, actor, envelope):
        args, target = envelope['args'], envelope['target']
        if (set(target) != {'topic_id'} or set(args) - SETTINGS - {'purpose', 'from_suggestion', 'defer_keeper_tell', 'asked_in'}
                or args.get('purpose') not in PURPOSES):
            raise Refusal('INVALID_ARGUMENT', 'Give the Wiki topic, name and purpose')
        defer = args.get('defer_keeper_tell', False)
        if type(defer) is not bool or (defer and args['purpose'] != 'learns'):
            raise Refusal('INVALID_ARGUMENT', 'Only a Learns Wiki can wait to tell its keeper during setup')
        on_request = 'asked_in' in args
        topic = self._wiki_topic(db, actor, target['topic_id'], manage=not on_request)
        request_id = (self._wiki_requested_by(db, actor, topic, args['asked_in'])
                      if on_request else None)
        if on_request:
            if defer or 'from_suggestion' in args:
                raise Refusal('INVALID_ARGUMENT', 'A Wiki made on request gives its name, purpose and settings')
            if args.get('keeper_id') is None:
                args = dict(args, keeper_id=actor)
        values = self._wiki_settings(db, topic, args)
        if values['approve_first']:
            require_person_to_enable(db, actor)
        if args['purpose'] == 'keeps' and values['cadence'] is None:
            values['cadence'] = 'nightly'
        now = _now_ms()
        schedule = wiki_cadence.checked_schedule(args, values['cadence'], now)
        if request_id:
            request_key = WIKI_REQUEST_KEY + _json([request_id, name_key(values['name'])])
            made = db.execute("SELECT value FROM metadata WHERE key=?", (request_key,)).fetchone()
            if made is not None:
                raise Refusal('WIKI_MADE', f"That request already has this Wiki: {made['value']}")
        suggestion = None
        if 'from_suggestion' in args:
            suggestion = self._wiki_suggestion_create_source(db, actor, topic, args['from_suggestion'])
        wiki_id = 'wiki-' + uuid.uuid4().hex
        db.execute(
            "INSERT INTO knowledge_wikis (id,workspace_id,topic_id,name,mode,purpose,keeper_id,cadence,approve_first) "
            "VALUES (:id,:workspace,:topic,:name,:mode,:purpose,:keeper_id,:cadence,:approve_first)",
            dict(values, id=wiki_id, workspace=topic['workspace_id'], topic=topic['id'], mode=args['purpose']),
        )
        wiki_cadence.configure(self, db, dict(values, id=wiki_id, mode=args['purpose'], state='current'),
                               now, schedule=schedule)
        request_setup = request_id is not None and args['purpose'] == 'learns'
        if defer or request_setup:
            setup = {'waiting_for_questions': True}
            if request_setup:
                setup['setup_by'] = actor
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?)",
                       (KEEPER_TELL_KEY + wiki_id, _json(setup)))
        if request_id:
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (request_key, wiki_id))
            self._record_subjects(db, actor, topic, request_id, [{'kind': 'wiki', 'ref': wiki_id}])
            keeper = values['keeper_id']
            if keeper != actor:
                result, affected = self._tell_wiki_keeper(db, actor, envelope['operation_id'], topic,
                                                          self._wiki(db, actor, wiki_id), keeper,
                                                          setup=request_setup)
                return dict(result, asked_in=request_id), affected
        version, affected = self._wiki_changed(db, topic, wiki_id)
        result = {'wiki_id': wiki_id, 'topic_revision': version}
        if request_id:
            result['asked_in'] = request_id
        if suggestion is not None:
            source_wiki, rows = suggestion
            result['moved_facts'], changes = self._move_wiki_suggestion(
                db, actor, envelope['operation_id'], source_wiki, rows, wiki_id,
            )
            affected.extend(changes)
        return result, affected

    def _command_wiki_update(self, db, actor, envelope):
        args, target = envelope['args'], envelope['target']
        if set(target) != {'wiki_id'} or not args or set(args) - SETTINGS - {'resume_cadence', 'restore_cadence_from'}:
            raise Refusal('INVALID_ARGUMENT', 'Name a Wiki and the settings to edit')
        wiki = self._wiki(db, actor, target['wiki_id'])
        topic = self._wiki_topic(db, actor, wiki['topic_id'], manage=True)
        _revision(envelope['expected'], 'topic_revision', topic['version'])
        resume = 'resume_cadence' in args
        restore_plan = None
        if 'restore_cadence_from' in args:
            if 'cadence' in args or 'schedule' in args or resume:
                raise Refusal('INVALID_ARGUMENT', 'Restore a cadence without setting a new one')
            saved = committed_result(db, actor, args['restore_cadence_from'], 'wiki.update')
            if saved.get('wiki_id') != wiki['id'] or 'previous_plan' not in saved:
                raise Refusal('FORBIDDEN', 'No committed cadence change of yours for this Wiki')
            if saved['topic_revision'] != topic['version']:
                raise Refusal('REVISION_CONFLICT', 'The Wiki changed after this cadence change')
            restore_plan = saved['previous_plan']['state']
            args = dict(args, cadence=saved['previous_plan']['cadence'])
        switching = resume or args.get('cadence', wiki['cadence']) != wiki['cadence']
        prior = wiki_cadence.read_state(db, wiki['id']) if switching or 'schedule' in args else {}
        if resume:
            if args['resume_cadence'] is not True or 'cadence' in args or 'schedule' in args:
                raise Refusal('INVALID_ARGUMENT', 'Resume the saved cadence without setting a new one')
            if wiki['cadence'] != 'paused':
                raise Refusal('REVISION_CONFLICT', 'This Wiki is no longer paused')
            args = dict(args, cadence=wiki_cadence.resume_cadence(wiki, prior))
        values = self._wiki_settings(db, topic, args, wiki)
        current = dict(wiki, **values)
        now = _now_ms()
        schedule = wiki_cadence.checked_schedule(args, wiki_cadence.effective_cadence(current), now, prior)
        schedule_changed = schedule is not None and schedule != prior.get('schedule')
        if restore_plan is None and not schedule_changed and all(wiki[key] == value for key, value in values.items()):
            return {'wiki_id': wiki['id'], 'topic_revision': topic['version']}, []
        if not wiki["approve_first"] and values["approve_first"]:
            require_person_to_enable(db, actor)
        if wiki["approve_first"] and not values["approve_first"]:
            require_person_to_disable(db, actor)
        keeper_changed = values['keeper_id'] != wiki['keeper_id']
        previous = self._wiki_keeper_id(db, wiki) if keeper_changed else None
        db.execute(
            "UPDATE knowledge_wikis SET name=:name,purpose=:purpose,keeper_id=:keeper_id,"
            "cadence=:cadence,approve_first=:approve_first WHERE id=:id",
            dict(values, id=wiki['id']),
        )
        keeper_id = self._wiki_keeper_id(db, current) if keeper_changed else None
        if (schedule_changed or restore_plan is not None or previous != keeper_id
                or wiki_cadence.effective_cadence(wiki) != wiki_cadence.effective_cadence(current)):
            wiki_cadence.configure(self, db, current, now, previous=wiki, resume=resume, schedule=schedule,
                                   restore_plan=restore_plan)
        receipt = {'wiki_id': wiki['id']}
        if switching or schedule_changed:
            receipt['previous_plan'] = wiki_cadence.saved_plan(wiki, prior)
        if keeper_changed:
            pending = self._wiki_tell_record(db, wiki['id']).get('waiting_for_questions', False)
            if not pending:
                if previous != keeper_id:
                    db.execute("DELETE FROM metadata WHERE key=?", (KEEPER_TELL_KEY + wiki['id'],))
                if keeper_id != actor and self._available_wiki_keeper(db, keeper_id, wiki['workspace_id']):
                    result, affected = self._tell_wiki_keeper(db, actor, envelope['operation_id'],
                                                              topic, current, keeper_id)
                    if result['changed']:
                        return dict(receipt, topic_revision=result['topic_revision']), affected
        version, affected = self._wiki_changed(db, topic, wiki['id'])
        return dict(receipt, topic_revision=version), affected

    def _set_wiki_state(self, db, topic, wiki, state):
        wiki_id = wiki['id']
        db.execute("UPDATE knowledge_wikis SET state=? WHERE id=?", (state, wiki_id))
        wiki_cadence.configure(self, db, dict(wiki, state=state), _now_ms(), previous=wiki, preserve_slot=True)
        revision, affected = self._wiki_changed(db, topic, wiki_id)
        return {'wiki_id': wiki_id, 'state': state, 'topic_revision': revision}, affected

    def _command_wiki_archive(self, db, actor, envelope):
        target = envelope['target']
        if set(target) != {'wiki_id'} or envelope['args']:
            raise Refusal('INVALID_ARGUMENT', 'Name the Wiki to archive')
        wiki = self._wiki(db, actor, target['wiki_id'])
        topic = self._wiki_topic(db, actor, wiki['topic_id'], manage=True)
        _revision(envelope['expected'], 'topic_revision', topic['version'])
        require_wiki_recording(db, actor, wiki, removing=True)
        return self._set_wiki_state(db, topic, wiki, 'archived')

    def _command_wiki_restore(self, db, actor, envelope):
        target = envelope['target']
        if set(target) != {'wiki_id', 'operation_id'} or envelope['args']:
            raise Refusal('INVALID_ARGUMENT', 'Name the Wiki and Archive operation to undo')
        wiki = self._wiki(db, actor, target['wiki_id'], include_archived=True)
        topic = self._wiki_topic(db, actor, wiki['topic_id'], manage=True)
        archived = committed_result(db, actor, target['operation_id'], 'wiki.archive')
        if archived.get('wiki_id') != wiki['id'] or archived.get('state') != 'archived':
            raise Refusal('FORBIDDEN', 'No committed Archive of yours to undo for this Wiki')
        # A new message or another Wiki can advance the topic independently.
        change = latest_workspace_resource_change(db, wiki['workspace_id'], 'knowledge_wiki', wiki['id'])
        revision = change['version'] if change else 0
        _revision(envelope['expected'], 'topic_revision', revision)
        if wiki['state'] != 'archived' or archived['topic_revision'] != revision:
            raise Refusal('REVISION_CONFLICT', 'The Wiki changed after this Archive')
        return self._set_wiki_state(db, topic, wiki, 'current')

    @staticmethod
    def _wiki_tell_record(db, wiki_id):
        row = db.execute(
            "SELECT m.value,r.message_id AS removed FROM metadata m "
            "LEFT JOIN message_removals r ON r.message_id=json_extract(m.value,'$.message_id') "
            "WHERE m.key=?", (KEEPER_TELL_KEY + wiki_id,),
        ).fetchone()
        if row is None:
            return {}
        receipt = json.loads(row['value'])
        # A removed Tell can anchor a legacy weekly cadence but cannot wake anyone.
        return {'told_ms': receipt['told_ms']} if row['removed'] else receipt

    def _wiki_keeper_tell(self, db, wiki_id, keeper_id):
        receipt = self._wiki_tell_record(db, wiki_id) if keeper_id else {}
        if receipt.get('waiting_for_questions') or not keeper_id:
            return None
        return receipt if receipt.get('keeper_id') == keeper_id else None

    @staticmethod
    def _repeatable_record_wikis(db, actor, ids):
        # One bounded lookup for the manager's visible page. Match
        # _wiki_message_keeper and the current, unremoved Tell's exposure.
        if not ids:
            return set()
        rows = db.execute(
            "SELECT k.id FROM json_each(:ids) page CROSS JOIN knowledge_wikis k ON k.id=page.value "
            "CROSS JOIN workspaces w INDEXED BY sqlite_autoindex_workspaces_1 ON w.id=k.workspace_id "
            "CROSS JOIN actors a ON a.id=k.keeper_id "
            "LEFT JOIN hosted_seats s ON s.agent_id=a.id "
            "LEFT JOIN metadata t ON t.key=:tell||k.id "
            "WHERE a.id<>:actor AND " + READY_AGENT +
            " AND (a.id=w.owner_id OR EXISTS (SELECT 1 FROM workspace_members m "
            "WHERE m.workspace_id=w.id AND m.actor_id=a.id)) "
            "AND (json_extract(t.value,'$.keeper_id') IS NOT a.id "
            "OR EXISTS (SELECT 1 FROM message_removals WHERE message_id=json_extract(t.value,'$.message_id')) "
            "OR EXISTS (SELECT 1 FROM message_exposures WHERE actor_id=a.id "
            "AND message_id=json_extract(t.value,'$.message_id')))",
            dict(ids=_json(ids), actor=actor, tell=KEEPER_TELL_KEY))
        return {row["id"] for row in rows}

    def _wiki_keeper_tell_projection(self, db, wiki):
        receipt = self._wiki_keeper_tell(db, wiki['id'], self._wiki_keeper_id(db, wiki))
        if receipt is None:
            return None
        return dict(receipt, read=self._wiki_keeper_read_tell(db, receipt))

    @staticmethod
    def _wiki_keeper_read_tell(db, receipt):
        return db.execute("SELECT 1 FROM message_exposures WHERE actor_id=? AND message_id=?",
                          (receipt['keeper_id'], receipt['message_id'])).fetchone() is not None

    def _tell_wiki_keeper(self, db, actor, operation, topic, wiki, keeper_id, *,
                          setup=False, ask_again=False, scheduled=False):
        wiki_id = wiki['id']
        receipt = self._wiki_keeper_tell(db, wiki_id, keeper_id)
        if receipt is not None and not ((ask_again or scheduled) and self._wiki_keeper_read_tell(db, receipt)):
            return dict(wiki_id=wiki_id, topic_revision=topic['version'], keeper_tell=receipt, changed=False), []
        name = re.sub(r'([\\`*_[\]<>~:/?#-])', r'\\\1', ' '.join(wiki['name'].split()))
        if setup:
            body = f"The wiki **{name}** is being set up. Its starting questions are still being prepared."
        elif wiki['mode'] == 'learns':
            body = f"Please work on **{name}**: answer each open question on its Home page in plain English, then record the run."
        else:
            body = f"Please look after the wiki **{name}**."
        snapshot = self._writing({'body': body, 'addressees': [keeper_id], 'intent': 'tell'})
        message, affected = self._publish(db, actor, operation, topic['id'], snapshot, topic=topic,
                                          record_only=True, addressed_only=True)
        message_id = message['message_id']
        self._record_subjects(db, keeper_id if scheduled else actor, topic, message_id,
                              [{'kind': 'wiki', 'ref': wiki_id}])
        told = db.execute("SELECT sent_ms FROM messages WHERE id=?", (message_id,)).fetchone()[0]
        receipt = {'keeper_id': keeper_id, 'told_ms': told, 'message_id': message_id}
        if scheduled:
            receipt['scheduled'] = True
        if not setup:
            if not scheduled and wiki['cadence'] == 'weekly':
                wiki_cadence.anchor_weekly(self, db, wiki, told, preserve=ask_again and wiki['mode'] != 'learns')
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                       (KEEPER_TELL_KEY + wiki_id, _json(receipt)))
        version = message['topic']['version']
        self._signal_wiki_record(db, topic, wiki_id, version)
        return dict(wiki_id=wiki_id, topic_revision=version, keeper_tell=receipt, changed=True), affected

    def _command_wiki_tell_keeper(self, db, actor, envelope):
        target, args = envelope['target'], envelope['args']
        finish_setup = args.get('finish_setup', False)
        ask_again = args.get('ask_again', False)
        if (set(target) != {'wiki_id'} or set(args) - {'keeper_id', 'finish_setup', 'ask_again'}
                or type(finish_setup) is not bool or type(ask_again) is not bool):
            raise Refusal('INVALID_ARGUMENT', 'Name the Wiki whose keeper should receive the Tell')
        wiki = self._wiki(db, actor, target['wiki_id'])
        topic = self._wiki_topic(db, actor, wiki['topic_id'], manage=True)
        if ask_again and finish_setup:
            raise Refusal('INVALID_ARGUMENT', 'Finish Wiki setup before asking again')
        setup = self._wiki_tell_record(db, wiki['id'])
        pending = setup.get('waiting_for_questions', False)
        if pending and (not finish_setup or setup.get('setup_by')):
            raise Refusal('REVISION_CONFLICT', 'Finish the starting questions before telling the Wiki keeper')
        keeper = self._wiki_message_keeper(db, wiki)
        keeper_id = keeper['id'] if keeper else None
        if 'keeper_id' in args and _identifier(args['keeper_id'], 'keeper_id') != keeper_id:
            raise Refusal('REVISION_CONFLICT', 'The Wiki keeper changed before the Tell was sent')
        if keeper_id in (None, actor):
            if not pending:
                raise Refusal('INVALID_RECIPIENT', 'Choose an available keeper other than yourself')
            db.execute("DELETE FROM metadata WHERE key=?", (KEEPER_TELL_KEY + wiki['id'],))
            version, affected = self._wiki_changed(db, topic, wiki['id'])
            return dict(wiki_id=wiki['id'], topic_revision=version, keeper_tell=None, changed=False), affected
        return self._tell_wiki_keeper(db, actor, envelope['operation_id'], topic, wiki, keeper_id,
                                      ask_again=ask_again)

    def _tell_keeper_when_questions_are_saved(self, db, actor, operation, topic, wiki):
        setup = self._wiki_tell_record(db, wiki['id'])
        setup_by = setup.get('setup_by')
        if not setup_by:
            return None, []
        if actor != setup_by:
            try:
                self._wiki_topic(db, actor, topic['id'], manage=True)
            except Refusal as error:
                if error.code != 'FORBIDDEN':
                    raise
                return None, []
        key = KEEPER_TELL_KEY + wiki['id']
        keeper = self._wiki_message_keeper(db, wiki)
        if keeper is None:
            if setup.pop('waiting_for_questions', False):
                db.execute("UPDATE metadata SET value=? WHERE key=?", (_json(setup), key))
            return None, []
        if keeper['id'] == actor:
            db.execute("DELETE FROM metadata WHERE key=?", (key,))
            return None, []
        result, changes = self._tell_wiki_keeper(db, actor, operation, topic, wiki, keeper['id'])
        return result['keeper_tell'], changes

    def _command_wiki_ran(self, db, actor, envelope):
        if set(envelope['target']) != {'wiki_id'} or envelope['args']:
            raise Refusal('INVALID_ARGUMENT', 'Name the Wiki that ran')
        wiki = self._wiki(db, actor, envelope['target']['wiki_id'])
        keeper = wiki['keeper_id']
        if wiki['mode'] == 'learns':
            researcher = self._wiki_researcher(db, wiki)
            keeper = researcher['id'] if researcher is not None else None
        if keeper != actor:
            raise Refusal('FORBIDDEN', 'Only this Wiki’s keeper can record its run')
        topic = self._wiki_topic(db, actor, wiki['topic_id'])
        last_run_ms = max(_now_ms(), wiki['last_run_ms'] or 0)
        db.execute("UPDATE knowledge_wikis SET last_run_ms=? WHERE id=?", (last_run_ms, wiki['id']))
        receipt = self._wiki_keeper_tell(db, wiki['id'], actor)
        if wiki['mode'] == 'learns' and wiki['last_run_ms'] is None and self._closed(db, topic['workspace_id']) is None:
            home = self._research_home(db, wiki)
            if home is not None:
                owner = self._cover_owner(db, topic['id'])
                try:
                    scope = self._pin_topic(db, owner, topic['id'])
                    self._add_pin(db, owner, scope, {'kind': 'wiki_page', 'id': home, 'pinned_ms': last_run_ms},
                                  first=True)
                except Refusal:
                    # A private pin is optional. Never retry it on a later run, even after an unpin.
                    pass
        counts = wiki_question_counts(db, wiki['id'])
        if wiki_cadence.completed(db, wiki, receipt, last_run_ms):
            version, affected = wiki_done.completion_ask(self, db, actor, topic, wiki, receipt, last_run_ms, counts)
        else:
            version, affected = self._wiki_changed(db, topic, wiki['id'])
        return {'wiki_id': wiki['id'], 'last_run_ms': last_run_ms, 'topic_revision': version,
                'open_questions': counts['total'] - counts['answered']}, affected

    def _command_wiki_reading_mode_set(self, db, actor, envelope):
        args, target = envelope['args'], envelope['target']
        if set(target) != {'topic_id'} or set(args) != {'keeper_id', 'mode'} or args['mode'] not in READING_MODES:
            raise Refusal('INVALID_ARGUMENT', 'Choose a topic, keeper, and mode of off, nightly, or live')
        topic = self._wiki_topic(db, actor, target['topic_id'], manage=True)
        self._conversation_participation_refused(topic)
        _revision(envelope['expected'], 'topic_revision', topic['version'])
        keeper = _identifier(args['keeper_id'], 'keeper_id')
        mode = args['mode']
        present = mode != 'off'
        if present:
            self._wiki_keeper(db, keeper, topic['workspace_id'])
        else:
            agent = db.execute("SELECT 1 FROM actors WHERE id=? AND kind='agent'", (keeper,)).fetchone()
            if agent is None:
                raise Refusal('INVALID_RECIPIENT', 'Choose a keeper agent')
        key = topic['id'], keeper
        old = db.execute(
            "SELECT mode FROM knowledge_reading_modes WHERE topic_id=? AND keeper_id=?", key,
        ).fetchone()
        participant = db.execute(
            "SELECT active FROM topic_participants WHERE topic_id=? AND actor_id=?", key,
        ).fetchone()
        result = {'topic_id': topic['id'], 'keeper_id': keeper, 'mode': mode, 'topic_revision': topic['version']}
        if old and old['mode'] == mode and bool(participant and participant['active']) == present:
            return result, []
        db.execute(
            "INSERT INTO knowledge_reading_modes (topic_id,keeper_id,mode) VALUES (?,?,?) "
            "ON CONFLICT(topic_id,keeper_id) DO UPDATE SET mode=excluded.mode",
            (*key, mode),
        )
        if bool(participant and participant['active']) != present:
            participation, affected = self._command_participation_set(db, actor, {
                'target': target, 'args': {'actor_id': keeper, 'present': present},
                'expected': envelope['expected'],
            })
            version = participation['version']
        else:
            version = self._touch_topic(db, topic)
            affected = [{'kind': 'topic', 'id': topic['id'], 'version': version}]
        result['topic_revision'] = version
        return result, affected

    def _view_knowledge_wiki(self, db, actor, args):
        wiki = self._wiki(db, actor, args.get('wiki_id'), include_schedule=True)
        topic = self._wiki_topic(db, actor, wiki['topic_id'])
        keeper = self._available_wiki_keeper(db, wiki['keeper_id'], wiki['workspace_id'])
        return {
            'instance_id': self.instance_id,
            'wiki': {
                'id': wiki['id'], 'workspace_id': wiki['workspace_id'], 'topic_id': wiki['topic_id'],
                'name': wiki['name'], 'purpose': wiki['mode'], 'keeps': wiki['purpose'],
                'keeper_id': wiki['keeper_id'], 'keeper_name': self._wiki_keeper_name(db, wiki['keeper_id']),
                'cadence': wiki['cadence'], 'last_run_ms': wiki['last_run_ms'],
                **wiki_cadence.projection(wiki),
                'approve_first': bool(wiki['approve_first']),
                'keeper_tell': self._wiki_keeper_tell_projection(db, wiki),
            },
            'topic_revision': topic['version'],
            **({'run': wiki_done.run_changes(self, db, actor, wiki, args['run_ask_id'])}
               if 'run_ask_id' in args else {}),
            'can_update': self._wiki_may_create(db, topic, actor),
            'reachable_keeper_name': keeper['name'] if keeper else None,
        }

    def _view_knowledge_wiki_setup(self, db, actor, args):
        topic = self._wiki_topic(db, actor, args.get('topic_id'))
        workspace = topic['workspace_id']
        can_create = self._wiki_may_create(db, topic, actor)
        researcher = self._available_wiki_keeper(db, self._research_agent(db, workspace), workspace)
        keepers = db.execute(SETUP_KEEPERS, {
            'workspace': workspace, 'owner': topic['owner_id'],
            'topic': topic['id'], 'limit': SETUP_KEEPER_LIMIT,
        })
        researchers = db.execute(SETUP_RESEARCHERS, {
            'workspace': workspace, 'owner': topic['owner_id'], 'limit': LIMITS['workspace_members'],
        }).fetchall() if can_create else []
        return {
            'instance_id': self.instance_id, 'topic_id': topic['id'], 'can_create': can_create,
            'research_agent': dict(researcher) if researcher is not None else None,
            'keepers': [dict(keeper) for keeper in keepers],
            'researchers': [dict(agent) for agent in researchers],
        }

    def _view_knowledge_kept(self, db, actor, args):
        section = args.get('section')
        if section not in (None, 'wikis', 'topics'):
            raise Refusal('INVALID_ARGUMENT', 'Choose the wikis or topics section')
        limit = _page_size(args)
        # Reserve the outer JSON framing, then share its remaining budget
        # across the sections being returned.
        sections = (section,) if section is not None else ('wikis', 'topics')
        result = dict(instance_id=self.instance_id, **{name: {} for name in sections})
        framing_bytes = len(_json(result).encode('utf-8')) - 2 * len(sections)
        byte_limit = (LIMITS['summary_utf8_bytes'] - framing_bytes) // len(sections)
        if section in (None, 'wikis'):
            workspace, topic, wiki = args.get('cursor', ['', '', ''])
            rows = []
            outcomes = db.execute(KEEPER_OUTCOMES,
                                  dict(actor=actor, workspace=workspace, research_key=RESEARCH_AGENT_KEY))
            for outcome in outcomes:
                outcome_id = outcome['workspace_id']
                after_topic, after_wiki = (topic, wiki) if outcome_id == workspace else ('', '')
                rows.extend(db.execute(KEPT_WIKIS, dict(actor=actor, workspace=outcome_id,
                                                        researcher=outcome['researcher'], topic=after_topic,
                                                        wiki=after_wiki, limit=limit + 1 - len(rows))).fetchall())
                if len(rows) > limit:
                    break
            result['wikis'] = _bounded_page({}, rows, limit, dict,
                                            lambda row: [row['workspace_id'], row['topic_id'], row['id']],
                                            byte_limit=byte_limit)
        if section in (None, 'topics'):
            rows = db.execute(KEPT_TOPICS, dict(actor=actor, topic=args.get('cursor', ''), limit=limit + 1,
                                                title_limit=LIMITS['topic_list_title_chars'])).fetchall()
            result['topics'] = _bounded_page({}, rows, limit, dict, 'topic_id', byte_limit=byte_limit)
        return result

    def _view_knowledge_reading_mode(self, db, actor, args):
        topic = self._wiki_topic(db, actor, args.get('topic_id'))
        keeper = _identifier(args.get('keeper_id'), 'keeper_id')
        row = db.execute(
            "SELECT r.mode FROM knowledge_reading_modes r JOIN topic_participants p "
            "ON p.topic_id=r.topic_id AND p.actor_id=r.keeper_id AND p.active=1 "
            "JOIN actors a ON a.id=r.keeper_id AND a.enabled=1 "
            "JOIN workspaces w ON w.id=? AND (w.owner_id=a.id OR EXISTS ("
            "SELECT 1 FROM workspace_members m WHERE m.workspace_id=w.id AND m.actor_id=a.id)) "
            "WHERE r.topic_id=? AND r.keeper_id=?", (topic['workspace_id'], topic['id'], keeper),
        ).fetchone()
        return {'instance_id': self.instance_id, 'topic_id': topic['id'], 'keeper_id': keeper,
                'mode': row['mode'] if row else 'off', 'topic_revision': topic['version']}
