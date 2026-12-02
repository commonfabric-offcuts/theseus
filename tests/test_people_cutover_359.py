from __future__ import annotations

from contextlib import contextmanager
from http.cookies import SimpleCookie
import json
import os
from pathlib import Path
import subprocess
from threading import Thread
import unittest

from aim_next.people_http import COOKIE_NAME, bearer
from aim_next.server import create_people_listener, create_server
from test_http_tailnet import free_port
import test_people_http_352 as http
import test_recovery_activation as recovery


@unittest.skipUnless(os.environ.get('AIM_TEST_PASSKEY_PYTHON'), 'requires the pinned Mac passkey verifier')
class PeopleCutoverCase(unittest.TestCase):
    setUp = recovery.RecoveryActivationCase.setUp
    create = recovery.RecoveryActivationCase.create
    api = recovery.RecoveryActivationCase.api
    backup = recovery.RecoveryActivationCase.backup
    recovery_request = recovery.RecoveryActivationCase.request
    request = http.PeopleHTTPCase.request
    stop = http.PeopleHTTPCase.stop
    opened = recovery.RecoveryActivationCase.opened
    sql = recovery.RecoveryActivationCase.sql
    call = http.PeopleHTTPCase.call

    @contextmanager
    def listener(self, store, port):
        web = Path(__file__).resolve().parents[1] / 'web'
        local = create_server(lambda: store, store.instance_id, 'fixture-owner', web)
        self.people = create_people_listener(local, port, http.ORIGIN)
        worker = Thread(target=self.people.serve_forever, kwargs={'poll_interval':.03}, daemon=True)
        worker.start()
        try:
            yield
        finally:
            self.stop(self.people, worker)
            local.server_close()

    def signed_credential(self, mode, challenge, *, ident, key_number, **values):
        helper = Path(os.environ['AIM_TEST_PASSKEY_PYTHON']).absolute()
        fixture = Path(__file__).with_name('passkey_ceremony_fixtures.py')
        request = {'origin':http.ORIGIN,'host':http.HOST,'challenge':challenge,
                   'credential_id':ident,'key_number':key_number,**values}
        return json.loads(subprocess.check_output([str(helper),'-I','-B',str(fixture),mode],
                            input=json.dumps(request),text=True,timeout=10))

    def enroll(self, store, ident, key_number):
        issued = store.make_passkey_setup_link('fixture-owner','fixture-owner',http.ORIGIN)
        token = issued['setup_url'].split('#')[1]
        status, _, raw = self.call('/api/auth/setup/options',payload={'setup_token':token})
        self.assertEqual(status,200,json.loads(raw).get('error'))
        offer = json.loads(raw)
        credential = self.signed_credential('enrolment',offer['options']['challenge'],ident=ident,key_number=key_number,paired=True)
        status, _, raw = self.call('/api/auth/setup/verify',payload={'setup_token':token,
                                   'challenge_id':offer['challenge_id'],'credential':credential})
        self.assertEqual((status,json.loads(raw)),(200,{'enrolled':True}))
        return credential['rawId'], offer['options']['user']['id']

    def sign_in(self, ident, key_number, handle, count):
        status, _, raw = self.call('/api/auth/sign-in/options',payload={})
        self.assertEqual(status,200,json.loads(raw).get('error'))
        offer = json.loads(raw)
        signed = self.signed_credential('assertion',offer['options']['challenge'],ident=ident,key_number=key_number,
                                         user_handle=handle,count=count)
        return self.call('/api/auth/sign-in/verify',payload={'challenge_ticket':offer['challenge_ticket'],
                         'credential':signed,'return':'/'})

    def session(self, response):
        status, headers, raw = response
        self.assertEqual((status,json.loads(raw)),(200,{'location':'/'}))
        cookie = SimpleCookie(headers['Set-Cookie'])[COOKIE_NAME].value
        return {'cookie':cookie,'authorization':bearer(self.people.people_bearer_key,cookie.partition('.')[0])}

    def assert_old_passkey_refused(self, handle, count):
        status, headers, raw = self.sign_in('original-credential',77,handle,count)
        self.assertGreaterEqual(status,400)
        self.assertEqual(json.loads(raw)['error']['code'],'PASSKEY_SIGN_IN_REFUSED')
        self.assertIsNone(headers.get('Set-Cookie'))

    def test_backup_from_before_revocation_cannot_revive_a_session_or_passkey(self):
        helper = Path(os.environ['AIM_TEST_PASSKEY_PYTHON']).absolute().parent.parent
        (self.path.parent/'passkey-helper').symlink_to(helper,target_is_directory=True)
        port = free_port()
        with self.listener(self.store,port):
            enrolled, handle = self.enroll(self.store,'original-credential',77)
            original = self.session(self.sign_in('original-credential',77,handle,7))
            self.assertEqual(self.call('/api/bootstrap',**original)[0],200)
            backup = self.backup()
            result = self.store.revoke_person_passkey(enrolled,'fixture-owner')
            self.assertEqual(result['sessions_ended'],1)
            self.assertEqual(self.call('/api/bootstrap',**original)[0],401)

        # Rehearse recovery after loss of the original. Preserve every
        # original file under a different name inside the disposable root.
        request = self.recovery_request(backup, mode='original_unavailable')
        for suffix in ('','-wal','-shm'):
            old = Path(str(self.path)+suffix)
            if old.exists():
                old.rename(old.with_name('preserved-'+old.name))
        self.assertFalse(self.path.exists())
        activated = self.api().activate(request)
        self.assertTrue(activated['durability_confirmed'])
        restored = self.opened(activated)
        self.assertNotEqual(restored.binding['authority_epoch'],self.store.binding['authority_epoch'])
        self.assertEqual(self.sql(restored.path,'SELECT count(*) FROM person_sessions WHERE ended_ms IS NULL'),[(0,)])
        (restored.path.parent/'passkey-helper').symlink_to(helper,target_is_directory=True)

        with self.listener(restored,port):
            self.assertIn(b'<meta name="theseus-sign-in" content="required">', self.call(cookie=original['cookie'])[2])
            self.assertEqual(self.call('/api/bootstrap',**original)[0],401)
            # Pair the copied cookie with a bearer from this process too.
            # The session itself must be refused independently of the boot key.
            adjusted = {**original,'authorization':bearer(self.people.people_bearer_key,original['cookie'].partition('.')[0])}
            self.assertEqual(self.call('/api/bootstrap',**adjusted)[0],401)
            self.assert_old_passkey_refused(handle,8)

            _, new_handle = self.enroll(restored,'new-credential',78)
            new = self.session(self.sign_in('new-credential',78,new_handle,8))
            status, _, raw = self.call('/api/bootstrap',**new)
            self.assertEqual((status,json.loads(raw)['actor']),(200,'fixture-owner'))
            self.assert_old_passkey_refused(handle,9)
