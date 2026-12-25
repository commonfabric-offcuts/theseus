from __future__ import annotations

from contextlib import contextmanager
import json
import sqlite3
from unittest.mock import patch

import test_agent_cli
from test_schedule_timing import utc_ms
from aim_next import store as store_module


class WikiCadenceCase(test_agent_cli.AgentCLIBase):
    def setUp(self):
        super().setUp()
        self.participation("agent-a", True)
        self.participation("agent-b", True)

    @contextmanager
    def clock(self, when):
        now = utc_ms(when)
        with patch("aim_next.delivery._now_ms", return_value=now), \
             patch("aim_next.conversation._now_ms", return_value=now), \
             patch("aim_next.wiki_records._now_ms", return_value=now):
            yield

    def create(self, purpose="keeps", **settings):
        args = dict(name="Tide records", purpose=purpose, keeper_id="agent-a", **settings)
        return {"wiki_id": self.committed(self.command("wiki.create", args, {"topic_id": "t1"}))["wiki_id"]}

    def update(self, wiki, **settings):
        version = self.store.view("owner", "knowledge_wiki", wiki)["topic_revision"]
        return self.committed(self.command("wiki.update", settings, wiki, {"topic_revision": version}))

    def header(self, wiki):
        return self.store.view("owner", "knowledge_research", wiki)["header"]

    def records(self, wiki):
        return self.store.view("owner", "knowledge_wiki", wiki)["wiki"]

    def schedule(self, wiki):
        rows = self.sql("SELECT value FROM metadata WHERE key=?", ("wiki-keeper-schedule:" + wiki["wiki_id"],))
        return json.loads(rows[0][0]) if rows else {}

    def renew(self, when):
        with self.clock(when), self.store.runner_guard("wiki-cadence-test") as guard:
            runner = self.store.acquire_runner(guard, lease_ms=1000)
            self.assertEqual(runner["status"], "acquired")
            result = self.store.renew_runner(guard, runner["runner_token"], lease_ms=1000)
            self.assertEqual(result["status"], "renewed")

    def tells(self, wiki):
        return self.sql(
            "SELECT m.id,m.sent_ms FROM messages m "
            "JOIN message_data_subjects s ON s.message_id=m.id AND s.kind='wiki' "
            "WHERE s.ref=? AND m.author_id='theseus' ORDER BY m.seq",
            (wiki["wiki_id"],),
        )

    def read_tell(self, message, actor="agent-a"):
        self.source({"kind": "message", "id": message}, actor=actor)

    def test_nightly_dst_rollout_and_only_keeper_wakes(self):
        with self.clock("2026-03-07T23:00:00Z"):
            wiki = self.create()
        self.assertEqual(self.records(wiki)["cadence"], "nightly")
        self.renew("2026-03-07T23:00:00Z")
        self.assertEqual(self.tells(wiki), [])
        self.assertEqual(self.schedule(wiki)["next_due_ms"], utc_ms("2026-03-08T10:00:00Z"))
        self.renew("2026-03-08T09:59:59Z")
        self.assertEqual(self.tells(wiki), [])
        self.renew("2026-03-08T10:00:00Z")
        [(message, sent)] = self.tells(wiki)
        self.assertEqual(sent, utc_ms("2026-03-08T10:00:00Z"))
        self.assertEqual(self.sql("SELECT body,intent FROM messages WHERE id=?", (message,)),
                         [("Please look after the wiki **Tide records**.", "tell")])
        self.assertEqual(self.sql("SELECT recipient_id,state FROM deliveries WHERE message_id=?", (message,)),
                         [("agent-a", "pending")])
        owner_messages = self.store.view("owner", "topic_messages", {"topic_id": "t1"})["items"]
        self.assertFalse(next(item for item in owner_messages if item["id"] == message)["unread"])

    def test_unread_slot_crashed_run_and_downtime_coalescing(self):
        with self.clock("2026-12-14T20:00:00Z"):
            wiki = self.create()
            manual = self.committed(self.command("wiki.tell_keeper", {}, wiki))["keeper_tell"]
        self.renew("2026-12-14T20:01:00Z")
        self.read_tell(manual["message_id"], actor="agent-b")
        self.renew("2026-12-15T11:00:00Z")
        self.assertEqual(self.tells(wiki), [])
        self.assertFalse(self.records(wiki)["keeper_tell"]["read"])
        self.read_tell(manual["message_id"])
        self.assertIsNone(self.records(wiki)["last_run_ms"])
        self.renew("2026-12-19T21:00:00Z")
        [(recovery, sent)] = self.tells(wiki)
        self.assertEqual(sent, utc_ms("2026-12-19T21:00:00Z"))
        self.assertEqual(self.schedule(wiki)["next_due_ms"], utc_ms("2026-12-20T11:00:00Z"))
        self.read_tell(recovery)
        self.renew("2026-12-19T21:00:01Z")
        self.assertEqual(len(self.tells(wiki)), 1)
        self.renew("2026-12-20T11:00:00Z")
        self.assertEqual(len(self.tells(wiki)), 2)
        self.assertIsNone(self.records(wiki)["last_run_ms"])

    def test_unsent_unread_tell_does_not_stop_scheduled_wakes(self):
        with self.clock("2026-12-14T20:00:00Z"):
            wiki = self.create()
            tell = self.committed(self.command("wiki.tell_keeper", {}, wiki))["keeper_tell"]
            removed = self.committed(self.command("message.unsend", {}, {"message_id": tell["message_id"]}))
        self.assertTrue(removed["changed"])
        self.assertIsNone(self.records(wiki)["keeper_tell"])
        self.renew("2026-12-14T20:01:00Z")
        self.renew("2026-12-15T11:00:00Z")
        self.assertEqual(len(self.tells(wiki)), 1)

    def test_explicit_keeper_change_keeps_the_same_effective_keepers_slot(self):
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-a"}, {"workspace_id": "w1"}))
        with self.clock("2026-12-14T20:00:00Z"):
            wiki = self.create("learns", cadence="weekly")
            tell = self.committed(self.command("wiki.tell_keeper", {}, wiki))["keeper_tell"]
        with self.clock("2026-12-16T20:00:00Z"):
            self.update(wiki, keeper_id=None)
        self.assertEqual(self.header(wiki)["keeper_tell"], dict(tell, read=False))
        self.assertEqual(self.header(wiki)["next_due_ms"], utc_ms("2026-12-21T11:00:00Z"))

    def test_legacy_weekly_pause_before_registration_keeps_the_first_tell_weekday(self):
        with self.clock("2026-12-14T10:00:00Z"):
            wiki = self.create("learns", cadence="weekly")
            self.committed(self.command("wiki.tell_keeper", {}, wiki))
        with sqlite3.connect(self.path) as db:
            db.execute("DELETE FROM metadata WHERE key LIKE 'wiki-keeper-schedule:%' OR key LIKE 'wiki-keeper-due:%'")
        with self.clock("2026-12-14T10:15:00Z"):
            self.update(wiki, cadence="paused")
            self.update(wiki, resume_cadence=True)
        self.assertEqual(self.header(wiki)["next_due_ms"], utc_ms("2026-12-21T11:00:00Z"))
        with self.clock("2026-12-15T20:00:00Z"):
            self.update(wiki, cadence="paused")
        with self.clock("2026-12-16T20:00:00Z"):
            self.update(wiki, resume_cadence=True)
        self.assertEqual(self.header(wiki)["next_due_ms"], utc_ms("2026-12-21T11:00:00Z"))

    def test_clock_rollback_does_not_republish_a_slot_or_fail_renewal(self):
        with self.clock("2026-12-14T20:00:00Z"):
            wiki = self.create()
        self.renew("2026-12-14T20:01:00Z")
        self.renew("2026-12-15T11:00:00Z")
        [(message, _)] = self.tells(wiki)
        self.read_tell(message)
        with self.clock("2026-12-15T10:59:00Z"):
            self.update(wiki, cadence="on_request")
            self.update(wiki, cadence="nightly")
        self.renew("2026-12-15T11:00:02Z")
        self.assertEqual(len(self.tells(wiki)), 1)
        self.assertEqual(self.schedule(wiki)["next_due_ms"], utc_ms("2026-12-16T11:00:00Z"))

    def test_weekly_uses_tell_weekday_and_keeps_it_through_pause_and_dst(self):
        with self.clock("2026-02-28T20:00:00Z"):
            wiki = self.create("learns", cadence="weekly", defer_keeper_tell=True)
        # Starting questions are saved the next morning, before 3 AM.
        with self.clock("2026-03-01T09:00:00Z"):
            tell = self.committed(self.command("wiki.tell_keeper", {"finish_setup": True}, wiki))["keeper_tell"]
        self.read_tell(tell["message_id"])
        self.renew("2026-03-01T11:00:00Z")
        self.assertEqual(self.tells(wiki), [])
        self.assertEqual(self.header(wiki)["next_due_ms"], utc_ms("2026-03-08T10:00:00Z"))
        with self.clock("2026-03-06T18:00:00Z"):
            self.update(wiki, cadence="paused")
        paused = self.header(wiki)
        self.assertEqual(paused["paused_ms"], utc_ms("2026-03-06T18:00:00Z"))
        self.assertIsNone(paused["next_due_ms"])
        self.renew("2026-03-08T10:00:00Z")
        self.assertEqual(self.tells(wiki), [])
        with self.clock("2026-03-10T12:00:00Z"):
            self.update(wiki, resume_cadence=True)
        resumed = self.header(wiki)
        self.assertEqual(resumed["cadence"], "weekly")
        self.assertIsNone(resumed["paused_ms"])
        self.assertEqual(resumed["next_due_ms"], utc_ms("2026-03-15T10:00:00Z"))
        self.renew("2026-03-15T10:00:00Z")
        [(message, _)] = self.tells(wiki)
        self.assertEqual(self.sql("SELECT body FROM messages WHERE id=?", (message,)),
                         [("Please work on **Tide records**: answer each open question on its Home page in plain English, then record the run.",)])

    def test_legacy_wikis_seed_without_replaying_the_release_slot(self):
        legacy = self.create()
        paused = self.create(cadence="paused")
        on_request = self.create(cadence="on_request")
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE knowledge_wikis SET cadence=NULL WHERE id=?", (legacy["wiki_id"],))
            db.execute("DELETE FROM metadata WHERE key LIKE 'wiki-keeper-schedule:%' OR key LIKE 'wiki-keeper-due:%'")
        self.renew("2026-11-01T11:00:00Z")
        self.assertEqual(self.tells(legacy), [])
        self.assertEqual(self.schedule(legacy)["cadence"], "nightly")
        self.assertEqual(self.schedule(legacy)["next_due_ms"], utc_ms("2026-11-02T11:00:00Z"))
        self.assertEqual(self.schedule(paused), {})
        self.assertEqual(self.schedule(on_request), {})
        self.renew("2026-11-02T11:00:00Z")
        self.assertEqual(len(self.tells(legacy)), 1)
        self.assertEqual(self.tells(paused), [])
        self.assertEqual(self.tells(on_request), [])
        with self.clock("2026-11-02T13:00:00Z"):
            self.update(paused, resume_cadence=True)
            self.update(on_request, cadence="paused")
            self.update(on_request, resume_cadence=True)
        self.assertEqual(self.records(paused)["cadence"], "nightly")
        self.assertEqual(self.records(on_request)["cadence"], "on_request")
        self.assertEqual(self.schedule(on_request), {})

    def test_archive_removes_a_wake_and_restore_keeps_the_weekday(self):
        with self.clock("2026-12-14T20:00:00Z"):
            wiki = self.create("learns", cadence="weekly")
        self.renew("2026-12-14T20:01:00Z")
        with self.clock("2026-12-15T13:00:00Z"):
            version = self.store.view("owner", "knowledge_wiki", wiki)["topic_revision"]
            archived = self.committed(self.command("wiki.archive", {}, wiki, {"topic_revision": version},
                                                   op="archive-cadence"))
        self.assertNotIn("next_due_ms", self.schedule(wiki))
        self.renew("2026-12-21T11:00:00Z")
        self.assertEqual(self.tells(wiki), [])
        with self.clock("2026-12-22T11:00:00Z"):
            self.committed(self.command("wiki.restore", {}, dict(wiki, operation_id="archive-cadence"),
                                        {"topic_revision": archived["topic_revision"]}))
        self.assertEqual(self.header(wiki)["next_due_ms"], utc_ms("2026-12-28T11:00:00Z"))
        self.renew("2026-12-28T11:00:00Z")
        self.assertEqual(len(self.tells(wiki)), 1)

    def trace_renew(self, when):
        sql = []
        connect = store_module._connect

        def traced(*args, **kwargs):
            db, settings = connect(*args, **kwargs)
            db.set_trace_callback(sql.append)
            return db, settings

        with patch.object(store_module, "_connect", new=traced):
            self.renew(when)
        return sql

    def test_idle_renewal_reads_one_indexed_deadline(self):
        with self.clock("2026-12-14T20:00:00Z"):
            self.create()
        self.renew("2026-12-14T20:01:00Z")
        sql = self.trace_renew("2026-12-14T20:02:00Z")
        cadence_sql = [stmt for stmt in sql if "wiki-keeper-" in stmt or "knowledge_wikis" in stmt]
        self.assertEqual(cadence_sql, ["SELECT value FROM metadata WHERE key='wiki-keeper-next-due'"])
        self.assertIn("SEARCH metadata USING INDEX", self.sql("EXPLAIN QUERY PLAN " + cadence_sql[0])[0][-1])

    def test_registration_and_due_processing_are_bounded_and_indexed(self):
        with self.clock("2026-12-14T20:00:00Z"):
            wikis = [self.create() for _ in range(21)]
        with sqlite3.connect(self.path) as db:
            db.execute("DELETE FROM metadata WHERE key LIKE 'wiki-keeper-schedule:%' OR key LIKE 'wiki-keeper-due:%'")

        seed_sql = self.trace_renew("2026-12-14T20:01:00Z")
        self.assertEqual(sum(bool(self.schedule(wiki)) for wiki in wikis), 20)
        self.renew("2026-12-14T20:01:01Z")
        self.assertTrue(all(self.schedule(wiki) for wiki in wikis))
        self.assertEqual(sum(len(self.tells(wiki)) for wiki in wikis), 0)

        due_sql = self.trace_renew("2026-12-15T11:00:00Z")
        self.assertEqual(sum(len(self.tells(wiki)) for wiki in wikis), 20)
        self.renew("2026-12-15T11:00:01Z")
        self.assertTrue(all(len(self.tells(wiki)) == 1 for wiki in wikis))

        seed_query, = [query for query in seed_sql if "AS schedule FROM knowledge_wikis" in query]
        # Renewal also checks other indexed metadata queues.
        due_query, = [query for query in due_sql
                      if query.startswith("SELECT key,value FROM metadata WHERE key>='wiki-keeper-due:")]
        tell_query = next(query for query in due_sql if "AS removed FROM metadata" in query)
        operation_query = next(query for query in due_sql if "FROM messages WHERE author_id=" in query
                               and "wiki-cadence:" in query)
        for query in (seed_query, due_query, tell_query, operation_query):
            plan = self.sql("EXPLAIN QUERY PLAN " + query)
            self.assertTrue(all("SEARCH " in step[-1] for step in plan), plan)

    def test_schedule_defaults_and_legacy_weekday_readback(self):
        with self.clock("2026-12-14T09:00:00Z"):
            nightly = self.create()
            daily = self.create("learns", cadence="daily")
            weekly = self.create("learns", cadence="weekly")
            unscheduled = self.create("learns")
        default = {"at": "03:00", "timezone": "America/Los_Angeles", "aim": "start"}
        for wiki in (nightly, daily):
            self.assertEqual(self.records(wiki)["schedule"], default)
            self.assertEqual(self.records(wiki)["next_due_ms"], utc_ms("2026-12-14T11:00:00Z"))
            self.assertIsNone(self.records(wiki)["ready_by_ms"])
        self.assertEqual(self.schedule(weekly)["weekday"], 1)
        self.assertEqual(self.header(weekly)["schedule"], dict(default, days=[1]))
        self.assertFalse(self.records(weekly)["schedule_explicit"])
        with self.clock("2026-12-14T09:00:00Z"):
            explicit = self.create("learns", cadence="weekly", schedule=dict(default, days=[1]))
        self.assertEqual(self.records(explicit)["schedule"], self.records(weekly)["schedule"])
        self.assertTrue(self.records(explicit)["schedule_explicit"])
        self.assertEqual(self.records(weekly)["next_due_ms"], utc_ms("2026-12-21T11:00:00Z"))
        self.assertIsNone(self.header(unscheduled)["schedule"])
        self.assertIsNone(self.records(unscheduled)["next_due_ms"])

    def test_schedule_days_bounded_earliest_slot_idempotence_and_dst(self):
        from aim_next.schedule_timing import plan_local_slot

        clock = {"at": "02:30", "timezone": "America/New_York", "aim": "start"}
        # Sunday 02:30 is in the spring gap. Monday wins over the next Sunday.
        with self.clock("2026-03-07T19:00:00Z"), patch(
                "aim_next.cadence_plan.plan_local_slot", wraps=plan_local_slot) as plan:
            wiki = self.create("learns", cadence="weekly", schedule=dict(clock, days=[7, 1, 7]))
            self.assertEqual(plan.call_count, 2)
            self.assertEqual(self.records(wiki)["schedule"], dict(clock, days=[1, 7]))
            self.assertEqual(self.header(wiki)["next_due_ms"], utc_ms("2026-03-09T06:30:00Z"))
            plan.reset_mock()
            result = self.update(wiki, schedule=dict(clock, days=[7, 6, 5, 4, 3, 2, 1, 2]))
            self.assertEqual(plan.call_count, 7)
            self.assertEqual(result["previous_plan"]["state"]["schedule"], dict(clock, days=[1, 7]))
            changed = self.schedule(wiki)
            repeated = self.update(wiki, schedule=dict(clock, days=list(range(1, 8))))
            self.assertEqual(repeated, {"wiki_id": wiki["wiki_id"], "topic_revision": result["topic_revision"]})
            self.assertEqual(self.schedule(wiki), changed)
            self.assertEqual(plan.call_count, 7)
            self.update(wiki, schedule=dict(clock, days=[1, 2, 3, 4, 5], at="08:00"))
            self.assertEqual(self.header(wiki)["next_due_ms"], utc_ms("2026-03-09T12:00:00Z"))
        self.renew("2026-03-07T19:00:01Z")
        self.renew("2026-03-09T06:30:00Z")
        self.assertEqual(self.tells(wiki), [])
        self.renew("2026-03-09T12:00:00Z")
        self.assertEqual(len(self.tells(wiki)), 1)
        self.assertEqual(self.records(wiki)["next_due_ms"], utc_ms("2026-03-10T12:00:00Z"))
        self.assertEqual(self.records(wiki)["schedule"]["days"], [1, 2, 3, 4, 5])

    def test_schedule_ready_crosses_midnight_and_keeps_target_across_pause(self):
        clock = {"at": "00:30", "timezone": "America/New_York", "aim": "ready", "days": [1]}
        with self.clock("2026-03-04T12:00:00Z"):
            wiki = self.create("learns", cadence="weekly", schedule=clock)
            manual = self.committed(self.command("wiki.tell_keeper", {}, wiki))["keeper_tell"]
            self.read_tell(manual["message_id"])
            self.committed(self.command("wiki.ran", {}, wiki, actor="agent-a"))
            self.update(wiki, cadence="paused")
        self.assertEqual(self.header(wiki)["schedule"], clock)
        self.assertIsNone(self.records(wiki)["next_due_ms"])
        self.assertIsNone(self.header(wiki)["ready_by_ms"])
        with self.clock("2026-03-08T18:00:00Z"):
            self.update(wiki, resume_cadence=True)
        for view in (self.header(wiki), self.records(wiki)):
            self.assertEqual(view["schedule"], clock)
            self.assertEqual(view["next_due_ms"], utc_ms("2026-03-09T03:30:00Z"))
            self.assertEqual(view["ready_by_ms"], utc_ms("2026-03-09T04:30:00Z"))
        self.renew("2026-03-08T18:00:00Z")
        self.renew("2026-03-09T03:30:00Z")
        self.assertEqual(len(self.tells(wiki)), 1)
        self.assertEqual(self.header(wiki)["ready_by_ms"], utc_ms("2026-03-16T04:30:00Z"))

    def test_time_only_undo_keeps_first_implicit_weekly_slot(self):
        with self.clock("2026-12-14T09:00:00Z"):
            wiki = self.create("learns", cadence="weekly")
            self.committed(self.command("wiki.tell_keeper", {}, wiki))
            original = self.schedule(wiki)
            self.assertEqual(original["next_due_ms"], utc_ms("2026-12-21T11:00:00Z"))
            row = self.store.view("owner", "knowledge_wiki", wiki)
            clock = dict(row["wiki"]["schedule"], at="04:00")
            changed = self.committed(self.command("wiki.update", {"cadence": "weekly", "schedule": clock}, wiki,
                                                  {"topic_revision": row["topic_revision"]}, op="later"))
            self.assertTrue(self.records(wiki)["schedule_explicit"])
            self.assertIn("previous_plan", changed)
            self.update(wiki, restore_cadence_from="later")
            self.assertFalse(self.records(wiki)["schedule_explicit"])
            self.assertEqual(self.schedule(wiki), original)

    def test_time_only_undo_skips_completed_target_and_keeps_duration(self):
        clock = {"at": "08:00", "timezone": "UTC", "aim": "ready"}
        with self.clock("2026-12-14T06:00:00Z"):
            wiki = self.create("learns", cadence="daily", schedule=clock)
        self.renew("2026-12-14T06:00:00Z")
        self.renew("2026-12-14T07:00:00Z")
        self.read_tell(self.records(wiki)["keeper_tell"]["message_id"])
        with self.clock("2026-12-14T07:10:00Z"):
            ran = self.committed(self.command("wiki.ran", {}, wiki, actor="agent-a"))
            original = self.schedule(wiki)
            args = {"schedule": dict(clock, at="09:00")}
            changed = self.committed(self.command("wiki.update", args, wiki,
                                                  {"topic_revision": ran["topic_revision"]}, op="later"))
            self.assertNotEqual(self.records(wiki)["schedule"], clock)
            self.assertIn("previous_plan", changed)
            self.update(wiki, restore_cadence_from="later")
            self.assertEqual(self.schedule(wiki), original)
        self.renew("2026-12-14T07:35:00Z")
        self.assertEqual(len(self.tells(wiki)), 1)
        self.assertEqual(self.header(wiki)["ready_by_ms"], utc_ms("2026-12-15T08:00:00Z"))

    def test_schedule_active_undo_skips_a_target_that_already_finished(self):
        clock = {"at": "08:00", "timezone": "UTC", "aim": "ready"}
        with self.clock("2026-12-14T06:00:00Z"):
            wiki = self.create("learns", cadence="daily", schedule=clock)
        self.renew("2026-12-14T06:00:00Z")
        self.renew("2026-12-14T07:00:00Z")
        self.read_tell(self.records(wiki)["keeper_tell"]["message_id"])
        with self.clock("2026-12-14T07:10:00Z"):
            ran = self.committed(self.command("wiki.ran", {}, wiki, actor="agent-a"))
            original = self.schedule(wiki)
            changed = self.committed(self.command("wiki.update", {"cadence": "on_request"}, wiki,
                                                  {"topic_revision": ran["topic_revision"]}, op="manual"))
            self.update(wiki, restore_cadence_from="manual")
            self.assertNotIn("next_due_ms", changed["previous_plan"]["state"])
            self.assertEqual(self.schedule(wiki), original)
        self.renew("2026-12-14T07:35:00Z")
        self.assertEqual(len(self.tells(wiki)), 1)
        self.assertEqual(self.header(wiki)["ready_by_ms"], utc_ms("2026-12-15T08:00:00Z"))

    def test_schedule_active_undo_on_tuesday_keeps_monday_without_pinning_a_default(self):
        with self.clock("2026-12-14T11:00:00Z"):
            wiki = self.create("learns", cadence="weekly")
            original = self.schedule(wiki)
        with self.clock("2026-12-15T12:00:00Z"):
            version = self.store.view("owner", "knowledge_wiki", wiki)["topic_revision"]
            self.committed(self.command("wiki.update", {"cadence": "on_request"}, wiki,
                                        {"topic_revision": version}, op="manual"))
            self.update(wiki, restore_cadence_from="manual")
            self.assertEqual(self.schedule(wiki), original)
            self.assertFalse(self.records(wiki)["schedule_explicit"])

    def test_schedule_undo_restores_paused_plan_before_resume(self):
        clock = {"at": "07:15", "timezone": "Asia/Tokyo", "aim": "ready", "days": [1, 3, 5]}
        with self.clock("2026-12-14T06:00:00Z"):
            wiki = self.create("learns", cadence="daily", schedule=clock)
        self.renew("2026-12-14T06:00:00Z")
        self.renew("2026-12-15T21:15:00Z")
        self.read_tell(self.records(wiki)["keeper_tell"]["message_id"])
        with self.clock("2026-12-15T21:25:00Z"):
            self.committed(self.command("wiki.ran", {}, wiki, actor="agent-a"))
            original = self.schedule(wiki)
            self.update(wiki, cadence="paused")
            paused = self.schedule(wiki)
        # The just-completed target is still in the future. Resume must skip it.
        with self.clock("2026-12-15T21:26:00Z"):
            for replacement in ("on_request", "weekly"):
                version = self.store.view("owner", "knowledge_wiki", wiki)["topic_revision"]
                change = self.committed(self.command("wiki.update", {"cadence": replacement}, wiki,
                                                     {"topic_revision": version}, op=replacement))
                self.assertNotIn("durations_ms", change["previous_plan"]["state"])
                self.assertNotIn("last_completed_tell_id", change["previous_plan"]["state"])
                undo = {"restore_cadence_from": replacement}
                expected = {"topic_revision": change["topic_revision"]}
                for extra in ({"cadence": "paused"}, {"schedule": clock}, {"resume_cadence": True}):
                    self.rejected(self.command("wiki.update", dict(undo, **extra), wiki, expected),
                                  "INVALID_ARGUMENT")
                self.rejected(self.command("wiki.update", dict(undo, restore_cadence_from="missing"), wiki, expected),
                              "FORBIDDEN")
                restored = self.committed(self.command("wiki.update", undo, wiki, expected))
                self.assertEqual(self.schedule(wiki), paused)
                self.assertEqual(self.sql("SELECT key FROM metadata WHERE key LIKE 'wiki-keeper-due:%' AND value=?",
                                          (wiki["wiki_id"],)), [])
                self.rejected(self.command("wiki.update", undo, wiki, {"topic_revision": restored["topic_revision"]}),
                              "REVISION_CONFLICT")
            self.update(wiki, resume_cadence=True)
            self.assertEqual(self.records(wiki)["cadence"], "daily")
            self.assertEqual(self.schedule(wiki), original)

    def test_schedule_undo_restores_legacy_weekday_and_rejects_another_wiki(self):
        with self.clock("2026-12-14T06:00:00Z"):
            wiki = self.create("learns", cadence="weekly")
            other = self.create("learns", cadence="on_request")
            original = self.schedule(wiki)
            change = self.update(wiki, cadence="paused")
        with self.clock("2026-12-15T06:00:00Z"):
            changed = self.committed(self.command("wiki.update", {"cadence": None}, wiki,
                                                  {"topic_revision": change["topic_revision"]}, op="unschedule"))
            undo = {"restore_cadence_from": "unschedule"}
            expected = {"topic_revision": changed["topic_revision"]}
            self.rejected(self.command("wiki.update", undo, other, expected), "FORBIDDEN")
            self.committed(self.command("wiki.update", undo, wiki, expected))
            self.update(wiki, resume_cadence=True)
            self.assertEqual(self.schedule(wiki), original)
            self.assertFalse(self.records(wiki)["schedule_explicit"])

    def test_schedule_lead_uses_three_completed_scheduled_tells_only_once(self):
        clock = {"at": "08:00", "timezone": "UTC", "aim": "ready"}
        with self.clock("2026-12-14T06:00:00Z"):
            wiki = self.create("learns", cadence="daily", schedule=clock)
        self.renew("2026-12-14T06:00:00Z")
        # A short completion cannot trigger a second wake for this morning.
        history = []
        for day, start, finish, duration, lead in (
                (14, "07:00", "07:10", 10, 25), (15, "07:35", "08:07", 32, 47),
                (16, "07:13", "07:28", 15, 47), (17, "07:13", "07:33", 20, 47),
                (18, "07:13", "07:18", 5, 35)):
            self.renew(f"2026-12-{day}T{start}:00Z")
            receipt = self.records(wiki)["keeper_tell"]
            self.assertTrue(receipt["scheduled"])
            self.read_tell(receipt["message_id"])
            with self.clock(f"2026-12-{day}T{finish}:00Z"):
                self.committed(self.command("wiki.ran", {}, wiki, actor="agent-a"))
            with self.clock(f"2026-12-{day}T08:40:00Z"):
                self.committed(self.command("wiki.ran", {}, wiki, actor="agent-a"))
            history.append(duration * 60000)
            self.assertEqual(self.schedule(wiki)["durations_ms"], history[-3:])
            target = utc_ms(f"2026-12-{day+1}T08:00:00Z")
            self.assertEqual(self.header(wiki)["ready_by_ms"], target)
            self.assertEqual(self.records(wiki)["next_due_ms"], target - lead * 60000)
            self.assertEqual(len(self.tells(wiki)), day - 13)
        with self.clock("2026-12-18T09:00:00Z"):
            self.committed(self.command("wiki.tell_keeper", {"ask_again": True}, wiki))
            self.committed(self.command("wiki.ran", {}, wiki, actor="agent-a"))
        self.assertEqual(self.schedule(wiki)["durations_ms"], history[-3:])

    def test_schedule_invalid_fields_refused_without_advancing_revision_or_queue(self):
        clock = {"at": "08:00", "timezone": "UTC", "aim": "start"}
        wiki = self.create("learns", cadence="weekly")
        before = self.schedule(wiki)
        version = self.store.view("owner", "knowledge_wiki", wiki)["topic_revision"]
        for bad in [None, 3, {}, dict(clock, weekday=1), dict(clock, aim="later"),
                    dict(clock, timezone="Bogus/Zone"), dict(clock, timezone="localtime"),
                    *[dict(clock, at=v) for v in ("1:00", "01:60", "24:00", "01:02:03", None, "０１:00")],
                    *[dict(clock, days=v) for v in ([], None, [0], [8], [True], ["1"], [1.0], "1")]]:
            with self.subTest(schedule=bad):
                self.rejected(self.command("wiki.update", {"schedule": bad}, wiki,
                                           {"topic_revision": version}), "INVALID_ARGUMENT")
                self.rejected(self.command("wiki.create", {"name": "Test", "purpose": "learns",
                                                            "cadence": "daily", "schedule": bad},
                                           {"topic_id": "t1"}), "INVALID_ARGUMENT")
        self.assertEqual(self.schedule(wiki), before)
        self.assertEqual(self.store.view("owner", "knowledge_wiki", wiki)["topic_revision"], version)

    def test_schedule_fall_fold_wakes_once_and_archive_preserves_explicit_days(self):
        clock = {"at": "01:30", "timezone": "America/New_York", "aim": "ready", "days": [7]}
        with self.clock("2026-10-30T19:00:00Z"):
            wiki = self.create("learns", cadence="weekly", schedule=clock)
            revision = self.update(wiki, keeps="Weather")["topic_revision"]
            archive = self.committed(self.command("wiki.archive", {}, wiki, {"topic_revision": revision},
                                                  op="archive-custom"))
        self.assertNotIn("next_due_ms", self.schedule(wiki))
        self.assertNotIn("ready_by_ms", self.schedule(wiki))
        with self.clock("2026-10-31T19:00:00Z"):
            self.committed(self.command("wiki.restore", {}, dict(wiki, operation_id="archive-custom"),
                                        {"topic_revision": archive["topic_revision"]}))
        self.assertEqual(self.header(wiki)["ready_by_ms"], utc_ms("2026-11-01T05:30:00Z"))
        self.renew("2026-10-31T19:00:00Z")
        self.renew("2026-11-01T04:30:00Z")
        [(message, _)] = self.tells(wiki)
        self.read_tell(message)
        with self.clock("2026-11-01T04:31:00Z"):
            self.update(wiki, cadence="paused")
            self.committed(self.command("wiki.ran", {}, wiki, actor="agent-a"))
            self.assertIsNone(self.header(wiki)["next_due_ms"])
            self.update(wiki, resume_cadence=True)
        self.renew("2026-11-01T06:30:00Z")
        self.assertEqual(len(self.tells(wiki)), 1)
        self.assertEqual(self.header(wiki)["schedule"], clock)
        self.assertEqual(self.header(wiki)["ready_by_ms"], utc_ms("2026-11-08T06:30:00Z"))
        self.assertEqual(self.header(wiki)["next_due_ms"], utc_ms("2026-11-08T06:14:00Z"))

    def test_schedule_history_survives_changes_and_long_run_lead_is_bounded(self):
        clock = {"at": "08:00", "timezone": "UTC", "aim": "start"}
        with self.clock("2026-12-14T07:00:00Z"):
            wiki = self.create("learns", cadence="daily", schedule=clock)
        self.renew("2026-12-14T07:00:00Z")
        self.renew("2026-12-14T08:00:00Z")
        with self.clock("2026-12-14T22:00:00Z"):
            self.committed(self.command("wiki.ran", {}, wiki, actor="agent-a"))
            self.update(wiki, cadence="on_request")
            self.assertIsNone(self.header(wiki)["schedule"])
            self.assertIsNone(self.records(wiki)["next_due_ms"])
            self.update(wiki, cadence="weekly", schedule=dict(clock, aim="ready", days=[3]), keeper_id="agent-b")
            self.committed(self.command("wiki.ran", {}, wiki, actor="agent-b"))
        self.assertEqual(self.schedule(wiki)["durations_ms"], [14 * 3600000])
        self.assertEqual(self.header(wiki)["next_due_ms"], utc_ms("2026-12-15T20:00:00Z"))
        self.assertEqual(self.header(wiki)["ready_by_ms"], utc_ms("2026-12-16T08:00:00Z"))
