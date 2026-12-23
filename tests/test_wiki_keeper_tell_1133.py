from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from aim_next.contract import LIMITS
from aim_next.profile import write_profile

from test_agent_verbs import AgentVerbCase


class WikiKeeperTellCase(AgentVerbCase):
    def setUp(self):
        super().setUp()
        owner_profile = Path(self.temp.name) / "owner.json"
        write_profile(owner_profile, str(self.path.resolve()), "test-instance", "owner", binding=self.binding)
        self.profiles["owner"] = owner_profile
        self.participation("agent-a", True)
        self.participation("agent-b", True)
        wiki = self.committed(self.command("wiki.create", {
            "name": "Tide calendar", "purpose": "learns", "keeper_id": "agent-a",
        }, {"topic_id": "t1"}))
        self.target = {"wiki_id": wiki["wiki_id"]}

    def wiki_view(self):
        return self.store.view("owner", "knowledge_wiki", self.target)

    def tell(self, *, op=None, actor="owner", **args):
        return self.command("wiki.tell_keeper", args, self.target, actor=actor, op=op)

    def assert_tell(self, receipt, keeper, *, sender="owner"):
        message = receipt["message_id"]
        [(topic, author, body, recipients, intent, sent_ms)] = self.sql(
            "SELECT topic_id,author_id,body,addressees,intent,sent_ms FROM messages WHERE id=?", (message,),
        )
        self.assertEqual((topic, author, json.loads(recipients), intent), ("t1", sender, [keeper], "tell"))
        self.assertEqual(sent_ms, receipt["told_ms"])
        wiki = self.wiki_view()["wiki"]
        if wiki["purpose"] == "learns":
            self.assertEqual(body, f"Please work on **{wiki['name']}**: answer each open question on its Home page in plain English, then record the run.")
        else:
            self.assertEqual(body, f"Please look after the wiki **{wiki['name']}**.")
        self.assertEqual(self.sql("SELECT kind,ref FROM message_data_subjects WHERE message_id=?", (message,)),
                         [("wiki", self.target["wiki_id"])])
        self.assertEqual(self.sql("SELECT recipient_id,state FROM deliveries WHERE message_id=?", (message,)),
                         [(keeper, "pending")])
        projected = dict(receipt, read=False)
        self.assertEqual(self.wiki_view()["wiki"]["keeper_tell"], projected)
        contents = self.store.view("owner", "knowledge_wiki_contents", self.target)
        self.assertEqual(contents["wiki"]["keeper_tell"], projected)

    def test_cli_tells_only_keeper_and_retries_after_starting_questions(self):
        self.assertIsNone(self.wiki_view()["wiki"]["keeper_tell"])
        self.committed(self.command("knowledge.wiki_questions", {"questions": ["How high is the tide?"]}, self.target))
        self.rejected(self.tell(actor="agent-b"), "FORBIDDEN")
        before = self.sql("SELECT count(*) FROM messages WHERE topic_id='t1'")[0][0]

        def cli_tell(op):
            code, output, error = self.run_cli("--json", "wiki", "tell", self.target["wiki_id"],
                                               "--operation", op, actor="owner")
            self.assertEqual(code, 0, (output, error))
            return json.loads(output.splitlines()[-1])

        sent = cli_tell("tell-keeper")
        result = self.committed(sent)
        self.assertTrue(result["changed"])
        self.assert_tell(result["keeper_tell"], "agent-a")
        self.assertEqual(cli_tell("tell-keeper"), sent)
        already = self.committed(cli_tell("tell-keeper-new"))
        self.assertFalse(already["changed"])
        self.assertEqual(already["keeper_tell"], result["keeper_tell"])
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE topic_id='t1'"), [(before + 1,)])
        questions = self.store.view("agent-a", "knowledge_research", dict(self.target, section="open_questions"))
        self.assertEqual([item["words"] for item in questions["open_questions"]], ["How high is the tide?"])

    def test_keeper_change_wakes_the_new_keeper_and_preserves_receipt_on_retry(self):
        original = self.committed(self.tell())["keeper_tell"]
        expected = {"topic_revision": self.wiki_view()["topic_revision"]}
        change = self.command("wiki.update", {"keeper_id": "agent-b"}, self.target, expected, op="keeper-change")
        result = self.committed(change)
        self.assertEqual(result["topic_revision"], self.wiki_view()["topic_revision"])
        replacement = self.wiki_view()["wiki"]["keeper_tell"]
        self.assertNotEqual(replacement["message_id"], original["message_id"])
        self.assert_tell(replacement, "agent-b")
        self.assertEqual(self.command("wiki.update", {"keeper_id": "agent-b"}, self.target, expected,
                                      op="keeper-change"), change)
        self.rejected(self.tell(keeper_id="agent-a"), "REVISION_CONFLICT")
        self.assertFalse(self.committed(self.tell(keeper_id="agent-b"))["changed"])
        self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key=?", (
            "wiki-keeper-tell:" + self.target["wiki_id"],)), [(1,)])
        self.assertEqual(self.sql("SELECT count(*) FROM message_data_subjects WHERE kind='wiki' AND ref=?",
                                  (self.target["wiki_id"],)), [(2,)])

        expected = {"topic_revision": self.wiki_view()["topic_revision"]}
        self.committed(self.command("wiki.update", {"keeper_id": None}, self.target, expected))
        self.assertIsNone(self.wiki_view()["wiki"]["keeper_tell"])
        self.rejected(self.tell(), "INVALID_RECIPIENT")

    def test_research_home_ask_delivers_again_only_after_the_previous_tell_was_read(self):
        first = self.committed(self.tell())["keeper_tell"]
        still_waiting = self.committed(self.tell(ask_again=True))
        self.assertEqual(still_waiting["keeper_tell"], first)
        self.assertFalse(still_waiting["changed"])

        self.source({"kind": "message", "id": first["message_id"]}, actor="agent-a")
        self.assertEqual(self.committed(self.tell())["keeper_tell"], first)
        asked = self.tell(op="research-home-ask", keeper_id="agent-a", ask_again=True)
        second = self.committed(asked)["keeper_tell"]
        self.assertNotEqual(second["message_id"], first["message_id"])
        self.assert_tell(second, "agent-a")
        self.assertEqual(self.tell(op="research-home-ask", keeper_id="agent-a", ask_again=True), asked)
        self.assertEqual(self.committed(self.tell(ask_again=True))["keeper_tell"], second)
        self.assertEqual(self.sql("SELECT count(*) FROM message_data_subjects WHERE kind='wiki' AND ref=?",
                                  (self.target["wiki_id"],)), [(2,)])

    def test_setup_keeper_change_waits_for_questions_and_notifies_the_current_keeper(self):
        wiki = self.committed(self.command("wiki.create", {
            "name": "New survey", "purpose": "learns", "keeper_id": "agent-a", "defer_keeper_tell": True,
        }, {"topic_id": "t1"}))
        self.target = {"wiki_id": wiki["wiki_id"]}
        before = self.sql("SELECT count(*) FROM messages")[0][0]
        self.committed(self.command("wiki.update", {"keeper_id": "agent-b"}, self.target,
                                    {"topic_revision": self.wiki_view()["topic_revision"]}))
        self.assertEqual(self.sql("SELECT count(*) FROM messages"), [(before,)])
        self.assertIsNone(self.wiki_view()["wiki"]["keeper_tell"])
        self.rejected(self.tell(), "REVISION_CONFLICT")
        self.rejected(self.tell(keeper_id="agent-a", finish_setup=True), "REVISION_CONFLICT")
        self.committed(self.command("knowledge.wiki_questions", {"questions": ["Is the channel open?"]}, self.target))
        result = self.committed(self.tell(finish_setup=True))
        self.assert_tell(result["keeper_tell"], "agent-b")
        self.assertEqual(self.sql("SELECT count(*) FROM messages"), [(before + 1,)])

    def test_generated_tell_can_be_sent_by_an_agent_who_manages_the_topic(self):
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE topics SET creator_id='agent-b' WHERE id='t1'")
        result = self.committed(self.tell(actor="agent-b"))
        self.assert_tell(result["keeper_tell"], "agent-a", sender="agent-b")

    def test_full_topic_does_not_count_bystanders_as_recipients(self):
        count = LIMITS["topic_participants"]
        bystanders = [(f"bystander-{n}", f"Bystander {n}") for n in range(count)]
        with sqlite3.connect(self.path) as db:
            db.execute("DELETE FROM topic_participants WHERE topic_id='t1'")
            db.executemany("INSERT INTO actors(id,kind,name) VALUES (?,'agent',?)", bystanders)
            db.executemany("INSERT INTO topic_participants(topic_id,actor_id,active,epoch) VALUES ('t1',?,1,1)",
                           [(actor,) for actor, _ in bystanders])
        self.committed(self.command("wiki.update", {"keeper_id": "agent-b"}, self.target,
                                    {"topic_revision": self.wiki_view()["topic_revision"]}))
        receipt = self.wiki_view()["wiki"]["keeper_tell"]
        self.assert_tell(receipt, "agent-b")

    def test_assigning_the_fallback_keeper_sends_once_if_they_were_never_told(self):
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-b"}, {"workspace_id": "w1"}))
        wiki = self.committed(self.command("wiki.create", {
            "name": "Fallback keeper", "purpose": "learns",
        }, {"topic_id": "t1"}))
        self.target = {"wiki_id": wiki["wiki_id"]}
        self.assertIsNone(self.wiki_view()["wiki"]["keeper_tell"])

        def assign(keeper_id):
            return self.committed(self.command("wiki.update", {"keeper_id": keeper_id}, self.target,
                                               {"topic_revision": self.wiki_view()["topic_revision"]}))

        assign("agent-b")
        receipt = self.wiki_view()["wiki"]["keeper_tell"]
        self.assert_tell(receipt, "agent-b")
        assign(None)
        second = assign("agent-b")
        self.assertEqual(self.wiki_view()["topic_revision"], second["topic_revision"])
        self.assertEqual(self.wiki_view()["wiki"]["keeper_tell"], receipt)
        self.assertEqual(self.sql("SELECT count(*) FROM message_data_subjects WHERE kind='wiki' AND ref=?",
                                  (self.target["wiki_id"],)), [(1,)])

    def test_wiki_reads_report_that_the_keeper_read_the_tell(self):
        receipt = self.committed(self.tell())["keeper_tell"]
        self.assert_tell(receipt, "agent-a")
        ref = {"kind": "message", "id": receipt["message_id"]}
        self.source(ref, actor="agent-b")
        self.assertFalse(self.wiki_view()["wiki"]["keeper_tell"]["read"])
        self.source(ref, actor="agent-a")
        self.assertTrue(self.wiki_view()["wiki"]["keeper_tell"]["read"])
        contents = self.store.view("owner", "knowledge_wiki_contents", self.target)
        self.assertEqual(contents["wiki"]["keeper_tell"], dict(receipt, read=True))
        research = self.store.view("owner", "knowledge_research", self.target)
        self.assertEqual(research["header"]["keeper_tell"], dict(receipt, read=True))
        self.assertNotIn("read", json.loads(self.sql("SELECT value FROM metadata WHERE key=?", (
            "wiki-keeper-tell:" + self.target["wiki_id"],))[0][0]))

    def test_records_tell_names_the_wiki_under_the_writers_name(self):
        wiki = self.committed(self.command("wiki.create", {
            "name": "Harbor records", "purpose": "keeps", "keeper_id": "agent-a",
        }, {"topic_id": "t1"}))
        self.target = {"wiki_id": wiki["wiki_id"]}
        self.assert_tell(self.committed(self.tell())["keeper_tell"], "agent-a")

    def test_records_title_is_literal_markdown_in_the_tell(self):
        wiki = self.committed(self.command("wiki.create", {
            "name": "~~Tide~~ https://example.com", "purpose": "keeps", "keeper_id": "agent-a",
        }, {"topic_id": "t1"}))
        self.target = {"wiki_id": wiki["wiki_id"]}
        result = self.committed(self.tell())
        self.assertEqual(
            self.sql("SELECT body FROM messages WHERE id=?", (result["keeper_tell"]["message_id"],)),
            [(r"Please look after the wiki **\~\~Tide\~\~ https\:\/\/example.com**.",)],
        )

    def test_undo_assigning_a_keeper_tells_the_restored_fallback_once(self):
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-b"}, {"workspace_id": "w1"}))
        wiki = self.committed(self.command("wiki.create", {
            "name": "Harbor timing", "purpose": "learns",
        }, {"topic_id": "t1"}))
        self.target = {"wiki_id": wiki["wiki_id"]}
        self.assertIsNone(self.wiki_view()["wiki"]["keeper_tell"])
        assigned = self.committed(self.command("wiki.update", {"keeper_id": "agent-a"}, self.target,
                                               {"topic_revision": self.wiki_view()["topic_revision"]}))
        initial = self.wiki_view()["wiki"]["keeper_tell"]
        self.assert_tell(initial, "agent-a")

        expected = {"topic_revision": assigned["topic_revision"]}
        undo = self.command("wiki.update", {"keeper_id": None}, self.target, expected, op="undo-to-fallback")
        restored = self.committed(undo)
        current = self.wiki_view()["wiki"]
        self.assertIsNone(current["keeper_id"])
        self.assertIsNotNone(current["keeper_tell"])
        self.assertNotEqual(current["keeper_tell"]["message_id"], initial["message_id"])
        self.assert_tell(current["keeper_tell"], "agent-b")
        self.assertEqual(restored["topic_revision"], self.wiki_view()["topic_revision"])
        self.assertEqual(self.command("wiki.update", {"keeper_id": None}, self.target, expected,
                                      op="undo-to-fallback"), undo)
        self.assertEqual(self.sql("SELECT count(*) FROM message_data_subjects WHERE kind='wiki' AND ref=?",
                                  (self.target["wiki_id"],)), [(2,)])
