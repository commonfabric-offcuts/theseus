from __future__ import annotations

"""An addressed agent may use one current owner message for one target prompt."""

from unittest.mock import patch

from reader_fixture import ReaderCase


class CitedPromptCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.sql("INSERT INTO agent_invitations VALUES ('agent-a','w1','owner')")
        self.sql("UPDATE actors SET name='Copy editor' WHERE id='agent-a'")
        self.sql("UPDATE actors SET name='Alex' WHERE id='agent-b'")
        self.committed(self.command('participation.set', {'actor_id': 'agent-b', 'present': True}, {'topic_id': 't1'}))

    def word(self, body='Update the prompt of @agent-a.', recipients=('agent-b',), author='owner', **args):
        if recipients:
            args['addressees'] = list(recipients)
            if not args.get('whisper'):
                args['intent'] = 'tell'
        return self.committed(self.command('message.post', dict(args, body=body), {'topic_id': 't1'},
                                           actor=author))['message_id']

    def read(self, message=None, actor='agent-b', target='agent-a', **args):
        if message:
            args['because_message_id'] = message
        return self.store.view(actor, 'agent_prompt', dict(args, actor_id=target))

    def save(self, message=None, actor='agent-b', target='agent-a', version=0, body='Edited', op=None):
        args = {'body': body}
        if message:
            args['because_message_id'] = message
        return self.command('agent_prompt.save', args, {'actor_id': target}, {'prompt_revision': version},
                            actor=actor, op=op)

    def denied(self, message, reason, actor='agent-b', target='agent-a', version=0):
        before = self.sql('SELECT * FROM agent_prompt_versions')
        for result in (self.read(message, actor, target), self.save(message, actor, target, version)):
            self.assertEqual((result.get('error') or {}).get('code'), 'FORBIDDEN', result)
            self.assertIn(reason, result['error']['message'])
        self.assertEqual(self.sql('SELECT * FROM agent_prompt_versions'), before)

    def test_non_coordinator_current_prompt_only_owner_trail_notification_and_restore(self):
        self.sql("UPDATE actors SET name='Morgan' WHERE id='owner'")
        self.committed(self.save(actor='owner', body='Original'))
        word = self.word('Revise the prompt for Copy editor.')
        read = self.read(word)
        self.assertEqual((read['current_version'], read['prompt']['body']), (1, 'Original'))
        self.assertEqual(self.save(word)['error']['code'], 'REVISION_CONFLICT')
        self.assertFalse(self.sql("SELECT key FROM metadata WHERE key LIKE 'agent_prompt_because.%'"))
        saved = self.save(word, version=1, op='once')
        self.assertEqual(self.committed(saved)['version'], 2)
        self.assertEqual(saved, self.save(word, version=1, op='once'))
        self.denied(word, 'newer', version=2)
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='agent_prompt_because.v1:agent-a:2'"), [(word,)])
        self.assertEqual(self.sql("SELECT scope_id FROM changes WHERE scope_kind='actor' AND resource_kind='agent_prompt' "
                                  "AND resource_id='agent-a' AND version=2 AND scope_id='owner'"), [('owner',)])
        later = self.word()
        self.assertEqual(self.read(later, version=1)['error']['code'], 'FORBIDDEN')
        for view in ('agent_prompt_history', 'agent_roles'):
            self.assertEqual(self.store.view('agent-b', view, {'actor_id': 'agent-a'})['error']['code'], 'FORBIDDEN')
        self.committed(self.save(actor='owner', version=2, body=self.read(actor='owner', version=1)['prompt']['body']))
        self.denied(later, 'newer', version=3)
        history = self.store.view('owner', 'agent_prompt_history', {'actor_id': 'agent-a'})['items']
        self.assertEqual([row['version'] for row in history], [3, 2, 1])
        self.assertEqual(self.read(actor='owner')['prompt']['body'], 'Original')
        self.assertFalse(history[0].get('because_message_id'))
        for item in (history[1], self.read(actor='owner', version=2)['prompt']):
            self.assertEqual((item['editor_id'], item['editor_name']), ('agent-b', 'Alex'))
            self.assertEqual((item['because_message_id'], item['because_topic_id']), (word, 't1'))
            self.assertEqual(item['because_author_name'], 'Morgan')

    def test_only_the_addressed_agent_and_only_another_agents_prompt(self):
        self.denied(None, 'readable')
        self.denied('missing-message', 'readable')
        word = self.word()
        self.denied(word, 'readable', actor='outsider')
        self.denied(word, 'another agent', actor='agent-a')
        self.denied(word, 'agent', target='owner')
        self.denied(word, 'agent', target='unknown')
        self.denied(word, 'agent', actor='other-reader')
        self.denied(self.word(author='agent-a'), 'recorded owner')
        other = self.word(recipients=('agent-a',))
        visible = self.store.view('agent-b', 'topic_messages', {'topic_id': 't1'})
        self.assertIn(other, [row['id'] for row in visible['items']])
        self.denied(other, 'address')
        self.denied(self.word('Alex can see this about agent-a.', recipients=()), 'address')
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-b'")
        for result in (self.read(word), self.save(word)):
            self.assertEqual(result['error']['code'], 'INVALID_ACTOR')

    def test_recipient_dossier_root_and_dossier_name(self):
        root = self.word('Prompt for agent-a', recipients=())
        named = self.word('Prompt change', recipients=())
        self.committed(self.command('stack.name', {'name': 'Copy editor prompt'},
                                    {'message_id': named}, {'name_revision': 0}))
        for word in (self.word('Make the change.', recipients=('agent-b', 'agent-a')),
                     self.word('Make the change.', reply_to=root),
                     self.word('Make the change.', reply_to=named)):
            self.assertEqual(self.read(word)['current_version'], 0)
        self.committed(self.save(word))

    def test_edits_and_retraction_rechecked_between_read_and_save(self):
        word = self.word('Change @agent-a-plus, the Copy editors.')
        self.denied(word, 'name')
        self.committed(self.command('message.edit', {'body': 'Change @Copy editor.'},
                                    {'message_id': word}, {'message_revision': 1}))
        self.assertEqual(self.read(word)['current_version'], 0)
        self.committed(self.command('message.edit', {'body': 'Leave everything alone.'},
                                    {'message_id': word}, {'message_revision': 2}))
        self.denied(word, 'name')
        second = self.word()
        self.committed(self.command('message.retract', target={'message_id': second}))
        self.denied(second, 'retracted')

    def test_edit_removing_either_addressed_name_revokes_read_and_save(self):
        for text, reason in (('@agent-b please change another prompt.', 'name'),
                             ('Someone else, please change @agent-a.', 'address')):
            word = self.word('@agent-b please change @agent-a.', recipients=('agent-b', 'agent-a'))
            self.assertEqual(self.read(word)['current_version'], 0)
            self.committed(self.command('message.edit', {'body': text},
                                        {'message_id': word}, {'message_revision': 1}))
            self.denied(word, reason)
            self.committed(self.command('message.edit', {'body': '@Alex, please change Copy editor.'},
                                        {'message_id': word}, {'message_revision': 2}))
            self.assertEqual(self.read(word)['current_version'], 0)
        direct = self.word('Please make the change.', recipients=('agent-b', 'agent-a'))
        self.committed(self.command('message.edit', {'body': 'Please make the change today.'},
                                    {'message_id': direct}, {'message_revision': 1}))
        self.assertEqual(self.read(direct)['current_version'], 0)
        self.committed(self.save(direct))

    def test_addressee_added_by_edit_must_still_be_named(self):
        word = self.word('Please change @agent-a.', recipients=())
        self.committed(self.command('message.edit', {'body': '@agent-b please change @agent-a.', 'asks': ['agent-b']},
                                    {'message_id': word}, {'message_revision': 1}))
        self.assertEqual(self.read(word)['current_version'], 0)
        self.committed(self.command('message.edit', {'body': 'Someone else, please change @agent-a.'},
                                    {'message_id': word}, {'message_revision': 2}))
        self.denied(word, 'address')

    def test_edit_removing_a_web_mention_shadowed_by_a_longer_name(self):
        # Web resolves the @Copy token as an addressee, while the full name
        # “Copy editor” identifies a different agent in the prompt request.
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('copy','agent','Copy')")
        self.sql("INSERT INTO workspace_members VALUES ('w1','copy')")
        self.sql("INSERT INTO agent_invitations VALUES ('copy','w1','owner')")
        word = self.word('Please ask @Copy editor today.', recipients=('agent-b', 'copy'))
        self.committed(self.command('message.edit', {'body': 'Please ask @Copy editor now.'},
                                    {'message_id': word}, {'message_revision': 1}))
        self.assertEqual(self.read(word, target='copy')['current_version'], 0)
        self.committed(self.command('message.edit', {'body': 'Please ask someone else.'},
                                    {'message_id': word}, {'message_revision': 2}))
        self.denied(word, 'name', target='copy')

    def test_citation_cannot_import_a_seat_file(self):
        word = self.word()
        with patch('aim_next.agent_prompts._seat_prompt_body') as read_file:
            result = self.command('agent_prompt.save', {'seat_file': True, 'because_message_id': word},
                                  {'actor_id': 'agent-a'}, {'prompt_revision': 0}, actor='agent-b')
        read_file.assert_not_called()
        self.assertEqual(result['error']['code'], 'FORBIDDEN')
        self.assertIn('owner', result['error']['message'])
        self.assertEqual(self.read(word)['current_version'], 0)

    def test_membership_at_save_and_equal_timestamp(self):
        word = self.word()
        sent, = self.sql('SELECT sent_ms FROM messages WHERE id=?', (word,))[0]
        with patch('aim_next.agent_prompts._now_ms', return_value=sent):
            self.committed(self.save(actor='owner'))
        self.denied(word, 'newer', version=1)
        new = self.word()
        self.assertEqual(self.read(new)['current_version'], 1)
        self.sql("DELETE FROM workspace_members WHERE workspace_id='w1' AND actor_id='agent-a'")
        self.denied(new, 'outcome', version=1)

    def test_delegated_words_and_held_messages_cannot_authorize(self):
        with patch('aim_next.delegation.ENABLED', True):
            self.committed(self.command('workspace.delegation_set', {'writer_id': 'agent-a', 'present': True},
                                        {'workspace_id': 'w1'}))
            sent = self.store.command('agent-a', {
                'v': 1, 'instance_id': 'test-instance', 'operation_id': 'delegated-request', 'kind': 'message.post',
                'for_actor': 'owner', 'for_workspace': 'w1', 'target': {'topic_id': 't1'},
                'expected': {'authority': self.pin},
                'args': {'body': 'Update the prompt for agent-a.', 'intent': 'tell', 'addressees': ['agent-b'],
                         'divergence_reason': 'Separate synthetic fixture investigation'}})
            self.denied(self.committed(sent)['message_id'], 'recorded owner')
        word = self.word()
        self.committed(self.command('message.edit_open', {'holder': 'fixture'}, {'message_id': word}))
        for result in (self.read(word), self.save(word)):
            self.assertEqual(result['error']['code'], 'MESSAGE_HELD')

    def test_a_private_owner_request_stays_private_on_the_next_authorized_read(self):
        private = self.word(whisper=True)
        self.committed(self.save(private))
        self.assertEqual(self.read(actor='owner')['prompt']['because_message_id'], private)
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('third','agent','Third')")
        self.sql("INSERT INTO workspace_members VALUES ('w1','third')")
        self.committed(self.command('participation.set', {'actor_id': 'third', 'present': True}, {'topic_id': 't1'}))
        self.denied(private, 'readable', actor='third', version=1)
        later = self.word(recipients=('third',))
        view = self.read(later, actor='third')
        self.assertEqual(view['prompt']['body'], 'Edited')
        self.assertIsNone(view['prompt']['because_message_id'])
        self.assertIsNone(view['prompt']['because_topic_id'])
        self.assertNotIn('because_author_name', view['prompt'])
        self.assertNotIn(private, str(view))

    def test_agent_whisper_and_ambiguous_name_do_not_grant_access(self):
        question = self.word(whisper=True)
        private = self.word(author='agent-b', recipients=('owner',), whisper=True, reply_to=question,
                            reply_without_quote='Answering the entire request')
        for result in (self.read(private), self.save(private)):
            self.assertIn('whisper', result['error']['message'])
        self.sql("UPDATE actors SET name='Copy editor' WHERE id='agent-b'")
        self.denied(self.word('Change the Copy editor prompt.'), 'name')
        self.assertEqual(self.read(self.word())['current_version'], 0)

    def test_an_unrelated_message_cannot_be_made_authority_by_a_later_dossier_change(self):
        root = self.word('A different question', recipients=())
        word = self.word('Please take care of it.', reply_to=root)
        self.committed(self.command('stack.name', {'name': 'Copy editor prompt'}, {'message_id': root}, {'name_revision': 0}))
        self.denied(word, 'name')
        self.committed(self.command('message.edit', {'body': 'Change the agent-a prompt.'},
                                    {'message_id': root}, {'message_revision': 1}))
        self.denied(word, 'name')
        earlier = self.word('Change the agent-a prompt.', recipients=())
        unrelated = self.word('Take care of this.')
        self.committed(self.command('stack.join', {'into': earlier}, {'message_id': unrelated}, {'join_revision': 0}))
        self.denied(unrelated, 'name')

    def test_a_longer_team_name_identifies_only_that_agent(self):
        for member in ('copy', 'editor'):
            self.sql("INSERT INTO actors(id,kind,name) VALUES (?,'agent',?)", (member, member.title()))
            self.sql("INSERT INTO workspace_members VALUES ('w1',?)", (member,))
            self.sql("INSERT INTO agent_invitations VALUES (?,'w1','owner')", (member,))
        word = self.word('Update the @Copy editor prompt.')
        self.denied(word, 'name', target='copy')
        self.denied(word, 'name', target='editor')
        self.assertEqual(self.read(word)['current_version'], 0)
        self.committed(self.save(word))
        self.committed(self.save(self.word('Change Copy and Copy editor.'), target='copy'))
