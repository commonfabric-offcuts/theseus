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
        due_query, = [query for query in due_sql if query.startswith("SELECT key,value FROM metadata WHERE key>=")]
        tell_query = next(query for query in due_sql if "AS removed FROM metadata" in query)
        operation_query = next(query for query in due_sql if "FROM messages WHERE author_id=" in query
                               and "wiki-cadence:" in query)
        for query in (seed_query, due_query, tell_query, operation_query):
            plan = self.sql("EXPLAIN QUERY PLAN " + query)
            self.assertTrue(all("SEARCH " in step[-1] for step in plan), plan)
