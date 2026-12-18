"""A Conversation opens by dossier and has a Dock."""

from __future__ import annotations
import test_conversation as base


class OutcomeFeed(base.ConversationCase):
    def opened(self, actor="owner"):
        answer = self.store.view(actor, "topic_opening", {"topic_id": self.conversation})
        self.assertNotIn("error", answer, answer)
        return answer

    def dock(self, actor="owner"):
        answer = self.store.view(actor, "topic_open_dossiers", {"topic_id": self.conversation})
        self.assertNotIn("error", answer, answer)
        return answer

    def latest(self):
        return self.sql("SELECT max(seq) FROM messages WHERE topic_id=?", (self.conversation,))[0][0]

    def test_opens_by_dossier_with_what_became_of_each(self):
        first = self.posted("Where does the launch stand?")
        second = self.posted("The export is slow.")
        self.posted("It ships Monday.", "agent-a", reply_to=first)
        feed = self.opened()["feed"]
        self.assertEqual({item["id"] for item in feed["items"]} & {first, second}, {first, second})
        self.assertEqual(feed["counts"]["open"], 2)
        self.assertEqual({row.get("id", row.get("root_id")) for row in self.dock()["items"]}, {first, second})
        tags = {item["id"]: item.get("item") for item in feed["items"]}
        self.assertEqual((tags[first]["state"], tags[second]["state"]), ("settled", "new"))

    def test_closing_into_the_dock_and_coming_back(self):
        first = self.posted("Where does the launch stand?")
        self.posted("The export is slow.")
        self.committed(self.command("stack.aside", {"through": self.latest(), "keep": True}, {"message_id": first}, {"aside_revision": 0}))
        rows = {row.get("id", row.get("root_id")): row for row in self.dock()["items"]}
        self.assertIn(first, rows)
        self.assertTrue(rows[first]["kept"])
        self.assertNotIn(first, {item["id"] for item in self.opened()["feed"]["items"]})
        self.posted("It ships Monday.", "agent-a", reply_to=first)
        self.assertIn(first, {item["id"] for item in self.opened()["feed"]["items"]})

    def test_hide_quiet_and_star(self):
        first = self.posted("Where does the launch stand?")
        self.committed(self.command("stack.hide", {"quiet": True}, {"topic_id": self.conversation}))
        self.committed((self.command("message.star", {"starred": True}, {"message_id": first}, {"star_revision": 0})))
        self.assertIn(first, {row.get("id", row.get("root_id")) for row in self.dock()["items"]})

    def test_windows_and_reply_destinations_use_the_outcome_name(self):
        self.posted()
        title = "The harbor plan"
        self.committed(self.command("workspace.update", {"title": title}, {"workspace_id": "w1"},
                                    {"workspace_revision": self.versions()[0]}))
        args = {"topic_id": self.conversation}
        snapshot = self.store.view("owner", "topic_messages", dict(args, window_snapshot=True))
        self.assertEqual(snapshot["topic_title"], title)
        destination = self.store.view("owner", "reply_destination", args)
        self.assertEqual(destination["topic"]["title"], title)
