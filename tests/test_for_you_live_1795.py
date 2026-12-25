from __future__ import annotations

import json
from unittest.mock import patch

from aim_next.live import _light
from reader_fixture import ReaderCase
import test_for_you_721 as fixture


class ForYouLiveCase(ReaderCase):
    post = fixture.ForYouCase.post
    ask = fixture.ForYouCase.ask
    for_you = fixture.ForYouCase.for_you

    def versions(self):
        text = self.sql("SELECT value FROM metadata WHERE key='health_light'")[0][0]
        return _light(text, json.loads(text)["seq"], "0")[1]

    def test_unchanged_posts_and_stars_retain_last_real_change(self):
        ask = self.ask("Bring a spade?")
        prior = self.versions()
        self.assertEqual(prior["for_you"], prior["content"])
        before = self.for_you(window=True)
        self.post("The garden is open.", intent="tell", addressees=["agent-b"])
        self.committed(self.command("message.star", {"starred": True}, {"message_id": ask}, {"star_revision": 0}))
        latest = self.versions()
        self.assertGreater(latest["content"], prior["content"])
        self.assertEqual(latest["for_you"], prior["for_you"])
        self.assertEqual(self.for_you(window=True)["items"], before["items"])
        self.ask("Bring a trowel?")
        changed = self.versions()
        self.assertGreater(changed["for_you"], latest["content"])
        self.post("Another update.", intent="tell", addressees=["agent-b"])
        self.assertEqual(self.versions()["for_you"], changed["for_you"])

    def test_simultaneous_settlement_wins_over_a_star(self):
        ask = self.ask("Which trail?")
        before = self.versions()
        with patch("aim_next.snoozes.settle_due", return_value=True):
            self.committed(self.command("message.star", {"starred": True}, {"message_id": ask}, {"star_revision": 0}))
        self.assertGreater(self.versions()["for_you"], before["content"])

    def test_missing_or_untrusted_stamp_cannot_hide_a_change(self):
        for bad in [None, True, "1", -1, 9]:
            text = json.dumps(dict(red=[], seq=10, browser_content=8, browser_for_you=bad))
            self.assertNotIn("for_you", _light(text, 10, "0")[1])

    def test_agent_ack_keeps_the_stamp_but_a_reply_invalidates_it(self):
        self.participation("agent-b", True)
        root = self.post("The shed is open.", intent="tell", addressees=["agent-b"])
        delivery = self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-b'", (root,))[0][0]
        before = self.versions()
        self.committed(self.command("delivery.ack", target={"delivery_id": delivery}, actor="agent-b"))
        after = self.versions()
        self.assertGreater(after["content"], before["content"])
        self.assertEqual(after["for_you"], before["for_you"])
        self.post("I saw it.", actor="agent-b", reply_to=root, intent="tell", addressees=["agent-a"])
        self.assertGreater(self.versions()["for_you"], after["content"])

    def test_legacy_writer_forces_a_new_stamp_on_the_next_star(self):
        ask = self.ask("Which tool?")
        previous = self.versions()
        self.sql("UPDATE metadata SET value=json_remove(value,'$.browser_for_you') WHERE key='health_light'")
        self.committed(self.command("message.star", {"starred": True}, {"message_id": ask}, {"star_revision": 0}))
        self.assertGreater(self.versions()["for_you"], previous["content"])

    def test_ack_that_settles_a_reply_advances_the_stamp(self):
        root = self.post("An agent's update")
        question = self.committed(self.command("message.post", {
            "body": "The other notes", "intent": "reply_default", "addressees": ["agent-a"], "reply_to": root,
        }, target={"topic_id": "t1"}))["message_id"]
        source = {"kind": "message", "id": question}
        self.assertEqual(self.source(source)["question"]["waiting_on"], ["agent-a"])
        before = self.versions()
        delivery = self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-a'", (question,))[0][0]
        self.committed(self.command("delivery.ack", target={"delivery_id": delivery}, actor="agent-a"))
        self.assertEqual(self.source(source)["question"]["state"], "resolved")
        self.assertGreater(self.versions()["for_you"], before["content"])
