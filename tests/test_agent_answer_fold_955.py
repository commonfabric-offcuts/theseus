from __future__ import annotations

import hashlib
import io
from pathlib import Path
import unittest
from unittest.mock import patch

from test_stacks import StackCase


class AgentAnswerFold955Case(StackCase):
    """Real Core transactions in ReaderCase's owned temporary instance."""

    def setUp(self):
        super().setUp()
        self.participation('other-reader', True)

    def reply(self, parent, actor='agent-a', op=None):
        return self.command('message.post', {
            'body': 'The answer is ready.', 'reply_to': parent,
            **({'reply_without_quote': 'The isolated955 check answers the whole request.',
                'no_exchange': 'Exercise an ordinary reply.'} if actor.startswith('agent-') else {}),
        }, target={'topic_id': 't1'}, actor=actor, op=op)

    def folded(self, message, actor='owner'):
        acts = self.acts(message, actor=actor)
        return acts['folded'], acts['fold_revision']

    def test_agent_answer_leaves_every_reader_open_without_a_personal_change(self):
        parent = self.post('My question.', actor='owner')
        before = self.sql('SELECT COALESCE(MAX(seq),0) FROM changes')[0][0]
        answer = self.committed(self.reply(parent))['message_id']
        for reader in ('owner', 'agent-a', 'other-reader'):
            self.assertEqual(self.folded(parent, reader), (False, 0))
        self.assertEqual(self.folded(answer), (False, 0))
        self.assertEqual(self.told(after=before), [])
        self.assertEqual(self.rows('fold'), [])

    def historical_fold(self, message):
        # The exact personal row written by item 955 before the change.
        self.sql("""INSERT INTO message_acts(kind,message_id,topic_id,seq,owner,actor_id,value,at_ms,revision)
                    SELECT 'fold',id,topic_id,seq,author_id,'agent-a','{"folded":true}',sent_ms,1
                    FROM messages WHERE id=?""", (message,))

    def test_historical_agent_fold_keeps_its_revision_for_either_manual_choice(self):
        for choice in (True, False):
            with self.subTest(choice=choice):
                parent = self.post('My question.', actor='owner')
                self.historical_fold(parent)
                self.assertEqual(self.folded(parent), (False, 1))
                page = self.store.view('owner', 'message_acts', {'topic_id': 't1', 'message_ids': [parent]})
                acts = page['items'][0]['acts']
                self.assertEqual((acts['folded'], acts['fold_revision']), (False, 1))
                self.assertEqual(self.folded(parent, 'other-reader'), (False, 0))
                self.rejected(self.fold(parent, on=choice), 'REVISION_CONFLICT')
                saved = self.committed(self.fold(parent, on=choice, revision=1))
                self.assertTrue(saved['changed'])
                self.assertEqual(self.folded(parent), (choice, 2))
                self.committed(self.reply(parent))
                self.committed(self.reply(parent, actor='owner'))
                self.assertEqual(self.folded(parent), (choice, 2))
                self.assertFalse(self.committed(self.fold(parent, on=choice, revision=2))['changed'])
                self.committed(self.fold(parent, on=not choice, revision=2))
                self.assertEqual(self.folded(parent), (not choice, 3))
                self.assertEqual(self.sql("SELECT owner,actor_id,revision FROM message_acts "
                                          "WHERE message_id=? AND kind='fold' ORDER BY revision", (parent,)),
                                 [('owner', 'agent-a', 1), ('owner', 'owner', 2), ('owner', 'owner', 3)])

    def test_fold_through_includes_historical_folds_at_the_next_revision(self):
        root = self.post('Opening.', actor='owner')
        reply = self.post('More detail.', actor='owner', reply_to=root)
        self.historical_fold(reply)
        saved = self.committed(self.command('message.fold_through', {}, target={'message_id': reply},
                                            expected={'fold_revision': 1}))
        self.assertEqual(saved['folds'], [{'message_id': root, 'fold_revision': 1},
                                          {'message_id': reply, 'fold_revision': 2}])
        self.assertEqual(self.folded(reply), (True, 2))

    def test_batch_star_and_undo_do_not_restore_an_agent_fold_as_my_choice(self):
        root = self.post('My opening.', actor='owner')
        self.historical_fold(root)
        target = {'message_id': root, 'revision': 0, 'stars': {}, 'fold_revision': 1}
        receipt = self.command('stack.batch', {'act': 'message.star', 'starred': True, 'targets': [target]},
                               target={'topic_id': 't1'})
        self.committed(receipt)
        self.assertTrue(self.acts(root)['starred'])
        self.assertEqual(self.folded(root), (False, 1))
        self.committed(self.command('stack.batch_undo', {}, target={'topic_id': 't1', 'operation_id': receipt['operation_id']}))
        self.assertFalse(self.acts(root)['starred'])
        self.assertEqual(self.folded(root), (False, 1))

    def test_undo_of_an_old_batch_star_restores_only_a_real_manual_fold(self):
        for original in ('agent-a', 'owner'):
            with self.subTest(original=original):
                root = self.post('Earlier opening.', actor='owner')
                self.committed(self.fold(root))
                target = {'message_id': root, 'revision': 0, 'stars': {}, 'fold_revision': 1}
                batch = self.command('stack.batch', {'act': 'message.star', 'starred': True, 'targets': [target]},
                                     target={'topic_id': 't1'})
                saved = self.committed(batch)['changes'][0]['acts'][1]
                self.assertEqual((saved['kind'], saved['previous'], saved['before_revision']),
                                 ('message.fold', {'folded': True}, 1))
                # Before 2125 both kinds of fold produced that same receipt.
                # Only the writer of the original row distinguishes the histories.
                self.sql("UPDATE message_acts SET actor_id=? WHERE message_id=? AND kind='fold' "
                         "AND owner='owner' AND revision=1", (original, root))
                self.assertEqual(self.folded(root), (False, 2))
                undo = self.command('stack.batch_undo', {}, target={'topic_id': 't1', 'operation_id': batch['operation_id']})
                restored = self.committed(undo)['changes'][0]['acts'][1]
                expected = original == 'owner'
                self.assertEqual((restored['value'], restored['revision']), ({'folded': expected}, 3))
                self.assertEqual(self.folded(root), (expected, 3))
                self.assertFalse(self.acts(root)['starred'])

    def test_no_reply_other_person_and_agent_thumb_do_not_fold_the_author(self):
        parent = self.post('Still reading.', actor='owner')
        self.assertEqual(self.folded(parent), (False, 0))
        self.committed(self.reply(parent, actor='other-reader'))
        self.assertEqual(self.folded(parent), (False, 0))
        self.assertEqual(self.folded(parent, 'other-reader'), (True, 1), 'existing377 replier behavior stays')
        self.committed(self.command('message.thumb', {'thumbed': True}, target={'message_id': parent},
                                    expected={'thumb_revision': 0}, actor='agent-a'))
        self.assertEqual(self.folded(parent), (False, 0))

    def test_star_and_private_note_protect_the_author_without_exposing_note_words(self):
        starred = self.post('Keep my star.', actor='owner')
        noted = self.post('Keep my note.', actor='owner')
        self.committed(self.star(starred))
        self.committed(self.command('note.save', {'source_ref': {'kind': 'message', 'id': noted}, 'body': 'Private955 words.'},
                                    target={'note_id': '955-note'}, expected={'note_revision': 0}))
        for parent in (starred, noted):
            receipt = self.reply(parent)
            self.committed(receipt)
            self.assertEqual(self.folded(parent), (False, 0))
            self.assertNotIn('Private955 words.', str(receipt))
        self.assertTrue(self.acts(starred)['starred'])

    def test_manual_unfold_stays_open_when_another_agent_answer_arrives(self):
        parent = self.post('Read this again.', actor='owner')
        self.committed(self.fold(parent))
        self.committed(self.reply(parent))
        self.assertEqual(self.folded(parent), (True, 1))
        self.committed(self.fold(parent, on=False, revision=1))
        self.committed(self.reply(parent))
        self.assertEqual(self.folded(parent), (False, 2))

    def test_picture_opening_waits_for_a_manual_fold_after_either_reply(self):
        data = (Path(__file__).parent / "fixtures" / "media" / "one.png").read_bytes()
        publish = "publish-1206-picture"
        target = {"media_id": "1206-picture"}
        self.committed(self.command("media.begin", {
            "name": "harbor.png", "content_type": "image/png", "size_bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "publish_operation_id": publish,
        }, target=target, expected={"media_revision": 0}))
        envelope = self.envelope("media.publish", target, {}, {"media_revision": 1}, op=publish)
        self.assertTrue(self.committed(self.store.publish_media("owner", envelope, io.BytesIO(data)))["inline"])
        attachments = [{"id": target["media_id"]}]
        for replier in ("agent-a", "owner"):
            with self.subTest(replier=replier):
                opening = self.post("", actor="owner", attachments=attachments)
                first = self.reply(opening, actor=replier, op=f"1206-{replier}-first")
                self.committed(first)
                self.assertEqual(self.folded(opening), (False, 0))
                self.assertEqual(self.reply(opening, actor=replier, op=f"1206-{replier}-first"), first)
                self.committed(self.fold(opening))
                self.committed(self.reply(opening, actor=replier))
                self.assertEqual(self.folded(opening), (True, 1))

        parent = self.post("Harbor crew.", actor="owner")
        picture_reply = self.post("Harbor map.", actor="owner", reply_to=parent, attachments=attachments)
        self.committed(self.reply(picture_reply))
        self.assertEqual(self.folded(picture_reply), (False, 0))
        self.committed(self.reply(picture_reply, actor='other-reader'))
        self.assertEqual(self.folded(picture_reply, 'other-reader'), (True, 1))
        joined = self.post("", actor="owner", attachments=attachments)
        self.committed(self.join(joined, parent))
        self.committed(self.reply(joined))
        self.assertEqual(self.folded(joined), (False, 0))
        self.committed(self.reply(joined, actor='other-reader'))
        self.assertEqual(self.folded(joined, 'other-reader'), (True, 1))

    def test_retry_keeps_the_same_answer_and_never_folds(self):
        parent = self.post('One answer.', actor='owner')
        first = self.reply(parent, op='955-once')
        self.committed(first)
        self.assertEqual(self.folded(parent), (False, 0))
        self.assertEqual(self.reply(parent, op='955-once'), first)
        self.assertEqual(self.sql("SELECT COUNT(*) FROM message_acts WHERE kind='fold' AND message_id=?", (parent,)), [(0,)])

    def test_an_agents_message_and_an_unreadable_author_get_no_personal_fold(self):
        agent_parent = self.post('An agent message.', actor='agent-a', divergence_reason='Separate955 actor-kind control.')
        self.committed(self.reply(agent_parent))
        self.assertEqual(self.folded(agent_parent, 'agent-a'), (False, 0))
        parent = self.post('A person who later leaves.', actor='other-reader')
        self.participation('other-reader', False)
        self.committed(self.reply(parent))
        self.assertEqual(self.sql("SELECT COUNT(*) FROM message_acts WHERE kind='fold' AND message_id=?", (parent,)), [(0,)])

    def test_private_reply_and_conversation_do_not_broaden_the_dossier_rule(self):
        private = self.post('Between us.', actor='owner', whisper=True, addressees=['agent-a'])
        self.committed(self.command('message.post', {'body': 'A private answer.', 'reply_to': private, 'whisper': True,
                                                   'addressees': ['owner'], 'reply_without_quote': 'Private955 control.'},
                                    target={'topic_id': 't1'}, actor='agent-a'))
        self.assertEqual(self.folded(private), (False, 0))
        workspace = self.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']
        self.committed(self.command('workspace.coordinator_set', {'actor_id': 'agent-a'}, target={'workspace_id': 'w1'},
                                    expected={'workspace_revision': workspace['version']}))
        topic = self.store.view('owner', 'conversation', {'workspace_id': 'w1'})['conversation']['topic_id']
        parent = self.post('An item for the coordinator.', actor='owner', topic=topic)
        self.committed(self.command('message.post', {'body': 'Answered.', 'reply_to': parent, 'reply_without_quote': 'Conversation955 control.'},
                                    target={'topic_id': topic}, actor='agent-a'))
        self.assertEqual(self.acts(parent, topic=topic)['folded'], False)

    def test_failed_fold_rolls_back_the_reply_and_retry_can_publish_both(self):
        parent = self.post('All or neither.', actor='agent-a')
        record = self.store._record_act
        def interrupted(*args, **kwargs):
            result = record(*args, **kwargs)
            if args[1] == 'fold':
                raise RuntimeError('955 interrupted after recording fold')
            return result
        with patch.object(self.store, '_record_act', interrupted):
            with self.assertRaisesRegex(RuntimeError, '955 interrupted'):
                self.reply(parent, actor='owner', op='955-rollback')
        self.assertEqual(self.folded(parent), (False, 0))
        self.assertEqual(self.sql("SELECT COUNT(*) FROM messages WHERE operation_id='955-rollback'"), [(0,)])
        self.committed(self.reply(parent, actor='owner', op='955-rollback'))
        self.assertEqual(self.folded(parent), (True, 1))


if __name__ == '__main__':
    unittest.main()
