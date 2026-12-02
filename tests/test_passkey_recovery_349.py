from __future__ import annotations

import hashlib
import sqlite3
import time
import unittest
from unittest.mock import patch

from aim_next import Store
from aim_next.contract import Refusal
from aim_next.passkey_recovery import TABLES
from aim_next.passkey_setup import encoded
from aim_next.passkey_sign_in import SESSION_MAX_AGE
import test_recovery_activation as fixtures


class PasskeyRecoveryCase(unittest.TestCase):
    setUp = fixtures.RecoveryActivationCase.setUp
    api = fixtures.RecoveryActivationCase.api
    create = fixtures.RecoveryActivationCase.create
    sql = fixtures.RecoveryActivationCase.sql
    backup = fixtures.RecoveryActivationCase.backup
    request = fixtures.RecoveryActivationCase.request
    opened = fixtures.RecoveryActivationCase.opened
    refused = fixtures.RecoveryActivationCase.refused
    prepared = fixtures.RecoveryActivationCase.prepared
    records = fixtures.RecoveryActivationCase.records

    def seed_access(self):
        now = int(time.time() * 1000)
        secret = bytes([123]) * 32
        ident = encoded(bytes([45]) * 18)
        binding = self.store.binding
        with sqlite3.connect(self.path) as db:
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("INSERT INTO person_passkeys VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                       (b"original-credential", "fixture-owner", b"user-handle", b"public-key", 14, 1,
                        "board.fixture.ts.net", now, now, None, None))
            for session_id, ended, reason in ((ident, None, None), ("previous", now, "signed-out")):
                db.execute("INSERT INTO person_sessions VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                           (session_id, hashlib.sha256(secret).digest(), "fixture-owner", b"original-credential",
                            binding["authority_id"], binding["authority_epoch"], now, now, now + SESSION_MAX_AGE, ended, reason))
            db.execute("INSERT INTO person_setup_links VALUES (?,?,?,?,?,NULL)",
                       ("pending-link", bytes(32), "fixture-owner", "fixture-owner", now + 500_000))
            db.execute("INSERT INTO person_challenges VALUES (?,?, 'setup',?,?,?,NULL,?,NULL)",
                       ("pending-challenge", bytes([3]) * 32, "https://board.fixture.ts.net", "board.fixture.ts.net",
                        "pending-link", now + 100_000))
            db.execute("INSERT INTO person_challenges VALUES (?,?,'sign-in',?,?,NULL,?,?,?)",
                       ("past-challenge", bytes([4]) * 32, "https://board.fixture.ts.net", "board.fixture.ts.net",
                        "fixture-owner", now + 100_000, now))
        return f"{ident}.{encoded(secret)}"

    def test_restore_fences_people_before_publication_and_keeps_all_other_records(self):
        token = self.seed_access()
        before = self.records(self.path)
        bundle = self.backup()
        request = self.request(bundle)
        before_metadata = self.sql(self.path, "SELECT key,value FROM metadata WHERE key<>'authority_epoch' ORDER BY key")
        restarting = Store(self.path, self.store.instance_id, expected_binding=self.store.binding)
        self.assertEqual(restarting.read_person_session(token, touch=False)["person_id"], "fixture-owner")

        self.prepared(request)
        copy = request["candidate_path"]
        self.assertEqual(self.records(self.path), before)
        self.assertEqual(self.sql(copy, "SELECT end_reason FROM person_sessions ORDER BY id"),
                         [("database-restored",), ("signed-out",)])
        self.assertEqual(self.sql(copy, "SELECT count(*) FROM person_passkeys WHERE suspended_ms>=added_ms AND sign_count=14"), [(1,)])
        self.assertEqual(self.sql(copy, "SELECT count(*) FROM person_setup_links"), [(0,)])
        self.assertEqual(self.sql(copy, "SELECT count(*) FROM person_challenges"), [(0,)])
        other_rows = {key: rows for key, rows in before.items() if key not in TABLES}
        self.assertEqual({key: rows for key, rows in self.records(copy).items() if key not in TABLES}, other_rows)
        self.assertEqual(self.sql(copy, "SELECT key,value FROM metadata WHERE key<>'authority_epoch' ORDER BY key"), before_metadata)
        self.api().inspect(bundle["bundle_path"], expected_digest=bundle["bundle_digest"])

        result = self.api().activate(request)
        after = self.opened(result)
        self.assertNotEqual(after.binding["authority_epoch"], restarting.binding["authority_epoch"])
        with self.assertRaises(Refusal) as stale:
            after.read_person_session(token)
        self.assertEqual(stale.exception.code, "PERSON_SESSION_REQUIRED")
        self.assertEqual(self.api().activate(request)["binding"], result["binding"])

    def test_a_prepared_candidate_from_older_code_cannot_publish_with_unfenced_people(self):
        self.seed_access()
        request = self.request()
        api = self.api()
        with patch.object(api, "fence_people_access"), patch.object(api, "require_people_fenced"):
            self.prepared(request)
        self.refused(lambda: api.activate(request), "CANDIDATE_INVALID")
        self.assertEqual(self.api().activation_readback(request)["status"], "prepared")
        self.assertEqual(self.sql(self.path, "SELECT count(*) FROM person_sessions WHERE ended_ms IS NULL"), [(1,)])

    def test_epoch_check_independently_refuses_old_sessions_after_cutover(self):
        old = self.store.binding
        request = self.request()
        result = self.api().activate(request)
        new = self.opened(result)
        now = int(time.time() * 1000)
        self.sql(new.path, "INSERT INTO person_passkeys VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                 (b"new-credential", "fixture-owner", b"opaque-handle", b"public-key", 0, 0,
                  "board.fixture.ts.net", now, now, None, None))
        tokens = []
        for number, binding in enumerate((old, new.binding), 1):
            ident, raw = encoded(bytes([number]) * 18), bytes([number]) * 32
            tokens.append(f"{ident}.{encoded(raw)}")
            self.sql(new.path, "INSERT INTO person_sessions VALUES (?,?,?,?,?,?,?,?,?,NULL,NULL)",
                     (ident, hashlib.sha256(raw).digest(), "fixture-owner", b"new-credential", binding["authority_id"],
                      binding["authority_epoch"], now, now, now + SESSION_MAX_AGE))
        with self.assertRaises(Refusal) as stale:
            new.read_person_session(tokens[0])
        self.assertEqual(stale.exception.code, "PERSON_SESSION_REQUIRED")
        self.assertEqual(new.read_person_session(tokens[1])["person_id"], "fixture-owner")
        self.assertEqual(self.api().activate(request)["binding"], result["binding"])
        self.assertEqual(new.read_person_session(tokens[1])["person_id"], "fixture-owner")

    def test_a_failed_fence_cannot_advance_the_copied_epoch_or_cut_over(self):
        self.seed_access()
        original = self.store.binding["authority_epoch"]
        self.sql(self.path, "CREATE TRIGGER fixture_drop_failure BEFORE DELETE ON person_setup_links "
                           "BEGIN SELECT RAISE(ABORT,'fixture failure'); END")
        request = self.request()
        self.refused(lambda: self.api().activate(request), "RECOVERY_UNCONFIRMED")
        copy = request["candidate_path"]
        self.assertEqual(self.sql(copy, "SELECT value FROM metadata WHERE key='authority_epoch'"), [(original,)])
        self.assertEqual(self.sql(copy, "SELECT count(*) FROM person_challenges"), [(2,)])
        self.assertEqual(self.sql(copy, "SELECT count(*) FROM person_sessions WHERE ended_ms IS NULL"), [(1,)])
        self.assertEqual(self.api().activation_readback(request)["status"], "preparation_incomplete")
        self.assertEqual(self.store.view("fixture-owner", "capabilities", {})["instance_id"], "recovery-fixture")
