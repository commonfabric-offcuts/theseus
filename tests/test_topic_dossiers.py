from __future__ import annotations

from test_stacks import StackCase


class TopicDossiersCase(StackCase):
    def page(self, cursor=None, limit=2):
        args = {"topic_id": "t1", "limit": limit}
        if cursor is not None:
            args["cursor"] = cursor
        page = self.store.view("owner", "topic_dossiers", args)
        self.assertNotIn("error", page, page)
        return page

    def counts(self):
        return self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})["counts"]

    def archive(self, root):
        seq = self.sql("SELECT max(seq) FROM messages WHERE topic_id='t1'")[0][0]
        self.committed(self.command("stack.aside", {"through": seq}, target={"message_id": root},
                                    expected={"aside_revision": 0}, actor="owner"))

    def test_newest_dossiers_page_separately_from_their_replies(self):
        opening = self.page()["dossiers"][0]["root_id"]
        first, middle, newest = [self.post("Dossier %d" % n) for n in range(3)]
        replies = [self.post("Reply %d" % n, reply_to=newest) for n in range(32)]
        page = self.page()
        self.assertEqual(page["counts"], {"open": 4, "archived": 0})
        self.assertEqual([row["root_id"] for row in page["dossiers"]], [newest, middle])
        self.assertCountEqual([row["id"] for row in page["items"]], [newest, middle] + replies[-2:])
        self.assertEqual(page["newest_seq"], page["items"][-1]["seq"])
        older = self.page(page["next_cursor"])
        self.assertEqual([row["root_id"] for row in older["dossiers"]], [first, opening])
        self.assertIsNone(older["next_cursor"])
        older_replies = self.store.view("owner", "topic_messages", {
            "topic_id": "t1", "dossier_id": newest, "cursor": page["dossiers"][0]["message_cursor"], "limit": 5})
        self.assertEqual([row["id"] for row in older_replies["items"]], replies[-7:-2])
        self.assertIsNotNone(older_replies["next_cursor"])

    def test_counts_use_personal_archive_and_current_canonical_roots(self):
        opening = self.page()["dossiers"][0]["root_id"]
        old, destination, joined, trashed = [self.post("Dossier %d" % n) for n in range(4)]
        self.archive(old)
        self.archive(joined)
        self.committed(self.join(joined, destination))
        self.committed(self.command("stack.trash", {"trashed": True}, target={"message_id": trashed},
                                    expected={"trash_revision": 0}, actor="owner"))
        self.assertEqual(self.page()["counts"], {"open": 2, "archived": 1})
        self.assertEqual(self.counts(), self.page()["counts"])
        self.assertEqual([row["root_id"] for row in self.page()["dossiers"]], [destination, opening])
        self.post("A reply by this reader leaves it in Archive", actor="owner", reply_to=old)
        self.assertEqual(self.counts(), {"open": 2, "archived": 1})
        self.post("Someone else brings it back", reply_to=old)
        self.assertEqual(self.counts(), {"open": 3, "archived": 0})

    def test_counts_and_pages_respect_access_and_bad_cursors(self):
        for name in ("topic_dossiers", "topic_dossier_counts"):
            self.assertIn("error", self.store.view("outsider", name, {"topic_id": "t1"}))
        self.assertEqual(self.page()["counts"], {"open": 1, "archived": 0})
        self.assertIsNone(self.page()["next_cursor"])
        self.assertIn("error", self.store.view("owner", "topic_dossiers", {"topic_id": "t1", "cursor": [True, 1, 2]}))

    def test_another_readers_whisper_is_absent_from_counts_and_previews(self):
        self.participation("agent-b", True)
        args = {"topic_id": "t1"}
        before = self.store.view("agent-b", "topic_dossier_counts", args)["counts"]
        hidden = self.post("A private dossier", actor="owner", addressees=["agent-a"], whisper=True)
        unseen = self.store.view("agent-b", "topic_dossiers", args)
        self.assertEqual(unseen["counts"], before)
        self.assertNotIn(hidden, [row["id"] for row in unseen["items"]])
        seen = self.store.view("agent-a", "topic_dossiers", args)
        self.assertEqual(seen["counts"]["open"], before["open"] + 1)
        self.assertIn(hidden, [row["root_id"] for row in seen["dossiers"]])
