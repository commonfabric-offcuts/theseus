from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import subprocess
from threading import Barrier
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

from aim_next import passkey_helper, passkey_setup as setup, passkey_sign_in as sign_in
from aim_next.contract import Refusal, StoreError
import test_store as fixtures


ORIGIN = "https://board.fixture.ts.net"
HOST = "board.fixture.ts.net"
IDENT = b"fixture-key"
HANDLE = b"fixture-account-handle"


class PasskeySignInCase(unittest.TestCase):
    sql = fixtures.StoreCase.sql

    def setUp(self):
        fixtures.StoreCase.setUp(self)
        self.now = 1_000_000
        clock = patch.object(sign_in, "_now_ms", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        self.store.register_actor("person", "human", "Fixture Person")
        self.sql("INSERT INTO person_passkeys(credential_id,person_id,user_handle,public_key,sign_count,seen_nonzero,rp_id,added_ms) "
                 "VALUES (?,'person',?,?,0,0,?,?)", (IDENT, HANDLE, b"public-key", HOST, self.now))
        self.listener = sign_in.PasskeySignIn(ORIGIN)

    def credential(self, count=0, handle=HANDLE):
        return {"rawId": setup.encoded(IDENT), "response": {"userHandle": setup.encoded(handle) if handle is not None else None},
                "fixture_count": count}

    def verifier(self, store, operation, origin, rp, challenge, **args):
        self.assertEqual((store, origin, rp, len(challenge)), (self.store, ORIGIN, HOST, 32))
        if operation == "authentication_options":
            self.assertEqual(args["credential_ids"], [])
            return {"options": {"challenge": setup.encoded(challenge), "allowCredentials": []}}
        return {"credential_id": setup.encoded(IDENT), "sign_count": args["credential"]["fixture_count"]}

    def begin(self):
        with patch.object(sign_in, "verify_ceremony", side_effect=self.verifier):
            return self.listener.begin(self.store)["challenge_ticket"]

    def finish(self, ticket, count=0, handle=HANDLE):
        return self.listener.finish(self.store, ticket, self.credential(count, handle))

    def login(self, count=0):
        with patch.object(sign_in, "verify_ceremony", side_effect=self.verifier):
            return self.finish(self.begin(), count)

    def test_discovery_binds_the_ticket_to_the_issuer_and_requires_the_matching_handle(self):
        ticket = self.begin()
        self.assertEqual(self.sql("SELECT count(*) FROM person_challenges"), [(0,)])
        other = sign_in.PasskeySignIn("https://other.fixture.ts.net")
        other._challenge_key = self.listener._challenge_key
        fresh = sign_in.PasskeySignIn(ORIGIN)
        tampered = ('B' if ticket[0] == 'A' else 'A') + ticket[1:]
        with patch.object(sign_in, "verify_ceremony") as helper:
            for listener, challenge in ((other, ticket), (fresh, ticket), (self.listener, tampered)):
                with self.assertRaises(Refusal) as refusal:
                    listener.finish(self.store, challenge, self.credential())
                self.assertEqual(refusal.exception.code, "SIGN_IN_CHALLENGE_CHANGED")
            for handle in (None, b"different-person"):
                with self.assertRaises(Refusal) as refusal:
                    self.finish(ticket, handle=handle)
                self.assertEqual(refusal.exception.code, "PASSKEY_SIGN_IN_REFUSED")
            helper.assert_not_called()

    def test_session_persists_only_a_digest_and_the_challenge_cannot_be_reused(self):
        ticket = self.begin()
        with patch.object(sign_in, "verify_ceremony", side_effect=self.verifier) as helper:
            accepted = self.finish(ticket)
            with self.assertRaises(Refusal) as replay:
                self.finish(ticket)
            self.assertEqual(replay.exception.code, "SIGN_IN_CHALLENGE_CHANGED")
            helper.assert_called_once()
        self.assertEqual(accepted["person_id"], "person")
        ident, secret = accepted["session_token"].split(".")
        raw = setup.decoded(secret, 32, 32)
        self.assertEqual(self.sql("SELECT id,secret_digest,person_id,authority_id,authority_epoch,expires_ms FROM person_sessions"),
                         [(ident, hashlib.sha256(raw).digest(), "person", self.binding["authority_id"],
                           self.binding["authority_epoch"], self.now + sign_in.SESSION_MAX_AGE)])
        self.assertNotIn(raw, self.path.read_bytes())
        self.assertEqual(self.sql("SELECT ceremony,origin,rp_id,person_id,used_ms FROM person_challenges"),
                         [("sign-in", ORIGIN, HOST, "person", self.now)])
        with self.assertRaises(Refusal):
            self.store.read_person_session(ident + "." + setup.encoded(bytes(32)))

    def test_zero_counters_can_repeat_until_nonzero_and_then_must_increase(self):
        self.login(0)
        self.login(0)
        self.login(3)
        for count in (0, 2, 3):
            with self.assertRaises(Refusal) as refusal:
                self.login(count)
            self.assertEqual(refusal.exception.code, "PASSKEY_COUNTER_REFUSED")
        self.login(4)
        self.assertEqual(self.sql("SELECT sign_count,seen_nonzero FROM person_passkeys"), [(4, 1)])
        self.assertEqual(self.sql("SELECT count(*) FROM person_sessions"), [(4,)])

    def test_counter_and_other_state_are_checked_again_after_verification(self):
        for mutate, error in (
            (lambda: self.sql("UPDATE person_passkeys SET sign_count=6,seen_nonzero=1"), "PASSKEY_COUNTER_REFUSED"),
            (lambda: self.sql("UPDATE person_passkeys SET suspended_ms=?", (self.now,)), "PASSKEY_SIGN_IN_REFUSED"),
            (lambda: self.sql("UPDATE person_passkeys SET revoked_ms=?", (self.now,)), "PASSKEY_SIGN_IN_REFUSED"),
            (lambda: self.sql("UPDATE actors SET enabled=0 WHERE id='person'"), "PASSKEY_SIGN_IN_REFUSED"),
            (lambda: setattr(self, "now", self.now + setup.CHALLENGE_AGE), "SIGN_IN_CHALLENGE_CHANGED"),
        ):
            ticket = self.begin()

            def during_helper(*args, **kwargs):
                mutate()
                return self.verifier(*args, **kwargs)

            with patch.object(sign_in, "verify_ceremony", side_effect=during_helper), self.assertRaises(Refusal) as refusal:
                self.finish(ticket, 1)
            self.assertEqual(refusal.exception.code, error)
            self.assertEqual(self.sql("SELECT count(*) FROM person_sessions"), [(0,)])
            self.assertEqual(self.sql("SELECT count(*) FROM person_challenges"), [(0,)])
            self.sql("UPDATE person_passkeys SET sign_count=0,suspended_ms=NULL,revoked_ms=NULL")
            self.sql("UPDATE actors SET enabled=1 WHERE id='person'")

    def test_two_verified_claims_for_one_challenge_create_one_session(self):
        ticket = self.begin()
        barrier = Barrier(2, timeout=3)

        def verifier(*args, **kwargs):
            barrier.wait()
            return self.verifier(*args, **kwargs)

        def claim(_):
            try:
                return self.finish(ticket)
            except Refusal as failure:
                return failure.code

        with patch.object(sign_in, "verify_ceremony", side_effect=verifier), ThreadPoolExecutor(max_workers=2) as workers:
            outcomes = list(workers.map(claim, range(2)))
        self.assertEqual(sum(isinstance(outcome, dict) for outcome in outcomes), 1)
        self.assertIn("SIGN_IN_CHALLENGE_CHANGED", outcomes)
        self.assertEqual(self.sql("SELECT count(*) FROM person_sessions"), [(1,)])

    def test_session_insert_failure_rolls_back_the_counter_and_challenge(self):
        self.sql("CREATE TRIGGER fixture_session_write_failure BEFORE INSERT ON person_sessions "
                 "BEGIN SELECT RAISE(ABORT,'fixture failure'); END")
        with self.assertRaises(StoreError):
            self.login(4)
        self.assertEqual(self.sql("SELECT sign_count,seen_nonzero FROM person_passkeys"), [(0, 0)])
        self.assertEqual(self.sql("SELECT count(*) FROM person_challenges"), [(0,)])

    def test_activity_touches_once_per_hour_and_idle_expiry_is_recorded(self):
        token = self.login()["session_token"]
        issued = self.now
        self.now += sign_in.HOUR - 1
        self.assertEqual(self.store.read_person_session(token)["last_used_ms"], issued)
        self.now += 1
        self.assertEqual(self.store.read_person_session(token)["last_used_ms"], self.now)
        touched = self.now
        self.now += 2000
        self.assertEqual(self.store.read_person_session(token)["last_used_ms"], touched)
        self.now = touched + sign_in.SESSION_MAX_IDLE
        with self.assertRaises(Refusal):
            self.store.read_person_session(token)
        self.assertEqual(self.sql("SELECT ended_ms,end_reason FROM person_sessions"), [(self.now, "idle-expired")])

    def test_activity_does_not_extend_the_absolute_thirty_day_expiry(self):
        token = self.login()["session_token"]
        issued = self.now
        for day in range(1, 30):
            self.now = issued + day * sign_in.DAY
            self.assertEqual(self.store.read_person_session(token)["expires_ms"], issued + sign_in.SESSION_MAX_AGE)
        self.now = issued + sign_in.SESSION_MAX_AGE
        with self.assertRaises(Refusal):
            self.store.read_person_session(token)
        self.assertEqual(self.sql("SELECT end_reason FROM person_sessions"), [("expired",)])

    def test_an_untouched_record_uses_its_creation_time_and_the_earliest_expiry(self):
        token = self.login()["session_token"]
        self.sql("UPDATE person_sessions SET last_used_ms=NULL")
        self.assertEqual(self.store.read_person_session(token, touch=False)["last_used_ms"], self.now)
        self.now += sign_in.SESSION_MAX_AGE + sign_in.DAY
        with self.assertRaises(Refusal):
            self.store.read_person_session(token)
        self.assertEqual(self.sql("SELECT end_reason FROM person_sessions"), [("idle-expired",)])

    @unittest.skipUnless(os.environ.get("AIM_TEST_PASSKEY_PYTHON"), "requires the installed Mac verifier environment")
    def test_real_verifier_signs_in_with_a_discoverable_passkey_enrolled_in_setup(self):
        python = Path(os.environ["AIM_TEST_PASSKEY_PYTHON"]).absolute()
        passkey_helper.helper_python(self.path).parent.parent.symlink_to(python.parent.parent, target_is_directory=True)
        fixture = Path(__file__).with_name("passkey_ceremony_fixtures.py")

        def browser(operation, challenge, **other):
            source = {"origin": ORIGIN, "host": HOST, "challenge": challenge, "paired": True, **other}
            return json.loads(subprocess.check_output([str(python), "-I", "-B", str(fixture), operation],
                                                      input=json.dumps(source).encode(), timeout=10))

        self.store.register_actor("new-person", "human", "New person")
        with patch.object(setup, "_now_ms", return_value=self.now):
            token = urlsplit(self.store.make_passkey_setup_link("new-person", "owner", ORIGIN)["setup_url"]).fragment
            setup_options = self.store.begin_passkey_setup(token, ORIGIN)
            self.store.finish_passkey_setup(token, setup_options["challenge_id"], ORIGIN,
                                           browser("enrolment", setup_options["options"]["challenge"]))
        start = self.listener.begin(self.store)
        self.assertFalse(start["options"].get("allowCredentials"))
        self.assertEqual(start["options"]["userVerification"], "required")
        who = setup_options["options"]["user"]["id"]
        assertion = browser("assertion", start["options"]["challenge"], user_handle=who)
        issued = self.listener.finish(self.store, start["challenge_ticket"], assertion)
        self.assertEqual(self.store.read_person_session(issued["session_token"])["person_id"], "new-person")
