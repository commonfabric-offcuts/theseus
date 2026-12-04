from __future__ import annotations

from aim_next.dossier_tags import TAG_COUNTS_UP
from aim_next.migrations import MigrationError, STEPS, migrate
from aim_next.store import SCHEMA_VERSION
from reader_fixture import ReaderCase


BEFORE, AFTER = next(step[:2] for step in STEPS if step[2] is TAG_COUNTS_UP)


class TagCountsTest(ReaderCase):
    def read_view(self, view, actor="owner", **args):
        answer = self.store.view(actor, view, args)
        self.assertNotIn("error", answer, answer)
        return answer

    def post(self, text, topic="t1"):
        return self.committed(self.command("message.post", {"body": text}, {"topic_id": topic}))["message_id"]

    def tag(self, root, name, actor="owner"):
        self.committed(self.command("stack.tag", {"name": name, "applied": True}, {"message_id": root},
                                    {"tag_revision": 0}, actor=actor))

    def test_backfill_preserves_a_shared_name_with_shown_and_resting_rows(self):
        shown, resting = self.opening["id"], self.post("Held dossier")
        self.tag(shown, "Keep")
        self.tag(resting, "Keep")
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": resting}, {"trash_revision": 0}))
        self.assertEqual(migrate(self.path, "test-instance", self.binding, BEFORE)["schema_version"], BEFORE)
        names = self.sql("SELECT * FROM tag_names")
        assignments = self.sql("SELECT * FROM target_tags ORDER BY target_id")

        self.assertEqual(migrate(self.path, "test-instance", self.binding, AFTER)["schema_version"], AFTER)
        self.assertEqual(self.sql("SELECT dossier_count,holding_count,shown_count FROM tag_names"), [(1, 2, 1)])
        self.assertEqual(self.sql("SELECT * FROM target_tags ORDER BY target_id"), assignments)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
        self.assertEqual(migrate(self.path, "test-instance", self.binding, BEFORE)["schema_version"], BEFORE)
        self.assertEqual(self.sql("SELECT * FROM tag_names"), names)
        self.assertEqual(self.sql("SELECT * FROM target_tags ORDER BY target_id"), assignments)
        self.assertEqual(migrate(self.path, "test-instance", self.binding, SCHEMA_VERSION)["schema_version"], SCHEMA_VERSION)
        self.assertEqual(self.read_view("dossier_tag_names", workspace_id="w1")["items"][0]["shown_count"], 1)

    def test_link_counts_once_in_outcome_and_in_each_readable_topic(self):
        self.committed(self.command("opening.save", {"workspace_id": "w1", "topic_id": "t2", "title": "Second",
            "participants": [], "body": "", "attachments": []}, {"opening_id": "second"}, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "second"}, expected={"opening_revision": 1}))
        self.participation("other-reader", True)
        for root in (self.opening["id"], self.post("Second dossier", "t2")):
            self.tag(root, "Keep")
        self.tag(self.opening["id"], "Personal", "other-reader")

        # Link writers come later. Declare their stored eligibility here.
        self.sql("UPDATE tag_names SET holding_count=3,resource_shown_count=1 WHERE name_key='keep'")
        self.sql("INSERT INTO resource_tags (actor_id,workspace_id,name_key,target_kind,target_id,topic_id,"
                 "target_seq,state,revision,changed_ms) VALUES ('owner','w1','keep','link','42',NULL,42,'applied',1,200)")
        self.sql("INSERT INTO tag_names(actor_id,workspace_id,name_key,name,dossier_count,holding_count,used_ms,"
                 "resource_shown_count) VALUES ('owner','w1','link only','Link only',0,1,201,1)")
        self.sql("INSERT INTO resource_tags (actor_id,workspace_id,name_key,target_kind,target_id,topic_id,"
                 "target_seq,state,revision,changed_ms) VALUES ('owner','w1','link only','link','43',NULL,43,'applied',1,201)")

        names = self.read_view("dossier_tag_names", workspace_id="w1")["items"]
        self.assertEqual({r["key"]: (r["dossier_count"], r["shown_count"]) for r in names},
                         {"keep": (2, 3), "link only": (0, 1)})
        self.assertEqual(self.read_view("search", query="keep", everywhere=True)["tag_suggestion"], {"name": "Keep", "count": 2})
        for topic in ("t1", "t2"):
            tags = self.read_view("dossier_topic_tags", topic_id=topic)
            self.assertEqual(tags["total"], 2)
            self.assertEqual({r["key"]: r["count"] for r in tags["items"]}, {"keep": 2, "link only": 1})
            self.assertEqual(self.read_view("search", query="keep", topic_id=topic)["tag_suggestion"], {"name": "Keep", "count": 1})
            search = self.read_view("search", query="tag:", topic_id=topic)["tag_suggestions"]
            self.assertEqual({r["name"]: r["count"] for r in search if not r["place"]}, {"Keep": 1})

        self.assertEqual([r["name"] for r in self.read_view("dossier_topic_tags", "other-reader", topic_id="t1")["items"]],
                         ["Personal"])
        self.assertNotIn("tag_suggestion", self.read_view("search", "agent-a", query="keep", topic_id="t1"))
        self.rejected(self.store.view("agent-a", "dossier_tagged", dict(name="Keep", topic_id="t1")), "FORBIDDEN")
        self.rejected(self.store.view("other-reader", "dossier_tagged", dict(name="Keep", topic_id="t2")), "FORBIDDEN")
        self.sql("UPDATE tag_names SET holding_count=103,resource_shown_count=101 WHERE name_key='keep'")
        self.sql("WITH RECURSIVE links(id) AS (VALUES(501) UNION ALL SELECT id+1 FROM links WHERE id<600) "
                 "INSERT INTO resource_tags(actor_id,workspace_id,name_key,target_kind,target_id,topic_id,"
                 "target_seq,state,revision,changed_ms) SELECT 'owner','w1','keep','link',id,NULL,id,'applied',1,200 FROM links")
        panel = self.read_view("dossier_topic_tags", topic_id="t1")
        row = next(item for item in panel["items"] if item["key"] == "keep")
        self.assertEqual((row["count"], row["count_more"]), (100, True))
        dossier = {"name": "Keep", "count": 1}
        self.assertEqual(self.read_view("search", query="keep", topic_id="t1")["tag_suggestion"], dossier)
        self.assertIn(dict(dossier, place=False), self.read_view("search", query="tag:", topic_id="t1")["tag_suggestions"])
        self.assertEqual(self.read_view("search", query="keep", workspace_id="w1")["tag_suggestion"],
                         {"name": "Keep", "count": 2})
        with self.assertRaises(MigrationError) as refusal:
            migrate(self.path, "test-instance", self.binding, BEFORE)
        self.assertEqual(refusal.exception.code, "RECORDS_WOULD_BE_LOST")
