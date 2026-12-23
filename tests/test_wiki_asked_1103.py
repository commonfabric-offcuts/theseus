from __future__ import annotations

from reader_fixture import ReaderCase


class WikiCreateRequestCase(ReaderCase):
    def say(self, to=("agent-b",), actor="owner", **fields):
        args = {"body": "Let's build a wiki about my bicycles.", **fields}
        if to:
            args.update(addressees=list(to), intent="ask")
        return self.committed(self.command("message.post", args, {"topic_id": "t1"}, actor=actor))["message_id"]

    def create(self, request=None, *, actor="agent-b", topic="t1", op=None, **options):
        args = {"name": "Bicycles", "purpose": "keeps", **options}
        if request is not None:
            args["asked_in"] = request
        return self.command("wiki.create", args, {"topic_id": topic}, actor=actor, op=op)

    def test_only_the_addressed_agent_can_create_on_a_public_manager_message(self):
        self.rejected(self.create(), "FORBIDDEN")
        self.participation("agent-b", True)
        self.rejected(self.create(self.say(to=("agent-a",))), "WIKI_NOT_ASKED")
        self.rejected(self.create(self.say(actor="agent-a")), "WIKI_NOT_ASKED")
        # A person in the topic alone can write here without managing it.
        self.participation("other-reader", True)
        self.rejected(self.create(self.say(actor="other-reader")), "WIKI_NOT_ASKED")
        whisper = self.committed(self.command("message.post", {
            "body": "Please make a Wiki in this topic.", "addressees": ["agent-b"], "whisper": True,
        }, {"topic_id": "t1"}))["message_id"]
        self.rejected(self.create(whisper), "WIKI_NOT_ASKED")
        self.rejected(self.create("m-missing"), "WIKI_NOT_ASKED")
        self.rejected(self.create(self.say(), actor="outsider"), "FORBIDDEN")
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_wikis"), [(0,)])
        result = self.committed(self.create(self.say()))
        self.assertTrue(result["wiki_id"])

    def test_only_a_person_can_enable_approval_on_either_create_path(self):
        request = self.say()
        for actor, asked_in, settings in (("agent-a", None, {}), ("agent-b", request, {"approve_first": False})):
            with self.subTest(actor=actor):
                refused = self.create(asked_in, actor=actor, approve_first=True)
                self.rejected(refused, "FORBIDDEN")
                for words in ("Only a person", "Wiki settings", "know add", "page new", "fact place", "task add"):
                    self.assertIn(words, refused["error"]["message"])
                # A refusal must leave the same request and name available.
                wiki = self.committed(self.create(asked_in, actor=actor, **settings))["wiki_id"]
                saved = self.store.view(actor, "knowledge_wiki", {"wiki_id": wiki})
                self.assertFalse(saved["wiki"]["approve_first"])
                self.committed(self.command("knowledge.wiki_page_create", {
                    "name": actor, "kind": "Bicycle", "allow_duplicate": False,
                    "instructions": "", "attachments": [], "photo_ref": None,
                }, {"wiki_id": wiki}, actor=actor))
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_wikis"), [(2,)])

    def test_one_name_per_request_across_agents_and_retries(self):
        request = self.say(to=("agent-a", "agent-b"))
        result = self.committed(self.create(request, op="create-bicycles"))
        replay = self.committed(self.create(request, op="create-bicycles"))
        self.assertEqual(result, replay)
        wiki = result["wiki_id"]
        duplicate = self.create(request, actor="agent-a", name=" bicycles ")
        self.rejected(duplicate, "WIKI_MADE")
        self.assertIn(wiki, duplicate["error"]["message"])
        boats = self.committed(self.create(request, name="Boats"))["wiki_id"]
        self.assertNotEqual(boats, wiki)
        source = self.sql("SELECT ref FROM message_data_subjects WHERE message_id=? AND kind='wiki'", (request,))
        self.assertEqual({row[0] for row in source}, {wiki, boats})
        saved = self.store.view("owner", "knowledge_wiki", {"wiki_id": wiki})
        self.assertEqual(saved["wiki"]["keeper_id"], "agent-b")
        self.assertFalse(saved["wiki"]["approve_first"])
        version = saved["topic_revision"]
        self.rejected(self.command("wiki.update", {"name": "Rename"}, {"wiki_id": wiki},
                                   {"topic_revision": version}, actor="agent-b"), "FORBIDDEN")
        renamed = self.committed(self.command("wiki.update", {"name": "Tours"}, {"wiki_id": wiki},
                                              {"topic_revision": version}))
        self.rejected(self.create(request), "WIKI_MADE")
        self.committed(self.command("wiki.archive", {}, {"wiki_id": wiki},
                                    {"topic_revision": renamed["topic_revision"]}))
        self.rejected(self.create(request), "WIKI_MADE")

    def test_an_unaddressed_public_request_reaches_a_follower(self):
        self.participation("agent-b", True)
        request = self.say(to=())
        self.assertEqual(self.committed(self.create(request))["asked_in"], request)

    def test_held_and_taken_back_requests_confer_no_authority(self):
        held = self.say()
        self.committed(self.command("message.edit_open", {"holder": "laptop"}, {"message_id": held}))
        self.rejected(self.create(held), "WIKI_NOT_ASKED")
        self.committed(self.command("message.edit", {"body": "A wiki for my bikes please", "holder": "laptop"},
                                    {"message_id": held}, {"message_revision": 1}))
        self.committed(self.create(held))
        unsent = self.say()
        self.committed(self.command("message.retract", {}, {"message_id": unsent}))
        self.rejected(self.create(unsent), "WIKI_NOT_ASKED")
        withdrawn = self.say()
        self.committed(self.command("message.withdraw", {}, {"message_id": withdrawn}))
        self.rejected(self.create(withdrawn), "WIKI_NOT_ASKED")

    def test_request_is_bound_to_its_topic(self):
        request = self.say()
        self.committed(self.save_draft("other-opening", {"kind": "new_topic", "id": "other-opening", "workspace_id": "w1"},
                                       "t-other", "Another topic.", opening={
                                           "workspace_id": "w1", "title": "Another topic", "participants": ["agent-b"],
                                       }))
        self.committed(self.prepare("other-opening", "t-other", submission="open-other", send_op="open-other-topic"))
        self.committed(self.command("topic.create_and_send", {"submission_id": "open-other"},
                                    {"topic_id": "t-other"}, op="open-other-topic"))
        self.rejected(self.create(request, topic="t-other"), "WIKI_NOT_ASKED")

    def test_keeps_creation_tells_another_keeper_once(self):
        request = self.say()
        result = self.committed(self.create(request, keeper_id="agent-a", op="new-keeps-wiki"))
        self.assertEqual(self.committed(self.create(request, keeper_id="agent-a", op="new-keeps-wiki")), result)
        tell = result["keeper_tell"]
        self.assertEqual(tell["keeper_id"], "agent-a")
        self.assertEqual(self.sql("SELECT intent,addressees FROM messages WHERE id=?", (tell["message_id"],)),
                         [("tell", '["agent-a"]')])

    def test_learns_keeper_gets_setup_then_starts_after_questions_are_saved(self):
        request = self.say()
        result = self.committed(self.create(request, purpose="learns", keeper_id="agent-a", op="new-research-wiki"))
        self.assertEqual(self.committed(self.create(request, purpose="learns", keeper_id="agent-a",
                                                    op="new-research-wiki")), result)
        target = {"wiki_id": result["wiki_id"]}
        setup = result["keeper_tell"]["message_id"]
        self.assertEqual(self.sql("SELECT body FROM messages WHERE id=?", (setup,)),
                         [("The wiki **Bicycles** is being set up. Its starting questions are still being prepared.",)])
        before = self.store.view("agent-a", "knowledge_research", target)
        self.assertIsNone(before["home_page_id"])
        self.assertIsNone(before["header"]["keeper_tell"])
        self.rejected(self.command("wiki.tell_keeper", {"finish_setup": True}, target), "REVISION_CONFLICT")

        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        # Human outcome members manage the topic. Use an ordinary agent member as the bystander.
        self.committed(self.command("workspace.member_set", {"actor_id": "outsider", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        bystander = self.committed(self.command("knowledge.wiki_questions", {"questions": ["What is a touring bike?"]},
                                                target, actor="outsider", op="bystander-question"))
        self.assertNotIn("keeper_tell", bystander)
        self.assertIsNone(self.store.view("agent-a", "knowledge_wiki", target)["wiki"]["keeper_tell"])

        args = {"questions": ["Which model was sold in 1994?"]}
        command = self.command("knowledge.wiki_questions", args, target, actor="agent-b", op="starting-questions")
        saved = self.committed(command)
        self.assertEqual(command, self.command("knowledge.wiki_questions", args, target, actor="agent-b",
                                               op="starting-questions"))
        later = self.committed(self.command("knowledge.wiki_questions", {"questions": ["Where was it sold?"]},
                                            target, actor="agent-b", op="more-questions"))
        self.assertNotIn("keeper_tell", later)
        start = saved["keeper_tell"]
        home = self.store.view("agent-a", "knowledge_research", target)
        self.assertEqual(home["home_page_id"], saved["home_page_id"])
        self.assertIn(args["questions"][0], [question["words"] for question in home["open_questions"]])
        self.assertEqual(home["header"]["keeper_tell"], dict(start, read=False))
        self.assertEqual(self.sql(
            "SELECT m.body,d.recipient_id FROM messages m JOIN deliveries d ON d.message_id=m.id "
            "WHERE m.id IN (?,?) ORDER BY m.seq", (setup, start["message_id"]),
        ), [
            ("The wiki **Bicycles** is being set up. Its starting questions are still being prepared.", "agent-a"),
            ("Please work on **Bicycles**: answer each open question on its Home page in plain English, then record the run.", "agent-a"),
        ])
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE intent='tell'"), [(2,)])

    def test_reassigned_keeper_can_be_told_when_available_after_setup(self):
        created = self.committed(self.create(self.say(), purpose="learns"))
        target = {"wiki_id": created["wiki_id"]}
        self.committed(self.command("wiki.update", {"keeper_id": "agent-a"}, target,
                                    {"topic_revision": created["topic_revision"]}))
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE intent='tell'"), [(0,)])
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        saved = self.committed(self.command("knowledge.wiki_questions", {"questions": ["Which bike is this?"]},
                                            target, actor="agent-b"))
        self.assertNotIn("keeper_tell", saved)
        self.sql("UPDATE actors SET enabled=1 WHERE id='agent-a'")
        told = self.committed(self.command("wiki.tell_keeper", {}, target))
        self.assertTrue(told["changed"])
        self.assertEqual(told["keeper_tell"]["keeper_id"], "agent-a")
        self.assertFalse(self.committed(self.command("wiki.tell_keeper", {}, target))["changed"])
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE intent='tell'"), [(1,)])
