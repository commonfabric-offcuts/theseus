from __future__ import annotations

from reader_fixture import ReaderCase
from tests.historical_fixture import post_fields


class DossierPlacementTest(ReaderCase):
    def read(self, view, actor="owner", **args):
        answer = self.store.view(actor, view, dict(topic_id="t1", **args))
        self.assertNotIn("error", answer, answer)
        return answer

    def post(self, body):
        return self.committed(self.command("message.post", {"body": body}, {"topic_id": "t1"}))["message_id"]

    def test_list_metadata_through_reply_archive_and_trash(self):
        root = self.post("Planting notes")
        self.committed(self.command("message.star", {"starred": True}, {"message_id": root}, {"star_revision": 0}))

        def opened():
            return next(row for row in self.read("topic_open_dossiers")["items"] if row["root_id"] == root)

        before = opened()
        self.assertTrue(before["starred"])
        self.assertNotIn(root, [row["message_id"] for row in self.read("dossier_archive")["items"]])

        body = {"body": "The seeds arrived.", "reply_to": root,
                "reply_without_quote": "Synthetic reply for the starred row.",
                "intent": "tell", "addressees": ["owner"]}
        self.committed(self.command("message.post", post_fields(self, "agent-a", body), {"topic_id": "t1"}, actor="agent-a"))
        with_reply = opened()
        self.assertEqual(with_reply["unread"], before["unread"] + 1)

        through = self.sql("SELECT max(seq) FROM messages WHERE topic_id='t1'")[0][0]
        self.committed(self.command("stack.aside", {"through": through, "clear_new": True},
                                    {"message_id": root}, {"aside_revision": 0}))
        kept = opened()
        self.assertEqual((kept["kept"], kept["unread"]), (True, 0))
        self.assertNotEqual(kept["stage"], "Archived")
        self.committed(self.command("message.star", {"starred": False}, {"message_id": root}, {"star_revision": 1}))
        self.assertNotIn(root, [row["root_id"] for row in self.read("topic_open_dossiers")["items"]])
        archived, = self.read("dossier_archive", fold="archived")["items"]
        self.assertEqual((archived["message_id"], archived["starred"], archived["unread"]), (root, False, 0))
        self.assertNotIn("kept", archived)
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": root}, {"trash_revision": 0}))
        self.assertEqual(self.read("dossier_archive")["items"], [])
        self.assertEqual([item["message_id"] for item in self.read("dossier_trash")["items"]], [root])
