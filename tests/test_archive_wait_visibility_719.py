from __future__ import annotations

from unittest.mock import patch

from reader_fixture import ReaderCase


class ArchiveWaitVisibilityCase(ReaderCase):
    def post(self, words, actor="agent-a", topic="t1", **args):
        if args.get("reply_to"):
            args["reply_without_quote"] = "The follow-up concerns this dossier."
        return self.committed(self.command("message.post", {"body": words, **args},
            target={"topic_id": topic}, actor=actor))["message_id"]

    def ask(self, words, root=None, recipient="owner", topic="t1"):
        revision = self.read("dossier_cover", message_id=root)["cover_revision"] if root else 0
        return self.post(words, topic=topic, reply_to=root, intent="ask", addressees=[recipient],
            ask_wait={"root_id": root, "cover_revision": revision, "questions": [{
                "actor_id": recipient, "text": words, "options": ["Now", "Later"],
                "default": "Now", "reason": None,
            }]})

    def read(self, name, actor="owner", **args):
        answer = self.store.view(actor, name, args)
        self.assertNotIn("error", answer, answer)
        return answer

    def archive(self, root, through, revision=0, actor="owner"):
        self.committed(self.command("stack.aside", {"through": through}, target={"message_id": root},
            expected={"aside_revision": revision}, actor=actor))

    def trash(self, root, trashed, revision=0):
        self.committed(self.command("stack.trash", {"trashed": trashed}, target={"message_id": root},
            expected={"trash_revision": revision}))

    def sequence(self, message):
        return self.sql("SELECT seq FROM messages WHERE id=?", (message,))[0][0]

    def projections(self, questions, active_asks, *, actor="owner"):
        expected = {"questions": questions, "to_accept": 0}
        topic = self.read("topic", actor, topic_id="t1")["topic"]
        self.assertEqual([ask["message_id"] for ask in topic["asks"] if ask["actor_id"] == actor], active_asks)
        topics = self.read("workspace_topics", actor, workspace_id="w1")["items"]
        self.assertEqual(next(row["wait_counts"] for row in topics if row["id"] == "t1"), expected)
        dossier_counts = self.read("topic_dossier_counts", actor, topic_id="t1")["counts"]
        self.assertEqual(dossier_counts["wait_counts"], expected)
        self.assertEqual(self.read("for_you", actor)["count"], questions)
        attention = self.read("attention", actor, workspace_id="w1")
        self.assertEqual(attention["waiting_on_me"], int(bool(active_asks)))
        self.assertEqual(attention["waiting_outcomes"], {"count": int(bool(active_asks)), "here": bool(active_asks)})
        latest = [item["ask"]["message_id"] for item in attention["latest_waiting"]]
        self.assertEqual(latest, active_asks[:1])

    def test_archiving_or_trashing_a_dossier_hides_only_its_own_readers_wait(self):
        revision = self.read("workspace", workspace_id="w1")["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
            target={"workspace_id": "w1"}, expected={"workspace_revision": revision}))
        self.participation("other-reader", True)
        root = self.post("Plan the rehearsal", actor="owner")
        owner_ask = self.ask("Do you prefer morning?", root)
        other_ask = self.ask("Can you bring chairs?", root, recipient="other-reader")
        another = self.ask("Which room shall we book?")
        self.projections(2, [owner_ask, another])
        self.projections(1, [other_ask], actor="other-reader")

        self.archive(root, self.sequence(other_ask))
        self.projections(1, [another])
        self.assertEqual(self.read("topic_dossier_counts", topic_id="t1")["counts"]["first_ask_id"], another)
        self.projections(1, [other_ask], actor="other-reader")
        self.archive(another, self.sequence(another))
        self.projections(0, [])
        feed = {item["root_id"] for item in self.read("topic_dossiers", topic_id="t1")["dossiers"]}
        self.assertTrue(feed.isdisjoint([root, another]))
        asker_topic = self.read("topic", "agent-a", topic_id="t1")["topic"]
        self.assertIn(owner_ask, [ask["message_id"] for ask in asker_topic["asks"]])
        self.assertIn(owner_ask, [wait["ask_id"] for wait in self.read("dossier_cover", message_id=root)["cover"]["waiting"]])

        self.archive(root, None, revision=1)
        self.projections(1, [owner_ask])
        self.trash(root, True)
        self.projections(0, [])
        self.projections(1, [other_ask], actor="other-reader")
        self.trash(root, False, revision=1)
        self.projections(1, [owner_ask])

    def test_an_addressed_ask_returns_an_archived_dossier_and_its_wait_counts(self):
        root = self.post("Arrange the workshop", actor="owner")
        previous = self.ask("Does the east room work?", root)
        self.archive(root, self.sequence(previous))
        self.projections(0, [])
        current = self.ask("Do you still need the east room?", root)
        self.projections(1, [current])
        self.assertIn(root, [item["root_id"] for item in self.read("topic_dossiers", topic_id="t1")["dossiers"]])

    def test_a_manual_cover_wait_follows_the_dossier_without_being_settled(self):
        root = self.post("Prepare the running order", actor="owner")
        self.committed(self.command("stack.cover", {
            "nature": "Decision", "waiting": [{"text": "Pick a host", "default": "Wait"}],
        }, target={"message_id": root}, expected={"cover_revision": 0}, actor="agent-a"))

        def counts():
            rows = self.read("workspace_topics", workspace_id="w1")["items"]
            topic = next(row for row in rows if row["id"] == "t1")
            return topic["wait_counts"]["questions"], topic["cover_waiting"], self.read("for_you")["count"]

        self.assertEqual(counts(), (1, 1, 1))
        self.archive(root, self.sequence(root))
        self.assertEqual(counts(), (0, 0, 0))
        self.assertEqual(self.read("dossier_cover", message_id=root)["cover"]["waiting"][0]["text"], "Pick a host")
        self.archive(root, None, revision=1)
        self.assertEqual(counts(), (1, 1, 1))
        self.trash(root, True)
        self.assertEqual(counts(), (0, 0, 0))
        self.trash(root, False, revision=1)
        self.assertEqual(counts(), (1, 1, 1))

    def test_attention_orders_visible_replacement_by_its_own_time(self):
        source = {"kind": "new_topic", "id": "second-opening", "workspace_id": "w1"}
        self.committed(self.save_draft("second-draft", source, "t2", "A second topic",
            opening={"workspace_id": "w1", "title": "Second", "participants": ["agent-a"]}))
        self.committed(self.prepare("second-draft", "t2", submission="second", send_op="open-second"))
        self.committed(self.command("topic.create_and_send", {"submission_id": "second"},
            target={"topic_id": "t2"}, op="open-second"))
        with patch("aim_next.conversation._now_ms", return_value=10_000):
            hidden = self.ask("Old question")
        with patch("aim_next.conversation._now_ms", return_value=20_000):
            middle = self.ask("Middle question", topic="t2")
        with patch("aim_next.conversation._now_ms", return_value=30_000):
            newest = self.ask("New question")
        self.archive(hidden, self.sequence(hidden))
        latest = self.read("attention")["latest_waiting"]
        self.assertEqual([row["ask"]["message_id"] for row in latest], [newest, middle])

    def test_join_and_split_change_wait_visibility_with_the_effective_dossier(self):
        original = self.post("Workshop guests", actor="owner")
        question = self.ask("Can you join the afternoon call?", original)
        root = self.post("Workshop schedule", actor="owner")
        self.projections(1, [question])
        self.committed(self.command("stack.join", {"into": root}, target={"message_id": question},
            expected={"join_revision": 0}))
        self.projections(1, [question])
        self.archive(root, self.sequence(root))
        self.projections(0, [])
        counts = self.read("topic_dossier_counts", topic_id="t1")["counts"]
        self.assertIsNone(counts["first_ask_id"])
        topics = self.read("workspace_topics", workspace_id="w1")["items"]
        self.assertEqual(next(row["cover_waiting"] for row in topics if row["id"] == "t1"), 0)
        self.assertIn(question, [wait["ask_id"] for wait in self.read("dossier_cover", message_id=original)["cover"]["waiting"]])
        self.committed(self.command("stack.join", {"into": None}, target={"message_id": question},
            expected={"join_revision": 1}))
        self.projections(1, [question])
