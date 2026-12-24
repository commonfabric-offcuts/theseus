"""A default reply to an open Ask is an answer unless it asks a question."""
from aim_next.questions import QUESTION_BACK
from reader_fixture import ReaderCase
import test_ask_choice


class AskReplyCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.participation("other-reader", True)

    def ask(self):
        return self.committed(self.command("message.post", {
            "body": "Which day works?", "intent": "ask", "addressees": ["owner"],
        }, {"topic_id": "t1"}, actor="other-reader"))["message_id"]

    def check_wait(self, ask, waiting):
        question = self.source({"kind": "message", "id": ask})["question"]
        self.assertEqual(question["waiting_on"], ["owner"] if waiting else [])
        self.assertEqual(bool(question.get("can_answer_by_reply")), waiting)
        self.assertEqual(bool(self.sql("SELECT 1 FROM topic_waiting WHERE topic_id='t1' AND actor_id='owner'")), waiting)
        rows = self.store.view("owner", "person", {"person_id": "other-reader", "part": "waiting_on_me"})
        self.assertEqual([item["message_id"] for item in rows["items"]], [ask] if waiting else [])
        feed = self.store.view("owner", "for_you", {"window": True})
        self.assertEqual(ask in [item["wait"].get("ask_id") for item in feed["items"]], waiting)

    def test_answers_clear_the_badge_and_both_waiting_lists(self):
        for body in ("Friday works", "I want Friday", "I need to check first", "Please use the blue one",
                     "> **Which day?**\n\n@other-reader, **I want Friday**"):
            with self.subTest(body=body):
                ask = self.ask()
                self.check_wait(ask, True)
                sent = self.send(body, ["other-reader"], intent="reply_default")
                self.assertEqual(self.source({"kind": "message", "id": sent["id"]})["intent"], "tell")
                self.assertEqual(sent["receipt"]["result"]["answered_ask"]["id"], ask)
                self.check_wait(ask, False)

    def check_back(self, body, intent):
        ask = self.ask()
        sent = self.send(body, ["other-reader"], intent=intent)
        self.assertNotIn("answered_ask", sent["receipt"]["result"])
        self.assertEqual(self.source({"kind": "message", "id": sent["id"]})["intent"], "ask")
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key=?", (QUESTION_BACK + sent["id"],)), [("1",)])
        self.check_wait(ask, True)

    def test_written_question_keeps_the_ask_open(self):
        self.check_back("Can we do Saturday?", "reply_default")

    def test_explicit_ask_back_keeps_the_ask_open_without_a_question_mark(self):
        self.check_back("I want Friday", "ask")

    def test_only_the_current_wait_changes_the_meaning_of_a_request(self):
        ask = test_ask_choice.AskChoiceCase.ask(self)
        sent = self.send("Please use the blue one", ["agent-a"], intent="reply_default")
        self.assertEqual(sent["receipt"]["result"]["answered_ask"]["id"], ask)
        again = self.committed(self.command("message.post", {
            "reply_to": ask, "body": "Please use the blue one", "addressees": ["agent-a"], "intent": "reply_default",
        }, {"topic_id": "t1"}))
        self.assertNotIn("answered_ask", again)
        self.assertEqual(self.source({"kind": "message", "id": again["message_id"]})["intent"], "ask")

    def test_a_later_answer_does_not_reclassify_an_existing_question_back(self):
        ask = self.ask()
        back = self.send("I need to check first", ["other-reader"], intent="ask")["id"]
        self.check_wait(ask, True)
        result = self.committed(self.command("message.post", {
            "reply_to": ask, "body": "Are you sure?", "addressees": ["other-reader"], "intent": "tell",
        }, {"topic_id": "t1"}))
        self.assertEqual(result["answered_ask"]["id"], ask)
        self.check_wait(ask, False)
        self.assertEqual(self.source({"kind": "message", "id": back})["intent"], "ask")
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key=?", (QUESTION_BACK + back,)), [("1",)])

    def test_permission_question_still_needs_an_explicit_decision(self):
        ask = test_ask_choice.AskChoiceCase.ask(self, go_ahead=True, options=())
        sent = self.send("Please use the blue one", ["agent-a"], intent="reply_default")
        self.assertNotIn("answered_ask", sent["receipt"]["result"])
        self.assertEqual(self.source({"kind": "message", "id": sent["id"]})["intent"], "ask")
        self.assertEqual(self.source({"kind": "message", "id": ask})["question"]["waiting_on"], ["owner"])
