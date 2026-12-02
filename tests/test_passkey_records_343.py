from __future__ import annotations

import sqlite3
import unittest

from aim_next.migrations import MigrationError, migrate
from aim_next.store import SCHEMA_VERSION
import test_store as fixtures
from tests.migration_fixtures import schema


BEFORE = str(int(SCHEMA_VERSION) - 1)
TABLES = {"person_passkeys", "person_setup_links", "person_sessions", "person_challenges"}


class PasskeyRecordsCase(unittest.TestCase):
    setUp = fixtures.StoreCase.setUp
    command = fixtures.StoreCase.command
    workspace = fixtures.StoreCase.workspace
    save_draft = fixtures.StoreCase.save_draft
    prepare = fixtures.StoreCase.prepare
    create_topic = fixtures.StoreCase.create_topic
    sql = fixtures.StoreCase.sql

    def move(self, version):
        return migrate(self.path, "test-instance", self.binding, version)

    def snapshot(self):
        with sqlite3.connect(self.path) as db:
            tables = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")]
            return {name: sorted(db.execute(
                "SELECT * FROM " + name + (" WHERE key NOT IN ('schema_version','commit_id','commit_seq')" if name == "metadata" else "")
            ).fetchall(), key=repr) for name in tables}

    def credential(self, db, *, ident=b"test-credential", person="owner", count=0, seen=0, suspended=None,
                   revoked=None, relying_party="example.test"):
        db.execute("INSERT INTO person_passkeys(credential_id,person_id,user_handle,public_key,sign_count,seen_nonzero,"
                   "rp_id,added_ms,suspended_ms,revoked_ms) VALUES (?,?,?,?,?,?,?,100,?,?)",
                   (ident, person, b"test-handle", b"test-public-key", count, seen, relying_party, suspended, revoked))

    def session(self, db, *, person="owner", digest=bytes(32), ended=None, reason=None, expiry=300):
        db.execute("INSERT INTO person_sessions(id,secret_digest,person_id,credential_id,authority_id,authority_epoch,"
                   "created_ms,last_used_ms,expires_ms,ended_ms,end_reason) VALUES ('session',?,?,?,?,?,100,120,?,?,?)",
                   (digest, person, b"test-credential", self.binding["authority_id"], self.binding["authority_epoch"],
                    expiry, ended, reason))

    def link(self, db, *, person="owner", digest=bytes(32)):
        db.execute("INSERT INTO person_setup_links(id,secret_digest,person_id,created_by,expires_ms)"
                   " VALUES ('link',?,?,'owner',200)", (digest, person))

    def challenge(self, db, *, ceremony="setup", link="link", person=None, expiry=200):
        db.execute("INSERT INTO person_challenges(id,challenge,ceremony,origin,rp_id,setup_link_id,person_id,expires_ms)"
                   " VALUES ('challenge',?,?,'https://example.test','example.test',?,?,?)",
                   (bytes(32), ceremony, link, person, expiry))

    def test_upgrade_and_rollback_preserve_every_existing_table_and_discard_pending_links(self):
        self.create_topic()
        fresh_layout = schema(self.path)
        self.move(BEFORE)
        self.sql("INSERT INTO agent_role_versions(actor_id,version,role_mask,editor_id,recorded_ms) "
                 "VALUES ('agent-a',1,3,'owner',42)")
        self.sql("INSERT INTO delegation_grants(workspace_id,principal_id,writer_id,granted_ms) VALUES ('w1','owner','agent-a',43)")
        self.sql("INSERT INTO operations(actor_id,id,fingerprint,kind,outcome,recorded_ms,writer_id) "
                 "VALUES ('owner','preserved-writer','exact-fingerprint','message.post','{}',44,'agent-a')")
        before_layout, before = schema(self.path), self.snapshot()
        self.assertFalse(TABLES & before.keys())
        self.assertEqual(self.move(SCHEMA_VERSION)["from_version"], BEFORE)
        self.assertEqual(schema(self.path), fresh_layout)
        after = self.snapshot()
        self.assertEqual({name: after[name] for name in before}, before)
        self.assertEqual(set(after) - set(before), TABLES)
        self.assertTrue(all(not after[name] for name in TABLES))
        with sqlite3.connect(self.path) as db:
            db.execute("PRAGMA foreign_keys=ON")
            self.link(db)
            self.challenge(db)
        self.assertEqual(self.move(BEFORE)["from_version"], SCHEMA_VERSION)
        self.assertEqual(schema(self.path), before_layout)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

    def test_a_suspended_credential_still_holds_the_schema(self):
        with sqlite3.connect(self.path) as db:
            db.execute("PRAGMA foreign_keys=ON")
            self.credential(db, suspended=150)
        self.assert_occupied()

    def test_a_revoked_credential_still_holds_the_schema(self):
        with sqlite3.connect(self.path) as db:
            db.execute("PRAGMA foreign_keys=ON")
            self.credential(db, revoked=160)
        self.assert_occupied()

    def test_an_ended_session_still_holds_the_schema_even_if_its_credential_is_missing(self):
        # Simulate an older or independently damaged copy without a live row
        # for this credential. Migration must preserve even that session.
        with sqlite3.connect(self.path) as db:
            self.session(db, ended=140, reason="signed out")
        self.assert_occupied()

    def assert_occupied(self):
        before = self.path.read_bytes()
        with self.assertRaises(MigrationError) as refusal:
            self.move(BEFORE)
        self.assertEqual(refusal.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.path.read_bytes(), before)

    def test_records_fence_human_identity_credential_ownership_and_secret_digests(self):
        with sqlite3.connect(self.path) as db:
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("INSERT INTO actors(id,kind,name) VALUES ('second-person','human','Fixture person')")
            self.credential(db)
            for attempt in (
                lambda: self.credential(db),
                lambda: self.credential(db, ident=b"agent-key", person="agent-a"),
                lambda: self.credential(db, ident=b"counter-without-history", count=1),
                lambda: self.credential(db, ident=b"wrong-host-type", relying_party=b"example.test"),
                lambda: self.session(db, person="second-person"),
                lambda: self.session(db, digest=b"plaintext"),
                lambda: self.session(db, ended=130),
                lambda: self.session(db, expiry="bad-time"),
                lambda: self.link(db, person="agent-a"),
                lambda: self.link(db, digest=b"plaintext"),
            ):
                with self.assertRaises(sqlite3.IntegrityError):
                    attempt()
            self.session(db)
            self.link(db)
            self.assertEqual(db.execute("SELECT authority_id,authority_epoch FROM person_sessions").fetchone(),
                             (self.binding["authority_id"], self.binding["authority_epoch"]))
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_challenge_binding_matches_its_ceremony(self):
        with sqlite3.connect(self.path) as db:
            db.execute("PRAGMA foreign_keys=ON")
            self.link(db)
            for invalid in (
                {"person": "owner"}, {"link": None}, {"ceremony": "sign-in"},
                {"ceremony": "sign-in", "link": None, "person": "agent-a"},
                {"ceremony": "sign-in", "link": None}, {"expiry": "bad-time"},
            ):
                with self.subTest(invalid=invalid), self.assertRaises(sqlite3.IntegrityError):
                    self.challenge(db, **invalid)
            self.challenge(db, ceremony="sign-in", link=None, person="owner")

    def test_issued_bindings_and_consumption_stay_fixed(self):
        with sqlite3.connect(self.path) as db:
            db.execute("PRAGMA foreign_keys=ON")
            self.credential(db, count=5, seen=1)
            self.session(db)
            self.link(db)
            self.challenge(db)
            db.execute("UPDATE person_setup_links SET used_ms=150")
            db.execute("UPDATE person_challenges SET used_ms=150")
            db.execute("UPDATE person_passkeys SET last_used_ms=150, sign_count=0")
            db.execute("UPDATE person_sessions SET ended_ms=150,end_reason='signed out'")
            for statement in (
                "UPDATE person_passkeys SET seen_nonzero=0",
                "UPDATE person_passkeys SET rp_id='elsewhere.test'",
                "UPDATE person_sessions SET authority_epoch=2",
                "UPDATE person_setup_links SET used_ms=NULL",
                "UPDATE person_challenges SET used_ms=NULL",
                "UPDATE person_challenges SET origin='https://elsewhere.test'",
                "INSERT OR REPLACE INTO person_sessions SELECT * FROM person_sessions",
                "INSERT OR REPLACE INTO person_setup_links SELECT * FROM person_setup_links",
                "INSERT OR REPLACE INTO person_challenges SELECT 'new',challenge,ceremony,origin,rp_id,"
                "setup_link_id,person_id,expires_ms,NULL FROM person_challenges",
            ):
                with self.subTest(statement=statement), self.assertRaises(sqlite3.IntegrityError):
                    db.execute(statement)
