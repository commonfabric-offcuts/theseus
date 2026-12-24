from __future__ import annotations

"""Unread and addressed counts: what waits for a reader, by topic, by outcome, and in total."""

import sqlite3
import unittest
from unittest import mock

from aim_next import store as store_module

from test_agent_loop import AgentLoopCase
from tests.historical_fixture import post_fields


class AttentionCase(AgentLoopCase):
    def counts(self, actor="owner"):
        topics = self.store.view(actor, "workspace_topics", {"workspace_id": "w1"})
        outcomes = self.store.view(actor, "workspaces", {})
        attention = self.store.view(actor, "attention", {})
        for answer in (topics, outcomes, attention):
            self.assertNotIn("error", answer, answer)
        return ({item["id"]: (item["unread"], item["addressed"]) for item in topics["items"]},
                {item["id"]: (item["unread"], item["addressed"]) for item in outcomes["items"]},
                (attention["unread"], attention["addressed"]), attention["latest_addressed"])

    def through(self, seq, actor="owner", topic="t1"):
        return self.command("topic.read_through", {"seq": seq}, target={"topic_id": topic}, actor=actor)

    def seq(self, message_id):
        return self.sql("SELECT seq FROM messages WHERE id=?", (message_id,))[0][0]

    def test_counts_follow_pending_deliveries_by_topic_outcome_and_total(self):
        self.committed(self.command("opening.save", {"workspace_id": "w1", "topic_id": "t2", "title": "Second",
                                                     "participants": ["agent-a"], "body": "Second opening", "attachments": []},
                                    target={"opening_id": "o2"}, expected={"opening_revision": 0}))
        self.committed(self.command("opening.publish", {}, target={"opening_id": "o2"}, expected={"opening_revision": 1}))
        topics, outcomes, total, latest = self.counts()
        start, t1, t2 = total, topics.get("t1", (0, 0)), topics.get("t2", (0, 0))
        first = self.committed(self.post(body="One"))["message_id"]
        self.committed(self.post(body="Two"))
        direct = self.committed(self.post(body="For you by name", addressees=["owner"]))["message_id"]
        self.committed(self.post(body="For agent-b by name", addressees=["agent-b"]))
        self.committed(self.post(topic="t2", body="Elsewhere", addressees=["owner"]))
        topics, outcomes, total, latest = self.counts()
        # The message to agent-b by name is between others: never unread for the owner.
        self.assertEqual(topics["t1"], (t1[0] + 3, t1[1] + 1))
        self.assertEqual(topics["t2"], (t2[0] + 1, t2[1] + 1))
        self.assertEqual(outcomes["w1"], (topics["t1"][0] + topics["t2"][0], 2))
        self.assertEqual(total, (start[0] + 4, start[1] + 2))
        # Newest first, each naming its place, author and words.
        self.assertEqual([(item["message"]["body"], item["topic"]["id"], item["message"]["author_id"]) for item in latest],
                         [("Elsewhere", "t2", "agent-a"), ("For you by name", "t1", "agent-a")])
        self.assertTrue(all("addressed" in item["reasons"] for item in latest))
        # The author's own words wait for nobody's attention on their side.
        self.assertEqual(self.counts("agent-a")[0].get("t1", (0, 0))[1], 0)
        # Reading through the first message settles it and only it.
        self.committed(self.through(self.seq(first), actor="owner"))
        after = self.counts()
        self.assertEqual(after[0]["t1"][1], 1)
        self.assertLess(after[0]["t1"][0], topics["t1"][0])
        # Reading through the addressed one clears it from the addressed counts and the latest list.
        self.committed(self.through(self.seq(direct), actor="owner"))
        after = self.counts()
        self.assertEqual(after[0]["t1"][1], 0)
        self.assertEqual(after[2][1], 1)
        self.assertEqual([item["message"]["body"] for item in after[3]], ["Elsewhere"])

    def test_leaving_a_topic_drops_its_unread_count(self):
        # A topic participant outside the outcome sees only the totals.
        self.participation("other-reader", True)
        own = self.committed(self.post(actor="other-reader", body="My dossier"))["message_id"]
        self.committed(self.post(**post_fields(self, "agent-a", {"body": "Waiting", "reply_to": own})))
        self.assertEqual(self.store.view("other-reader", "attention", {})["unread"], 1)
        self.participation("other-reader", False)
        self.assertEqual(self.store.view("other-reader", "attention", {})["unread"], 0)

    def test_people_count_only_messages_for_them_and_manual_marks(self):
        reader = "other-reader"
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": reader, "present": True},
                                    target={"workspace_id": "w1"}, expected={"workspace_revision": version}))
        self.participation(reader, True)
        self.participation("agent-b", True)

        def post(body, actor="agent-a", **args):
            return self.committed(self.post(actor=actor, **post_fields(self, actor, dict(body=body, **args))))["message_id"]

        quiet = post("Broadcast in the owner's topic")
        named_elsewhere = post("For someone else", reply_to=quiet, addressees=["agent-b"])
        mine = post("A dossier started by the reader", actor=reader)
        reply = post("Reply to the reader", reply_to=mine, addressees=["agent-b"])
        descendant = post("Broadcast in the reader's dossier", reply_to=reply, actor="agent-b")
        named = post("For the reader", reply_to=quiet, addressees=[reader])
        args = {"topic_id": "t1"}

        def unread(actor):
            page = self.store.view(actor, "topic_messages", args)
            self.assertNotIn("error", page, page)
            return {item["id"] for item in page["items"] if item["unread"]}

        def oldest():
            return self.store.view(reader, "topic_unread", args)["oldest_unread"]["id"]

        self.assertEqual(unread(reader), {reply, descendant, named})
        self.assertIn(quiet, unread("owner"))
        self.assertIn(quiet, unread("agent-b"))
        self.assertIn(named_elsewhere, unread("agent-b"))
        self.assertNotIn(named_elsewhere, unread("owner"))
        agent_count = self.counts("agent-b")[2]
        self.committed(self.command("message.mark", {"marked": True}, actor="agent-b",
                                    target={"message_id": quiet}, expected={"mark_revision": 0}))
        self.assertEqual(self.counts("agent-b")[2], agent_count, "an agent's delivery and mark still count once")
        topics, outcomes, total, _ = self.counts(reader)
        self.assertEqual((topics["t1"], outcomes["w1"], total), ((3, 1), (3, 1), (3, 1)))
        self.assertEqual(oldest(), reply)
        rail = self.store.view(reader, "topic_open_dossiers", args)
        counts = {row["root_id"]: row["unread"] for row in rail["items"]}
        self.assertEqual((counts[quiet], counts[mine]), (1, 2))
        self.assertEqual(self.store.view(reader, "dossier_oldest_unread", dict(args, root_id=quiet))["oldest_unread"]["id"], named)
        unread_by_author = self.store.view(reader, "topic_unread", dict(args, agent_attention=True))["agent_attention"]["unread_by_author"]
        self.assertEqual(unread_by_author, {"agent-a": 2, "agent-b": 1})

        self.committed(self.command("message.mark", {"marked": True}, actor=reader,
                                    target={"message_id": quiet}, expected={"mark_revision": 0}))
        self.committed(self.command("message.mark", {"marked": True}, actor=reader,
                                    target={"message_id": named}, expected={"mark_revision": 0}))
        self.assertEqual(self.counts(reader)[2], (4, 1))
        self.assertEqual(oldest(), quiet)
        self.committed(self.through(self.seq(quiet), actor=reader))
        self.assertEqual(oldest(), quiet, "reading through does not clear a personal mark")
        self.committed(self.command("message.mark", {"marked": False}, actor=reader,
                                    target={"message_id": quiet}, expected={"mark_revision": 1}))
        self.assertEqual(self.counts(reader)[2], (3, 1))
        self.assertEqual(oldest(), reply)

        self.committed(self.command("stack.join", {"into": quiet}, target={"message_id": mine},
                                    actor=reader, expected={"join_revision": 0}))
        self.assertEqual(unread(reader), {reply, named})
        self.assertEqual(self.counts(reader)[2], (2, 1))
        positions = self.store.view(reader, "stack_positions", dict(args, message_ids=[reply, descendant], reading=True))
        self.assertEqual([(row["message_id"], row["for_reader"], row["unread"], row["stack_position"]["root_id"])
                          for row in positions["items"]],
                         [(reply, True, True, quiet), (descendant, False, False, quiet)])

    def test_quiet_pending_replies_share_their_ancestry(self):
        reader = "other-reader"
        self.participation(reader, True)
        parent = self.opening["id"]
        bounds = []
        for end in (25, 100):
            for _ in range(end - (25 if bounds else 0)):
                fields = post_fields(self, "agent-a", {"body": "Another workshop detail", "reply_to": parent,
                                                        "exchange": "Workshop details"})
                parent = self.committed(self.post(**fields))["message_id"]
            answer, steps = self.measured(lambda: self.store.view(reader, "topic_unread", {"topic_id": "t1"}))
            self.assertIsNone(answer["oldest_unread"])
            bounds.append(steps)
        self.assertLess(bounds[1], bounds[0] * 5, bounds)

    def test_latest_addressed_is_bounded_to_five(self):
        for n in range(7):
            self.committed(self.post(body="Named %d" % n, addressees=["owner"]))
        latest = self.counts()[3]
        self.assertEqual([item["message"]["body"] for item in latest], ["Named %d" % n for n in range(6, 1, -1)])

    def test_a_message_sent_by_name_to_someone_who_then_lost_the_topic_is_cleared_by_acknowledging_it(self):
        # other-reader works in t1 without belonging to its outcome; once they
        # leave, they still read the message sent to them by name, but cannot
        # open the topic to read through it.
        self.participation("other-reader", True)
        self.committed(self.post(body="Before you left", addressees=["other-reader"]))
        self.committed(self.post(body="For the owner", addressees=["owner"]))
        self.assertEqual(self.store.view("other-reader", "attention", {})["latest_addressed"][0]["topic_readable"], True)
        self.participation("other-reader", False)
        answer = self.store.view("other-reader", "attention", {})
        self.assertEqual((answer["unread"], answer["addressed"]), (1, 1))
        [item] = answer["latest_addressed"]
        self.assertEqual((item["message"]["body"], item["topic_readable"]), ("Before you left", False))
        self.assertEqual(self.counts()[3][0]["topic_readable"], True)
        self.rejected(self.through(self.seq(item["message_id"]), actor="other-reader"), "FORBIDDEN")
        self.committed(self.command("delivery.ack", {}, target={"delivery_id": item["id"]}, actor="other-reader"))
        answer = self.store.view("other-reader", "attention", {})
        self.assertEqual((answer["unread"], answer["addressed"], answer["latest_addressed"]), (0, 0, []))

    def measured(self, callback):
        original, count = store_module._connect, [0]
        def connect(path, **kwargs):
            db, settings = original(path, **kwargs)
            def step():
                count[0] += 1
                return 0
            db.set_progress_handler(step, 1)
            return db, settings
        with mock.patch.object(store_module, "_connect", connect):
            result = callback()
        self.assertNotIn("error", result, result)
        return result, count[0]

    def test_a_list_page_counts_its_own_topics_without_walking_the_readers_other_unread_topics(self):
        self.committed(self.post(body="On the page"))
        page = lambda: self.store.view("owner", "workspace_topics", {"workspace_id": "w1", "limit": 1})
        outcomes = lambda: self.store.view("owner", "workspaces", {"limit": 1})
        with sqlite3.connect(str(self.path)) as db:
            db.execute("INSERT INTO workspaces VALUES ('w-elsewhere','owner','Elsewhere','',NULL,0)")
            db.execute("INSERT INTO workspace_members VALUES ('w-elsewhere','owner')")
            db.executemany("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES (?,'w-elsewhere','Bulk','owner',0)",
                           [("zz-%04d" % n,) for n in range(2000)])
        _, topics_before = self.measured(page)
        _, outcomes_before = self.measured(outcomes)
        # Now each of those topics has unread work for the reader.
        with sqlite3.connect(str(self.path)) as db:
            db.executemany("INSERT INTO delivery_groups(recipient_id,kind,topic_id,participant_epoch,pending_count,first_pending_seq) "
                           "VALUES ('owner','subscription',?,1,1,1)", [("zz-%04d" % n,) for n in range(2000)])
        topics, topics_after = self.measured(page)
        listed, outcomes_after = self.measured(outcomes)
        self.assertEqual([item["id"] for item in topics["items"]], ["t1"])
        self.assertEqual([item["id"] for item in listed["items"]], ["w-elsewhere"])
        self.assertEqual(listed["items"][0]["unread"], 2000)
        self.assertLess(topics_after, topics_before + 500)
        # The outcome page still walks the reader's pending groups, but only those in its outcomes count.
        self.assertGreater(outcomes_after, outcomes_before)

    def archive(self, archived, topic="t1"):
        version = self.store.view("owner", "topic", {"topic_id": topic})["topic"]["version"]
        self.committed(self.command("topic.update", {"archived": archived}, target={"topic_id": topic},
                                    expected={"topic_revision": version}))

    def test_an_archived_topic_counts_only_on_its_own_row_in_the_archived_list(self):
        self.committed(self.post(body="Plain"))
        self.committed(self.post(body="By name", addressees=["owner"]))
        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("topic.update", {"state": "waiting", "waiting_on": ["owner"]}, target={"topic_id": "t1"},
                                    expected={"topic_revision": version}, actor="agent-a"))
        topics, outcomes, total, latest = self.counts()
        listed = topics["t1"]
        self.assertEqual(outcomes["w1"], listed)
        self.assertEqual(total, listed)
        self.assertEqual([item["topic"]["id"] for item in latest], ["t1"])
        self.assertEqual(self.store.view("owner", "attention", {})["waiting_on_me"], 1)
        self.archive(True)
        topics, outcomes, total, latest = self.counts()
        # Nothing the reader cannot find in a list counts toward the outcome or the total.
        self.assertNotIn("t1", topics)
        self.assertEqual((outcomes["w1"], total, latest), ((0, 0), (0, 0), []))
        attention = self.store.view("owner", "attention", {})
        self.assertEqual((attention["waiting_on_me"], attention["latest_waiting"]), (0, []))
        # The archived list still shows the topic's own count, and nothing was settled.
        archived = self.store.view("owner", "workspace_topics", {"workspace_id": "w1", "archived": True})["items"]
        self.assertEqual([(item["id"], item["unread"], item["addressed"], item["waiting_on"]) for item in archived],
                         [("t1", listed[0], listed[1], ["owner"])])
        self.archive(False)
        topics, outcomes, total, latest = self.counts()
        self.assertEqual((topics["t1"], outcomes["w1"], total), (listed, listed, listed))
        self.assertEqual([item["topic"]["id"] for item in latest], ["t1"])
        self.assertEqual(self.store.view("owner", "attention", {})["waiting_on_me"], 1)

    def test_archiving_keeps_a_message_sent_by_name_for_someone_who_lost_the_topic(self):
        # No list holds the topic for someone who lost it, so attention is where
        # they read and settle what was sent to them by name, archived or not. A
        # member of the outcome finds it in the archived list instead.
        self.participation("other-reader", True)
        self.committed(self.post(body="Before you left", addressees=["other-reader"]))
        self.committed(self.post(body="For the owner", addressees=["owner"]))
        self.participation("other-reader", False)
        self.archive(True)
        answer = self.store.view("other-reader", "attention", {})
        self.assertEqual((answer["unread"], answer["addressed"]), (1, 1))
        [item] = answer["latest_addressed"]
        self.assertEqual((item["message"]["body"], item["topic_readable"]), ("Before you left", False))
        owner = self.store.view("owner", "attention", {})
        self.assertEqual((owner["unread"], owner["addressed"], owner["latest_addressed"]), (0, 0, []))
        self.committed(self.command("delivery.ack", {}, target={"delivery_id": item["id"]}, actor="other-reader"))
        answer = self.store.view("other-reader", "attention", {})
        self.assertEqual((answer["unread"], answer["addressed"], answer["latest_addressed"]), (0, 0, []))

    def test_archiving_keeps_a_message_sent_by_name_for_a_participant_outside_the_outcome(self):
        # A participant who is not on the outcome's team can open the topic but
        # has no list of the outcome's topics, archived or not, so attention is
        # still where they read and settle what was sent to them by name.
        self.participation("other-reader", True)
        self.committed(self.post(body="For you", addressees=["other-reader"]))
        self.archive(True)
        self.assertEqual(self.store.view("other-reader", "workspace_topics", {"workspace_id": "w1", "archived": True})["error"]["code"], "FORBIDDEN")
        answer = self.store.view("other-reader", "attention", {})
        self.assertEqual((answer["unread"], answer["addressed"]), (1, 1))
        [item] = answer["latest_addressed"]
        self.assertEqual((item["message"]["body"], item["topic_readable"]), ("For you", True))
        # A member of the outcome has its archived list, so the topic leaves their totals.
        self.committed(self.post(body="For a member", addressees=["agent-b"], actor="agent-a"))
        member = self.store.view("agent-b", "attention", {})
        self.assertEqual(member["latest_addressed"], [])

    def test_a_topic_set_waiting_while_archived_waits_without_counting(self):
        self.archive(True)
        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("topic.update", {"state": "waiting", "waiting_on": ["owner"]}, target={"topic_id": "t1"},
                                    expected={"topic_revision": version}, actor="agent-a"))
        attention = self.store.view("owner", "attention", {})
        self.assertEqual((attention["waiting_on_me"], attention["latest_waiting"]), (0, []))
        self.archive(False)
        attention = self.store.view("owner", "attention", {})
        self.assertEqual((attention["waiting_on_me"], [item["id"] for item in attention["latest_waiting"]]), (1, ["t1"]))

    def test_each_topic_waiting_on_the_reader_names_its_outcome_as_the_outcome_list_does(self):
        # Item 86: the Waiting on you list on the Outcomes home says which outcome each question is in.
        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("topic.update", {"state": "waiting", "waiting_on": ["owner"]}, target={"topic_id": "t1"},
                                    expected={"topic_revision": version}, actor="agent-a"))
        listed = lambda: {item["id"]: item for item in self.store.view("owner", "workspaces", {})["items"]}["w1"]
        waiting = lambda: self.store.view("owner", "attention", {})["latest_waiting"][0]["workspace"]
        outcome = listed()
        self.assertEqual(waiting(), {"id": "w1", "title": outcome["title"], "title_truncated": False})
        # A new title shows on the next read, cut where the outcome list cuts it.
        with sqlite3.connect(str(self.path)) as db:
            db.execute("UPDATE workspaces SET title=? WHERE id='w1'", ("\u00e9" * 600,))
        outcome = listed()
        self.assertTrue(outcome["title_truncated"])
        self.assertEqual(waiting(), {"id": "w1", "title": outcome["title"], "title_truncated": True})

    def test_a_page_starts_from_the_newest_message_by_name_already_waiting(self):
        # The page learns this number when it opens, so a delivery listed later
        # with a larger number arrived after it opened, whatever reads failed.
        after = lambda actor="owner": self.store.view(actor, "capabilities", {})["attention"]["after"]
        self.assertEqual(after(), 0)
        self.committed(self.post(body="Not by name"))
        self.committed(self.post(body="For agent-b by name", addressees=["agent-b"]))
        self.assertEqual(after(), 0, "only deliveries that name this reader count")
        self.committed(self.post(body="First by name", addressees=["owner"]))
        self.committed(self.post(body="Second by name", addressees=["owner"]))
        latest = self.counts()[3]
        start = after()
        self.assertEqual(start, latest[0]["seq"])
        self.committed(self.post(body="After the page opened", addressees=["owner"]))
        newer = [item["message"]["body"] for item in self.counts()[3] if item["seq"] > start]
        self.assertEqual(newer, ["After the page opened"])
        # Once everything is read, nothing waits to start from.
        self.committed(self.through(self.seq(self.counts()[3][0]["message_id"])))
        self.assertEqual((self.counts()[3], after()), ([], 0))

    def test_attention_takes_only_the_outcome_a_page_is_inside(self):
        for args in ({"limit": 3}, {"workspace_id": ""}, {"workspace_id": 7}, {"workspace_id": "w1", "limit": 3}):
            with self.subTest(args=args):
                refused = self.store.view("owner", "attention", args)
                self.assertEqual(refused["error"]["code"], "INVALID_ARGUMENT")

    def wait_on(self, reader, workspace, topic, actor="agent-a"):
        """A topic in workspace (created when new) that waits on reader."""
        if not self.sql("SELECT 1 FROM workspaces WHERE id=?", (workspace,)):
            self.committed(self.command("workspace.create", {"id": workspace, "title": "Outcome " + workspace, "purpose": "",
                                                             "team": ["agent-a", "agent-b"]}))
        if not self.sql("SELECT 1 FROM topics WHERE id=?", (topic,)):
            opening = "o-" + topic
            self.committed(self.command("opening.save", {"workspace_id": workspace, "topic_id": topic, "title": "Topic " + topic,
                                                         "participants": ["agent-a", "agent-b"], "body": "Opening", "attachments": []},
                                        target={"opening_id": opening}, expected={"opening_revision": 0}))
            self.committed(self.command("opening.publish", {}, target={"opening_id": opening}, expected={"opening_revision": 1}))
        version = self.store.view(actor, "topic", {"topic_id": topic})["topic"]["version"]
        self.committed(self.command("topic.update", {"state": "waiting", "waiting_on": [reader]}, target={"topic_id": topic},
                                    expected={"topic_revision": version}, actor=actor))

    def waiting_outcomes(self, actor="owner", **args):
        answer = self.store.view(actor, "attention", args)
        self.assertNotIn("error", answer, answer)
        return answer["waiting_outcomes"]

    def test_waiting_outcomes_counts_distinct_outcomes_and_says_whether_this_one_is_among_them(self):
        self.assertEqual(self.waiting_outcomes(), {"count": 0, "here": False})
        self.assertEqual(self.waiting_outcomes(workspace_id="w1"), {"count": 0, "here": False})
        self.wait_on("owner", "w1", "t1")
        self.wait_on("owner", "w1", "t2")
        self.assertEqual(self.waiting_outcomes(), {"count": 1, "here": False}, "two topics in one outcome are one outcome")
        self.assertEqual(self.waiting_outcomes(workspace_id="w1"), {"count": 1, "here": True})
        self.wait_on("owner", "w2", "t3")
        self.assertEqual(self.waiting_outcomes(workspace_id="w1"), {"count": 2, "here": True})
        self.assertEqual(self.waiting_outcomes(workspace_id="w9"), {"count": 2, "here": False}, "an outcome with no wait on the reader")
        # Another reader's waits are theirs.
        self.wait_on("agent-b", "w3", "t4", actor="agent-a")
        self.assertEqual(self.waiting_outcomes()["count"], 2)
        self.assertEqual(self.waiting_outcomes("agent-b", workspace_id="w3"), {"count": 1, "here": True})
        # An archived topic counts nowhere.
        version = self.store.view("owner", "topic", {"topic_id": "t3"})["topic"]["version"]
        self.committed(self.command("topic.update", {"archived": True}, target={"topic_id": "t3"}, expected={"topic_revision": version}))
        self.assertEqual(self.waiting_outcomes(workspace_id="w2"), {"count": 1, "here": False})

    def test_an_outcome_counts_however_old_its_wait_is(self):
        # This outcome's wait is the oldest of six; the five newest are elsewhere.
        self.wait_on("owner", "w1", "t1")
        for n in range(2, 7):
            self.wait_on("owner", "w%d" % n, "t%d" % n)
        self.assertEqual(self.waiting_outcomes(workspace_id="w1"), {"count": 6, "here": True})

    def test_directed_delivery_migration_backfills_and_steps_back_cleanly(self):
        from aim_next.delivery import DIRECTED_DELIVERY_UP
        from aim_next.migrations import STEPS, migrate
        from tests.migration_fixtures import everything, fresh_schema, schema

        reader = "other-reader"
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": reader, "present": True},
                                    target={"workspace_id": "w1"}, expected={"workspace_revision": version}))
        self.participation(reader, True)
        self.participation("agent-b", True)

        previous, current = next(step[:2] for step in STEPS if step[2] is DIRECTED_DELIVERY_UP)
        self.assertEqual(migrate(self.path, "test-instance", self.binding, previous)["schema_version"], previous)
        before_layout = schema(self.path)

        # Build legacy-shaped rows at the previous version by posting after re-upgrading, then stepping down and back up.
        self.assertEqual(migrate(self.path, "test-instance", self.binding)["schema_version"], store_module.SCHEMA_VERSION)
        self.store = store_module.Store(self.path, "test-instance", expected_binding=self.binding)

        def post(body, actor="agent-a", **args):
            return self.committed(self.post(actor=actor, **post_fields(self, actor, dict(body=body, **args))))["message_id"]

        quiet = post("Quiet broadcast")
        mine = post("Reader dossier", actor=reader)
        d1 = post("Depth 1", reply_to=mine)
        d2 = post("Depth 2", reply_to=d1, actor="agent-b")
        d3 = post("Depth 3", reply_to=d2)
        d4 = post("Depth 4", reply_to=d3, actor="agent-b")
        named = post("Named to reader", reply_to=quiet, addressees=[reader])

        # Step down to previous, verify layout and retained records, then upgrade and verify backfill + fresh_schema parity.
        self.assertEqual(migrate(self.path, "test-instance", self.binding, previous)["schema_version"], previous)
        self.assertEqual(schema(self.path), before_layout)
        old_rows = everything(self.path)

        self.assertEqual(migrate(self.path, "test-instance", self.binding, current)["schema_version"], current)
        self.assertEqual(schema(self.path), fresh_schema(self.temp.name, version=current))
        self.assertEqual(everything(self.path), old_rows)

        scores = dict(self.sql(
            "SELECT d.message_id,dd.unjoined_for_reader FROM directed_deliveries dd "
            "JOIN deliveries d ON d.seq=dd.delivery_seq "
            "JOIN delivery_groups g ON g.id=dd.group_id "
            "WHERE g.recipient_id=? AND g.kind='subscription' AND d.message_id IN (?,?,?,?,?,?,?)",
            (reader, quiet, mine, d1, d2, d3, d4, named)))
        self.assertEqual(scores, {quiet: 0, d1: 1, d2: 1, d3: 1, d4: 1})
        non_subscription_rows = self.sql(
            "SELECT count(*) FROM directed_deliveries dd JOIN delivery_groups g ON g.id=dd.group_id "
            "JOIN actors a ON a.id=g.recipient_id WHERE g.kind<>'subscription' OR a.kind<>'human'")
        self.assertEqual(non_subscription_rows, [(0,)])

        migrate(self.path, "test-instance", self.binding)
        self.store = store_module.Store(self.path, "test-instance", expected_binding=self.binding)
        self.assertEqual(self.counts(reader)[2], (5, 1))

    def test_directed_counts_stay_exact_across_joins_splits_removals_moves_edits_and_unscored_rows(self):
        reader = "other-reader"
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": reader, "present": True},
                                    target={"workspace_id": "w1"}, expected={"workspace_revision": version}))
        self.participation(reader, True)
        self.participation("agent-b", True)

        # Create t_reader (created by reader) and t_other2 (created by owner) so moves cross creator boundaries.
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "t-reader", "title": "Reader space",
            "participants": ["owner", "agent-a", "agent-b"], "body": "Reader topic opening", "attachments": []
        }, target={"opening_id": "o-reader"}, expected={"opening_revision": 0}, actor=reader))
        self.committed(self.command("opening.publish", {}, target={"opening_id": "o-reader"},
                                    expected={"opening_revision": 1}, actor=reader))
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "t-other2", "title": "Owner second space",
            "participants": [reader, "agent-a", "agent-b"], "body": "Owner second opening", "attachments": []
        }, target={"opening_id": "o-other2"}, expected={"opening_revision": 0}, actor="owner"))
        self.committed(self.command("opening.publish", {}, target={"opening_id": "o-other2"},
                                    expected={"opening_revision": 1}, actor="owner"))
        self.committed(self.through(10**6, actor=reader, topic="t1"))
        self.committed(self.through(10**6, actor=reader, topic="t-reader"))
        self.committed(self.through(10**6, actor=reader, topic="t-other2"))
        self.assertEqual(self.counts(reader)[2], (0, 0))

        def post(body, actor="agent-a", topic="t1", **args):
            fields = post_fields(self, actor, dict(body=body, topic=topic, **args))
            fields.pop("topic", None)
            return self.committed(self.post(topic=topic, actor=actor, **fields))["message_id"]

        # 1. Unjoined fast path + raw-SQL unscored fallback in t1.
        other_root = post("Someone else's dossier")
        other_reply = post("Quiet reply in other dossier", reply_to=other_root, actor="agent-b")
        my_root = post("Reader's own dossier", actor=reader)
        r1 = post("Direct reply to reader", reply_to=my_root)
        r2 = post("Depth 2 broadcast in reader dossier", reply_to=r1, actor="agent-b")
        r3 = post("Depth 3 broadcast in reader dossier", reply_to=r2)
        self.assertEqual(self.counts(reader)[0]["t1"], (3, 0))

        # Raw-SQL NULL unjoined_for_reader triggers pending_unscored_group_deliveries fallback seamlessly.
        with sqlite3.connect(str(self.path)) as db:
            db.execute("UPDATE directed_deliveries SET unjoined_for_reader=NULL "
                       "WHERE delivery_seq=(SELECT seq FROM deliveries WHERE recipient_id=? AND message_id=?)",
                       (reader, r3))
        self.assertEqual(self.counts(reader)[0]["t1"], (3, 0))
        with sqlite3.connect(str(self.path)) as db:
            db.execute("UPDATE directed_deliveries SET unjoined_for_reader=1 "
                       "WHERE delivery_seq=(SELECT seq FROM deliveries WHERE recipient_id=? AND message_id=?)",
                       (reader, r3))

        # 2. Joining someone else's quiet dossier into reader's dossier makes its pending messages count; splitting restores.
        self.committed(self.command("stack.join", {"into": my_root}, target={"message_id": other_root},
                                    actor="owner", expected={"join_revision": 0}))
        self.assertEqual(self.counts(reader)[0]["t1"], (5, 0))
        self.committed(self.command("stack.join", {"into": None}, target={"message_id": other_root},
                                    actor="owner", expected={"join_revision": 1}))
        self.assertEqual(self.counts(reader)[0]["t1"], (3, 0))

        # 3. Unsend removes an unread human reply from counts; retract keeps surviving replies counted.
        ephemeral = post("Owner reply before exposure", actor="owner", reply_to=my_root)
        post("Quiet latest message so workspace_topics does not expose ephemeral")
        self.assertEqual(self.counts(reader)[0]["t1"], (4, 0))
        self.committed(self.command("message.unsend", {}, target={"message_id": ephemeral}, actor="owner"))
        self.assertEqual(self.counts(reader)[0]["t1"], (3, 0))
        seen_reply = post("Owner reply that gets a child reply", actor="owner", reply_to=my_root)
        post("Agent reply under owner's reply before retraction", reply_to=seen_reply,
             no_exchange="A separate retraction check")
        self.assertEqual(self.counts(reader)[0]["t1"], (5, 0))
        self.committed(self.command("message.retract", {}, target={"message_id": seen_reply}, actor="owner"))
        self.assertEqual(self.counts(reader)[0]["t1"], (4, 0))

        # 4. Agent edit (_unread_again) re-opens directed deep reply r3, but NOT quiet other_reply.
        self.committed(self.through(10**6, actor=reader, topic="t1"))
        self.assertEqual(self.counts(reader)[2], (0, 0))
        other_body = self.store.view("agent-b", "source", {"source_ref": {"kind": "message", "id": other_reply}})["body"]
        self.committed(self.command("message.edit", {"body": other_body + " (edited)"},
                                    target={"message_id": other_reply}, expected={"message_revision": 1}, actor="agent-b"))
        self.assertEqual(self.counts(reader)[2], (0, 0))
        r3_body = self.store.view("agent-a", "source", {"source_ref": {"kind": "message", "id": r3}})["body"]
        self.committed(self.command("message.edit", {"body": r3_body + " (edited)"},
                                    target={"message_id": r3}, expected={"message_revision": 1}, actor="agent-a"))
        self.assertEqual(self.counts(reader)[0]["t1"], (1, 0))
        self.committed(self.through(10**6, actor=reader, topic="t1"))

        # 5. Moving a quiet dossier into reader's own topic (t-reader) makes it count; moving it to t-other2 drops it back to 0.
        movable = post("Movable quiet dossier", topic="t-other2")
        post("Movable quiet reply", topic="t-other2", reply_to=movable, actor="agent-b")
        self.assertEqual(self.counts(reader)[0]["t-other2"], (0, 0))
        self.committed(self.command("stack.move", {"topic_id": "t-reader"}, target={"message_id": movable},
                                    expected={"source_topic_id": "t-other2", "move_revision": 0}, actor="owner"))
        self.assertEqual(self.counts(reader)[0]["t-reader"], (2, 0))
        self.committed(self.command("stack.move", {"topic_id": "t-other2"}, target={"message_id": movable},
                                    expected={"source_topic_id": "t-reader", "move_revision": 1}, actor="owner"))
        self.assertEqual(self.counts(reader)[0]["t-other2"], (0, 0))
        self.assertEqual(self.counts(reader)[0]["t-reader"], (0, 0))

    def test_directed_reads_stay_bounded_with_unrelated_agent_work_moves_removals_and_quiet_history(self):
        reader = "other-reader"
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": reader, "present": True},
                                    target={"workspace_id": "w1"}, expected={"workspace_revision": version}))
        self.participation(reader, True)
        self.participation("agent-b", True)

        def post(body, actor="agent-a", topic="t1", **args):
            fields = post_fields(self, actor, dict(body=body, topic=topic, **args))
            fields.pop("topic", None)
            return self.committed(self.post(topic=topic, actor=actor, **fields))["message_id"]

        my_root = post("Reader dossier", actor=reader)
        mid = post("Intermediate reply", reply_to=my_root, actor="owner")
        deep = post("Deep reply in reader dossier", reply_to=mid, actor="agent-b")
        other_root = post("Quiet dossier")

        page = lambda: self.store.view(reader, "workspace_topics", {"workspace_id": "w1", "limit": 1})
        unread_line = lambda: self.store.view(reader, "topic_unread", {"topic_id": "t1"})
        res_page_before, page_steps_before = self.measured(page)
        res_line_before, line_steps_before = self.measured(unread_line)
        self.assertEqual(res_page_before["items"][0]["unread"], 2)
        self.assertEqual(res_line_before["oldest_unread"]["id"], mid)

        # Populate thousands of unrelated pending agent deliveries (unjoined_for_reader IS NULL),
        # unrelated dossier_moves, unrelated message_removals, and quiet pending human deliveries in t1.
        with sqlite3.connect(str(self.path)) as db:
            db.execute("INSERT INTO workspaces VALUES ('w-bulk','owner','Bulk','',NULL,0)")
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t-bulk-a','w-bulk','A','owner',0)")
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t-bulk-b','w-bulk','B','owner',0)")
            db.execute("INSERT INTO delivery_groups(id,recipient_id,kind,topic_id,participant_epoch,active,pending_count,first_pending_seq) "
                       "VALUES (9001,'agent-a','subscription','t-bulk-a',1,1,2000,1)")
            reader_group = db.execute(
                "SELECT id FROM delivery_groups WHERE recipient_id=? AND kind='subscription' AND topic_id='t1' AND active=1",
                (reader,)).fetchone()[0]
            for n in range(1500):
                mid_bulk = f"m-bulk-{n}"
                db.execute("INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,reply_to,operation_id,sent_ms) "
                           "VALUES (?,'t-bulk-a','owner','bulk','[]','[]','[]',NULL,?,1)", (mid_bulk, f"op-b-{n}"))
                db.execute("INSERT INTO deliveries(id,message_id,recipient_id,group_id,topic_id,state,revision) "
                           "VALUES (?,?,'agent-a',9001,'t-bulk-a','pending',1)", (f"d-ag-{n}", mid_bulk))
                if n < 500:
                    db.execute("INSERT INTO dossier_moves(root_id,from_topic_id,topic_id,actor_id,operation_id,revision,at_ms) "
                               "VALUES (?,'t-bulk-a','t-bulk-b','owner',?,1,1)", (mid_bulk, f"op-mv-{n}"))
                    db.execute("INSERT INTO message_removals(message_id,kind,by,at_ms,operation_id) "
                               "VALUES (?,'retracted','owner',1,?)", (mid_bulk, f"op-rm-{n}"))
                mid_quiet = f"m-quiet-{n}"
                parent_quiet = other_root if n == 0 else f"m-quiet-{n - 1}"
                db.execute("INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,reply_to,operation_id,sent_ms) "
                           "VALUES (?,'t1','agent-a','quiet','[]','[]','[]',?,?,1)", (mid_quiet, parent_quiet, f"op-q-{n}"))
                qseq = db.execute("INSERT INTO deliveries(id,message_id,recipient_id,group_id,topic_id,state,revision) "
                                  "VALUES (?,?,?,?,'t1','pending',1)", (f"d-q-{n}", mid_quiet, reader, reader_group)).lastrowid
                db.execute("UPDATE directed_deliveries SET unjoined_for_reader=0 WHERE delivery_seq=?", (qseq,))
            db.execute("UPDATE delivery_groups SET pending_count=pending_count+1500 WHERE id=?", (reader_group,))

        res_page_after, page_steps_after = self.measured(page)
        res_line_after, line_steps_after = self.measured(unread_line)
        self.assertEqual(res_page_after["items"][0]["unread"], 2)
        self.assertEqual(res_line_after["oldest_unread"]["id"], mid)
        self.assertLess(page_steps_after, page_steps_before + 300, (page_steps_before, page_steps_after))
        self.assertLess(line_steps_after, line_steps_before + 300, (line_steps_before, line_steps_after))

        # Raw-SQL force-unsending an ancestor with replies fires unsent_reply_ancestry and severs deep's ancestry.
        with sqlite3.connect(str(self.path)) as db:
            db.execute("UPDATE deliveries SET state='cancelled' WHERE message_id=?", (mid,))
            db.execute("INSERT INTO message_removals(message_id,kind,by,at_ms,operation_id) VALUES (?,'unsent','owner',2,'op-force-unsend')",
                       (mid,))
        self.assertEqual(self.counts(reader)[0]["t1"], (0, 0))
        self.assertIsNone(self.store.view(reader, "topic_unread", {"topic_id": "t1"})["oldest_unread"])


if __name__ == "__main__":
    unittest.main()
