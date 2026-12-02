from __future__ import annotations

import time
from unittest.mock import patch

from aim_next import delegation
import test_delegated_post_303 as fixture
from test_wake_contract import own_cases


@own_cases
class DelegatedCredit(fixture.DelegatedPost):
    @patch.object(delegation, 'ENABLED', True)
    def test_work_events_credit_the_writer_only_inside_the_recorded_outcome(self):
        self.commit(self.grant())
        for workspace in ('w1', 'w2'):
            self.commit(self.command('pipeline.configure', {'enabled': True}, {'workspace_id': workspace}))
        now = int(time.time() * 1000)
        post = self.request('delegated-credit', body='Public update for the work run')
        message = self.commit(self.store.command('agent-a', post))['message_id']
        filing = self.request('delegated-filing', 'pipeline.item_add', title='One piece', sources=[{'note': 'Fixture'}])
        filing['target'] = {'workspace_id': 'w1'}
        self.commit(self.store.command('agent-a', filing))
        self.commit(self.grant(False))

        def events(workspace):
            return self.store.view('agent-b', 'pipeline_events', {'workspace_id': workspace, 'include_writing': True,
                'include_commands': True, 'window': {'from_ms': now - 1000, 'until_ms': now + 10000}})['items']

        credited = [event for event in events('w1') if event.get('writer_id')]
        self.assertCountEqual([(event['kind'], event['writer_id'], event['by']) for event in credited],
                              [('message', 'agent-a', 'owner'), ('filed', 'agent-a', 'owner'),
                               ('command', 'agent-a', 'owner'), ('command', 'agent-a', 'owner')])
        self.assertEqual(next(event for event in credited if event['kind'] == 'message')['message_id'], message)
        self.assertFalse(any(event.get('writer_id') for event in events('w2')))

    @patch.object(delegation, 'ENABLED', True)
    def test_the_writer_answers_its_own_unanswered_health_wakes(self):
        self.commit(self.grant())
        now = int(time.time() * 1000)
        for actor in ('agent-a', 'agent-b'):
            self.sql('INSERT INTO wake_facts(recipient_id,unanswered_wakes,unanswered_since_ms) VALUES (?,3,?)', (actor, now))
        self.commit(self.store.command('agent-a', self.request('healthy-writer', body='A real delegated act')))
        self.assertEqual(self.sql('SELECT recipient_id,unanswered_wakes FROM wake_facts WHERE recipient_id IN '
                                  "('agent-a','agent-b') ORDER BY recipient_id"), [('agent-a', 0), ('agent-b', 3)])
