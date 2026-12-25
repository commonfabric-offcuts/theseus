from __future__ import annotations

from contextlib import closing
from unittest.mock import patch

from aim_next import for_you_wiki_deadlines, store
from aim_next.for_you_wiki_deadlines import DAY_MS, PENDING
from reader_fixture import ReaderCase


NOW = 21_000 * DAY_MS + 1_000
TODAY = NOW // DAY_MS * DAY_MS


class WikiDeadlineNotices(ReaderCase):
    def setUp(self):
        super().setUp()
        self.wiki = self.committed(self.command("wiki.create", {"name": "Harbor research", "purpose": "learns"},
                                                {"topic_id": "t1"}))["wiki_id"]
        self.page = self.committed(self.command("knowledge.page_create", {"name": "North Harbor", "kind": "Project"},
                                                {"topic_id": "t1"}))["page_id"]
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)", (self.wiki, self.page, 2))
        self.sql("INSERT INTO workspace_members(workspace_id,actor_id) VALUES ('w1','other-reader')")
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('later-reader','human','Later reader')")

    def for_you(self, actor="owner", at=NOW, **args):
        with patch("aim_next.for_you_wiki_deadlines._now_ms", return_value=at):
            result = self.store.view(actor, "for_you", {"window": True, "releases": True, "wiki_deadlines": True, **args})
        self.assertNotIn("error", result, result)
        return result

    def notices(self, actor="owner", at=NOW, **args):
        result = self.for_you(actor, at, **args)
        self.assertEqual(result["count"], 0)
        return [item["wiki_deadline"] for item in result["items"] if "wiki_deadline" in item]

    def create_fact(self):
        return self.committed(self.command("knowledge.add", {"subject": "Comment on the report",
            "words": "Send comments to the fictional harbor office.", "sources": []},
            {"topic_id": "t1"}))["fact_id"]

    def place(self, fact, date, revision=1, field="You can"):
        with patch("aim_next.knowledge_pages._now_ms", return_value=NOW):
            return self.committed(self.command("knowledge.place", {"page_id": self.page,
                "field": field, "section": "Research", "date_ms": date}, {"fact_id": fact},
                {"fact_revision": revision}))

    def acknowledge(self, notice, actor="owner", at=NOW):
        with patch("aim_next.for_you_wiki_deadlines._now_ms", return_value=at):
            return self.committed(self.command("for_you.wiki_deadline_ack", {}, {"notice_id": notice}, actor=actor))

    def test_comment_clock_time_keeps_reminder_and_expiry_at_day_boundaries(self):
        day = TODAY + 12 * DAY_MS
        self.place(self.create_fact(), day + 930 * 60_000)
        [notice] = self.notices()
        self.acknowledge(notice["id"])
        self.assertEqual(self.notices(at=day - 7 * DAY_MS - 1), [])
        [reminder] = self.notices(at=day - 7 * DAY_MS)
        self.assertEqual(self.notices(at=day + DAY_MS - 1), [reminder])
        self.assertEqual(self.notices(at=day + DAY_MS), [])

    def test_two_notices_keep_their_timing_and_individual_acknowledgments(self):
        fact = self.create_fact()
        self.place(fact, None)
        self.assertEqual(self.notices(), [])
        date = TODAY + 12 * DAY_MS
        self.place(fact, date, revision=2)
        [first] = self.notices()
        self.assertEqual(first, {"id": first["id"], "page_id": self.page, "wiki_id": self.wiki,
                                 "date_ms": date, "fact_id": fact,
                                 "words": "Send comments to the fictional harbor office."})
        included = self.for_you(workspace_ids=["w2", "w1"])
        self.assertEqual((included["wiki_deadline_count"], included["counts"]), (1, {"w1": 0, "w2": 0}))
        outside = self.for_you(workspace_ids=["w2"])
        self.assertEqual((outside["items"], outside["wiki_deadline_count"], outside["elsewhere_deadlines"]),
                         ([], 0, 1))
        self.assertEqual(self.notices("other-reader"), [first])
        self.assertEqual(self.notices("agent-a"), [])
        self.assertEqual(self.notices(release_only=True, wiki_deadlines=False), [])
        self.assertEqual(self.notices(wiki_deadlines=False), [])
        self.assertTrue(self.acknowledge(first["id"])["changed"])
        self.assertFalse(self.acknowledge(first["id"])["changed"])
        self.assertEqual(self.for_you()["wiki_deadline_refresh_in_ms"], date - 7 * DAY_MS - NOW)
        self.assertEqual(self.notices(at=date - 7 * DAY_MS - 1), [])
        [second] = self.notices(at=date - 7 * DAY_MS)
        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual(self.notices(at=date + DAY_MS - 1), [second])
        self.assertEqual(self.for_you(at=date + DAY_MS - 1)["wiki_deadline_refresh_in_ms"], 1)
        self.assertEqual(self.notices(at=date + DAY_MS), [])
        self.assertEqual(len(self.notices("other-reader", at=date - 7 * DAY_MS)), 2)

    def test_reminder_and_expiry_follow_the_readers_calendar(self):
        date = TODAY + 12 * DAY_MS
        self.place(self.create_fact(), date)
        [first] = self.notices()
        self.assertTrue(self.acknowledge(first["id"])["changed"])
        los_angeles = {"deadline_time_zone": "America/Los_Angeles"}
        tokyo = {"deadline_time_zone": "Asia/Tokyo"}
        self.assertEqual(self.notices(at=date - 7 * DAY_MS, **los_angeles), [])
        [reminder] = self.notices(at=date - 7 * DAY_MS, **tokyo)
        self.assertEqual(self.notices(at=date + DAY_MS, **los_angeles), [reminder])
        self.assertEqual(self.notices(at=date + DAY_MS, **tokyo), [])

    def test_deadline_pages_use_the_notice_cursor_and_keep_waiting_at_zero(self):
        for _ in range(8):
            self.place(self.create_fact(), TODAY + 2 * DAY_MS)
        first = self.for_you()
        second = self.for_you(cursor=first["next_cursor"])
        self.assertEqual((first["wiki_deadline_count"], second["wiki_deadline_count"]), (8, 8))
        self.assertEqual((first["count"], second["count"]), (0, 0))
        self.assertEqual(first["next_cursor"][1], 2)
        self.assertEqual(len({row["wiki_deadline"]["id"] for row in first["items"] + second["items"]}), 8)
        self.assertIsNone(second["next_cursor"])

    def test_notice_projection_is_an_indexed_read_only_requested_by_the_window(self):
        self.place(self.create_fact(), TODAY + 3 * DAY_MS)
        with patch("aim_next.team.deadline_notices", wraps=for_you_wiki_deadlines.deadline_notices) as query:
            topic = self.store.view("owner", "topic_opening", {"topic_id": "t1"})
            self.assertNotIn("error", topic, topic)
            self.assertEqual(self.notices(wiki_deadlines=False), [])
            query.assert_not_called()
            self.assertEqual(len(self.notices()), 1)
            query.assert_called_once()

        plan = []
        with closing(store._connect(self.path)[0]) as db:
            class Explain:
                def execute(self, sql, parameters):
                    plan.extend(row[3] for row in db.execute("EXPLAIN QUERY PLAN " + sql, parameters))
                    return db.execute(sql, parameters)

            self.assertEqual(len(list(for_you_wiki_deadlines._deadline_rows(
                Explain(), "owner", NOW, for_you_wiki_deadlines.deadline_zone("UTC")))), 1)
        self.assertTrue(any(step.startswith("SEARCH n USING") for step in plan), plan)
        self.assertFalse(any(step.startswith("SCAN ") for step in plan), plan)

    def test_a_page_in_a_foreign_research_wiki_only_notifies_its_own_outcome(self):
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Another outcome",
            "purpose": "Independent research", "team": []}, actor="later-reader"))
        foreign_topic = self.store.view("later-reader", "conversation", {"workspace_id": "w2"})["conversation"]["topic_id"]
        self.sql("INSERT INTO knowledge_wikis(id,workspace_id,topic_id,name,mode) VALUES (?,'w2',?,?,'learns')",
                 ("foreign-wiki", foreign_topic, "Foreign Wiki"))
        self.sql("DELETE FROM knowledge_wiki_pages WHERE page_id=?", (self.page,))
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES ('foreign-wiki',?,1)", (self.page,))
        fact = self.create_fact()
        self.place(fact, TODAY + 3 * DAY_MS)
        [row] = self.for_you()["items"]
        self.assertEqual((row["workspace_id"], row["topic_id"]), ("w1", "t1"))
        self.assertIsNone(row["wiki_deadline"]["wiki_id"])
        self.assertEqual(row["wiki_deadline"]["fact_id"], fact)
        self.assertEqual(self.notices("later-reader"), [])

    def test_a_near_date_queues_once_and_reads_recheck_page_access(self):
        self.participation("later-reader", True)
        self.place(self.create_fact(), TODAY + 3 * DAY_MS)
        [notice] = self.notices("other-reader")
        self.assertEqual(self.notices("later-reader"), [])
        self.sql("INSERT INTO workspace_members(workspace_id,actor_id) VALUES ('w1','later-reader')")
        self.assertEqual(self.notices("later-reader"), [])
        self.sql("DELETE FROM workspace_members WHERE workspace_id='w1' AND actor_id='other-reader'")
        self.assertEqual(self.notices("other-reader"), [])
        self.assertFalse(self.acknowledge(notice["id"], "other-reader")["changed"])
        self.assertEqual(self.notices(), [notice])
        self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key LIKE ?", (PENDING + "%",)), [(2,)])

    def test_edits_that_change_the_date_invalidate_the_old_notice(self):
        fact = self.create_fact()
        date = TODAY + 2 * DAY_MS
        self.place(fact, date)
        self.assertEqual(len(self.notices()), 1)
        self.place(fact, date + DAY_MS, revision=2)
        self.assertEqual(self.notices(), [])
        self.place(fact, date, revision=3)
        self.assertEqual(self.notices(), [])

    def test_non_comment_facts_skip_notice_writes_and_retiring_hides_a_deadline(self):
        self.place(self.create_fact(), TODAY + DAY_MS, field="Observation")
        self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key LIKE ?", (PENDING + "%",)), [(0,)])
        fact = self.create_fact()
        self.place(fact, TODAY + DAY_MS)
        self.assertEqual(len(self.notices()), 1)
        self.committed(self.command("knowledge.retire", {}, {"fact_id": fact}, {"fact_revision": 2}))
        self.assertEqual(self.notices(), [])

    def test_recording_a_proposal_queues_and_undo_removes_it_from_the_list(self):
        date = TODAY + 2 * DAY_MS
        fact = self.committed(self.command("knowledge.propose", {
            "subject": "Comment on the report", "words": "Send comments to the fictional harbor office.",
            "why": "The date is in the announcement", "source": {"kind": "message", "ref": self.opening["id"]},
            "placement": {"page_id": self.page, "field": "You can", "section": "Research"}, "date_ms": date,
        }, {"wiki_id": self.wiki, "topic_id": "t1"}, actor="agent-a"))["fact_id"]
        self.assertEqual(self.notices(), [])
        with patch("aim_next.wiki_proposals._now_ms", return_value=NOW):
            self.committed(self.command("knowledge.record_proposed", {"facts": [{"fact_id": fact, "fact_revision": 1}]},
                                        {"wiki_id": self.wiki}, op="record-harbor-deadline"))
        self.assertEqual([notice["date_ms"] for notice in self.notices()], [date])
        self.committed(self.command("knowledge.record_undo", {},
                                    {"wiki_id": self.wiki, "operation_id": "record-harbor-deadline"}))
        self.assertEqual(self.notices(), [])

    def test_recording_after_undo_follows_the_new_page_without_reissuing_a_notice(self):
        date = TODAY + 2 * DAY_MS
        fact = self.committed(self.command("knowledge.propose", {
            "subject": "Comment on the report", "words": "Send comments to the fictional harbor office.",
            "why": "The date is in the announcement", "source": {"kind": "message", "ref": self.opening["id"]},
            "placement": {"new_page": {"name": "Outer Harbor", "kind": "Project"},
                          "field": "You can", "section": "Research"}, "date_ms": date,
        }, {"wiki_id": self.wiki, "topic_id": "t1"}, actor="agent-a"))["fact_id"]
        target = {"wiki_id": self.wiki}
        with patch("aim_next.wiki_proposals._now_ms", return_value=NOW):
            first, = self.committed(self.command("knowledge.record_proposed", {
                "facts": [{"fact_id": fact, "fact_revision": 1}],
            }, target, op="record-outer-harbor"))["created_page_ids"]
            [notice] = self.notices()
            self.assertEqual(notice["page_id"], first)
            self.assertTrue(self.acknowledge(notice["id"], "other-reader")["changed"])
            self.committed(self.command("knowledge.record_undo", {}, dict(target, operation_id="record-outer-harbor")))
            self.assertEqual(self.notices(), [])
            second, = self.committed(self.command("knowledge.record_proposed", {
                "facts": [{"fact_id": fact, "fact_revision": 3}],
            }, target))["created_page_ids"]
        self.assertNotEqual(first, second)
        self.assertEqual(self.notices(), [dict(notice, page_id=second)])
        self.assertEqual(self.notices("other-reader"), [])
