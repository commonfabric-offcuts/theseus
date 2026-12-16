from test_pipeline_steering import PipelineCase


class OutcomeSummary(PipelineCase):
    def summary(self, actor="owner", **args):
        return self.store.view(actor, "outcome_summary", {"workspace_id": "w1", **args})

    def test_the_reader_gets_the_exact_wait_and_topic_unread_without_the_feed(self):
        self.assertEqual(self.summary()["counts"], {"waiting": 0, "building": 0, "new": 0})
        question = self.post("Which order?", intent="ask", addressees=["owner"], go_ahead=False,
                             ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                                 {"actor_id": "owner", "text": "Which order?", "options": ["First", "Second"],
                                  "default": "First", "reason": None}]})
        self.post("Another topic post", addressees=["owner"], intent="tell", divergence_reason="Separate fixture")
        conversation = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]
        self.post("The Feed has its own New line", topic=conversation, addressees=["owner"], intent="tell")
        self.assertEqual(self.summary()["counts"], {"waiting": 1, "building": 0, "new": 2})
        row, = self.summary(section="waiting")["items"]
        self.assertEqual((row["topic_id"], row["message_id"]), ("t1", question))
        new, = self.summary(section="new")["items"]
        self.assertEqual((new["topic_id"], new["unread"]), ("t1", 2))
        self.assertEqual(self.summary(actor="agent-b")["counts"]["waiting"], 0)
        self.assertEqual(self.summary(actor="other-reader")["error"]["code"], "FORBIDDEN")
        self.post("First the title.", actor="owner", reply_to=question)
        self.assertEqual(self.summary()["counts"]["waiting"], 0)

    def test_answering_the_first_wait_during_paging_does_not_skip_the_second(self):
        self.build_topic("another-topic")
        for topic in ("t1", "another-topic"):
            words = "Which order in " + topic + "?"
            self.post(words, topic=topic, intent="ask", addressees=["owner"], go_ahead=False,
                      ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                          {"actor_id": "owner", "text": words, "options": ["First", "Second"],
                           "default": "First", "reason": None}]})
        page = self.summary(section="waiting", limit=1)
        first, = page["items"]
        self.assertEqual(page["count"], 2)
        self.post("First.", topic=first["topic_id"], actor="owner", reply_to=first["message_id"])
        after = self.summary(section="waiting", limit=1, cursor=page["next_cursor"])
        second, = after["items"]
        self.assertNotEqual(second["topic_id"], first["topic_id"])
        self.assertEqual((after["count"], after["next_cursor"]), (1, None))

    def test_the_building_sheet_pages_open_piece_items_and_hides_when_disabled(self):
        self.committed(self.on())
        self.stages({"stage_id": "build", "name": "Build"})
        first = self.add("First work", section="now", size="small")
        second = self.add("Second work", section="now", size="small")
        self.add("Still planned", section="now", size="small")
        for number in (first, second):
            self.build_topic(f"build-{number}")
            self.committed(self.command("pipeline.piece_start", {"numbers": [number], "stage_id": "build",
                                                                 "topic_id": f"build-{number}"}, {"workspace_id": "w1"}))
        self.assertEqual(self.summary()["counts"]["building"], 2)
        page = self.summary(section="building", limit=1)
        self.assertEqual((page["count"], page["items"][0]["number"]), (2, first))
        end = self.summary(section="building", limit=1, cursor=page["next_cursor"])
        self.assertEqual((end["items"][0]["number"], end["next_cursor"]), (second, None))
        self.committed(self.on(enabled=False))
        self.assertEqual(self.summary()["counts"]["building"], 0)
