from __future__ import annotations

import test_agent_edit
from test_wake_contract import own_cases


@own_cases
class UnreadWindowCase(test_agent_edit.AgentEditCase):
    def test_one_dossier_is_confirmed_from_the_current_unread_set(self):
        args = {"addressees": ["owner"], "intent": "tell"}
        root = self.posted("First unread", **args)
        reply = self.posted("Unread reply", reply_to=root, reply_without_quote="Fixture reply", **args)
        query = {"topic_id": "t1", "window_target": True}
        answer = self.store.view("owner", "topic_unread", query)
        self.assertIn("unread_dossier", answer)
        self.assertEqual(answer["oldest_unread"]["id"], root)
        self.assertEqual(answer["unread_dossier"], {"root_id": root, "unread": 2})

        self.read_through("owner", root)
        answer = self.store.view("owner", "topic_unread", query)
        self.assertEqual(answer["oldest_unread"]["id"], reply)
        self.assertEqual(answer["unread_dossier"], {"root_id": root, "unread": 1})

        other = self.posted("Another unread dossier", divergence_reason="Separate fixture dossier", **args)
        self.assertIsNone(self.store.view("owner", "topic_unread", query)["unread_dossier"])
        self.read_through("owner", other)
        answer = self.store.view("owner", "topic_unread", query)
        self.assertIsNone(answer["oldest_unread"])
        self.assertIsNone(answer["unread_dossier"])
        self.assertNotIn("unread_dossier", self.store.view("owner", "topic_unread", {"topic_id": "t1"}))

    def test_a_reply_in_trash_keeps_the_ordinary_unread_destination(self):
        args = {"addressees": ["owner"], "intent": "tell"}
        root = self.posted("A dossier to put in Trash", **args)
        self.read_through("owner", root)
        self.committed(self.command("stack.trash", {"trashed": True}, target={"message_id": root},
                                    expected={"trash_revision": 0}))
        reply = self.posted("Unread reply in Trash", reply_to=root, reply_without_quote="Fixture reply", **args)
        query = {"topic_id": "t1", "window_target": True}
        answer = self.store.view("owner", "topic_unread", query)
        self.assertEqual(answer["oldest_unread"]["id"], reply)
        self.assertIsNone(answer["unread_dossier"])

        self.committed(self.command("stack.trash", {"trashed": False}, target={"message_id": root},
                                    expected={"trash_revision": 1}))
        answer = self.store.view("owner", "topic_unread", query)
        self.assertEqual(answer["unread_dossier"], {"root_id": root, "unread": 1})
