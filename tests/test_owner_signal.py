from __future__ import annotations

import sqlite3

from aim_next import Store
from reader_fixture import ReaderCase


class OwnerSignalCase(ReaderCase):
    def setUp(self):
        super().setUp()
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO actors(id,kind,name) VALUES ('tony','human','Tony')")
            db.execute("INSERT INTO workspace_members VALUES ('w1','tony')")

    def notices(self):
        return self.sql("SELECT topic_id,message_id,author_id,note FROM owner_signal_notices ORDER BY rowid")

    def test_only_committed_asks_addressed_to_tony_create_notices(self):
        target = {"topic_id": "t1"}
        tell = {"body": "A status update", "intent": "tell", "addressees": ["tony"]}
        self.committed(self.command("message.post", tell, target=target, actor="agent-a"))
        ask = {
            "body": "Should work proceed?",
            "intent": "ask",
            "addressees": ["tony"],
            "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [{
                "actor_id": "tony", "text": "Should work proceed?", "options": [], "default": None,
                "reason": "A factual question without options",
            }]},
        }
        refused = self.command("message.post", dict(ask, blocks={"kind": "piece", "ref": "p-missing"}),
                               target=target, actor="agent-a")
        self.assertNotEqual(refused["status"], "committed")
        self.assertEqual(self.notices(), [])

        def post():
            return self.command("message.post", ask, target=target, actor="agent-a", op="owner-signal-test")

        message = self.committed(post())["message_id"]
        self.assertEqual(self.committed(post())["message_id"], message)
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        self.assertEqual(self.notices(), [("t1", message, "agent-a", None)])

    def test_a_said_wait_queues_only_on_the_transition(self):
        target = {"topic_id": "t1"}

        def state(note):
            revision = self.store.view("owner", "topic", target)["topic"]["version"]
            self.committed(self.command("topic.update", {
                "state": "waiting", "note": note, "waiting_on": ["tony"],
            }, target=target, expected={"topic_revision": revision}))

        state("A decision is needed")
        state("The same decision is still needed")
        self.assertEqual(len(self.notices()), 1)
        self.assertEqual(self.notices()[0][2:], ("owner", "A decision is needed"))
