from __future__ import annotations

import hashlib
import json
import time
import unittest
from unittest.mock import patch

from aim_next import Store, live, passkey_sign_in, server
from aim_next.passkey_setup import encoded
from aim_next.people_http import COOKIE_NAME
import test_people_http_352 as web
import test_people_http_353 as identity
import test_people_live_354 as stream
import test_releases as releases
import test_tool_core as tools


class PeopleIsolationCase(unittest.TestCase):
    call = web.PeopleHTTPCase.call
    request = web.PeopleHTTPCase.request
    stop = web.PeopleHTTPCase.stop
    sql = web.PeopleHTTPCase.sql
    seed_session = web.PeopleHTTPCase.seed_session
    signed = identity.PeopleIdentityCase.signed
    command = identity.PeopleIdentityCase.command
    view = identity.PeopleIdentityCase.view
    envelope = identity.PeopleIdentityCase.envelope
    post = identity.PeopleIdentityCase.post
    raw_post = identity.PeopleIdentityCase.raw_post
    open = stream.PeopleLiveCase.open
    line = stream.PeopleLiveCase.line
    assert_closed = stream.PeopleLiveCase.assert_closed

    def setUp(self):
        web.PeopleHTTPCase.setUp(self, with_live=True)
        self.alice, self.bob = self.signed('alice', 10), self.signed('bob', 20)
        self.private = self.room('private', [])
        self.shared = self.room('shared', ['bob'])

    def room(self, name, team):
        def commit(kind, args, target=None, expected=None, op=None):
            receipt = self.command(kind, args, target, expected, actor='alice', op=op)
            self.assertEqual(receipt['status'], 'committed', receipt)
            return receipt
        commit('workspace.create', {'id': name, 'title': name, 'team': team})
        topic, draft, send = 'topic-'+name, 'draft-'+name, 'send-'+name
        commit('draft.save', {'source_ref': {'kind':'new_topic','id':'opening-'+name,'workspace_id':name},
                              'topic_id':topic,'generation':'one','body':f'{name} fixture opening',
                              'opening':{'workspace_id':name,'title':name,'participants':team}},
               {'draft_id':draft}, {'draft_revision':0})
        commit('submission.prepare', {'draft_id':draft,'submission_id':name,'send_operation_id':send},
               {'topic_id':topic}, {'draft_revision':1})
        return commit('topic.create_and_send', {'submission_id':name}, {'topic_id':topic}, op=send)['result']['message_id']

    def read_message(self, ref, session):
        return self.view('source', {'kind':'message','id':ref}, **session)

    def test_shared_members_can_read_and_write_but_the_unshared_outcome_is_private(self):
        for session in (self.alice, self.bob):
            self.assertEqual(self.read_message(self.shared, session)['body'], 'shared fixture opening')
        self.assertEqual(self.read_message(self.private, self.alice)['body'], 'private fixture opening')
        private = self.read_message(self.private, self.bob)
        self.assertEqual(private['error']['code'], 'FORBIDDEN')
        self.assertNotIn('body', private)

        def draft(name, person, words):
            draft_id = person + '-' + name
            return self.envelope('draft.save', 'save-' + draft_id,
                                 {'source_ref': {'kind': 'topic', 'id': 'topic-' + name},
                                  'topic_id': 'topic-' + name, 'generation': 'one', 'body': words},
                                 {'draft_id': draft_id}, {'draft_revision': 0})
        for person, session in (('alice', self.alice), ('bob', self.bob)):
            self.assertEqual(self.post(draft('shared', person, person + ' private draft'), **session)['status'], 'committed')
        refused = self.post(draft('private', 'bob', 'Bob can write here'), **self.bob)
        self.assertEqual(refused['error']['code'], 'FORBIDDEN')
        self.assertEqual(self.sql("SELECT count(*) FROM drafts WHERE id='bob-private'"), [(0,)])
        editor = {'source_ref': {'kind': 'topic', 'id': 'topic-shared'}, 'topic_id': 'topic-shared'}
        for person, session in (('alice', self.alice), ('bob', self.bob)):
            draft = self.view('editor_state', editor, **session)['draft']
            self.assertEqual((draft['id'], draft['body'], draft['revision']),
                             (person + '-shared', person + ' private draft', 1))
        attempted = self.envelope('submission.prepare', 'bob-prepares-alice-draft',
                                  {'draft_id': 'alice-shared', 'submission_id': 'bob-share',
                                   'send_operation_id': 'bob-send'}, {'topic_id': 'topic-shared'}, {'draft_revision': 1})
        self.assertEqual(self.post(attempted, **self.bob)['error']['code'], 'FORBIDDEN')
        kept = self.view('editor_state', editor, **self.alice)
        self.assertEqual((kept['draft']['body'], kept['draft']['revision']), ('alice private draft', 1))
        self.assertEqual(kept['submissions']['items'], [])

    def test_private_media_and_authorization_stay_scoped_at_the_people_listener(self):
        data = b'A private fixture attachment.'
        target = {'media_id':'alice-file'}
        first = self.envelope('media.begin','begin-alice-file',{'name':'fixture.txt','content_type':'text/plain',
                             'size_bytes':len(data),'sha256':hashlib.sha256(data).hexdigest(),'publish_operation_id':'publish-alice-file'},
                             target,{'media_revision':0})
        self.assertEqual(self.post(first, **self.alice)['status'], 'committed')
        publish = self.envelope('media.publish','publish-alice-file',{},target,{'media_revision':1})
        code, reply = self.raw_post('/api/media/upload',data,'application/octet-stream',self.alice,{'X-AIM-Command':json.dumps(publish)})
        self.assertEqual((code,json.loads(reply)['status']), (200,'committed'))
        self.assertEqual(self.call('/api/media/read',payload=target,**self.alice)[2],data)
        status, _, denied = self.call('/api/media/read',payload=target,**self.bob)
        self.assertEqual(status,403)
        self.assertNotIn(data,denied)

        mismatched = {**self.alice,'authorization':self.bob['authorization']}
        self.assertEqual(self.call('/api/bootstrap', **mismatched)[0],401)
        self.assertEqual(self.call('/api/view',payload={'name':'source','args':{'kind':'message','id':self.private}},**mismatched)[0],401)
        self.assertEqual(self.call('/api/media/read',payload=target,**mismatched)[0],401)
        self.assertEqual(self.call('/api/bootstrap', **{**self.alice,'authorization':'fixture-session'})[0],401)
        self.assertEqual(self.request(self.local,'/api/bootstrap',host=web.HOST,origin=web.ORIGIN)[0],403)
        self.assertEqual(self.request(self.local,'/api/bootstrap',host=self.local.authority,token=False,
                         extra=[('Authorization', 'Bearer ' + self.alice['authorization']),
                                ('Cookie', COOKIE_NAME + '=' + self.alice['cookie'])])[0], 401)
        self.assertEqual(self.request(self.people,'/api/bootstrap',host=self.local.authority)[0],403)

    def test_revoked_and_expired_streams_end_independently(self):
        status, alice_stream = self.open(self.alice)
        self.assertEqual(status, 101)
        status, bob_stream = self.open(self.bob)
        self.assertEqual(status, 101)
        self.line(alice_stream)
        self.line(bob_stream)
        self.store.revoke_person_passkey(encoded(b'alice-key'), 'owner')
        self.assert_closed(alice_stream)
        payload = b'Bob remains connected after Alice is revoked'
        bob_stream.send(9, payload)
        for _ in range(6):
            opcode, data = bob_stream.frame()
            if opcode == 10:
                self.assertEqual(data, payload)
                break
        else:
            self.fail('Bob did not get a fresh pong after Alice was revoked')
        bob_stream.connection.close()
        self.assertEqual(self.open(self.alice)[0], 401)

        # Shorten the idle deadline for a new, otherwise valid Bob stream.
        self.sql("UPDATE person_sessions SET last_used_ms=? WHERE person_id='bob'", (int(time.time() * 1000),))
        with patch.object(live, 'SESSION_MAX_IDLE', 2400), patch.object(passkey_sign_in, 'SESSION_MAX_IDLE', 2400), \
                patch.object(server, 'SESSION_MAX_IDLE', 2400):
            status, expiring = self.open(self.bob)
            self.assertEqual(status, 101)
            self.line(expiring)
            self.assert_closed(expiring)
            self.assertEqual(self.open(self.bob)[0], 401)

    def test_whole_instance_health_releases_and_the_tool_offer_are_explicit_exceptions(self):
        tool_root = tools.write_tools(self.path.parent / 'tool-records', home='private')
        self.store = Store(self.path, self.store.instance_id, expected_binding=self.binding, tools=tool_root)
        self.store.register_actor('private-helper', 'agent', 'Fixture private helper')
        revision = self.view('workspace', {'workspace_id': 'private'}, **self.alice)['workspace']['version']
        membership = self.command('workspace.member_set', {'actor_id': 'private-helper', 'present': True},
                                  {'workspace_id': 'private'}, {'workspace_revision': revision}, actor='alice')
        self.assertEqual(membership['status'], 'committed', membership)
        release = self.store.record_release(releases.record(release=1))['release']
        for session in (self.alice, self.bob):
            health = self.view('health', {}, **session)
            self.assertIn('private-helper', [row['actor_id'] for row in health['agents']])
            self.assertEqual(health['release']['commit'], release['commit'])
            shown = self.view('releases', {}, **session)
            self.assertIn(release['commit'], [record['commit'] for record in shown['items']])
            offered = self.view('tools', {'workspace_id': 'shared'}, **session)
            self.assertIn('kite-flyer', [tool['tool_id'] for tool in offered['offer']])
        hidden = self.view('tools', {'workspace_id': 'private'}, **self.bob)
        self.assertEqual(hidden['error']['code'], 'FORBIDDEN')
