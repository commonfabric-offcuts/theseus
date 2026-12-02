from __future__ import annotations

import copy
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from aim_next import passkey_helper as helper


@unittest.skipUnless(os.environ.get("AIM_TEST_PASSKEY_PYTHON"), "requires the installed Mac verifier environment")
class PasskeyCeremonyCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        python = Path(os.environ["AIM_TEST_PASSKEY_PYTHON"]).absolute()
        fixture = Path(__file__).with_name("passkey_ceremony_fixtures.py")
        cls.cases = json.loads(subprocess.check_output([str(python), "-I", "-B", str(fixture)], timeout=10))
        directory = tempfile.TemporaryDirectory(prefix="passkey-ceremony-fixture-")
        cls.addClassCleanup(directory.cleanup)
        cls.db_path = Path(directory.name).resolve() / "fixture.sqlite3"
        binary = helper.helper_python(cls.db_path)
        binary.parent.parent.symlink_to(python.parent.parent, target_is_directory=True)

    def request(self, operation, **values):
        return {"operation": operation, **self.cases["scope"], **values}

    def register(self, case="valid", **overrides):
        return self.request("verify_registration", **{"credential": self.cases["registration"][case], **overrides})

    def authenticate(self, case="valid", **overrides):
        fields = {field: self.cases[field] for field in ("public_key", "credential_id", "user_handle")}
        fields["credential"] = self.cases["authentication"][case]
        fields.update(overrides)
        return self.request("verify_authentication", **fields)

    def call(self, request):
        return helper.run_ceremony(self.db_path, request)

    def assert_refused(self, request):
        with self.assertRaises(helper.PasskeyHelperError) as refusal:
            self.call(request)
        self.assertEqual(refusal.exception.status, "unavailable")

    def test_options_offer_only_es256_and_require_uv_for_both_ceremonies(self):
        registration = self.call(self.request("registration_options", rp_name="Fixture board", user_name="fixture",
                                             user_display_name="Fixture person", user_handle=self.cases["user_handle"]))["options"]
        self.assertEqual(registration["pubKeyCredParams"], [{"alg": -7, "type": "public-key"}])
        self.assertEqual(registration["attestation"], "none")
        self.assertEqual(registration["authenticatorSelection"]["userVerification"], "required")
        self.assertEqual(registration["rp"]["id"], self.cases["scope"]["rp_id"])
        self.assertEqual(registration["user"]["id"], self.cases["user_handle"])
        assertion = self.call(self.request("authentication_options", credential_ids=[self.cases["credential_id"]]))["options"]
        self.assertEqual(assertion["userVerification"], "required")
        self.assertEqual(assertion["rpId"], self.cases["scope"]["rp_id"])
        self.assertEqual(assertion["allowCredentials"], [{"id": self.cases["credential_id"], "type": "public-key"}])
        for options in (registration, assertion):
            self.assertEqual(options["challenge"], self.cases["scope"]["challenge"])

    def test_valid_none_attestation_and_valid_signed_assertions_return_verified_facts(self):
        ident = self.cases["credential_id"]
        recorded = self.call(self.register())
        self.assertEqual(recorded, {"credential_id": ident, "public_key": self.cases["public_key"], "sign_count": 0})
        self.assertEqual(self.call(self.register("packed-self")), recorded)
        self.assertEqual(self.call(self.authenticate(public_key=recorded["public_key"])), {"credential_id": ident, "sign_count": 7})
        self.assertEqual(self.call(self.authenticate("zero-with-no-user-handle")), {"credential_id": ident, "sign_count": 0})

    def test_both_ceremonies_require_the_exact_challenge_origin_rp_and_flags(self):
        for case in ("wrong-challenge", "wrong-origin", "wrong-rp-hash", "no-up", "no-uv", "cross-origin",
                     "malformed-extensions", "nontext-extension"):
            for make in (self.register, self.authenticate):
                with self.subTest(case=case, ceremony=make.__name__):
                    self.assert_refused(make(case))
        for make in (self.register, self.authenticate):
            with self.subTest(ceremony=make.__name__):
                self.assert_refused(make("parent-host", rp_id="fixture.test"))

    def test_registration_requires_the_expected_attestation_and_es256_key(self):
        for case in ("ed25519", "nonempty-statement", "unknown-format", "wrong-attested-id", "invalid-p256-point",
                     "trailing-cbor", "noninteger-cose-alg", "extra-cose-label", "packed-aaguid", "packed-x5c", "packed-signature"):
            with self.subTest(case=case):
                self.assert_refused(self.register(case))

    def test_assertion_requires_the_stored_credential_es256_key_and_valid_signature(self):
        self.assert_refused(self.authenticate("wrong-user-handle"))
        self.assert_refused(self.authenticate("wrong-signing-key"))
        self.assert_refused(self.authenticate("ed25519", public_key=self.cases["ed_public_key"]))
        self.assert_refused(self.authenticate(credential_id=self.cases["user_handle"]))

    def test_malformed_inputs_fail_closed(self):
        for field, value in (("rawId", "!!!!"), ("id", "different"), ("response", "response"), ("type", "bogus")):
            payload = copy.deepcopy(self.register())
            payload["credential"][field] = value
            with self.subTest(field=field):
                self.assert_refused(payload)
        for origin in ("http://board.fixture.test", "https://board.fixture.test/path", "https://a@board.fixture.test"):
            with self.subTest(origin=origin):
                self.assert_refused(self.register(origin=origin))
        for body in (b"{", b'{"operation":"check","operation":"check"}', b"[]", b'"check"'):
            with self.subTest(body=body):
                outcome = subprocess.run([str(helper.helper_python(self.db_path)), "-I", "-B",
                                          str(helper.ROOT / helper.HELPER_RELATIVE)], input=body,
                                         capture_output=True, timeout=5, check=False)
                self.assertNotEqual(outcome.returncode, 0)
                self.assertEqual((outcome.stdout, outcome.stderr), (b"", b""))


class PasskeyCeremonyReplyCase(unittest.TestCase):
    def test_a_success_header_cannot_stand_in_for_a_ceremony_result(self):
        header = {"ok": True, "version": "3.0.1", "python": [3, 13]}
        checks = (
            ("registration_options", {}),
            ("authentication_options", {"options": []}),
            ("verify_registration", {"credential_id": "credential", "sign_count": 0}),
            ("verify_authentication", {"credential_id": "credential", "sign_count": True}),
            ("verify_authentication", {"credential_id": "credential", "sign_count": 2**32}),
        )
        for operation, payload in checks:
            with self.subTest(operation=operation, payload=payload), patch.object(helper, "call", return_value=header | payload):
                with self.assertRaises(helper.PasskeyHelperError) as refusal:
                    helper.run_ceremony(Path("fixture/board.sqlite3"), {"operation": operation})
                self.assertEqual(refusal.exception.status, "invalid-reply")
