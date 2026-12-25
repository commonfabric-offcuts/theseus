from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import hashlib
from io import StringIO
import json
import os
from pathlib import Path
import subprocess
from threading import Barrier
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

from aim_next import admin, passkey_helper, passkey_setup as setup
from aim_next.contract import Refusal, StoreError
from aim_next.profile import write_profile
import test_store as fixtures


ORIGIN = "https://board.fixture.ts.net"


class PasskeySetupCase(unittest.TestCase):
    sql = fixtures.StoreCase.sql

    def setUp(self):
        fixtures.StoreCase.setUp(self)
        self.now = 1_000_000
        clock = patch.object(setup, "_now_ms", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        self.store.register_actor("person", "human", "Fixture Person")

    def link(self, person="person"):
        return urlsplit(self.store.make_passkey_setup_link(person, "owner", ORIGIN)["setup_url"]).fragment

    def options(self, path, request):
        self.assertEqual(path, self.path.resolve())
        self.assertEqual(request["rp_id"], "board.fixture.ts.net")
        if request["operation"] == "registration_options":
            return {"options": {"challenge": request["challenge"], "user": {"id": request["user_handle"]}}}
        return {"credential_id": setup.encoded(request["credential"]["id"]),
                "public_key": setup.encoded(b"fixture-public-key"), "sign_count": 1}

    def begin(self, token):
        with patch.object(setup, "run_ceremony", side_effect=self.options):
            return self.store.begin_passkey_setup(token, ORIGIN)

    def finish(self, token, begin, label=b"fixture-credential"):
        return self.store.finish_passkey_setup(token, begin["challenge_id"], ORIGIN, {"id": label})

    def test_admin_issues_only_for_an_enabled_person_with_the_secret_after_the_fragment(self):
        profile = self.path.parent / "owner.json"
        write_profile(profile, self.path, "test-instance", "owner", binding=self.binding)
        out, err = StringIO(), StringIO()
        args = ["passkey-setup-link", "--profile", str(profile), "--person", "person", "--origin", ORIGIN]
        self.assertEqual(admin.main(args, stdout=out, stderr=err), 0)
        self.assertEqual(err.getvalue(), "")
        receipt = json.loads(out.getvalue())
        url = urlsplit(receipt["setup_url"])
        self.assertEqual((url.scheme, url.netloc, url.path, url.query), ("https", "board.fixture.ts.net", "/setup", ""))
        ident, secret = url.fragment.split(".")
        raw_secret = setup.decoded(secret, 32, 32)
        self.assertEqual(receipt["expires_ms"], self.now + 3_600_000)
        self.assertEqual(self.sql("SELECT id,secret_digest,created_by,used_ms FROM person_setup_links"),
                         [(ident, hashlib.sha256(raw_secret).digest(), "owner", None)])
        self.assertNotIn(raw_secret, self.path.read_bytes())
        self.assertNotIn(secret.encode(), self.path.read_bytes())
        for person in ("agent-a", "missing"):
            with self.assertRaises(Refusal):
                self.link(person)
        self.assertTrue(self.link("owner"))

    def test_opening_is_read_only_and_the_live_challenge_has_exact_scope(self):
        token = self.link()
        before = self.sql("SELECT value FROM metadata WHERE key='commit_seq'")
        for _ in range(2):
            self.assertEqual(self.store.inspect_passkey_setup(token)["person_name"], "Fixture Person")
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='commit_seq'"), before)
        self.assertEqual(self.sql("SELECT used_ms FROM person_setup_links"), [(None,)])
        challenge = self.begin(token)
        bound = self.sql("SELECT ceremony,origin,rp_id,setup_link_id,expires_ms,used_ms FROM person_challenges")
        self.assertEqual(bound, [("setup", ORIGIN, "board.fixture.ts.net", token.split('.')[0], self.now + 300_000, None)])
        for link, origin in ((self.link(), ORIGIN), (token, "https://other.fixture.ts.net"), (token, ORIGIN + ":444")):
            with patch.object(setup, "run_ceremony") as verifier, self.assertRaises(Refusal) as refused:
                self.store.finish_passkey_setup(link, challenge["challenge_id"], origin, {})
            self.assertEqual(refused.exception.code, "SETUP_CHALLENGE_CHANGED")
            verifier.assert_not_called()

    def test_expiry_disable_and_challenge_consumption_while_helper_runs_each_refuse(self):
        for change, code in (
            (lambda _id: self.sql("UPDATE actors SET enabled=0 WHERE id='person'"), "SETUP_LINK_UNKNOWN"),
            (lambda ident: self.sql("UPDATE person_challenges SET used_ms=? WHERE id=?", (self.now, ident)), "SETUP_CHALLENGE_CHANGED"),
            (lambda _id: setattr(self, "now", self.now + 300_000), "SETUP_CHALLENGE_CHANGED"),
            (lambda _id: setattr(self, "now", self.now + 3_600_000), "SETUP_LINK_EXPIRED"),
        ):
            token = self.link()
            begin = self.begin(token)

            def verifier(path, request):
                change(begin["challenge_id"])
                return self.options(path, request)

            with patch.object(setup, "run_ceremony", side_effect=verifier), self.assertRaises(Refusal) as refused:
                self.finish(token, begin)
            self.assertEqual(refused.exception.code, code)
            self.assertEqual(self.sql("SELECT count(*) FROM person_passkeys"), [(0,)])
            self.assertEqual(self.sql("SELECT used_ms FROM person_setup_links WHERE id=?", (token.split('.')[0],)), [(None,)])
            self.sql("UPDATE actors SET enabled=1 WHERE id='person'")

    def test_two_redemptions_through_verification_leave_one_passkey_and_no_session(self):
        token = self.link()
        first, second = self.begin(token), self.begin(token)
        self.assertEqual(first["options"]["user"], second["options"]["user"])
        both_verified = Barrier(2, timeout=3)

        def verifier(path, request):
            both_verified.wait()
            return self.options(path, request)

        def redeem(pair):
            begin, label = pair
            try:
                return self.finish(token, begin, label)
            except Refusal as error:
                return error.code

        with patch.object(setup, "run_ceremony", side_effect=verifier), ThreadPoolExecutor(max_workers=2) as executor:
            outcomes = list(executor.map(redeem, [(first, b"one"), (second, b"two")]))
        self.assertIn({"enrolled": True, "person_id": "person"}, outcomes)
        self.assertIn("SETUP_LINK_USED", outcomes)
        self.assertEqual(self.sql("SELECT person_id,sign_count,seen_nonzero FROM person_passkeys"), [("person", 1, 1)])
        self.assertEqual(self.sql("SELECT count(*) FROM person_challenges WHERE used_ms IS NOT NULL"), [(1,)])
        self.assertEqual(self.sql("SELECT used_ms FROM person_setup_links"), [(self.now,)])
        self.assertEqual(self.sql("SELECT count(*) FROM person_sessions"), [(0,)])

    def test_late_failure_rolls_back_the_credential_and_both_uses(self):
        token = self.link()
        begin = self.begin(token)
        self.sql("CREATE TRIGGER fixture_link_write_failure BEFORE UPDATE ON person_setup_links "
                 "BEGIN SELECT RAISE(ABORT,'fixture failure'); END")
        with patch.object(setup, "run_ceremony", side_effect=self.options), self.assertRaises(StoreError):
            self.finish(token, begin)
        self.assertEqual(self.sql("SELECT count(*) FROM person_passkeys"), [(0,)])
        self.assertEqual(self.sql("SELECT used_ms FROM person_challenges"), [(None,)])
        self.assertEqual(self.sql("SELECT used_ms FROM person_setup_links"), [(None,)])

    def test_invalid_helper_public_key_leaves_the_setup_link_usable(self):
        token = self.link()
        begin = self.begin(token)
        answer = {"credential_id": setup.encoded(b"id"), "public_key": "_not%base64_", "sign_count": 0}
        with patch.object(setup, "run_ceremony", return_value=answer), self.assertRaises(Refusal) as refused:
            self.finish(token, begin)
        self.assertEqual(refused.exception.code, "PASSKEY_CHECK_REFUSED")
        self.assertEqual(self.sql("SELECT used_ms FROM person_setup_links"), [(None,)])

    def test_parallel_first_enrolments_converge_on_the_first_saved_opaque_handle(self):
        one, two = self.link(), self.link()
        begin_one, begin_two = self.begin(one), self.begin(two)
        self.assertNotEqual(begin_one["options"]["user"], begin_two["options"]["user"])
        with patch.object(setup, "run_ceremony", side_effect=self.options):
            self.finish(one, begin_one, b"first")
            with self.assertRaises(Refusal) as stale:
                self.finish(two, begin_two, b"second")
            self.assertEqual(stale.exception.code, "SETUP_CHALLENGE_CHANGED")
            fresh = self.store.begin_passkey_setup(two, ORIGIN)
            self.assertEqual(fresh["options"]["user"], begin_one["options"]["user"])
            self.finish(two, fresh, b"second")
        self.assertEqual(self.sql("SELECT count(DISTINCT user_handle) FROM person_passkeys"), [(1,)])

    @unittest.skipUnless(os.environ.get("AIM_TEST_PASSKEY_PYTHON"), "requires the installed Mac verifier environment")
    def test_transaction_accepts_a_real_passkey_verifier_result_for_the_issued_challenge(self):
        python = Path(os.environ["AIM_TEST_PASSKEY_PYTHON"]).absolute()
        passkey_helper.helper_python(self.path).parent.parent.symlink_to(python.parent.parent, target_is_directory=True)
        token = self.link()
        begin = self.store.begin_passkey_setup(token, ORIGIN)
        self.assertEqual(begin["options"]["authenticatorSelection"]["residentKey"], "required")
        self.assertTrue(begin["options"]["authenticatorSelection"]["requireResidentKey"])
        source = Path(__file__).with_name("passkey_ceremony_fixtures.py")
        sample = json.loads(subprocess.check_output([str(python), "-I", "-B", str(source), "enrolment"], input=json.dumps({
            "origin": ORIGIN, "host": "board.fixture.ts.net", "challenge": begin["options"]["challenge"],
        }).encode(), timeout=10))
        self.assertEqual(
            self.store.finish_passkey_setup(token, begin["challenge_id"], ORIGIN, sample),
            {"enrolled": True, "person_id": "person"},
        )
        self.assertEqual(self.sql("SELECT count(*) FROM person_passkeys"), [(1,)])
        self.assertEqual(self.sql("SELECT count(*) FROM person_sessions"), [(0,)])
