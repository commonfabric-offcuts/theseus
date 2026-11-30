from __future__ import annotations

from unittest.mock import patch

from reader_fixture import ReaderCase
from tests.historical_fixture import post_fields


class DossierTagFoldsTest(ReaderCase):
    def read(self, view, actor="owner", **args):
        answer = self.store.view(actor, view, dict(topic_id="t1", **args))
        self.assertNotIn("error", answer, answer)
        return answer

    def post(self, body):
        return self.committed(self.command("message.post", {"body": body}, {"topic_id": "t1"}))["message_id"]

    def tag(self, root, name):
        return self.committed(self.command("stack.tag", {"name": name, "applied": True},
                                           {"message_id": root}, {"tag_revision": 0}))

    def test_archive_heads_and_more_keep_one_bounded_personal_order(self):
        roots = [self.opening["id"], self.post("The second dossier")]
        with patch("aim_next.dossier_tags._now_ms", side_effect=range(100, 131)):
            for i in range(31):
                self.tag(roots[i % 2], "Tag %02d" % i)
        archive = self.read("dossier_archive")["tag_folds"]
        self.assertEqual(archive["total"], 31)
        self.assertEqual([item["key"] for item in archive["items"]],
                         ["tag %02d" % i for i in range(30, 24, -1)])
        self.assertTrue(all(item["count"] == 1 and not item["count_more"] for item in archive["items"]))
        self.assertEqual(archive["next_count"], 24)
        more = self.read("dossier_topic_tags", cursor=archive["next_cursor"])
        self.assertEqual([item["key"] for item in more["items"]], ["tag %02d" % i for i in range(24, 0, -1)])
        self.assertEqual(more["next_count"], 1)
        last = self.read("dossier_topic_tags", cursor=more["next_cursor"])
        self.assertEqual([item["key"] for item in last["items"]], ["tag 00"])
        self.assertIsNone(last["next_cursor"])
        self.assertEqual(last["next_count"], 0)
        self.assertNotIn("tag_folds", self.read("dossier_archive", actor="agent-a"))
        for view, args in (("dossier_tagged", {"name": "Tag 00"}), ("dossier_topic_tags", {})):
            denied = self.store.view("agent-a", view, dict(topic_id="t1", **args))
            self.assertEqual(denied["error"]["code"], "FORBIDDEN")
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        empty = self.read("dossier_archive", actor="other-reader")["tag_folds"]
        self.assertEqual((empty["items"], empty["total"]), ([], 0))

    def test_counts_stop_at_100_and_newest_paging_tracks_trash(self):
        roots = [self.post("Project dossier %03d" % i) for i in range(101)]
        for root in roots:
            self.tag(root, "Project")
        mark = self.read("dossier_archive")["tag_folds"]["items"][0]
        self.assertEqual((mark["count"], mark["count_more"]), (100, True))
        first = self.read("dossier_tagged", name=" PROJECT ")
        self.assertEqual([row["message_id"] for row in first["items"]], list(reversed(roots))[:24])
        self.assertEqual(first["items"][0]["excerpt"], "Project dossier 100")
        self.assertEqual(first["next_count"], 24)
        second = self.read("dossier_tagged", name="Project", cursor=first["next_cursor"])
        self.assertEqual([row["message_id"] for row in second["items"]], list(reversed(roots))[24:48])
        third = self.read("dossier_tagged", name="Project", cursor=second["next_cursor"])
        fourth = self.read("dossier_tagged", name="Project", cursor=third["next_cursor"])
        self.assertEqual(fourth["next_count"], 5)
        last = self.read("dossier_tagged", name="Project", cursor=fourth["next_cursor"])
        self.assertEqual([row["message_id"] for row in last["items"]], list(reversed(roots))[96:])
        self.assertEqual((last["next_cursor"], last["next_count"]), (None, 0))
        for revision, trashed in enumerate((True, False)):
            self.committed(self.command("stack.trash", {"trashed": trashed}, {"message_id": roots[-1]},
                                        {"trash_revision": revision}))
            mark = self.read("dossier_archive")["tag_folds"]["items"][0]
            self.assertEqual((mark["count"], mark["count_more"]), (100, not trashed))
            page = self.read("dossier_tagged", name="Project")
            self.assertEqual(page["items"][0]["message_id"], roots[-2 if trashed else -1])
        bad = self.store.view("owner", "dossier_tagged", {"topic_id": "t1", "name": "Project", "cursor": True})
        self.assertEqual(bad["error"]["code"], "INVALID_ARGUMENT")

    def test_tagged_rows_share_open_list_metadata_through_reply_archive_and_trash(self):
        root = self.post("Planting notes")
        self.tag(root, "Garden")
        self.committed(self.command("message.star", {"starred": True}, {"message_id": root}, {"star_revision": 0}))

        def tagged():
            return self.read("dossier_tagged", name="Garden")["items"]

        before = tagged()[0]
        opened = next(row for row in self.read("topic_open_dossiers")["items"] if row["root_id"] == root)
        self.assertEqual({key: before[key] for key in opened}, opened)
        self.assertTrue(before["starred"])
        self.assertFalse(before["archived"])

        body = {"body": "The seeds arrived.", "reply_to": root,
                "reply_without_quote": "Synthetic reply for the tagged row.",
                "intent": "tell", "addressees": ["owner"]}
        self.committed(self.command("message.post", post_fields(self, "agent-a", body), {"topic_id": "t1"}, actor="agent-a"))
        with_reply = tagged()[0]
        self.assertEqual(with_reply["unread"], before["unread"] + 1)

        through = self.sql("SELECT max(seq) FROM messages WHERE topic_id='t1'")[0][0]
        self.committed(self.command("stack.aside", {"through": through, "clear_new": True},
                                    {"message_id": root}, {"aside_revision": 0}))
        archived = tagged()[0]
        self.assertEqual((archived["stage"], archived["archived"], archived["unread"]), ("Archived", True, 0))
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": root}, {"trash_revision": 0}))
        self.assertEqual(tagged(), [])
