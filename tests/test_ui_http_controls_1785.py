from __future__ import annotations

from test_ui_freshness_fixture import FixtureCase


class BrowserControlTests(FixtureCase):
    """Drive the stdin controls and check the committed state through the HTTP reader."""

    def committed(self, method, **request):
        receipt = self.control(method, **request)
        self.assertEqual(receipt["status"], "committed", receipt)
        return receipt["result"]

    def covered_root(self):
        # A bare root misses the SQL that reads the existing cover's source words.
        root = self.ready["sources"][0]["id"]
        reply = self.committed("agent_message", operation_id="road-reply", whole_topic=True,
                               body="The pass is open.", post_args={
                                   "reply_to": root, "reply_without_quote": "Answering the whole report.",
                               })["message_id"]
        self.committed("stack_act", operation_id="road-cover", kind="stack.cover",
                       sender=self.ready["agent"], message_id=root, args={
                           "nature": "Question", "stands": "Road checked.",
                           "payload": {"message_id": reply, "kind": "answer", "text": "The pass is open."},
                       })
        return root, reply

    def test_birth_preserves_existing_cover(self):
        root, reply = self.covered_root()
        birth = dict(kind="stack.birth", message_id=root, args={
            "reply_id": reply, "nature": "Question", "done_when": "The road is checked.",
        })
        # Only the owner reads the payload's choice context. That lookup must
        # succeed before Core can refuse the wrong responder and accept the agent.
        refused = self.control("stack_act", operation_id="owner-birth", sender=self.ready["actor"], **birth)
        self.assertEqual(refused["error"]["code"], "NOT_FIRST_RESPONDER")
        result = self.committed("stack_act", operation_id="road-birth", sender=self.ready["agent"], **birth)
        self.assertEqual(result["cover_revision"], 2)
        self.assertEqual(result["cover"]["stands"], "Road checked.")
        self.assertEqual(result["cover"]["birth"]["done_when"], "The road is checked.")

    def test_person_updates_the_existing_cover(self):
        root, _ = self.covered_root()
        for revision in (2, 3):
            text = "Report number %d." % revision
            result = self.committed("stack_act", operation_id="human-%d" % revision, kind="stack.cover",
                                    sender=self.ready["actor"], message_id=root, args={"stands": text})
            self.assertEqual(result["cover_revision"], revision)
            self.assertEqual(result["cover"]["stands"], text)

    def test_outline_renames_a_covered_root(self):
        root, _ = self.covered_root()
        for revision in (1, 2):
            result = self.committed("item715_act", operation_id="rename-%d" % revision, kind="stack.name",
                                    message_id=root, args={"name": "Road report %d" % revision})
            self.assertEqual(result["name_revision"], revision)

    def last_message(self, topic):
        status, page = self.view("topic_messages", {"topic_id": topic, "direction": "before", "limit": 1})
        self.assertEqual(status, 200, page)
        message, = page["items"]
        self.assertEqual(message["author_id"], self.ready["agent"])
        self.assertEqual(message["addressees"], [self.ready["actor"]])
        return message

    def test_elsewhere_ask_and_tell(self):
        asked = self.control("elsewhere_ask", operation_id="elsewhere", body="Is the pass open?")
        ask = self.last_message(asked["topic_id"])
        self.assertEqual((ask["intent"], ask["body"]), ("ask", "Is the pass open?"))
        self.assertEqual(ask["question"]["choice_rows"][0]["options"], ["Yes", "No"])
        told = self.control("elsewhere_ask", operation_id="news", body="The pass is open.", tell=True)
        tell = self.last_message(told["topic_id"])
        self.assertEqual((tell["intent"], tell["body"]), ("tell", "The pass is open."))
        self.assertIsNone(tell.get("question"))
        self.assertEqual(self.view("attention", {"workspace_id": "w1"})[1]["waiting_outcomes"]["count"], 1)

        self.committed("agent_message", operation_id="answer", sender="person", topic_id=asked["topic_id"],
                       whole_topic=True, body="It is open.", post_args={"reply_to": ask["id"]})
        self.assertEqual(self.view("attention", {"workspace_id": "w1"})[1]["waiting_outcomes"]["count"], 0)

    def test_elsewhere_keeps_explicit_choices_and_permission(self):
        wait = {"root_id": None, "cover_revision": 0, "questions": [
            {"actor_id": self.ready["actor"], "text": "Which pass?", "options": ["East", "West"],
             "default": "West", "reason": None}]}
        asked = self.control("elsewhere_ask", operation_id="options", body="Which pass?", ask_wait=wait)
        row = self.last_message(asked["topic_id"])["question"]["choice_rows"][0]
        self.assertEqual(row["options"], ["East", "West"])
        self.assertEqual(row["default"], "West")
        permission = self.control("elsewhere_ask", operation_id="confirm", body="May I go?", go_ahead=True)
        self.assertTrue(self.last_message(permission["topic_id"])["go_ahead"])

    def review_gate(self):
        work = {"workspace_id": "w1"}

        def setup(kind, **args):
            return self.committed("pipeline", kind="pipeline." + kind, operation_id="gate-" + kind,
                                  target=work, args=args)

        setup("configure", enabled=True)
        setup("stages_set", stages=[{"stage_id": "build", "name": "Build"},
                                    {"stage_id": "review", "name": "Review", "gate": {"owner": True}}])
        number = setup("item_add", title="Check road", section="now", size="small", sources=[{"note": "Trip"}])["number"]
        # A person opened t1. Core only accepts an agent's topic for a piece.
        refused = self.control("pipeline", kind="pipeline.piece_start", operation_id="person-topic", target=work,
                               args={"numbers": [number], "topic_id": "t1", "stage_id": "build"}, refusable=True)
        self.assertEqual(refused["error"]["code"], "PERSON_TOPIC")
        self.piece_topic = self.committed("source_start", operation_id="road", message_id=self.ready["sources"][0]["id"],
                                          title="Road review", body="Check the route.")["topic"]["id"]
        piece = setup("piece_start", numbers=[number], topic_id=self.piece_topic, stage_id="build")["piece_id"]
        return dict(kind="pipeline.stage_enter", target={"piece_id": piece}, sender="agent",
                    args={"stage_id": "review", "left_outcome": "approved"})

    def test_pipeline_posts_an_owner_ask_only_when_requested(self):
        gate = self.review_gate()
        refused = self.control("pipeline", operation_id="no-ask", refusable=True, **gate)
        self.assertEqual(refused["error"]["code"], "ASK_REQUIRED")
        explicit = dict(gate, args=dict(gate["args"], ask_message_id=self.ready["sources"][0]["id"]))
        refused = self.control("pipeline", operation_id="wrong-ask", ask="Ready?", refusable=True, **explicit)
        self.assertEqual(refused["error"]["code"], "ASK_REQUIRED")
        self.committed("pipeline", operation_id="review", ask="Is the route clear?", **gate)
        ask = self.last_message(self.piece_topic)
        self.assertEqual((ask["intent"], ask["body"]), ("ask", "Is the route clear?"))
        self.assertEqual(ask["question"]["choice_rows"][0]["options"], ["Yes", "No"])

    def test_pipeline_preserves_explicit_posting_fields_and_refusals(self):
        gate = self.review_gate()
        # FixtureCase.control raises on a rejected setup command. A deliberately
        # absent reason or wait must reach Core without being defaulted.
        with self.assertRaisesRegex(AssertionError, "DIVERGENCE_REASON_REQUIRED"):
            self.control("pipeline", operation_id="no-reason", ask="Ready?", divergence_reason=None, **gate)
        with self.assertRaisesRegex(AssertionError, "CHOICES_NEEDED"):
            self.control("pipeline", operation_id="no-choices", ask="Ready?", ask_wait=None, **gate)
        self.committed("pipeline", operation_id="permission", ask="May I start?", go_ahead=True,
                       divergence_reason="A separate road review.", **gate)
        self.assertTrue(self.last_message(self.piece_topic)["go_ahead"])
