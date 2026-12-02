from __future__ import annotations

import sqlite3

from aim_next import Store
from aim_next.migrations import MigrationError, migrate
from aim_next.store import SCHEMA_VERSION
from reader_fixture import ReaderCase


class ResourceTagSchemaCase(ReaderCase):
    def tag(self, message, name, *, applied=True, revision=0, actor="owner"):
        return self.committed(self.command(
            "stack.tag", {"name": name, "applied": applied}, {"message_id": message},
            {"tag_revision": revision}, actor=actor))

    def post(self, text):
        return self.committed(self.command("message.post", {"body": text}, {"topic_id": "t1"}))["message_id"]

    def second_topic(self):
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "second", "title": "Second topic", "participants": [],
            "body": "", "attachments": [],
        }, {"opening_id": "second-opening"}, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "second-opening"},
                                    expected={"opening_revision": 1}))

    def migrate_to(self, version):
        return migrate(self.path, "test-instance", self.binding, version)

    def connect(self):
        connection = sqlite3.connect(str(self.path))
        connection.execute("PRAGMA foreign_keys=ON")
        self.addCleanup(connection.close)
        return connection

    def insert_assignment(self, db, kind, identity, topic=None, file_topic="", state="applied"):
        db.execute("INSERT INTO resource_tags(actor_id,workspace_id,name_key,target_kind,target_id,topic_id,"
                   "file_topic_id,target_seq,state,revision,changed_ms) VALUES ('owner','w1','keep',?,?,?,?,?,?,7,42)",
                   (kind, identity, topic, file_topic, 10, state))

    def test_upgrade_and_empty_rollback_preserve_dossier_rows_and_foreign_keys(self):
        applied, resting, cleared = [self.post(state) for state in ("applied", "resting", "cleared")]
        for message in (applied, resting, cleared):
            self.tag(message, "Keep")
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": resting}, {"trash_revision": 0}))
        self.tag(cleared, "Keep", applied=False, revision=1)

        fresh_layout = self.sql("SELECT sql FROM sqlite_schema WHERE name='resource_tags'")
        self.assertEqual(self.migrate_to("78")["schema_version"], "78")
        db = self.connect()

        def dossier_rows():
            return (
                db.execute("SELECT * FROM tag_names ORDER BY actor_id,workspace_id,name_key").fetchall(),
                db.execute("SELECT * FROM target_tags ORDER BY target_id,actor_id,name_key").fetchall(),
                db.execute("SELECT name,rootpage,sql FROM sqlite_schema "
                           "WHERE tbl_name IN ('tag_names','target_tags') ORDER BY name").fetchall(),
            )

        original = dossier_rows()
        self.assertEqual(self.sql("SELECT state,revision FROM target_tags ORDER BY state"),
                         [("applied", 1), ("cleared", 2), ("resting", 2)])
        self.assertEqual(self.sql("SELECT dossier_count,holding_count FROM tag_names"), [(1, 2)])
        self.assertEqual(self.migrate_to("79")["schema_version"], "79")
        self.assertEqual(self.sql("SELECT sql FROM sqlite_schema WHERE name='resource_tags'"), fresh_layout)
        self.assertEqual(dossier_rows(), original)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
        self.assertEqual(self.migrate_to("78")["schema_version"], "78")
        self.assertEqual(self.sql("SELECT sql FROM sqlite_schema WHERE name='resource_tags'"), [])
        self.assertEqual(dossier_rows(), original)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

    def test_identity_is_outcome_link_page_or_topic_attachment(self):
        self.second_topic()
        self.tag(self.opening["id"], "Keep")
        db = self.connect()
        with db:
            self.insert_assignment(db, "link", "21")
            self.insert_assignment(db, "page", "page-21", "t1")
            self.insert_assignment(db, "file", "same-attachment", "t1", "t1")
            self.insert_assignment(db, "file", "same-attachment", "second", "second")
            # Changing a page's location leaves its assignment key in place.
            db.execute("UPDATE resource_tags SET topic_id='second' WHERE target_kind='page'")
            with self.assertRaises(sqlite3.IntegrityError):
                self.insert_assignment(db, "page", "page-21", "t1")
            for kind, identity, topic, file_topic in (
                ("link", "22", "t1", ""), ("file", "other-attachment", "second", "t1"),
                ("file", "other-attachment", None, ""), ("page", "no-topic", None, ""),
                ("page", "missing-topic", "unknown", ""), ("dossier", "another-root", "t1", ""),
            ):
                with self.subTest(kind=kind, identity=identity), self.assertRaises(sqlite3.IntegrityError):
                    self.insert_assignment(db, kind, identity, topic, file_topic)
        self.assertEqual(self.sql("SELECT target_kind,topic_id FROM resource_tags ORDER BY target_kind,topic_id"),
                         [("file", "second"), ("file", "t1"), ("link", None), ("page", "second")])
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

    def test_rollback_refuses_every_non_dossier_state_without_altering_it(self):
        self.tag(self.opening["id"], "Keep")
        db = self.connect()
        for state in ("applied", "resting", "cleared"):
            with self.subTest(state=state):
                with db:
                    self.insert_assignment(db, "link", "21", state=state)
                before = self.sql("SELECT * FROM resource_tags")
                with self.assertRaises(MigrationError) as refusal:
                    self.migrate_to("78")
                self.assertEqual(refusal.exception.code, "RECORDS_WOULD_BE_LOST")
                self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='schema_version'"), [(SCHEMA_VERSION,)])
                self.assertEqual(self.sql("SELECT * FROM resource_tags"), before)
                with db:
                    db.execute("DELETE FROM resource_tags")

    def test_shared_projections_keep_reader_tags_private_after_upgrade(self):
        root = self.opening["id"]
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": workspace["version"]}))
        self.tag(root, "Owner mark")
        self.tag(root, "Other reader mark", actor="other-reader")
        self.migrate_to("78")
        self.migrate_to(SCHEMA_VERSION)
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        for actor, visible in (("owner", ["Owner mark"]), ("other-reader", ["Other reader mark"]), ("agent-a", [])):
            with self.subTest(reader=actor):
                projection = self.source({"kind": "message", "id": root}, actor)
                tags = projection["acts"].get("tags", [])
                self.assertEqual([tag["name"] for tag in tags], visible)
        self.rejected(self.store.view("agent-a", "dossier_tag_names", {"workspace_id": "w1"}), "FORBIDDEN")
