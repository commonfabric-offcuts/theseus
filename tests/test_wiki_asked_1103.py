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
        joined = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": joined}))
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

    def test_one_name_per_request_across_agents_and_retries(self):
        request = self.say(to=("agent-a", "agent-b"))
        result = self.committed(self.create(request, op="create-bicycles", approve_first=True))
        replay = self.committed(self.create(request, op="create-bicycles", approve_first=True))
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
        self.assertTrue(saved["wiki"]["approve_first"])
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

    def test_creation_tells_another_keeper_once(self):
        request = self.say()
        result = self.committed(self.create(request, purpose="learns", keeper_id="agent-a", op="new-research-wiki"))
        self.assertEqual(self.committed(self.create(request, purpose="learns", keeper_id="agent-a",
                                                    op="new-research-wiki")), result)
        tell = result["keeper_tell"]
        self.assertEqual(tell["keeper_id"], "agent-a")
        self.assertEqual(self.sql("SELECT intent,addressees FROM messages WHERE id=?", (tell["message_id"],)),
                         [("tell", '["agent-a"]')])
