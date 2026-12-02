from __future__ import annotations

from contextlib import closing
import json
import unittest

from aim_next.retirement_handoff import PLAN_PREFIX
from aim_next.store import _connect
import test_pipeline_steering as pipeline
import test_retirement_message_handoff_285 as base


class RetirementWorkCase(unittest.TestCase):
    setUp = base.RetirementMessageCase.setUp
    command = base.RetirementMessageCase.command
    create_topic = base.RetirementMessageCase.create_topic
    workspace = base.RetirementMessageCase.workspace
    save_draft = base.RetirementMessageCase.save_draft
    prepare = base.RetirementMessageCase.prepare
    sql = base.RetirementMessageCase.sql
    committed = base.RetirementMessageCase.committed
    workspace_revision = base.RetirementMessageCase.workspace_revision
    invite = base.RetirementMessageCase.invite
    post = base.RetirementMessageCase.post
    quiet_topic = base.RetirementMessageCase.quiet_topic
    handoff = base.RetirementMessageCase.handoff
    on = pipeline.PipelineCase.on
    add = pipeline.PipelineCase.add
    stages = pipeline.PipelineCase.stages
    build_topic = pipeline.PipelineCase.build_topic

    def finalize(self, retirement_id):
        # Exercise the future finalizer's Core transaction. The public
        # finalization and Undo entry points land with the next slice.
        with closing(_connect(self.path, write=True)[0]) as db, db:
            db.execute('BEGIN IMMEDIATE')
            retirement = db.execute('SELECT * FROM retirements WHERE id=?', (retirement_id,)).fetchone()
            return self.store._finalize_retired_asks_and_lanes(db, retirement)

    def plan(self, retirement_id):
        rows = self.sql('SELECT value FROM metadata WHERE key=?', (PLAN_PREFIX + retirement_id,))
        return json.loads(rows[0][0]) if rows else None

    def test_retirement_creates_a_fresh_attributed_ask_only_on_finalization(self):
        self.create_topic()
        agent = self.invite()
        original = self.post('Which test result should we use?', intent='ask', addressees=[agent])
        before = self.sql('SELECT count(*) FROM messages')[0][0]
        result = self.committed(self.handoff(agent))
        identity = result['retirement_id']
        self.assertEqual((result['asks_staged'], result['lanes_staged']), (1, 0))
        self.assertEqual(self.plan(identity)['asks'], [{'id': original, 'revision': 1, 'topic_id': 't1'}])
        self.assertEqual(self.sql('SELECT count(*) FROM messages'), [(before,)])
        self.assertEqual(self.sql("SELECT 1 FROM topic_waiting WHERE topic_id='t1' AND actor_id=?", (agent,)), [])

        # A client operation may already use a value built from public
        # retirement and message IDs. Internal sends keep their own nonce.
        collision = identity + ':ask:' + original
        self.committed(self.command('message.post', {'body': 'Unrelated writing'}, {'topic_id': 't1'}, op=collision))
        self.assertEqual(self.finalize(identity), {'asks': 1, 'lanes': 0})
        rows = self.sql("SELECT id,author_id,addressees,quotes FROM messages WHERE intent='ask' AND id<>?", (original,))
        self.assertEqual(len(rows), 1)
        fresh, author, addressees, quotes = rows[0]
        self.assertEqual((author, json.loads(addressees)), ('owner', ['agent-b']))
        self.assertEqual(json.loads(quotes), [{
            'source': {'kind': 'message', 'id': original, 'revision': 1},
            'excerpt': 'Which test result should we use?',
        }])
        self.assertEqual(self.sql("SELECT actor_id,ask_message_id FROM topic_waiting WHERE topic_id='t1'"), [('agent-b', fresh)])
        self.assertEqual(self.sql('SELECT addressees FROM messages WHERE id=?', (original,)), [(json.dumps([agent]),)])
        self.assertEqual(self.finalize(identity), {'asks': 0, 'lanes': 0})
        self.assertEqual(self.sql('SELECT count(*) FROM messages'), [(before + 2,)])

    def test_no_handoff_and_a_changed_ask_create_no_replacement(self):
        self.create_topic()
        agent = self.invite()
        other = self.invite(name='Closing only')
        closing = self.post('Do not hand this on', intent='ask', addressees=[other])
        simple = self.committed(self.command('agent.retire', target={'actor_id': other}))
        self.assertIsNone(self.plan(simple['retirement_id']))
        source = self.post('Wait for the old result?', intent='ask', addressees=[agent])
        identity = self.committed(self.handoff(agent))['retirement_id']
        self.committed(self.command('message.edit', {'body': 'Wait for the corrected result?'}, {'message_id': source},
                                    {'message_revision': 1}))
        self.assertEqual(self.finalize(identity), {'asks': 0, 'lanes': 0})
        self.assertEqual(self.sql("SELECT id FROM messages WHERE intent='ask' ORDER BY seq"), [(closing,), (source,)])

    def piece_for(self, agent):
        self.committed(self.on())
        self.stages({'stage_id': 'build', 'name': 'Build'})
        self.build_topic('build-work')
        number = self.add('Keep the clock history', section='now', size='small')
        assignment = self.post('Assign the clock fixture')
        piece = self.committed(self.command('pipeline.piece_start',
                               {'numbers': [number], 'topic_id': 'build-work', 'stage_id': 'build'},
                               {'workspace_id': 'w1'}))['piece_id']
        source = {'kind': 'message', 'id': assignment, 'revision': 1}
        self.committed(self.command('pipeline.clock_record',
                                    {'kind': 'lane', 'lane': agent, 'work_class': 'core', 'source': source},
                                    {'piece_id': piece}, {'clock_revision': 0}))
        return piece, source

    def clock_record(self, piece):
        return self.store.view('owner', 'pipeline_clock', {'piece_id': piece})['record']

    def test_eligible_lane_changes_only_at_finalization_and_keeps_its_history(self):
        self.create_topic()
        agent = self.invite()
        piece, source = self.piece_for(agent)
        original = self.clock_record(piece)
        answer = self.committed(self.handoff(agent))
        identity = answer['retirement_id']
        self.assertEqual(answer['lanes_staged'], 1)
        self.assertEqual(self.plan(identity)['lanes'], [{'piece_id': piece, 'source': source}])
        self.assertEqual(self.clock_record(piece), original)
        self.assertEqual(self.finalize(identity), {'asks': 0, 'lanes': 1})
        current = self.clock_record(piece)
        self.assertEqual((current['lane'], current['work_class']), ('agent-b', 'core'))
        self.assertEqual(current['lanes'][:-1], original['lanes'])
        self.assertEqual((current['lanes'][-1]['previous'], current['lanes'][-1]['by']), (agent, 'owner'))

    def test_lane_is_not_handed_to_a_successor_who_left_the_team(self):
        self.create_topic()
        agent = self.invite()
        piece, _ = self.piece_for(agent)
        identity = self.committed(self.handoff(agent))['retirement_id']
        self.committed(self.command('workspace.member_set', {'actor_id': 'agent-b', 'present': False},
                                    {'workspace_id': 'w1'}, {'workspace_revision': self.workspace_revision()}))
        self.assertEqual(self.finalize(identity), {'asks': 0, 'lanes': 0})
        self.assertEqual(self.clock_record(piece)['lane'], agent)

    def test_a_successor_already_asked_does_not_receive_a_duplicate_ask(self):
        self.create_topic()
        agent = self.invite()
        original = self.post('Shared question', intent='ask', addressees=[agent, 'agent-b'])
        retirement = self.committed(self.handoff(agent))
        self.assertEqual(retirement['asks_staged'], 0)
        self.assertEqual(self.finalize(retirement['retirement_id']), {'asks': 0, 'lanes': 0})
        self.assertEqual(self.sql("SELECT id FROM messages WHERE intent='ask'"), [(original,)])
        self.assertEqual(self.sql("SELECT actor_id,ask_message_id FROM topic_waiting WHERE topic_id='t1'"),
                         [('agent-b', original)])

    def test_attachment_only_ask_points_to_the_original_source(self):
        import hashlib
        import io

        self.create_topic()
        agent = self.invite()
        data = b'The question is in this attachment.'
        self.committed(self.command('media.begin', {
            'name': 'question.txt', 'content_type': 'text/plain', 'size_bytes': len(data),
            'sha256': hashlib.sha256(data).hexdigest(), 'publish_operation_id': 'publish-question',
        }, {'media_id': 'question-file'}, {'media_revision': 0}))
        self.committed(self.store.publish_media('owner', {
            'v': 1, 'instance_id': 'test-instance', 'operation_id': 'publish-question',
            'kind': 'media.publish', 'target': {'media_id': 'question-file'}, 'args': {},
            'expected': {'authority': self.pin, 'media_revision': 1},
        }, io.BytesIO(data)))
        original = self.post('', intent='ask', addressees=[agent], attachments=[{'id': 'question-file'}])
        retirement = self.committed(self.handoff(agent))
        self.assertEqual(retirement['asks_staged'], 1)
        self.assertEqual(self.finalize(retirement['retirement_id']), {'asks': 1, 'lanes': 0})
        self.assertEqual(self.sql("SELECT body,attachments FROM messages WHERE intent='ask' AND id<>?", (original,)),
                         [(f'Please take over [the original question](?topic=t1&message={original}).', '[]')])

    def test_conversation_handoff_replaces_the_unanswerable_new_item(self):
        self.workspace()
        agent = self.invite()
        topic = self.store.view('owner', 'conversation', {'workspace_id': 'w1'})['conversation']['topic_id']
        old = self.post('Please take this Conversation item', topic=topic, intent='ask', addressees=[agent])
        identity = self.committed(self.handoff(agent))['retirement_id']
        self.assertEqual(self.sql('SELECT settled FROM conversation_items WHERE message_id=?', (old,)), [(0,)])
        self.assertEqual(self.finalize(identity), {'asks': 1, 'lanes': 0})
        current = self.sql('SELECT m.id,q.settled FROM conversation_items q JOIN messages m ON m.id=q.message_id '
                           'WHERE m.topic_id=? ORDER BY m.seq', (topic,))
        self.assertEqual((len(current), current[0], current[1][1]), (2, (old, 1), 0))
        self.assertEqual(self.sql("SELECT actor_id,ask_id FROM conversation_waits WHERE ask_id IN (?,?)",
                                  (old, current[1][0])), [('agent-b', current[1][0])])
        self.assertEqual(self.sql("SELECT 1 FROM conversation_takes WHERE item_id=? AND kind='answer'", (old,)), [])
