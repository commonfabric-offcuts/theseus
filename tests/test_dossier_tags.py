from __future__ import annotations

import sqlite3
from unittest.mock import patch

from aim_next import store as core
from aim_next.dossier_tags import TAG_SCHEMA
from aim_next.migrations import STEPS, MigrationError, migrate
from aim_next.store import Store
from reader_fixture import ReaderCase
from tests.historical_fixture import untimed_operation_fixture


class DossierTagsTest(ReaderCase):
    def tags(self, root=None, actor="owner", **args):
        return self.store.view(actor, "dossier_tag_names", dict(workspace_id="w1", message_id=root, **args))

    def tag(self, root, name, applied=True, revision=0, actor="owner"):
        return self.command("stack.tag", {"name": name, "applied": applied}, {"message_id": root},
                            {"tag_revision": revision}, actor=actor)

    def member(self, actor, present=True):
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": actor, "present": present},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))

    def post(self, body, topic="t1"):
        return self.committed(self.command("message.post", {"body": body}, {"topic_id": topic}))["message_id"]

    def test_normalization_fences_and_personal_feed_changes(self):
        root = self.opening["id"]
        self.member("other-reader")
        scopes = {actor: {"kind": "actor", "id": actor} for actor in ("owner", "other-reader")}
        before = {actor: self.store.view(actor, "changes", {"scope": scope})["checkpoint"]
                  for actor, scope in scopes.items()}
        tagged = self.committed(self.tag(root, "  Café   Work "))
        self.assertEqual((tagged["name"], tagged["key"], tagged["tag_revision"]), ("Café Work", "café work", 1))
        self.assertEqual(self.tags(root, prefix="CAFE\u0301")["items"][0]["dossier_count"], 1)
        self.rejected(self.tag(root, "café work", False), "REVISION_CONFLICT")
        self.rejected(self.tag(root, "Starred"), "TAG_IS_A_PLACE")
        self.rejected(self.tag(root, "x" * 41), "INVALID_ARGUMENT")
        self.rejected(self.tag(root, "No tag", actor="agent-a"), "FORBIDDEN")
        self.assertEqual(self.tags(root, actor="agent-a")["error"]["code"], "FORBIDDEN")
        for actor, scope in scopes.items():
            view = self.store.view(actor, "changes", {"scope": scope, "cursor": before[actor]})
            self.assertEqual([entry["resource_kind"] for entry in view["items"]], ["acts"] if actor == "owner" else [])
            self.assertEqual(bool(self.source({"kind": "message", "id": root}, actor)["acts"].get("tags")), actor == "owner")
        acts = self.store.view("owner", "message_acts", {"topic_id": "t1"})
        self.assertEqual((acts["items"][0]["message_id"], acts["items"][0]["acts"]["tags"][0]["name"]),
                         (root, "Café Work"))
        self.assertEqual(acts["version"], tagged["acts_version"])
        self.committed(self.tag(root, "CAFÉ Work", False, 1))
        cleared = self.store.view("owner", "message_acts", {"topic_id": "t1"})
        self.assertEqual(cleared["items"][0]["acts"]["tags"], [])
        dropped = self.tags(root, prefix="café work")
        self.assertEqual(dropped["items"], [])
        self.assertEqual(dropped["exact"]["tag_revision"], 2)
        self.assertEqual(self.committed(self.tag(root, "Café Work", True, 2))["tag_revision"], 3)

    def test_trash_is_personal_and_archive_keeps_the_tag(self):
        root = self.opening["id"]
        self.member("other-reader")
        self.committed(self.tag(root, "Later"))
        self.committed(self.tag(root, "Later", actor="other-reader"))
        for revision, trashed in enumerate((True, False)):
            self.committed(self.command("stack.trash", {"trashed": trashed}, {"message_id": root}, {"trash_revision": revision}))
            self.assertEqual(bool(self.tags(root)["items"]), not trashed)
            self.assertEqual(len(self.tags(root, actor="other-reader")["items"]), 1)
            self.assertEqual(bool(self.source({"kind": "message", "id": root})["acts"].get("tags")), not trashed)
        sequence = self.source({"kind": "message", "id": root})["seq"]
        self.committed(self.command("stack.aside", {"through": sequence},
                                    {"message_id": root}, {"aside_revision": 0}))
        self.assertEqual(self.tags(root)["items"][0]["dossier_count"], 1)
        args = {"topic_id": "t1", "name": "Later"}
        self.assertTrue(self.store.view("owner", "dossier_tagged", args)["items"][0]["archived"])
        self.committed(self.command("message.star", {"starred": True}, {"message_id": root}, {"star_revision": 0}))
        kept = self.store.view("owner", "dossier_tagged", args)["items"][0]
        self.assertFalse(kept["archived"])
        self.assertTrue(kept["kept"])
        self.assertNotEqual(kept["stage"], "Archived")

    def test_join_move_removal_and_access_update_counts(self):
        root = self.opening["id"]
        self.member("other-reader")
        self.committed(self.tag(root, "Keep", actor="other-reader"))
        self.member("other-reader", False)
        self.member("other-reader", True)
        self.assertEqual(self.tags(root, actor="other-reader")["items"][0]["dossier_count"], 1)
        other = self.post("Destination of the join")
        self.committed(self.command("stack.join", {"into": other}, {"message_id": root}, {"join_revision": 0}))
        self.assertEqual(self.tags(actor="other-reader")["items"], [])
        self.committed(self.command("stack.join", {"into": None}, {"message_id": root}, {"join_revision": 1}))
        self.assertEqual(self.tags(root, actor="other-reader")["items"][0]["tag_revision"], 5)
        opening = "tag-move-topic"
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "destination", "title": "Destination", "body": "", "participants": [],
            "attachments": [],
        }, {"opening_id": opening}, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": opening}, expected={"opening_revision": 1}))
        self.committed(self.command("stack.move", {"topic_id": "destination"}, {"message_id": root},
                                    {"source_topic_id": "t1", "move_revision": 0}))
        self.assertEqual(self.sql("SELECT topic_id,state FROM target_tags"), [("destination", "applied")])
        self.committed(self.command("message.retract", {}, {"message_id": root}))
        self.assertEqual(self.tags(actor="other-reader")["items"], [])
        self.assertEqual(self.sql("SELECT state FROM target_tags"), [("resting",)])

    def test_conversation_tags_follow_final_membership(self):
        self.member("other-reader")
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        topic = workspace["conversation_id"]
        root = self.post("Conversation dossier", topic)
        self.committed(self.tag(root, "Keep", actor="other-reader"))
        self.member("other-reader", False)
        self.assertEqual(self.store.view("other-reader", "topic", {"topic_id": topic})["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.sql("SELECT state FROM target_tags"), [("resting",)])
        self.assertEqual(self.sql("SELECT dossier_count,holding_count FROM tag_names"), [(0, 1)])
        self.member("other-reader")
        self.assertEqual(self.tags(root, actor="other-reader")["items"][0]["dossier_count"], 1)

    def test_unsend_releases_visible_and_resting_assignments(self):
        visible = self.post("A visible tagged dossier")
        trashed = self.post("A trashed tagged dossier")
        for root in (visible, trashed):
            self.committed(self.tag(root, "Reusable name"))
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": trashed}, {"trash_revision": 0}))
        self.assertEqual(self.sql("SELECT dossier_count,holding_count FROM tag_names"), [(1, 2)])
        self.committed(self.command("message.unsend", {}, {"message_id": visible}))
        self.assertEqual(self.sql("SELECT dossier_count,holding_count FROM tag_names"), [(0, 1)])
        self.committed(self.command("message.unsend", {}, {"message_id": trashed}))
        self.assertEqual(self.sql("SELECT dossier_count,holding_count FROM tag_names"), [(0, 0)])
        self.assertEqual(self.sql("SELECT state FROM target_tags ORDER BY target_seq"), [("cleared",), ("cleared",)])
        self.assertEqual(self.tags()["items"], [])

    def test_acts_page_reads_one_row_per_dossier_despite_cleared_history(self):
        older = self.opening["id"]
        newer = self.post("Another tagged dossier")
        self.committed(self.tag(older, "Clear this"))
        cleared = self.committed(self.tag(older, "Clear this", False, 1))
        self.committed(self.tag(newer, "Keep this"))
        original = core._connect

        def read(**args):
            steps = 0
            def tick():
                nonlocal steps
                steps += 1
                return 0
            def connect(*args, **kwargs):
                db, runtime = original(*args, **kwargs)
                db.set_progress_handler(tick, 1)
                return db, runtime
            with patch.object(core, "_connect", connect):
                page = self.store.view("owner", "message_acts", {"topic_id": "t1", **args})
            return page, steps

        baseline, before_steps = read()
        with sqlite3.connect(self.path) as db:
            names = [("cleared-%05d" % i,) * 2 for i in range(10_000)]
            db.executemany("INSERT INTO tag_names VALUES ('owner','w1',?,?,0,0,0)", names)
            db.executemany("INSERT INTO target_tags SELECT 'owner','w1',?,'dossier',id,'t1',seq,'cleared',2,0,NULL "
                           "FROM messages WHERE id=?", [(name, older) for name, _ in names])
        actual, after_steps = read()
        self.assertEqual(actual, baseline)
        self.assertLessEqual(after_steps, before_steps + 100, (before_steps, after_steps))
        self.assertEqual([item["message_id"] for item in actual["items"]], [newer, older])
        self.assertEqual(actual["items"][1]["acts"]["tags"], [])
        self.assertGreater(actual["version"], cleared["acts_version"])
        first, _ = read(limit=1)
        second, _ = read(limit=1, cursor=first["next_cursor"])
        self.assertEqual([item["message_id"] for item in second["items"]], [older])

    def test_exact_limit_refusals(self):
        root = self.opening["id"]
        for index in range(20):
            self.committed(self.tag(root, "Tag-%d" % index))
        excess = self.tag(root, "Twenty-first")
        self.assertEqual(excess["error"]["message"], "A dossier holds up to 20 tags. Remove one to add another.")
        extra = self.post("Still has room")
        # Seed the other 980 active names over dossiers with at most 20 each.
        roots = [self.post("Remaining dossier %d" % index) for index in range(49)]
        with sqlite3.connect(self.path) as db:
            names = ["existing-%03d" % i for i in range(980)]
            db.executemany("INSERT INTO tag_names VALUES ('owner','w1',?,?,1,1,0)", [(name, name) for name in names])
            db.executemany("INSERT INTO target_tags SELECT 'owner','w1',?,'dossier',id,'t1',seq,'applied',1,0,? FROM messages WHERE id=?",
                           [(name, 1 if i % 20 == 0 else None, roots[i // 20]) for i, name in enumerate(names)])
        full = self.tag(extra, "One name too many")
        self.assertEqual(full["error"]["message"], "Isolated test has 1,000 tags in use, the most it holds. "
                        "Use one of them, or take one you no longer use off its dossiers.")
        self.committed(self.tag(extra, "tag-0"))
        self.committed(self.command("message.unsend", {}, {"message_id": roots[0]}))
        self.committed(self.tag(extra, "One name too many"))

    def test_outcome_tag_pages_keep_recent_order_and_reader_counts(self):
        self.member("other-reader")
        roots = [self.opening["id"], self.post("Second dossier"), self.post("Third dossier")]
        for index in reversed(range(57)):
            with patch("aim_next.dossier_tags._now_ms", return_value=2000 - index // 30):
                self.committed(self.tag(roots[index // 19], "Place %02d" % index))
        with patch("aim_next.dossier_tags._now_ms", return_value=2000):
            self.committed(self.tag(roots[1], "Place 00"))
        self.committed(self.tag(roots[0], "Other reader only", actor="other-reader"))

        first = self.tags()
        self.assertEqual(first["next_cursor"], [2000, "place 09"])
        second = self.tags(cursor=first["next_cursor"])
        self.assertEqual(second["next_cursor"], [1999, "place 33"])
        last = self.tags(cursor=second["next_cursor"])
        self.assertEqual([len(page["items"]) for page in (first, second, last)], [10, 24, 23])
        self.assertIsNone(last["next_cursor"])
        names = [row["name"] for page in (first, second, last) for row in page["items"]]
        self.assertEqual(names, ["Place %02d" % index for index in range(57)])
        self.assertEqual(first["items"][0]["dossier_count"], 2)
        self.assertEqual(len(self.tags(limit=24)["items"]), 24)
        other = self.tags(actor="other-reader", limit=24)
        self.assertEqual([row["name"] for row in other["items"]], ["Other reader only"])
        self.assertIsNone(other["next_cursor"])

    def test_picker_prefix_pages_keep_exact_and_applied_state(self):
        root = self.opening["id"]
        for name in ("Patrol", "Pat", "Patch", "Path"):
            self.committed(self.tag(root, name))
        first = self.tags(root, prefix="PAT", limit=2)
        next_page = self.tags(root, prefix=" pat ", limit=2, cursor=first["next_cursor"])
        self.assertEqual([row["name"] for row in first["items"]], ["Pat", "Patch"])
        self.assertEqual([row["name"] for row in next_page["items"]], ["Path", "Patrol"])
        self.assertEqual(next_page["exact"], first["exact"])
        self.assertTrue(next_page["exact"]["applied"])
        self.assertIsNone(next_page["next_cursor"])
        for cursor in ([], [True, "pat"], [2**63, "pat"], [1, ""]):
            self.assertEqual(self.tags(root, cursor=cursor)["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.tags(limit=25)["error"]["code"], "INVALID_ARGUMENT")

    def test_schema_75_rolls_back_empty_tables_and_preserves_existing_tags(self):
        def schema():
            return self.sql("SELECT name FROM sqlite_schema WHERE type='table' "
                            "AND name IN ('tag_names','target_tags') ORDER BY name")

        previous, current, *_ = next(step for step in STEPS if step[2] is TAG_SCHEMA)
        untimed_operation_fixture(self.path)
        migrate(self.path, "test-instance", self.binding, previous)
        self.assertEqual(schema(), [])
        migrate(self.path, "test-instance", self.binding, current)
        self.assertEqual(schema(), [("tag_names",), ("target_tags",)])
        migrate(self.path, "test-instance", self.binding)
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        self.committed(self.tag(self.opening["id"], "Retain this tag"))
        untimed_operation_fixture(self.path)
        with self.assertRaises(MigrationError) as failure:
            migrate(self.path, "test-instance", self.binding, previous)
        self.assertEqual(failure.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.tags()["items"][0]["name"], "Retain this tag")
