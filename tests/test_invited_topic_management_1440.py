"""Human membership grants topic management, independently of participation and outcome roles."""

from unittest.mock import patch

from aim_next import store as store_module
from reader_fixture import ReaderCase
import test_topic_order
import test_wiki_suggestions_1071


TOPIC = {"topic_id": "t1"}
OUTCOME = {"workspace_id": "w1"}
MEMBER = "other-reader"
AGENT = "agent-b"
VISITOR = "visitor"


class InvitedTopicManagement(ReaderCase):
    open_topic = test_topic_order.TopicOrderCase.open_topic
    propose = test_wiki_suggestions_1071.WikiSuggestionsCase.propose

    def setUp(self):
        super().setUp()
        self.store.register_actor(VISITOR, "human", "Visitor")
        self.committed(self.workspace_change("member_set", {"actor_id": MEMBER, "present": True}, "owner"))

    def workspace_change(self, kind, args, actor=MEMBER):
        revision = self.store.view("owner", "workspace", OUTCOME)["workspace"]["version"]
        return self.command("workspace." + kind, args, OUTCOME, {"workspace_revision": revision}, actor=actor)

    def topic(self, actor):
        return self.store.view(actor, "topic", TOPIC)["topic"]

    def update(self, actor, **args):
        return self.command("topic.update", args, TOPIC, {"topic_revision": self.topic("owner")["version"]}, actor)

    def participation_as(self, actor, present):
        return self.command("participation.set", {"actor_id": "outsider", "present": present}, TOPIC,
                            {"topic_revision": self.topic("owner")["version"]}, actor)

    def rows(self, actor):
        return self.store.view(actor, "workspace_topics", OUTCOME)["items"]

    def team_rows(self, actor):
        return self.store.view(actor, "workspace_team_agent_topics", dict(OUTCOME, actor_id="agent-a"))["items"]

    def test_manager_without_participating_or_writing_and_immediate_revocation(self):
        self.assertEqual(self.sql("SELECT actor_id FROM topic_participants WHERE topic_id='t1' AND actor_id=?", (MEMBER,)), [])
        for actor, allowed in ((MEMBER, True), (AGENT, False), ("agent-a", True), ("owner", True)):
            with self.subTest(actor=actor):
                topic = self.topic(actor)
                self.assertIs(topic["reader_manages"], allowed)
                self.assertIs(topic["reader_may_say"], allowed)
                self.assertIs(self.rows(actor)[0]["reader_manages"], allowed)
                self.assertIs(self.team_rows(actor)[0]["may_remove"], allowed)
        for number in (1, 2):
            title = f"Revised title {number}"
            self.committed(self.update(MEMBER, title=title, state="review"))
            self.assertEqual(self.topic("owner")["title"], title)
            self.committed(self.update(MEMBER, archived=True))
            self.assertTrue(self.store.view(MEMBER, "workspace_topics", dict(OUTCOME, archived=True))["items"][0]["reader_manages"])
            self.committed(self.update(MEMBER, archived=False, state="active"))
            self.committed(self.participation_as(MEMBER, True))
            self.committed(self.participation_as(MEMBER, False))
        self.participation(MEMBER, True)
        self.committed(self.workspace_change("member_set", {"actor_id": MEMBER, "present": False}, "owner"))
        self.assertFalse(self.topic(MEMBER)["reader_manages"])
        self.assertTrue(self.topic(MEMBER)["reader_may_say"])
        self.rejected(self.update(MEMBER, title="No longer on team"), "FORBIDDEN")

    def test_agent_member_and_nonmember_have_only_their_existing_rights(self):
        self.rejected(self.store.view(VISITOR, "topic", TOPIC), "FORBIDDEN")
        self.rejected(self.store.view(VISITOR, "workspace_topics", OUTCOME), "FORBIDDEN")
        self.rejected(self.participation_as(VISITOR, True), "FORBIDDEN")
        self.participation(VISITOR, True)
        self.assertFalse(self.topic(VISITOR)["reader_manages"])
        self.assertTrue(self.topic(VISITOR)["reader_may_say"])
        self.committed(self.update(VISITOR, state="review"))
        self.rejected(self.update(AGENT, state="active"), "FORBIDDEN")
        for actor in (AGENT, VISITOR):
            with self.subTest(actor=actor):
                self.rejected(self.update(actor, title="No"), "FORBIDDEN")
                self.rejected(self.update(actor, archived=True), "FORBIDDEN")
                self.committed(self.update("owner", archived=True))
                self.rejected(self.update(actor, archived=False), "FORBIDDEN")
                self.committed(self.update("owner", archived=False))
                self.committed(self.participation_as(actor, True))
                self.rejected(self.participation_as(actor, False), "FORBIDDEN")
                self.committed(self.participation_as("owner", False))
                self.assertFalse(self.team_rows(actor)[0]["may_remove"])
        self.sql("UPDATE topics SET creator_id=? WHERE id='t1'", (AGENT,))
        self.assertTrue(self.topic(AGENT)["reader_manages"])
        self.assertTrue(self.rows(AGENT)[0]["reader_manages"])
        self.committed(self.update(AGENT, title="Agent creator"))

    def test_outcome_and_outside_invite_permissions_do_not_expand(self):
        for kind, args in (("update", {"title": "New"}), ("update", {"purpose": "New"}),
                           ("member_set", {"actor_id": VISITOR, "present": True}),
                           ("member_set", {"actor_id": AGENT, "present": False}),
                           ("owner_set", {"owner_id": MEMBER})):
            with self.subTest(kind=kind, args=args):
                self.rejected(self.workspace_change(kind, args), "FORBIDDEN")
        self.rejected(self.workspace_change("coordinator_set", {"actor_id": VISITOR}), "INVALID_RECIPIENT")
        result = self.committed(self.workspace_change("coordinator_set", {"actor_id": AGENT}))
        self.assertEqual(result["coordinator_id"], AGENT)
        self.rejected(self.command("outside_agent.invite", {"name": "Visitor agent", "owner_label": "Visitor"},
                                   TOPIC, {"topic_revision": self.topic(MEMBER)["version"]}, MEMBER), "FORBIDDEN")

    def test_only_topic_managers_set_cadence_and_only_agents_write_pulse(self):
        self.participation(VISITOR, True)
        for actor, allowed in ((AGENT, False), (VISITOR, False), (MEMBER, True)):
            self.assertIs(self.store.view(actor, "topic_pulse", TOPIC)["heartbeat"]["can_change"], allowed)
            result = self.command("topic.pulse_cadence", {"cadence": "morning"}, TOPIC, {"cadence_revision": 0}, actor)
            if allowed:
                self.assertTrue(self.committed(result)["changed"])
            else:
                self.rejected(result, "FORBIDDEN")
        for actor in (MEMBER, VISITOR, AGENT):
            result = self.command("topic.pulse", {"headline": "A field note."}, TOPIC, {"pulse_revision": 0}, actor)
            if actor == AGENT:
                self.committed(result)
            else:
                self.rejected(result, "FORBIDDEN")

    def test_wiki_create_edit_and_create_from_suggestion(self):
        self.participation(VISITOR, True)
        args = {"name": "Surveys", "purpose": "keeps"}
        for actor, allowed in ((MEMBER, True), (AGENT, False)):
            for name in ("knowledge_wikis", "knowledge_wiki_setup"):
                self.assertIs(self.store.view(actor, name, TOPIC)["can_create"], allowed)
            self.assertIs(self.store.view(actor, "outcome_knowledge_wikis", OUTCOME)["can_create"], allowed)
        self.rejected(self.store.view(VISITOR, "knowledge_wikis", TOPIC), "FORBIDDEN")
        for actor in (AGENT, VISITOR):
            self.rejected(self.command("wiki.create", args, TOPIC, actor=actor), "FORBIDDEN")
        self.wiki = self.committed(self.command("wiki.create", args, TOPIC, actor=MEMBER))["wiki_id"]
        target = {"wiki_id": self.wiki}
        for actor in (AGENT, VISITOR, MEMBER):
            if actor != VISITOR:
                self.assertIs(self.store.view(actor, "knowledge_wiki", target)["can_update"], actor == MEMBER)
                self.assertIs(self.store.view(actor, "knowledge_wiki_contents", target)["can_manage"], actor == MEMBER)
            change = self.command("wiki.update", {"name": "Wetland surveys"}, target,
                                  {"topic_revision": self.topic("owner")["version"]}, actor)
            if actor == MEMBER:
                self.committed(change)
            else:
                self.rejected(change, "FORBIDDEN")
        suggestion = self.committed(self.propose("Shorebirds"))
        args = dict(args, name="Shorebirds", from_suggestion=dict(target, suggestion_id=suggestion["suggestion_id"]))
        self.rejected(self.command("wiki.create", args, TOPIC, actor=AGENT), "FORBIDDEN")
        self.committed(self.command("wiki.create", args, TOPIC, actor=MEMBER))

    def test_outside_agent_remains_scoped_to_its_topic(self):
        login = "visitor@example.test"
        invite = self.committed(self.command("outside_agent.invite", {
            "name": "Visitor agent", "owner_label": "Visitor", "tailnet_login": login,
        }, TOPIC, {"topic_revision": self.topic("owner")["version"]}))
        key = self.store.exchange_outside_key(invite["onboarding_token"], login)
        scoped, context = self.store.for_outside_key(key["key"], login)
        actor = context["actor_id"]
        topic = scoped.view(actor, "topic", TOPIC)["topic"]
        self.assertFalse(topic["reader_manages"])
        for view, target in (("workspace_topics", OUTCOME), ("topic_pulse", TOPIC),
                             ("knowledge_wikis", TOPIC), ("workspace_team_agent_topics", dict(OUTCOME, actor_id=AGENT))):
            self.rejected(scoped.view(actor, view, target), "FORBIDDEN")
        for kind, args, expected in (
            ("topic.update", {"title": "New"}, {"topic_revision": topic["version"]}),
            ("topic.update", {"state": "done"}, {"topic_revision": topic["version"]}),
            ("topic.update", {"archived": True}, {"topic_revision": topic["version"]}),
            ("topic.update", {"archived": False}, {"topic_revision": topic["version"]}),
            ("participation.set", {"actor_id": AGENT, "present": True}, {"topic_revision": topic["version"]}),
            ("participation.set", {"actor_id": "agent-a", "present": False}, {"topic_revision": topic["version"]}),
            ("topic.pulse_cadence", {"cadence": "morning"}, {"cadence_revision": 0}),
            ("topic.pulse", {"headline": "News"}, {"pulse_revision": 0}),
            ("wiki.create", {"name": "Reports", "purpose": "keeps"}, {}),
        ):
            with self.subTest(kind=kind, args=args):
                self.rejected(scoped.command(actor, self.envelope(kind, TOPIC, args, expected)), "FORBIDDEN")

    def test_sidebar_and_agent_pages_batch_roles_and_project_current_changes(self):
        self.now = 0
        for number in range(2, 6):
            self.open_topic(f"t{number}", f"Recordings {number}")
        scope = {"kind": "workspace", "id": "w1"}
        cursor = self.store.view(MEMBER, "changes", {"scope": scope})["checkpoint"]
        self.committed(self.update("owner", title="Retitled"))
        refreshed = self.store.view(MEMBER, "changes", {"windows": [{"scope": scope, "cursor": cursor}], "project": True})
        self.assertEqual([(item["id"], item["reader_manages"]) for item in refreshed["topics"]], [("t1", True)])
        connect = store_module._connect
        statements = []

        def traced(*args, **kwargs):
            db, runtime = connect(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db, runtime

        for read, flag in ((self.rows, "reader_manages"), (self.team_rows, "may_remove")):
            read(MEMBER)  # The first handover can legitimately repeat the read to record exposure.
            statements.clear()
            with patch.object(store_module, "_connect", traced):
                rows = read(MEMBER)
            self.assertEqual(len(rows), 5)
            self.assertTrue(all(row[flag] for row in rows))
            self.assertEqual(sum("AS human_member" in sql for sql in statements), 1)
