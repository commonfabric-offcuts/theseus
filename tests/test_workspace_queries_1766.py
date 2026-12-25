from __future__ import annotations

from unittest.mock import patch

from aim_next import store as storage
from aim_next.delivery import _now_ms
from reader_fixture import ReaderCase
import test_for_you_721 as fixtures
import test_needs_you_1567 as needs
import test_outcome_light as light
import test_target_ask_waits_93 as targets
import test_workspace_topic_folders_916 as folders


class WorkspaceQueriesCase(ReaderCase):
    ask = fixtures.ForYouCase.ask
    check_ask = fixtures.ForYouCase.check_ask
    post = fixtures.ForYouCase.post
    conversation = fixtures.ForYouCase.conversation
    cover = fixtures.ForYouCase.cover
    preview = fixtures.ForYouCase.preview
    on = fixtures.ForYouCase.on
    add = fixtures.ForYouCase.add
    stages = fixtures.ForYouCase.stages
    item = fixtures.ForYouCase.item
    move = fixtures.ForYouCase.move
    build_topic = fixtures.ForYouCase.build_topic
    read = needs.NeedsYouCase.read
    topic = light.LightReadsCase.topic
    update = folders.WorkspaceTopicFoldersCase.update

    def measured(self, reader, name, args):
        statements = []
        connect = storage._connect

        def trace(*args, **kwargs):
            db, facts = connect(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db, facts

        with patch.object(storage, "_connect", side_effect=trace):
            result = self.store.view(reader, name, args)
        self.assertNotIn("error", result, result)
        return result, len(statements)

    def pair(self, reader="owner", **args):
        page, listing = self.measured(reader, "workspaces", args)
        items = {row["id"]: row for row in page["items"]}
        refresh, counts = self.measured(reader, "workspace_counts", {"workspace_ids": list(items)})
        self.assertEqual(len(refresh["items"]), len(items))
        for row in refresh["items"]:
            self.assertEqual(row, {key: items[row["id"]][key] for key in row})
        return (page, refresh), (listing, counts)

    def test_ten_and_twenty_questions_in_one_topic(self):
        samples = {}
        for count in (10, 20):
            asks = [self.ask("Review %d of %d?" % (i, count)) for i in range(count)]
            for state in ("unread", "read", "answered"):
                if state == "read":
                    for ask in asks:
                        self.read(ask)
                if state == "answered":
                    for ask in asks:
                        self.committed(self.command("message.thumb", {"thumbed": True},
                                                    {"message_id": ask}, {"thumb_revision": 0}))
                (page, _), samples[count, state] = self.pair()
                item = page["items"][0]
                expected = count if state != "answered" else 0
                self.assertEqual(item["wait_counts"]["questions"], expected)
                self.assertEqual(item["needs_you"], expected)
                self.assertEqual(item["addressed"], count if state == "unread" else 0)
                if expected:
                    self.assertEqual(item["light"]["short"], {"kind": "asks", "count": count})
        for state in ("unread", "read", "answered"):
            with self.subTest(state=state):
                self.assertEqual(samples[10, state], samples[20, state], samples)

    def test_checking_confirmations_use_one_batch_per_outcome(self):
        samples, checks = {}, []
        for count in (10, 20):
            for index in range(len(checks), count):
                ask = self.ask("Check question %d?" % index)
                checks.append(self.committed(self.check_ask(ask))["question_id"])
            (page, _), samples[count] = self.pair()
            self.assertEqual(page["items"][0]["wait_counts"]["questions"], 0)
        # Only the original asker can confirm a current check. A second
        # confirmation must not duplicate the restored question.
        self.post("I can help", actor="agent-b", reply_to=checks[0], intent="tell", addressees=["owner"])
        for check in checks[1::2]:
            self.post("Still needed", reply_to=check, intent="tell", addressees=["owner"])
        self.post("One detail", reply_to=checks[1], intent="tell", addressees=["owner"])
        (page, _), _ = self.pair()
        self.assertEqual(page["items"][0]["wait_counts"]["questions"], 10)
        self.assertEqual(samples[10], samples[20], samples)

    def test_topics_cross_the_activity_window_page_boundary(self):
        self.topics = 10
        samples = {}
        for count in range(1, 31):
            topic = "place-%d" % count
            self.topic(topic)
            self.ask("What next in %s?" % topic, topic=topic)
            if count in (1, 5, 10, 30):
                (listing, _), samples[count] = self.pair()
                self.assertEqual(listing["items"][0]["needs_you"], count)
        self.assertEqual(len(set(samples.values())), 1, samples)

    def test_more_outcomes_cost_at_most_one_fixed_batch_each(self):
        samples = {}
        for count in range(1, 11):
            if count > 1:
                self.conversation("more-%d" % count)
            if count in (1, 5, 10):
                (page, _), samples[count] = self.pair()
                self.assertEqual(len(page["items"]), count)
        for first, five, ten in zip(samples[1], samples[5], samples[10]):
            self.assertLessEqual(ten - five, (five - first) * 5 // 4 + 1, samples)

    def mixed(self):
        self.topics = 10
        self.topic("archived")
        self.topic("done")
        self.ask("Out of sight?", topic="archived")
        self.update("archived", archived=True)
        self.ask("Still waiting?", topic="done")
        self.update("done", state="done")
        for kind in ("aside", "trash"):
            root = self.ask("Hidden by " + kind)
            through = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
            options = {"through": through}
            if kind == "trash":
                options["trashed"] = True
            self.committed(self.command("stack." + kind, options, {"message_id": root},
                                        {kind + "_revision": 0}))
        self.read(self.ask("Read, still open?"))
        self.ask("Proceed?", go_ahead=True)
        later = self.ask("Later today?")
        self.committed(self.command("ask.snooze", {"until_ms": _now_ms() + 86400000}, {"message_id": later}))
        self.post("Only the coordinator", actor="owner", whisper=True, addressees=["agent-a"])
        self.post("Draft this?", actor="owner", intent="ask", addressees=["agent-a"])
        self.preview("Review", "A preview", waiting=True)
        conversation = self.conversation("second")
        self.post("Review the handoff?", topic=conversation, actor="owner", intent="ask", addressees=["agent-b"])
        other = self.conversation("third", owner="other-reader")
        self.ask("A different owner?", topic=other, recipient="other-reader")

    def assert_reference(self, reader):
        # Detailed reads still use the individual dossier and blocker rules.
        with patch("aim_next.rail_counts.WorkspaceWaits", return_value=None, create=True):
            reference, _ = self.pair(reader)
        actual, _ = self.pair(reader)
        self.assertEqual(actual, reference)
        self.assertTrue(all(not row["light"]["unreadable"] for row in actual[0]["items"]))
        return actual[0]["items"]

    def test_complete_results_match_single_dossier_reads_for_each_viewer(self):
        self.mixed()
        for reader in ("owner", "other-reader", "agent-a", "agent-b"):
            with self.subTest(reader=reader):
                rows = self.assert_reference(reader)
                if reader == "owner":
                    self.assertEqual({row["id"] for row in rows}, {"w1", "second"})

    def test_held_target_survives_reply_then_only_the_other_question_remains(self):
        targets.TargetAskWaitsCase.propose(self, "Initial target.")
        ask = self.ask("Approve this target?")
        proposal = targets.TargetAskWaitsCase.propose(self, "Proposed target.", ask_message_id=ask)
        self.ask("Another question?")
        self.post("I am reading it.", actor="owner", reply_to=ask)
        self.assertEqual(self.assert_reference("owner")[0]["light"]["short"]["count"], 2)
        targets.TargetAskWaitsCase.settle(self, proposal)
        self.assertEqual(self.assert_reference("owner")[0]["light"]["short"]["count"], 1)

    def test_topic_only_agent_cannot_read_an_outcome_even_with_a_decision(self):
        revision = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        invited = self.committed(self.command("outside_agent.invite", {"name": "Guest", "owner_label": "Guest team"},
                                              {"topic_id": "t1"}, {"topic_revision": revision}))
        agent = invited["agent"]["id"]
        self.post("Proceed?", actor="owner", intent="ask", go_ahead=True, addressees=[agent])
        self.assertEqual(self.store.view(agent, "workspaces", {})["items"], [])
        response = self.store.view(agent, "workspace_counts", {"workspace_ids": ["w1"]})
        self.assertEqual(response["error"]["code"], "FORBIDDEN")

    def test_pipeline_items_and_their_work_topics_use_one_batch(self):
        self.committed(self.on())
        self.stages({"stage_id": "build", "name": "Build"})
        samples = {}
        for count in range(1, 11):
            number = self.add("Item %d" % count, size="small")
            self.committed(self.move(number, section="now"))
            topic = "build-%d" % count
            self.build_topic(topic)
            piece = self.committed(self.command("pipeline.piece_start",
                                                {"numbers": [number], "topic_id": topic, "stage_id": "build"},
                                                {"workspace_id": "w1"}))["piece_id"]
            if count in (1, 5, 10):
                (page, _), samples[count] = self.pair()
                self.assertFalse(page["items"][0]["light"]["unreadable"])
        self.assertEqual(len(set(samples.values())), 1, samples)

        self.ask("May we ship?", topic=topic, blocks={"kind": "piece", "ref": piece})
        self.assertEqual(self.assert_reference("owner")[0]["light"]["short"]["blocking"], "piece")

    def test_preview_and_linked_wait_counts_do_not_walk_each_cover(self):
        samples = {}
        for count in range(1, 11):
            self.preview("Draft %d" % count, "Please review", waiting=True)
            if count in (1, 5, 10):
                (page, _), samples[count] = self.pair()
                self.assertEqual(page["items"][0]["wait_counts"]["to_accept"], count)
        self.assertEqual(len(set(samples.values())), 1, samples)
