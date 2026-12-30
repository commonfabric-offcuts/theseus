from __future__ import annotations

"""Reader projections from actual scheduler receipts, including mixed manual waits."""
import json
from unittest.mock import patch

import test_dossier_covers as covers
import test_action_confirmations_1638 as actions
import test_wiki_completion_1604 as completion
from test_schedule_timing import utc_ms
from test_action_schedules_1637 import ScheduleCase, HOUR, NOW


class ActionOrientation(ScheduleCase):
    due = actions.ScheduledActions.due
    choose = actions.ScheduledActions.choose

    def test_same_words_do_not_classify_a_manual_ask_and_counts_survive_paging(self):
        ask = self.due(dict(kind="once", once_at=NOW + HOUR, tz="UTC"))
        text = "Run Check the draft now?"
        for i in range(7):
            self.post(text, actor="agent-a", intent="ask", addressees=["owner"],
                      ask_wait=dict(root_id=None, cover_revision=0, questions=[
                          dict(actor_id="owner", text=text, options=["Run", "Skip"], default="Skip", reason=None)]))
        args = dict(window=True, releases=True, answer_topic_id="t1")
        rows = []
        while True:
            page = self.store.view("owner", "for_you", args)
            self.assertEqual((page["count"], page["scheduled_count"]), (8, 1))
            self.assertEqual(page["scheduled_topic_count"], 1)
            rows.extend(page["items"])
            if page["next_cursor"] is None:
                break
            args["cursor"] = page["next_cursor"]
        item, = [row for row in rows if "scheduled" in row["wait"]]
        self.assertEqual(item["wait"]["ask_id"], ask)
        info = item["wait"]["scheduled"]
        target = dict(root_id=self.root, topic_id="t1", action_id="check")
        self.assertEqual(info, dict(kind="action", source_title="Check the draft", source_target=target,
                                    changes_target=target,
                                    what_ran="Cover action · scheduled once, 7:00 AM · runs when you say Run"))
        cover = self.store.view("owner", "dossier_cover", self.target)["cover"]
        self.assertEqual(cover["waiting"][0]["scheduled"], info)
        self.assertNotIn("scheduled", self.store.view("agent-a", "dossier_cover", self.target)["cover"]["waiting"][0])
        self.committed(self.choose(ask, 1))
        self.assertNotIn("scheduled_count", self.store.view("owner", "for_you", {}))


class WikiOrientation(completion.AgentCLIBase):
    post = covers.CoverCase.post
    # Use the same real cadence and keeper as the existing completion tests.
    clock = completion.CompletionCase.clock
    renew = completion.CompletionCase.renew
    create = completion.CompletionCase.create
    records = completion.CompletionCase.records
    schedule = completion.CompletionCase.schedule
    read_tell = completion.CompletionCase.read_tell
    wake = completion.CompletionCase.wake
    ran = completion.CompletionCase.ran
    wait = completion.CompletionCase.wait
    asks = completion.CompletionCase.asks
    one_ask = completion.CompletionCase.one_ask

    def setUp(self):
        super().setUp()
        self.participation("agent-a", True)
        with self.clock("2026-12-13T20:00:00Z"):
            self.wiki = self.create("learns", cadence="nightly")
            self.home = self.committed(self.command("knowledge.wiki_questions", {"questions": ["How deep?"]},
                                                    self.wiki))["home_page_id"]
        self.renew("2026-12-13T20:00:00Z")

    def test_recurring_review_revises_run_and_rechecks_access(self):
        self.wake(14)
        self.committed(self.ran(14))
        ask = self.one_ask()
        info = self.wait(ask)["scheduled"]
        item, = self.store.view("owner", "for_you", {"window": True})["items"]
        self.assertEqual(info, item["wait"]["scheduled"])
        self.assertEqual(info["kind"], "research")
        self.assertEqual(info["source_target"], dict(self.wiki, topic_id="t1"))
        self.assertTrue(info["what_ran"].startswith("Nightly refresh · "))
        target = dict(self.wiki, run_ask_id=ask)
        run = self.store.view("owner", "knowledge_wiki", target)["run"]
        self.assertEqual(run["at_ms"], info["changes_target"]["run_ms"])
        self.assertEqual(run["pages"], [])
        self.rejected(self.store.view("agent-a", "knowledge_wiki", target), "FORBIDDEN")
        self.rejected(self.store.view("owner", "knowledge_wiki", dict(self.wiki, run_ask_id=self.opening["id"])),
                      "FORBIDDEN")
        self.wake(15)
        self.committed(self.ran(15))
        self.assertNotEqual(self.wait(ask)["scheduled"]["changes_target"], info["changes_target"])
        self.sql("UPDATE knowledge_wikis SET state='archived' WHERE id=?", (self.wiki["wiki_id"],))
        self.assertNotIn("scheduled", self.wait(ask))
        self.rejected(self.store.view("owner", "knowledge_wiki", target), "FORBIDDEN")

    def test_page_links_belong_to_the_completed_run_and_recheck_membership(self):
        self.wake(14)

        def make_page(name):
            with patch("aim_next.knowledge_pages._now_ms", return_value=utc_ms("2026-12-14T14:05:00Z")):
                return self.committed(self.command("knowledge.wiki_page_create", dict(
                    name=name, kind="Place", instructions="", attachments=[], photo_ref=None,
                    allow_duplicate=False), self.wiki))["page_id"]

        page = make_page("Pier 3")
        self.committed(self.ran(14))
        ask = self.one_ask()
        make_page("Pier 4")  # Even a delayed write with an earlier clock cannot enter this receipt.
        self.assertEqual(self.wait(ask)["scheduled"]["what_ran"], "Nightly refresh · 1 page changed, 1 new")
        self.assertNotIn("run_pages", self.source({"kind": "message", "id": ask}, actor="owner")["wiki_done"])
        target = dict(self.wiki, run_ask_id=ask)
        run = self.store.view("owner", "knowledge_wiki", target)["run"]
        self.assertEqual(run["pages"], [dict(id=page, name="Pier 3", added=1, additions=0)])
        self.sql("DELETE FROM knowledge_wiki_pages WHERE wiki_id=? AND page_id=?", (self.wiki["wiki_id"], page))
        self.assertEqual(self.store.view("owner", "knowledge_wiki", target)["run"]["pages"], [])

    def test_records_wiki_has_the_same_review_links_as_research(self):
        with self.clock("2026-12-13T20:01:00Z"):
            self.wiki = {"wiki_id": self.committed(self.command("wiki.create", dict(
                name="Harbor log", purpose="keeps", keeper_id="agent-a", cadence="nightly"),
                {"topic_id": "t1"}))["wiki_id"]}
            self.committed(self.command("knowledge.wiki_page_create", dict(
                name="Pier 2", kind="Place", instructions="", attachments=[], photo_ref=None,
                allow_duplicate=False), self.wiki))
        self.renew("2026-12-13T20:02:00Z")
        self.wake(14)
        self.committed(self.ran(14))
        ask = self.one_ask()
        info = self.wait(ask)["scheduled"]
        self.assertEqual((info["kind"], info["source_title"]), ("wiki", "Harbor log"))
        self.assertEqual(info["changes_target"]["run_ask_id"], ask)
        self.assertEqual(info["source_target"], dict(self.wiki, topic_id="t1"))

    def test_missed_run_uses_typed_receipt_without_claiming_changes(self):
        # Same metadata as the separate missed-run producer. No matching
        # prose or keeper name is needed to recognize its receipt.
        tell = self.wake(14)
        question = "Please review the schedule."
        ask = self.post(question, actor="agent-a", intent="ask", addressees=["owner"],
                        ask_wait=dict(root_id=None, cover_revision=0, questions=[
                            dict(actor_id="owner", text=question, options=["Retry", "Skip this run"],
                                 default="Retry", reason=None)]))
        self.assertNotIn("scheduled", self.wait(ask))
        self.sql("INSERT INTO metadata(key,value) VALUES (?,?)", ("wiki-missed.v1:" + ask, json.dumps(
            dict(self.wiki, keeper_id="agent-a", tell_id=tell["message_id"]))))
        info = self.wait(ask)["scheduled"]
        self.assertEqual(info["kind"], "missed")
        self.assertEqual(info["what_ran"], "Missed its 3:00 AM run · Nightly refresh")
        self.assertEqual(info["source_target"], info["changes_target"])
