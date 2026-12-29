from __future__ import annotations

from contextlib import closing
import json
import sqlite3
import time
from unittest.mock import patch

from aim_next import builder_wake, owner_signal, queue_wake, store as storage
from aim_next.contract import LIMITS
from aim_next.delivery import _now_ms
from reader_fixture import ReaderCase
import test_agent_verbs as verbs
import test_blocking_asks as blocking
import test_for_you_721 as inbox
import test_message_edit as edits
import test_needs_you_1567 as counts
import test_question_resolution_932 as questions


DAY = 86400000


class SnoozeCase(ReaderCase):
    ask = questions.QuestionResolution932.ask
    question = questions.QuestionResolution932.question
    member = edits.EditCase.member
    for_you = inbox.ForYouCase.for_you
    post = inbox.ForYouCase.post
    view = counts.NeedsYouCase.view
    assert_rail = counts.NeedsYouCase.assert_rail

    def setUp(self):
        super().setUp()
        self.until = _now_ms() + DAY

    def snooze(self, ask, reader="owner", **args):
        return self.command("ask.snooze", args or {"until_ms": self.until}, {"message_id": ask}, actor=reader)

    def undo(self, ask, reader="owner"):
        return self.committed(self.command("ask.unsnooze", target={"message_id": ask}, actor=reader))

    def timers(self):
        # An ended Ask may still carry the dossier's scheduled return. It
        # must have no live card, and its one due entry must stay paired.
        rows = dict(self.sql("SELECT key,value FROM metadata WHERE key GLOB 'ask.snooze*'"))
        for key, raw in list(rows.items()):
            if key.startswith("ask.snooze.v1:") and (timer := json.loads(raw)).get("ended"):
                self.assertIn("dossier", timer)
                reader, ask = key[len("ask.snooze.v1:"):].rsplit(":", 1)
                due = f"ask.snooze_due.v1:{timer['until_ms']:019d}:{reader}:{ask}"
                self.assertEqual(json.loads(rows.pop(due)), [reader, ask])
                del rows[key]
        return rows

    def test_exposure_rereads_an_ask_when_its_snooze_expires_without_a_commit(self):
        ask = self.ask(asked=["owner"])
        self.committed(self.snooze(ask))
        seen = []
        read = self.store._view_topic_messages

        def capture(db, actor, args):
            page = read(db, actor, args)
            question = next(item["question"] for item in page["items"] if item["id"] == ask)
            seen.append("snoozed" in question)
            return page

        def expire():
            clock.time.return_value = (self.until + 1) / 1000

        with patch("aim_next.delivery.time") as clock, patch.object(self.store, "_view_topic_messages", capture):
            clock.time.return_value = (self.until - 1) / 1000
            page = self.store._view("agent-b", "topic_messages", {"topic_id": "t1"}, between=expire)
        self.assertNotIn("error", page, page)
        self.assertEqual(seen, [True, False])
        self.assertNotIn("snoozed", next(item["question"] for item in page["items"] if item["id"] == ask))

    def test_only_a_waiting_human_can_snooze_with_a_bounded_deadline(self):
        ask = self.ask(asked=["owner", "agent-b"])
        self.rejected(self.snooze(ask, "agent-b"), "NOT_WAITING")
        self.rejected(self.snooze(self.opening["id"]), "NOT_WAITING")
        now = _now_ms()
        with patch("time.time", return_value=now / 1000):
            for bad in [True, None, "later", now - 1, now, now + 365 * DAY + 1]:
                self.rejected(self.snooze(ask, until_ms=bad), "INVALID_ARGUMENT")
            self.committed(self.snooze(ask, until_ms=now + 365 * DAY))
        self.committed(self.command("message.resolve", target={"message_id": ask}, actor="agent-a"))
        self.rejected(self.snooze(ask), "NOT_WAITING")
        self.assertEqual(self.timers(), {})

    def test_undo_and_replacement_are_per_reader(self):
        self.member("other-reader", True)
        ask = self.ask(asked=["owner", "other-reader"])
        self.committed(self.snooze(ask))
        self.assertEqual(self.for_you("other-reader")["count"], 1)
        self.assertEqual(self.for_you()["count"], 0)
        self.assertEqual(self.question(ask, "agent-a")["snoozed"], [{"actor_id": "owner", "until_ms": self.until}])
        self.committed(self.snooze(ask, "other-reader"))
        self.committed(self.snooze(ask, until_ms=self.until + 1))
        self.assertEqual(len(self.timers()), 4)
        self.assertNotIn(f"ask.snooze_due.v1:{self.until:019d}:owner:{ask}", self.timers())
        self.assertEqual(self.for_you()["snoozed"]["items"][0]["until_ms"], self.until + 1)
        self.assertTrue(self.undo(ask)["changed"])
        self.assertFalse(self.undo(ask)["changed"])
        self.assertEqual(self.for_you()["count"], 1)
        self.assertEqual(self.for_you("other-reader")["count"], 0)
        self.assertEqual(set(self.question(ask)["waiting_on"]), {"owner", "other-reader"})

    def test_stale_undo_and_retry_cannot_clear_a_replacement(self):
        ask = self.ask()
        later = self.until + DAY
        target = {"message_id": ask}
        self.committed(self.snooze(ask))
        self.committed(self.snooze(ask, until_ms=later))
        before = self.timers()
        for _ in range(2):
            refusal = self.command("ask.unsnooze", {"if_until_ms": self.until}, target)
            self.rejected(refusal, "SNOOZE_CHANGED")
            self.assertTrue(refusal["recorded"])
            self.assertEqual(self.timers(), before)
            self.assertEqual(self.for_you()["snoozed"]["items"][0]["until_ms"], later)
        for bad in (None, 0, False, str(later)):
            self.rejected(self.command("ask.unsnooze", {"if_until_ms": bad}, target), "INVALID_ARGUMENT")
        for changed in (True, False):
            result = self.committed(self.command("ask.unsnooze", {"if_until_ms": later}, target))
            self.assertEqual(result["changed"], changed)

    def test_reader_wake_stays_on_the_ask_after_for_you_selects_a_new_prompt(self):
        first = inbox.ForYouCase.ask(self, "First")
        self.committed(self.snooze(first))
        now = self.until + 1000
        with patch("time.time", return_value=now / 1000):
            self.run_due(now)
        with patch("time.time", return_value=(now + 1000) / 1000):
            second = inbox.ForYouCase.ask(self, "Later", author="agent-b", root=first)
            rows = self.for_you(window=True, releases=True)["items"]
            self.assertEqual([row["wait"]["ask_id"] for row in rows], [second])
            self.assertNotIn("snooze", rows[0]["wait"])
            for _ in range(2):
                page = self.store.view("owner", "topic_messages", {"topic_id": "t1", "message_ids": [first, second]})
                by_id = {m["id"]: m["question"] for m in page["items"]}
                self.assertEqual(by_id[first]["snooze"], {"until_ms": self.until, "woke_ms": now})
                self.assertNotIn("snooze", by_id[second])
            self.assertNotIn("snooze", self.question(first, "agent-a"))
            before = self.timers()
            stale = self.command("ask.unsnooze", {"if_until_ms": self.until}, {"message_id": first})
            self.rejected(stale, "SNOOZE_CHANGED")
            self.assertEqual(self.timers(), before)
            self.committed(self.snooze(first, until_ms=now + DAY))
            self.assertNotIn("snooze", self.question(first))

    def test_aside_clears_new_and_topic_outcome_and_attention_agree(self):
        first = self.ask()
        self.assert_rail(1, 1, 1)
        self.assertEqual(self.view("workspaces")["items"][0]["light"]["light"], "waiting")
        before = self.view("attention")
        self.committed(self.snooze(first))
        self.assert_rail(0, 0, 0)
        outcome = self.view("workspace_counts", workspace_ids=["w1"])["items"][0]
        self.assertEqual(outcome["cover_waiting"], 0)
        self.assertNotEqual(outcome["light"]["light"], "waiting")
        self.assertNotEqual(self.view("outcome_light", workspace_id="w1")["light"]["light"], "waiting")
        after = self.view("attention")
        self.assertEqual(after["unread"], before["unread"] - 1)
        self.assertEqual((after["addressed"], after["latest_addressed"], after["waiting_on_me"]), (0, [], 0))
        second = self.ask()
        self.assert_rail(1, 1, 1)
        self.assertEqual(self.view("attention")["latest_waiting"][0]["ask"]["message_id"], second)
        self.assertEqual(self.for_you()["items"][0]["wait"]["ask_id"], second)
        self.undo(first)
        self.assert_rail(2, 1, 2)

    def test_due_returns_before_health_and_wake_orders_for_you(self):
        first = self.ask()
        second = self.ask()
        self.committed(self.snooze(first))
        self.assertEqual(self.for_you()["snoozed"]["count"], 1)
        web = self.for_you(window=True, releases=True, wiki_deadlines=True, deadline_time_zone="UTC")
        self.assertEqual(web["snoozed"], self.for_you()["snoozed"])
        self.assertEqual(self.for_you(window=True, releases=True)["snoozed"], web["snoozed"])
        self.assertNotIn("snoozed", self.for_you(window=True, releases=True, release_only=True))
        now = self.until + 1000
        with patch("time.time", return_value=now / 1000):
            self.assert_rail(2, 1, 2)
            self.assertEqual(self.for_you()["snoozed"]["count"], 0)
            with patch.object(owner_signal, "record_ask", wraps=owner_signal.record_ask) as signal:
                self.run_due(now)
                self.run_due(now)
                self.assertEqual(signal.call_count, 1)
            for args in ({}, {"window": True, "releases": True}):
                rows = self.for_you(**args)["items"]
                self.assertEqual([row["wait"]["ask_id"] for row in rows], [first, second])
                self.assertEqual(rows[0]["wait"]["snooze"], {"until_ms": self.until, "woke_ms": now})
            self.committed(self.snooze(first, until_ms=now + DAY))
            self.assertNotIn("woke_ms", json.loads(self.timers()["ask.snooze.v1:owner:" + first]))

    def run_due(self, now):
        from aim_next import snoozes
        with closing(storage._connect(self.path)[0]) as db, db:
            snoozes.settle_due(self.store, db, now)

    def test_all_paths_that_settle_remove_the_clock(self):
        for kind in ("message.withdraw", "message.resolve", "message.post", "message.thumb"):
            ask = self.ask()
            self.committed(self.snooze(ask))
            if kind == "message.post":
                self.post("All set", actor="owner", reply_to=ask)
            elif kind == "message.thumb":
                self.committed(self.command(kind, {"thumbed": True}, {"message_id": ask}, {"thumb_revision": 0}))
            else:
                self.committed(self.command(kind, target={"message_id": ask}, actor="agent-a"))
            self.assertEqual(self.timers(), {}, kind)
        self.member("other-reader", True)
        ask = self.ask(actor="other-reader")
        self.committed(self.snooze(ask))
        self.committed(self.command("message.retract", target={"message_id": ask}, actor="other-reader"))
        self.assertEqual(self.timers(), {})

    def test_a_conversation_answer_only_clears_the_named_question(self):
        topic = self.view("conversation", workspace_id="w1")["conversation"]["topic_id"]
        first, second = self.ask(topic=topic), self.ask(topic=topic)
        for ask in (first, second):
            self.committed(self.snooze(ask))
        self.post("Answered", topic=topic, actor="owner", reply_to=first)
        self.assertEqual([row["message_id"] for row in self.for_you()["snoozed"]["items"]], [second])
        self.assertEqual(len(self.timers()), 2)

    def test_reached_and_lost_access_clear_unlinked_timers(self):
        self.member("other-reader", True)
        ask = self.ask(actor="other-reader")
        other = self.ask(actor="owner", asked=["other-reader"])
        self.committed(self.snooze(ask))
        self.committed(self.snooze(other, "other-reader"))
        def apply(action, **args):
            version = self.view("workspace", workspace_id="w1")["workspace"]["version"]
            self.committed(self.command(action, args, {"workspace_id": "w1"}, {"workspace_revision": version}))
        apply("workspace.member_set", actor_id="other-reader", present=False)
        self.assertEqual(len(self.timers()), 2)
        apply("outcome.kind_set", kind="reach")
        apply("outcome.reach", words="Shipped", unmet_confirmed=True)
        self.assertEqual(self.timers(), {})

    def test_unlinked_person_ask_clears_on_thumb(self):
        self.member("other-reader", True)
        ask = self.ask(actor="other-reader")
        self.committed(self.snooze(ask))
        self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": ask}, {"thumb_revision": 0}))
        self.assertEqual(self.timers(), {})

    def test_health_discards_an_obsolete_wait_without_a_signal(self):
        ask = self.ask()
        self.committed(self.snooze(ask))
        with patch.object(self.store, "_ask_waits", return_value=False), patch.object(owner_signal, "record_ask") as notice:
            self.run_due(self.until)
            notice.assert_not_called()
        self.assertEqual(self.timers(), {})

    def test_visible_section_is_bounded_but_counts_all_timers(self):
        asks = [self.ask() for _ in range(51)]
        for index, ask in enumerate(asks):
            self.committed(self.snooze(ask, until_ms=self.until - index))
        section = self.for_you()["snoozed"]
        self.assertEqual(section["count"], 51)
        self.assertEqual([row["message_id"] for row in section["items"]], asks[:0:-1])

    def test_snooze_cap_counts_active_only_and_permits_replacement(self):
        ask = self.ask()
        another = self.ask()
        self.committed(self.snooze(ask))
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO metadata(key,value) VALUES (?,?)",
                           [(f"ask.snooze.v1:owner:m-{i}", json.dumps({"until_ms": self.until, "at_ms": _now_ms()}))
                            for i in range(199)])
        self.rejected(self.snooze(another), "TOO_MANY_SNOOZES")
        self.committed(self.snooze(ask, until_ms=self.until + 1))
        self.undo(ask)
        self.committed(self.snooze(another))

    def test_health_sets_a_deadline_replaces_signal_and_only_wakes_once(self):
        until = _now_ms() + 60_000
        with patch.object(owner_signal, "_configured_senders", return_value={"owner": object()}):
            ask = self.ask()
            original = f"ask:{ask}:owner"
            self.assertEqual(self.sql("SELECT key FROM metadata WHERE value=?", (original,))[0][0].split(".")[0],
                             "owner_signal")
            self.committed(self.snooze(ask, until_ms=until))
            self.assertFalse(self.sql("SELECT key FROM metadata WHERE value=?", (original,)))
            self.assertEqual(int(self.sql("SELECT value FROM metadata WHERE key='health_due'")[0][0]), until)
            with patch("time.time", return_value=(until + 10) / 1000):
                self.assertEqual(self.store.settle_health_due(until)["status"], "settled")
                self.store.settle_health_due(until)
                woken = f"wake:{until+10}:{original}"
                self.assertEqual(len(self.sql("SELECT key FROM metadata WHERE value=?", (woken,))), 1)
                self.assertEqual(self.for_you()["items"][0]["wait"]["snooze"]["woke_ms"], until + 10)
                self.committed(self.snooze(ask))
                self.assertFalse(self.sql("SELECT key FROM metadata WHERE value=?", (woken,)))

    def test_same_deadline_rearms_live_after_the_eighth_wake(self):
        until = (_now_ms() // 1000 + 60) * 1000
        asks = [self.ask() for _ in range(9)]
        for ask in asks:
            self.committed(self.snooze(ask, until_ms=until))
        with patch.object(owner_signal, "record_ask", wraps=owner_signal.record_ask) as signal:
            with patch("time.time", return_value=until / 1000):
                self.assertEqual(self.store.settle_health_due(until)["status"], "settled")
                self.assertEqual(signal.call_count, 8)
                due = int(self.sql("SELECT value FROM metadata WHERE key='health_due'")[0][0])
                self.assertGreater(due, until)
            with patch("time.time", return_value=(due + 10) / 1000):
                self.assertEqual(self.store.settle_health_due(due)["status"], "settled")
            self.assertCountEqual([call.args[2] for call in signal.call_args_list], asks)
            self.assertTrue(all(call.kwargs["wake"] for call in signal.call_args_list))
        timers = self.timers()
        self.assertEqual(len(timers), 9)
        self.assertTrue(all("woke_ms" in json.loads(value) for value in timers.values()))

    def test_woken_wait_precedes_newer_posts_and_pages_without_skips(self):
        asks = [self.ask() for _ in range(10)]
        for index, ask in enumerate(asks[:9]):
            self.committed(self.snooze(ask, until_ms=self.until - 8 + index))
        self.run_due(self.until)
        self.assertEqual(len([k for k in self.timers() if k.startswith("ask.snooze_due")]), 1)
        self.run_due(self.until + 1)
        self.assertEqual(len(self.timers()), 9)
        with patch("time.time", return_value=(self.until + 10) / 1000):
            for args in ({}, {"window": True, "releases": True}):
                first = self.for_you(**args)
                second = self.for_you(cursor=first["next_cursor"], **args)
                self.assertEqual([row["wait"]["ask_id"] for row in first["items"] + second["items"]],
                                 asks[8::-1] + [asks[9]])
                self.assertIsNone(second["next_cursor"])

    def test_answering_the_last_woken_ask_on_page_one_does_not_hide_page_two(self):
        asks = [self.ask() for _ in range(7)]
        old_cursor = self.for_you()["next_cursor"]
        self.assertIsInstance(old_cursor, int)
        self.assertEqual(self.for_you(cursor=old_cursor)["items"][0]["root_id"], asks[0])
        for ask in asks[:6]:
            self.committed(self.snooze(ask))
        with patch("time.time", return_value=(self.until + 10) / 1000):
            self.run_due(self.until)
            legacy = self.for_you(cursor=old_cursor)
            self.assertEqual([item["root_id"] for item in legacy["items"]], asks[:1])
            first = self.for_you()
            self.assertEqual([item["root_id"] for item in first["items"]], asks[5::-1])
            self.assertEqual(first["next_cursor"][:2], [-self.until, 0])
            for cursor in ([-1, 1, -1], [-1, 2, -1], [-1, False, -1], [-1, 0, 0], [-1, 0]):
                invalid = self.store.view("owner", "for_you", {"cursor": cursor})
                self.assertEqual(invalid["error"]["code"], "INVALID_ARGUMENT")
            self.post("Answered", actor="owner", reply_to=asks[0])
            second = self.for_you(cursor=first["next_cursor"])
            self.assertEqual([item["root_id"] for item in second["items"]], [asks[6]])
            self.assertIsNone(second["next_cursor"])
            # The position still works after the last wake record disappears.
            for ask in asks[1:6]:
                self.post("Answered", actor="owner", reply_to=ask)
            self.assertEqual(self.for_you(cursor=first["next_cursor"])["items"], second["items"])

    def test_paged_answers_keep_the_scoped_snoozed_list(self):
        self.committed(self.snooze(self.ask()))
        args = dict(window=True, releases=True, answer_cursor=2**62)
        page = self.for_you(**args, workspace_id="w1")
        self.assertEqual(page["snoozed"], self.for_you(workspace_id="w1")["snoozed"])
        self.assertEqual(self.for_you(**args, exclude_workspace_id="w1")["snoozed"], {"count": 0, "items": []})
        self.assertIn("answers", page)
        self.assertNotIn("items", page)

        self.ask()
        for options in ({}, args):
            both = self.for_you(**options, workspace_ids=["w2", "w1"])
            self.assertEqual(both["snoozed"], page["snoozed"])
            self.assertEqual(both["counts"], {"w1": 1, "w2": 0})
            self.assertEqual(self.for_you(**options, workspace_ids=["w2"])["snoozed"]["count"], 0)

    def test_snoozed_previews_fit_the_remaining_summary_bytes_and_keep_the_total(self):
        with closing(storage._connect(self.path)[0]) as db, db:
            db.execute("UPDATE topics SET title=? WHERE id='t1'", ("\\" * 1024,))
        asks = [self.ask(body="🌲" * 160) for _ in range(50)]
        for ask in asks:
            self.committed(self.snooze(ask))
        for _ in range(6):
            self.ask()
        page = self.for_you(window=True, releases=True)
        self.assertLessEqual(self.json_size(page), LIMITS["summary_utf8_bytes"])
        section = page["snoozed"]
        self.assertEqual(section["count"], 50)
        self.assertGreater(len(section["items"]), 0)
        self.assertEqual([row["message_id"] for row in section["items"]], asks[:len(section["items"])])

    def test_agent_old_ask_filter_leaves_queue_builder_and_retirement_rules_unfiltered(self):
        ask = self.ask(asked=["owner", "agent-b"])
        self.committed(self.snooze(ask, until_ms=self.until + DAY))
        def old():
            return self.store.view("agent-a", "old_asks", {"recipients": ["owner"]})["items"]
        with patch("time.time", return_value=(self.until + 1000) / 1000):
            self.assertEqual(old(), [])
            with closing(storage._connect(self.path)[0]) as db:
                self.assertTrue(queue_wake._waiting_for_reply(self.store, db, "w1", "owner", "agent-a"))
                work = dict(entered_ms=0, state_ms=0, state="active", stage_id="build", workspace_id="w1", topic_id="t1")
                with patch.object(builder_wake, "role_holders", return_value=["owner"]):
                    self.assertTrue(builder_wake._held(self.store, db, "agent-a", work))
                handoff = self.store._retiring_asks(db, "owner", "agent-b", "agent-a")
                self.assertIn(ask, [row["id"] for row in handoff])
            self.undo(ask)
            self.assertEqual([item["message_id"] for item in old()], [ask])

    def test_visible_section_is_ordered_scoped_and_has_current_words(self):
        first = self.ask()
        second = self.ask()
        self.committed(self.snooze(first, until_ms=self.until + 5))
        self.committed(self.snooze(second))
        page = self.for_you(workspace_id="w1")["snoozed"]
        self.assertEqual(page["count"], 2)
        self.assertEqual([row["message_id"] for row in page["items"]], [second, first])
        self.assertEqual(page["items"][0], dict(message_id=second, topic_id="t1", workspace_id="w1",
                         topic_title="Topic", asked_by="agent-a", line="Question to keep unchanged?", until_ms=self.until))
        self.assertEqual(self.for_you(exclude_workspace_id="w1")["snoozed"]["count"], 0)

    def test_an_answer_clears_only_the_reader_but_withdrawal_clears_everyone(self):
        self.member("other-reader", True)
        ask = self.ask(asked=["owner", "other-reader"])
        for person in ("owner", "other-reader"):
            self.committed(self.snooze(ask, person))
        self.post("Done", actor="owner", reply_to=ask)
        self.assertEqual(len(self.timers()), 2)
        self.assertEqual(self.for_you("other-reader")["snoozed"]["count"], 1)
        self.committed(self.command("message.withdraw", target={"message_id": ask}, actor="agent-a"))
        self.assertEqual(self.timers(), {})

    def test_read_cost_is_one_indexed_timer_range_per_batch(self):
        self.ask()
        self.committed(self.snooze(self.ask()))
        connect = storage._connect
        sql = []
        def trace(*args, **kwargs):
            db, facts = connect(*args, **kwargs)
            db.set_trace_callback(sql.append)
            return db, facts
        with patch.object(storage, "_connect", side_effect=trace):
            for view, args in (("workspace_counts", {"workspace_ids": ["w1"]}), ("for_you", {})):
                sql.clear()
                self.view(view, **args)
                ranges = [s for s in sql if "ask.snooze.v1:owner:" in s and "key>=" in s]
                self.assertEqual(len(ranges), 1, ranges)
                with closing(connect(self.path)[0]) as db:
                    plan = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + ranges[0])]
                    self.assertTrue(any("SEARCH metadata" in item and "key>?" in item for item in plan), plan)
                    self.assertFalse(any("SCAN metadata" in item for item in plan), plan)


class SnoozeBlocker(blocking.BlockingCase):
    ask = questions.QuestionResolution932.ask

    def test_hiding_a_blocker_preserves_the_underlying_hold(self):
        self.build_topic("piece-work")
        piece = self.committed(self.start(topic="piece-work"))["piece_id"]
        ask = self.ask(blocks={"kind": "piece", "ref": piece})
        self.assertEqual(self.blocking()[0][0], ask)
        self.committed(self.command("ask.snooze", {"until_ms": _now_ms() + DAY}, {"message_id": ask}))
        self.assertEqual(self.blocking(), [])
        self.assertNotEqual(self.light()["light"]["light"], "waiting")
        self.assertEqual(self.held(piece)[0][0], ask)
        self.committed(self.command("ask.unsnooze", {}, {"message_id": ask}))
        self.assertEqual(self.blocking()[0][0], ask)


class SnoozeCLI(verbs.AgentVerbCase):
    ask = questions.QuestionResolution932.ask

    def test_topics_and_read_name_the_reader_and_format_local_time(self):
        ask = self.ask()
        until = _now_ms() + DAY
        result = self.command("ask.snooze", {"until_ms": until}, {"message_id": ask})
        self.committed(result)
        expected = "snoozed by owner until " + time.strftime("%a %b %-d %-I:%M %p", time.localtime(until / 1000))
        for command in (("topics", "w1"), ("read", "t1")):
            code, out, err = self.run_cli(*command)
            self.assertEqual(code, 0, err)
            self.assertIn(expected, out)
