from __future__ import annotations

import time
from unittest.mock import patch

from aim_next import owner_signal
from aim_next.contract import Refusal
import test_wiki_cadence_1132 as cadence
from test_schedule_timing import utc_ms
import test_wiki_completion_1604 as completion


class MissedCase(completion.ScheduledWikiCase):
    trace_renew = cadence.WikiCadenceCase.trace_renew

    def pending(self):
        return self.sql("SELECT message_id FROM deliveries WHERE recipient_id='agent-a' AND state='pending'")

    def missed(self):
        self.wake(14)
        self.renew("2026-12-14T15:43:00Z")
        return self.one_ask()

    def test_starts_deadline_uses_actual_tell_and_creates_one_snoozable_owner_ask(self):
        tell = self.wake(14)
        self.assertEqual(tell["deadline_ms"], utc_ms("2026-12-14T15:42:00Z"))
        self.renew("2026-12-14T15:41:59Z")
        self.assertEqual(self.asks(), [])
        with patch.object(owner_signal, "record_ask", wraps=owner_signal.record_ask) as signal:
            self.renew("2026-12-14T15:42:00Z")
            self.renew("2026-12-14T16:42:00Z")
            mid = self.one_ask()
            self.assertEqual(signal.call_count, 1)
            self.assertEqual(signal.call_args.args[1:5], ("t1", mid, "theseus", ["owner"]))
        wait = self.wait(mid)
        self.assertEqual(wait["text"], "**Tide records didn't finish.**")
        self.assertEqual(wait["options"], ["Retry", "Skip this run"])
        self.assertEqual(wait["default"], "Retry")
        self.assertEqual([r["root_id"] for r in self.store.view("owner", "for_you", {})["items"]], [mid])
        self.committed(self.command("ask.snooze", {"until_ms": int(time.time() * 1000) + 3600000},
                                    {"message_id": mid}))
        self.assertTrue(self.source({"kind": "message", "id": mid}, actor="owner")["question"]["snoozed"])

    def test_skip_settles_without_waking_subscribed_keeper(self):
        mid = self.missed()
        before = self.pending()
        self.committed(self.choose(mid, 1, 1))
        self.assertEqual(self.pending(), before)
        self.assertEqual(self.store.view("owner", "for_you", {})["items"], [])

    def test_retry_sends_one_tell_even_on_replay(self):
        mid = self.missed()
        before = self.pending()
        self.rejected(self.choose(mid, 2, 0), "REVISION_CONFLICT")
        for _ in range(2):
            self.committed(self.command("message.choose", {"ordinal": 0}, {"message_id": mid},
                                        {"message_revision": 1}, op="retry-once"))
        self.rejected(self.choose(mid, 1, 0), "QUESTION_NOT_WAITING")
        tell = self.records(self.wiki)["keeper_tell"]
        self.assertNotIn("scheduled", tell)
        self.assertCountEqual(self.pending(), before + [(tell["message_id"],)])
        self.assertNotIn("deadline_ms", tell)
        self.assertEqual(self.store.view("owner", "for_you", {})["items"], [])

    def test_ready_by_keeps_original_deadline_across_advance_and_schedule_edit(self):
        with self.clock("2026-12-13T21:00:00Z"):
            self.update(self.wiki, schedule={"at": "15:00", "timezone": "UTC", "aim": "ready"})
        self.renew("2026-12-14T14:49:00Z")
        record = self.records(self.wiki)
        self.assertEqual(record["ready_by_ms"], utc_ms("2026-12-15T15:00:00Z"))
        self.assertEqual(record["keeper_tell"]["deadline_ms"], utc_ms("2026-12-14T15:00:00Z"))
        with self.clock("2026-12-14T14:50:00Z"):
            self.update(self.wiki, schedule={"at": "18:00", "timezone": "UTC", "aim": "start"})
        self.renew("2026-12-14T14:59:59Z")
        self.assertEqual(self.asks(), [])
        self.renew("2026-12-14T15:00:01Z")
        mid = self.one_ask()
        self.renew("2026-12-14T18:00:00Z")
        self.assertEqual(self.records(self.wiki)["keeper_tell"], record["keeper_tell"])
        self.assertEqual(self.asks(), [mid])
        before = self.pending()
        self.assertIn((record["keeper_tell"]["message_id"],), before)
        self.committed(self.choose(mid, 1, 0))
        self.assertEqual(self.pending(), before)
        self.assertEqual(self.records(self.wiki)["keeper_tell"], record["keeper_tell"])

    def test_late_ready_wake_gets_time_to_finish_and_unread_tell_keeps_its_deadline(self):
        with self.clock("2026-12-13T21:00:00Z"):
            self.update(self.wiki, schedule={"at": "15:00", "timezone": "UTC", "aim": "ready"})
        self.renew("2026-12-14T15:05:00Z")
        self.assertEqual(self.asks(), [])
        tell = self.records(self.wiki)["keeper_tell"]
        self.assertEqual(tell["deadline_ms"], utc_ms("2026-12-14T17:05:00Z"))
        self.renew("2026-12-14T17:04:59Z")
        self.assertEqual(self.asks(), [])
        # Even a tick beyond the next slot cannot grant time to an older unread Tell.
        self.renew("2026-12-15T15:05:00Z")
        self.assertEqual(self.records(self.wiki)["keeper_tell"], tell)
        self.one_ask()

    def test_research_agent_clear_schedule_edit_and_restore_preserve_next_slot(self):
        def researcher(agent):
            self.committed(self.command("knowledge.research_agent", {"agent_id": agent}, {"workspace_id": "w1"}))

        with self.clock("2026-12-13T21:00:00Z"):
            researcher("agent-a")
            self.update(self.wiki, keeper_id=None, cadence="daily")
            self.read_tell(self.records(self.wiki)["keeper_tell"]["message_id"])
        self.assertTrue(self.wake(14)["scheduled"])
        with self.clock("2026-12-14T14:00:00Z"):
            researcher(None)
            self.update(self.wiki, schedule={"at": "18:00", "timezone": "UTC", "aim": "start"})
            researcher("agent-a")
        self.renew("2026-12-14T15:42:00Z")
        self.one_ask()
        self.assertEqual(self.schedule(self.wiki)["next_due_ms"], utc_ms("2026-12-14T18:00:00Z"))

    def test_outcome_researcher_change_clears_miss_without_credit_or_wake(self):
        self.participation("agent-b", True)
        with self.clock("2026-12-13T21:00:00Z"):
            self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-a"}, {"workspace_id": "w1"}))
            self.update(self.wiki, keeper_id=None, cadence="daily")
            self.read_tell(self.records(self.wiki)["keeper_tell"]["message_id"])
        mid = self.missed()
        plan = self.schedule(self.wiki)
        deliveries = "SELECT id FROM deliveries WHERE recipient_id IN ('agent-a','agent-b') ORDER BY id"
        before = self.sql(deliveries)
        with self.clock("2026-12-14T16:00:00Z"):
            self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-b"}, {"workspace_id": "w1"}))
            self.rejected(self.command("wiki.ran", {}, self.wiki, actor="agent-a"), "FORBIDDEN")
            self.assertEqual(self.wait(mid)["default"], "Retry")
            for _ in range(2):
                self.committed(self.command("wiki.ran", {}, self.wiki, actor="agent-b"))
                self.assertEqual(self.source({"kind": "message", "id": mid})["question"]["state"], "withdrawn")
        self.assertEqual(self.store.view("owner", "for_you", {})["items"], [])
        self.rejected(self.choose(mid, 1, 0), "QUESTION_NOT_WAITING")
        self.assertEqual(self.asks(), [mid])
        self.assertEqual(self.schedule(self.wiki), plan)
        self.assertEqual(self.sql(deliveries), before)

    def test_deadline_without_a_future_slot_repairs_the_plan_without_an_extra_tell(self):
        tell = self.wake(14)
        self.sql("UPDATE metadata SET value=json_remove(value,'$.next_due_ms') WHERE key=?",
                 ("wiki-keeper-schedule:" + self.wiki["wiki_id"],))
        self.renew("2026-12-14T15:42:00Z")
        self.one_ask()
        self.assertEqual(self.records(self.wiki)["keeper_tell"], dict(tell, read=True))
        self.assertEqual(self.schedule(self.wiki)["next_due_ms"], utc_ms("2026-12-15T11:00:00Z"))

    def test_verified_byline_is_never_a_recipient(self):
        self.missed()
        for view in ("capabilities", "actors"):
            result = self.store.view("owner", view, {})
            self.assertEqual(result["notice_author"], {"id": "theseus", "name": "Theseus"})
            self.assertNotIn("theseus", [item["id"] for item in result.get("items", [])])
        self.assertNotIn("notice_author", self.store.view("owner", "actors", {"kind": "agent"}))

    def test_member_using_the_system_id_is_not_a_notice_author(self):
        self.sql("INSERT INTO actors(id,kind,name,enabled) VALUES ('theseus','human','Other member',1)")
        self.renew("2026-12-14T15:42:00Z")
        self.assertFalse(self.asks())
        for view in ("capabilities", "actors"):
            self.assertNotIn("notice_author", self.store.view("owner", view, {}))

    def test_early_finish_cancels_deadline_and_late_finish_withdraws_only_the_miss(self):
        self.wake(14)
        self.committed(self.ran(14))
        ready = self.one_ask()
        self.renew("2026-12-14T16:00:00Z")
        self.assertEqual(self.asks(), [ready])
        self.wake(15)
        self.renew("2026-12-15T16:00:00Z")
        _, missed = self.asks()
        self.committed(self.command("ask.snooze", {"until_ms": int(time.time() * 1000) + 3600000},
                                    {"message_id": missed}))
        self.committed(self.ran(15, end="16:10"))
        self.assertEqual(self.asks(), [ready, missed])
        self.assertEqual(self.wait(ready)["revision"], 2)
        source = self.source({"kind": "message", "id": missed})
        self.assertEqual(source["question"]["state"], "withdrawn")
        self.assertEqual(source["withdrawal"]["by"], "theseus")
        self.rejected(self.choose(missed, 1, 0), "QUESTION_NOT_WAITING")
        self.assertEqual([r["root_id"] for r in self.store.view("owner", "for_you", {})["items"]], [ready])

    def test_late_finish_rolls_back_with_failed_completion(self):
        mid = self.missed()
        with patch("aim_next.wiki_done.count", side_effect=Refusal("FORBIDDEN", "Fixture")):
            self.rejected(self.ran(14, end="16:10"), "FORBIDDEN")
        self.assertEqual(self.wait(mid)["default"], "Retry")
        self.assertFalse(self.source({"kind": "message", "id": mid})["withdrawal"])
        self.committed(self.ran(14, end="16:11"))
        self.assertTrue(self.source({"kind": "message", "id": mid})["withdrawal"])

    def test_replaced_tell_withdraws_open_miss_and_new_run_can_miss(self):
        old = self.missed()
        self.wake(15)
        self.rejected(self.choose(old, 1, 0), "QUESTION_NOT_WAITING")
        self.renew("2026-12-15T16:00:00Z")
        self.assertEqual(len(self.asks()), 2)
        self.assertEqual(self.wait(self.asks()[-1])["default"], "Retry")

    def test_disabled_keeper_or_bad_recipient_does_not_consume_retry(self):
        mid = self.missed()
        self.rejected(self.command("message.choose", {"ordinal": 0}, {"message_id": mid},
                                   {"message_revision": 1}, actor="agent-a"), "NOT_ASKED")
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        self.rejected(self.choose(mid, 1, 0), "REVISION_CONFLICT")
        self.assertEqual(self.wait(mid)["default"], "Retry")
        self.assertFalse(self.sql("SELECT id FROM messages WHERE reply_to=?", (mid,)))
        self.committed(self.choose(mid, 1, 1))

    def test_missing_access_and_manual_tells_never_raise_a_miss(self):
        self.wake(14)
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        self.renew("2026-12-14T16:00:00Z")
        self.assertEqual(self.asks(), [])
        self.sql("UPDATE actors SET enabled=1 WHERE id='agent-a'")
        self.wake(15)
        with self.clock("2026-12-15T14:00:00Z"):
            self.committed(self.command("wiki.tell_keeper", {"ask_again": True}, self.wiki))
        self.renew("2026-12-15T16:00:00Z")
        self.assertEqual(self.asks(), [])

    def test_keeps_retry_preserves_public_tell_contract(self):
        with self.clock("2026-12-13T21:00:00Z"):
            self.update(self.wiki, cadence="paused")
            self.wiki = self.create("keeps")
        mid = self.missed()
        self.rejected(self.command("wiki.tell_keeper", {"ask_again": True}, self.wiki), "INVALID_ARGUMENT")
        self.committed(self.choose(mid, 1, 0))
        self.assertNotIn("scheduled", self.records(self.wiki)["keeper_tell"])

    def test_unrelated_ask_with_same_choices_is_only_an_answer(self):
        self.wake(14)
        question = dict(actor_id="owner", text="Try another route?", options=["Retry", "Skip this run"],
                        default="Retry", reason=None)
        message = self.committed(self.command("message.post", {
            "body": question["text"], "intent": "ask", "addressees": ["owner"],
            "ask_wait": dict(root_id=None, cover_revision=0, questions=[question]),
        }, {"topic_id": "t1"}, actor="agent-a"))
        original = self.records(self.wiki)["keeper_tell"]
        self.committed(self.choose(message["message_id"], 1, 0))
        self.assertEqual(self.records(self.wiki)["keeper_tell"], original)

    def test_indexed_deadline_and_idempotence_lookup_with_long_history(self):
        self.wake(14)
        self.sql("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000) "
                 "INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id) "
                 "SELECT 'm-past-'||i,'t1','theseus','Old notice','[]','[]','[]','past-'||i FROM n")
        idle = self.trace_renew("2026-12-14T15:41:00Z")
        self.assertEqual([q for q in idle if "wiki-keeper-" in q or "knowledge_wikis" in q],
                         ["SELECT value FROM metadata WHERE key='wiki-keeper-next-due'"])
        due = self.trace_renew("2026-12-14T15:43:00Z")
        self.one_ask()
        for prefix in ("SELECT key,value FROM metadata WHERE key>='wiki-keeper-due:",
                       "SELECT 1 FROM messages WHERE author_id='theseus' AND operation_id='wiki-missed:"):
            query, = [q for q in due if q.startswith(prefix)]
            plan = self.sql("EXPLAIN QUERY PLAN " + query)
            self.assertTrue(all("SEARCH " in row[-1] for row in plan), plan)

    def test_handoff_and_pause_retire_the_old_run_without_retargeting(self):
        self.participation("agent-b", True)
        mid = self.missed()
        with self.clock("2026-12-14T16:05:00Z"):
            self.update(self.wiki, keeper_id="agent-b")
        self.rejected(self.choose(mid, 1, 0), "QUESTION_NOT_WAITING")
        tell = self.records(self.wiki)["keeper_tell"]
        self.assertEqual(tell["keeper_id"], "agent-b")
        self.read_tell(tell["message_id"], actor="agent-b")
        self.renew("2026-12-15T12:00:00Z")
        self.renew("2026-12-15T15:00:00Z")
        _, other = self.asks()
        self.update(self.wiki, cadence="paused")
        self.assertFalse(self.store.view("owner", "for_you", {})["items"])
        self.rejected(self.choose(other, 1, 0), "QUESTION_NOT_WAITING")

    def test_stale_choice_closes_without_retry(self):
        mid = self.missed()
        before = self.pending()
        self.committed(self.command("message.close_stale", {"generation": 0}, {"message_id": mid},
                                    {"message_revision": 1}))
        self.assertEqual(before, self.pending())
        self.rejected(self.choose(mid, 1, 0), "QUESTION_NOT_WAITING")

    def test_refusal_mid_publication_does_not_stall_runner_or_leave_half_an_ask(self):
        self.wake(14)
        with patch.object(owner_signal, "record_ask", side_effect=Refusal("FORBIDDEN", "Fixture")):
            self.renew("2026-12-14T16:00:00Z")
        self.renew("2026-12-14T16:01:00Z")
        self.assertFalse(self.asks())
        self.assertFalse(self.store.view("owner", "for_you", {})["items"])
        self.wake(15)
        self.renew("2026-12-15T16:00:00Z")
        self.one_ask()

    def test_wiki_name_is_literal_and_stays_within_brief_limit(self):
        self.update(self.wiki, name="Tides " + "A-B-" * 120)
        mid = self.missed()
        body = self.source({"kind": "message", "id": mid})["body"]
        self.assertLessEqual(len(body), 600)
        self.assertTrue(body.startswith(r"**Tides A\-B\-"))
        self.assertTrue(body.endswith("… didn't finish.**"))
