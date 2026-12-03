from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import hashlib
from io import BytesIO, StringIO
import json
from threading import Event
import unittest
from unittest.mock import patch

from aim_next import admin, database_contention, media_removal, passkey_end, passkey_sign_in as sign_in
from aim_next.contract import Refusal
from aim_next.passkey_setup import encoded
from aim_next.profile import write_profile
import test_store as fixtures


class PasskeyEndCase(unittest.TestCase):
    sql = fixtures.StoreCase.sql

    def setUp(self):
        fixtures.StoreCase.setUp(self)
        self.now = sign_in._now_ms()
        self.store.register_actor("person", "human", "Fixture Person")
        self.store.register_actor("elsewhere", "human", "Another person")
        self.seed_key(b"first", "person")
        self.seed_key(b"second", "person")
        self.seed_key(b"other", "elsewhere")
        self.serial = 0

    def seed_key(self, credential, person):
        self.sql("INSERT INTO person_passkeys(credential_id,person_id,user_handle,public_key,sign_count,seen_nonzero,rp_id,added_ms) "
                 "VALUES (?,?,?, ?,0,0,'board.fixture.ts.net',?)", (credential, person, person.encode(), b"fixture-key", self.now))

    def session(self, key=b"first", person="person"):
        self.serial += 1
        ident = encoded(bytes([self.serial]) * 18)
        raw_secret = bytes([self.serial]) * 32
        digest = hashlib.sha256(raw_secret).digest()
        self.sql("INSERT INTO person_sessions(id,secret_digest,person_id,credential_id,authority_id,authority_epoch,created_ms,"
                 "last_used_ms,expires_ms) VALUES (?,?,?,?,?,?,?,?,?)",
                 (ident, digest, person, key, self.binding["authority_id"], self.binding["authority_epoch"], self.now,
                  self.now, self.now + sign_in.SESSION_MAX_AGE))
        return f"{ident}.{encoded(raw_secret)}"

    def reasons(self):
        return dict(self.sql("SELECT id,end_reason FROM person_sessions"))

    def assert_session(self, token, reason):
        self.assertEqual(self.reasons()[token.split('.')[0]], reason)

    def envelope(self, op="person-write", kind="workspace.create", args=None, target=None, expected=None):
        return {"v": 1, "instance_id": "test-instance", "operation_id": op, "kind": kind, "target": target or {},
                "expected": dict(expected or {}, authority=self.pin),
                "args": args if args is not None else {"id": "person-ws", "title": "A person’s workspace"}}

    def test_sign_out_ends_only_the_session_bound_to_the_request(self):
        token, other = self.session(), self.session()
        scoped, facts = self.store.for_person_session(token)
        self.assertEqual(facts["person_id"], "person")
        for wrong in (other, "é" * 68, None):
            with self.assertRaises(Refusal):
                scoped.sign_out_person(wrong)
        self.assertEqual(scoped.sign_out_person(token), {"signed_out": True})
        self.assert_session(token, "signed-out")
        self.assert_session(other, None)
        with self.assertRaises(Refusal):
            self.store.for_person_session(token)
        self.assertEqual(self.store.for_person_session(other)[0].person_actor, "person")

    def test_local_admin_lists_revokes_and_disables_in_exact_scope(self):
        one, same_key, other_key, other_person = self.session(), self.session(), self.session(b"second"), self.session(b"other", "elsewhere")
        profile = self.path.parent / "owner.json"
        write_profile(profile, self.path, "test-instance", "owner", binding=self.binding)

        def command(verb, *args):
            out = StringIO()
            self.assertEqual(admin.main([verb, "--profile", str(profile), *args], stdout=out), 0)
            return json.loads(out.getvalue())

        rows = command("passkey-list", "--person", "person")["passkeys"]
        self.assertEqual([row["credential_id"] for row in rows], [encoded(b"first"), encoded(b"second")])
        self.assertNotIn("secret_digest", json.dumps(rows))
        self.assertEqual(command("passkey-revoke", "--credential", rows[0]["credential_id"])["sessions_ended"], 2)
        self.assertEqual(command("passkey-revoke", "--credential", rows[0]["credential_id"])["sessions_ended"], 0)
        self.assert_session(one, "passkey-revoked")
        self.assert_session(same_key, "passkey-revoked")
        self.assert_session(other_key, None)
        self.assert_session(other_person, None)
        self.assertEqual(command("person-disable", "--person", "person")["sessions_ended"], 1)
        self.assert_session(one, "passkey-revoked")
        self.assert_session(other_key, "person-disabled")
        self.assert_session(other_person, None)
        self.assertEqual(self.sql("SELECT enabled FROM actors WHERE id='person'"), [(0,)])
        for token in (one, other_key):
            with self.assertRaises(Refusal):
                self.store.for_person_session(token)
        self.assertEqual(self.store.for_person_session(other_person)[0].person_actor, "elsewhere")

    def test_people_store_rejects_other_actors_and_local_operator_operations(self):
        scoped, _ = self.store.for_person_session(self.session())
        result = scoped.command("owner", self.envelope())
        self.assertEqual((result["status"], result["recorded"], result["error"]["code"]),
                         ("rejected", False, "PERSON_SESSION_REQUIRED"))
        self.assertEqual(scoped.view("owner", "capabilities", {})["error"]["code"], "PERSON_SESSION_REQUIRED")
        for attempt in (lambda: scoped.register_actor("new-actor", "human", "New person"),
                        lambda: scoped.revoke_person_passkey(encoded(b"first"), "owner"),
                        lambda: scoped.disable_passkey_person("person", "owner"),
                        lambda: scoped.list_person_passkeys("person", "owner"),
                        lambda: media_removal.plan(scoped, "owner", {"media_ids": ["fixture"]})):
            with self.assertRaises(Refusal) as refusal:
                attempt()
            self.assertEqual(refusal.exception.code, "FORBIDDEN")
        self.assertEqual(scoped.command("person", self.envelope())["status"], "committed")

    def test_a_queued_write_rechecks_its_session_inside_the_transaction(self):
        scoped, _ = self.store.for_person_session(self.session())
        waiting, resume = Event(), Event()
        original = database_contention.WriteHold.begin

        def delayed(hold, db):
            waiting.set()
            if not resume.wait(5):
                raise RuntimeError("test never released the queued operation")
            return original(hold, db)

        with patch.object(database_contention.WriteHold, "begin", delayed), ThreadPoolExecutor(max_workers=1) as worker:
            queued = worker.submit(scoped.command, "person", self.envelope())
            try:
                self.assertTrue(waiting.wait(5))
                self.store.revoke_person_passkey(encoded(b"first"), "owner")
            finally:
                resume.set()
            result = queued.result(5)
        self.assertEqual(result["status"], "rejected")
        self.assertFalse(result["recorded"])
        self.assertEqual(result["error"]["code"], "PERSON_SESSION_REQUIRED")
        self.assertEqual(self.sql("SELECT id FROM operations WHERE id='person-write'"), [])
        self.assertEqual(self.sql("SELECT id FROM workspaces WHERE id='person-ws'"), [])
        self.assertEqual(self.store.command("person", self.envelope())["status"], "committed")

    def media_intent(self, scoped, ident):
        data = b"fixture bytes"
        args = {"name": "sample.txt", "content_type": "text/plain", "size_bytes": len(data),
                "sha256": hashlib.sha256(data).hexdigest(), "publish_operation_id": "publish-" + ident}
        target = {"media_id": ident}
        began = scoped.command("person", self.envelope("intent-" + ident, "media.begin", args, target, {"media_revision": 0}))
        self.assertEqual(began["status"], "committed", began)
        upload = self.envelope("publish-" + ident, "media.publish", {}, target, {"media_revision": 1})
        return upload, BytesIO(data)

    def test_revocation_during_media_stream_refuses_publication(self):
        scoped, _ = self.store.for_person_session(self.session())
        upload, data = self.media_intent(scoped, "stream-fixture")
        original = scoped._stage_media_bytes

        @contextmanager
        def staged(*args):
            with original(*args) as value:
                self.store.revoke_person_passkey(encoded(b"first"), "owner")
                yield value

        with patch.object(scoped, "_stage_media_bytes", side_effect=staged):
            receipt = scoped.publish_media("person", upload, data)
        self.assertEqual((receipt["status"], receipt["recorded"], receipt["error"]["code"]),
                         ("rejected", False, "PERSON_SESSION_REQUIRED"))
        self.assertEqual(self.sql("SELECT state FROM media_intents WHERE id='stream-fixture'"), [("pending",)])

    def test_revocation_after_media_staging_refuses_the_final_transaction(self):
        scoped, _ = self.store.for_person_session(self.session())
        upload, data = self.media_intent(scoped, "staged-fixture")
        execute = scoped._execute_command

        def recheck(actor, request, *, preflight=None, effect=None):
            if effect is not None:
                self.store.revoke_person_passkey(encoded(b"first"), "owner")
            return execute(actor, request, preflight=preflight, effect=effect)

        with patch.object(scoped, "_execute_command", side_effect=recheck):
            receipt = scoped.publish_media("person", upload, data)
        self.assertEqual((receipt["status"], receipt["recorded"], receipt["error"]["code"]),
                         ("rejected", False, "PERSON_SESSION_REQUIRED"))
        self.assertEqual(self.sql("SELECT state FROM media_intents WHERE id='staged-fixture'"), [("pending",)])
        with self.assertRaises(Refusal) as refused:
            self.store.open_media("person", {"media_id": "staged-fixture"})
        self.assertEqual(refused.exception.code, "ATTACHMENT_NOT_READY")

    def test_operator_records_an_earlier_expiry_before_ending_remaining_sessions(self):
        idle, absolute, current = self.session(), self.session(), self.session(b"second")
        check_at = self.now + 10 * sign_in.DAY
        self.sql("UPDATE person_sessions SET expires_ms=? WHERE id=?", (self.now + sign_in.DAY, absolute.split('.')[0]))
        self.sql("UPDATE person_sessions SET last_used_ms=? WHERE id=?", (self.now + 8 * sign_in.DAY, current.split('.')[0]))
        with patch.object(passkey_end, "_now_ms", return_value=check_at):
            self.store.disable_passkey_person("person", "owner")
        self.assert_session(idle, "idle-expired")
        self.assert_session(absolute, "expired")
        self.assert_session(current, "person-disabled")

    def test_disable_refuses_non_people_and_agents_cannot_administer_access(self):
        with self.assertRaises(Refusal):
            self.store.disable_passkey_person("agent-a", "owner")
        with self.assertRaises(Refusal):
            self.store.revoke_person_passkey(encoded(b"first"), "agent-a")
        self.assertEqual(self.sql("SELECT revoked_ms FROM person_passkeys WHERE credential_id=?", (b"first",)), [(None,)])
