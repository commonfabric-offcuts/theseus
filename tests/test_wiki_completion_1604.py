from __future__ import annotations

import json
import time
from unittest.mock import patch

from aim_next import owner_signal, wiki_done
from aim_next.contract import Refusal
from test_agent_cli import AgentCLIBase
from test_schedule_timing import utc_ms
import test_wiki_cadence_1132 as cadence


class CompletionCase(AgentCLIBase):
    clock = cadence.WikiCadenceCase.clock
    renew = cadence.WikiCadenceCase.renew
    create = cadence.WikiCadenceCase.create
    records = cadence.WikiCadenceCase.records
    schedule = cadence.WikiCadenceCase.schedule
    update = cadence.WikiCadenceCase.update
    read_tell = cadence.WikiCadenceCase.read_tell

    def setUp(self):
        super().setUp()
        self.participation("agent-a", True)
        with self.clock("2026-12-13T20:00:00Z"):
            self.wiki = self.create("learns", cadence="nightly")
            result = self.committed(self.command("knowledge.wiki_questions", {"questions": ["When is high tide?"]},
                                                  self.wiki))
            self.home_id = result["home_page_id"]
            self.question_id = result["facts"][0]["fact_id"]
        self.renew("2026-12-13T20:00:00Z")

    def wake(self, day):
        self.renew(f"2026-12-{day}T13:42:00Z")
        tell = self.records(self.wiki)["keeper_tell"]
        self.read_tell(tell["message_id"])
        return tell

    def ran(self, day, op=None, end="14:58"):
        with self.clock(f"2026-12-{day}T{end}:00Z"):
            return self.command("wiki.ran", {}, self.wiki, actor="agent-a", op=op)

    def asks(self):
        return [row[0] for row in self.sql(
            "SELECT id FROM messages WHERE topic_id='t1' AND intent='ask' ORDER BY seq")]

    def one_ask(self):
        ids = self.asks()
        self.assertEqual(len(ids), 1)
        return ids[0]

    def wait(self, mid):
        cover = self.store.view("owner", "dossier_cover", {"message_id": mid})
        wait, = cover["cover"]["waiting"]
        link, = self.sql("SELECT value FROM ask_cover_links WHERE ask_id=? AND active=1", (mid,))
        self.assertEqual(json.loads(link[0]), {k: wait[k] for k in json.loads(link[0])})
        return wait

    def choose(self, mid, revision, ordinal):
        return self.command("message.choose", {"ordinal": ordinal}, {"message_id": mid},
                            {"message_revision": revision})

    def proposal(self):
        self.committed(self.command("knowledge.propose", {
            "subject": "Pier", "words": "The ferry is back.", "why": "Seasonal service",
            "source": {"kind": "message", "ref": self.opening["id"]},
        }, dict(self.wiki, topic_id="t1"), actor="agent-a"))

    def test_scheduled_ask_signals_owner_once_and_can_be_snoozed(self):
        tell = self.wake(14)
        self.assertIs(tell.get("scheduled"), True)
        with patch.object(owner_signal, "record_ask", wraps=owner_signal.record_ask) as signal:
            first = self.ran(14, "scheduled-finish")
            self.assertEqual(self.committed(first)["open_questions"], 1)
            mid = self.one_ask()
            self.committed(self.ran(14, "scheduled-finish"))
            self.committed(self.ran(14, "another-operation"))
            self.assertEqual(self.asks(), [mid])
            self.assertEqual(signal.call_count, 1)
            self.assertEqual(signal.call_args.args[1:5], ("t1", mid, "agent-a", ["owner"]))
        self.assertEqual(self.schedule(self.wiki)["completion_ask_id"], mid)
        self.assertEqual(self.sql("SELECT operation_id FROM messages WHERE id=?", (mid,))[0][0],
                         f"wiki-ran-ask:{self.wiki['wiki_id']}:{tell['told_ms']}")
        source = self.source({"kind": "message", "id": mid}, actor="owner")
        self.assertEqual(source["body"], "**Tide records is ready.** Ran 5:42–6:58 AM.")
        self.assertEqual(source["question"]["waiting_on"], ["owner"])
        self.assertEqual(source["wiki_done"]["wiki_id"], self.wiki["wiki_id"])
        self.assertTrue(source["wiki_done"]["scheduled"])
        self.assertEqual(source["wiki_done"]["keeper_id"], "agent-a")
        self.assertEqual(source["wiki_done"]["question_counts"], {"answered": 0, "total": 1})
        self.assertEqual(source["revision"], 1)
        wait = self.wait(mid)
        self.assertEqual(wait["default"], "Looks right")
        self.assertEqual(wait["options"], ["Looks right", "Needs changes"])
        inbox = self.store.view("owner", "for_you", {})
        self.assertEqual([item["root_id"] for item in inbox["items"]], [mid])
        counts = self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})["counts"]
        self.assertEqual(counts["wait_counts"]["questions"], 1)
        self.committed(self.command("ask.snooze", {"until_ms": int(time.time() * 1000) + 3600000},
                                    {"message_id": mid}))
        self.assertTrue(self.source({"kind": "message", "id": mid}, actor="owner")["question"]["snoozed"])

    def test_ready_by_run_pins_home_and_refreshes_one_ask_without_double_credit(self):
        with self.clock("2026-12-13T21:00:00Z"):
            self.update(self.wiki, schedule={"at": "15:00", "timezone": "UTC", "aim": "ready"})
        for day in (14, 15):
            self.renew(f"2026-12-{day}T14:40:00Z")
            tell = self.records(self.wiki)["keeper_tell"]
            self.read_tell(tell["message_id"])
            self.committed(self.ran(day))
            self.committed(self.ran(day, end="15:10"))
            state = self.schedule(self.wiki)
            self.assertEqual(state["durations_ms"], [18 * 60000] * (day - 13))
            self.assertEqual(state["next_due_ms"], utc_ms(f"2026-12-{day+1}T14:27:00Z"))
            mid = self.one_ask()
            self.assertEqual(state["completion_ask_id"], mid)
            wait = self.wait(mid)
            self.assertEqual(wait["revision"], day - 13)
            self.assertIn("Ran 2:40–2:58 PM.", wait["text"])
            pin, = self.store.view("owner", "topic_pins", {"topic_id": "t1"})["pins"]
            self.assertEqual((pin["id"], pin["pinned_ms"]), (self.home_id, utc_ms("2026-12-14T14:58:00Z")))

    def test_escaped_name_cannot_block_the_ask_or_its_refresh_at_the_brief_limit(self):
        title = "Tides " + "A-B-" * 120
        self.update(self.wiki, name=title)
        for day in (14, 15):
            self.wake(day)
            self.committed(self.ran(day))
            source = self.source({"kind": "message", "id": self.one_ask()}, actor="owner")
            self.assertEqual(source["revision"], day - 13)
            self.assertLessEqual(len(source["body"]), 600)
            self.assertIn("… is ready.** Ran 5:42–6:58 AM.", source["body"])
            self.assertEqual(source["wiki_done"]["name"], title)

    def test_direct_answer_updates_home_and_the_next_scheduled_receipt_once(self):
        self.wake(14)
        self.assertEqual(self.committed(self.ran(14))["open_questions"], 1)
        mid = self.one_ask()
        for words in ("High tide is at noon.", "The tide peaks at twelve."):
            self.committed(self.command("knowledge.add", {
                "subject": "Tide", "words": words, "answers": self.question_id,
                "sources": [{"kind": "message", "ref": self.opening["id"]}],
            }, {"topic_id": "t1"}, actor="agent-a"))
        home = self.store.view("owner", "knowledge_research", self.wiki)
        self.assertEqual(home["header"]["question_counts"], {"answered": 1, "total": 1})
        self.wake(15)
        for op in ("record", "record", "repeat"):
            self.assertEqual(self.committed(self.ran(15, op))["open_questions"], 0)
        self.assertEqual(self.asks(), [mid])
        ask = self.source({"kind": "message", "id": mid}, actor="owner")
        self.assertEqual(ask["revision"], 2)
        self.assertEqual(ask["wiki_done"]["question_counts"], home["header"]["question_counts"])

    def test_same_wall_time_revises_counts_choices_and_both_views(self):
        self.wake(14)
        self.committed(self.ran(14))
        mid = self.one_ask()
        self.proposal()
        fact = self.committed(self.command("knowledge.add", {
            "subject": "Tide", "words": "High tide is at noon.", "sources": [],
        }, {"topic_id": "t1"}))["fact_id"]
        self.committed(self.command("knowledge.link", {
            "rel": "answers", "target_kind": "fact", "target_id": self.question_id, "linked": True,
        }, {"fact_id": fact}, {"fact_revision": 1}))
        previous = self.source({"kind": "message", "id": mid}, actor="owner")["wiki_done"]
        self.assertEqual(previous["question_counts"], {"answered": 0, "total": 1})
        self.assertEqual(previous["proposed"], 0)
        self.wake(15)
        self.assertEqual(self.committed(self.ran(15))["open_questions"], 0)
        self.assertEqual(self.asks(), [mid])
        self.assertEqual(self.wait(mid)["options"], ["Review proposals", "Looks right", "Needs changes"])
        feed = self.store.view("owner", "topic_messages", {"topic_id": "t1", "message_ids": [mid]})
        for row in (feed["items"][0], self.source({"kind": "message", "id": mid}, actor="owner")):
            self.assertEqual(row["revision"], 2)
            self.assertEqual(row["wiki_done"]["proposed"], 1)
            self.assertEqual(row["wiki_done"]["question_counts"], {"answered": 1, "total": 1})
            self.assertEqual(row["wiki_done"]["at_ms"], utc_ms("2026-12-15T14:58:00Z"))
        self.rejected(self.choose(mid, 1, 0), "REVISION_CONFLICT")
        selected = self.committed(self.choose(mid, 2, 1))
        self.assertEqual(selected["choice"]["option"], "Looks right")
        self.wake(16)
        self.committed(self.ran(16))
        old, new = self.asks()
        self.assertEqual(old, mid)
        self.assertEqual(self.schedule(self.wiki)["completion_ask_id"], new)

    def test_refresh_after_pause_then_withdraw_and_resolve(self):
        self.wake(14)
        self.committed(self.ran(14))
        mid = self.one_ask()
        with self.clock("2026-12-14T20:00:00Z"):
            self.update(self.wiki, cadence="paused")
            self.update(self.wiki, resume_cadence=True)
        self.wake(15)
        self.committed(self.ran(15, end="20:08"))
        self.assertEqual(self.asks(), [mid])
        self.assertIn("5:42 AM–12:08 PM", self.wait(mid)["text"])
        for day, command in ((16, "message.withdraw"), (17, "message.resolve")):
            self.committed(self.command(command, {}, {"message_id": mid}, actor="agent-a"))
            self.wake(day)
            self.committed(self.ran(day))
            self.assertNotEqual(self.asks()[-1], mid)
            mid = self.asks()[-1]
        self.assertEqual(len(self.asks()), 3)

    def test_empty_run_records_its_time_without_claiming_the_wiki_is_ready(self):
        with self.clock("2026-12-13T21:00:00Z"):
            made = self.committed(self.command("wiki.create", {
                "name": "Empty", "purpose": "learns", "keeper_id": "agent-a", "cadence": "nightly",
            }, {"topic_id": "t1"}))
        self.wiki = {"wiki_id": made["wiki_id"]}
        tell = self.wake(14)
        self.committed(self.ran(14))
        self.assertEqual(self.records(self.wiki)["last_run_ms"], utc_ms("2026-12-14T14:58:00Z"))
        self.assertEqual(self.asks(), [])
        self.assertEqual(self.schedule(self.wiki).get("last_completed_tell_id"), tell["message_id"])

    def test_failed_receipt_does_not_consume_the_run_or_advance_the_schedule(self):
        self.wake(14)
        before = self.schedule(self.wiki)
        with patch.object(wiki_done, "count", side_effect=Refusal("FORBIDDEN", "Fixture refusal")):
            self.rejected(self.ran(14), "FORBIDDEN")
        self.assertIsNone(self.records(self.wiki)["last_run_ms"])
        self.assertEqual(self.schedule(self.wiki), before)
        self.assertEqual(self.asks(), [])
        self.committed(self.ran(14))
        self.one_ask()

    def test_local_window_handles_midnight_and_the_repeated_hour(self):
        self.wake(14)
        # Simulate the explicit time zone saved by the schedule editor.
        self.sql("UPDATE metadata SET value=json_set(value, '$.schedule.timezone', 'Asia/Tokyo') WHERE key=?",
                 ("wiki-keeper-schedule:" + self.wiki["wiki_id"],))
        self.committed(self.ran(14, end="15:08"))
        self.assertIn("Dec 14, 10:42 PM–Dec 15, 12:08 AM", self.wait(self.one_ask())["text"])
        self.assertEqual(wiki_done._window(utc_ms("2026-11-01T08:42:00Z"), utc_ms("2026-11-01T09:08:00Z"),
                                           "America/Los_Angeles"), "1:42 AM PDT–1:08 AM PST")

    def test_manual_wakes_do_not_create_or_refresh_an_ask(self):
        self.committed(self.ran(13))
        with self.clock("2026-12-13T21:00:00Z"):
            tell = self.committed(self.command("wiki.tell_keeper", {}, self.wiki))["keeper_tell"]
        self.read_tell(tell["message_id"])
        self.committed(self.ran(13, end="22:00"))
        self.assertEqual(self.asks(), [])
        self.wake(14)
        self.committed(self.ran(14))
        mid = self.one_ask()
        self.committed(self.command("wiki.tell_keeper", {"ask_again": True}, self.wiki))
        self.committed(self.ran(15))
        self.assertEqual(self.asks(), [mid])
        self.assertEqual(self.wait(mid)["revision"], 1)

    def change_keeper(self):
        self.participation("agent-b", True)
        self.wake(14)
        self.committed(self.ran(14))
        first = self.one_ask()
        with self.clock("2026-12-14T20:00:00Z"):
            self.update(self.wiki, keeper_id="agent-b")
        handoff = self.records(self.wiki)["keeper_tell"]
        self.assertFalse(handoff.get("scheduled"))
        self.read_tell(handoff["message_id"], actor="agent-b")
        self.wait(first)
        self.renew("2026-12-15T13:42:00Z")
        tell = self.records(self.wiki)["keeper_tell"]
        self.assertTrue(tell["scheduled"])
        self.read_tell(tell["message_id"], actor="agent-b")
        return first

    def finish_handoff(self):
        with self.clock("2026-12-15T14:58:00Z"):
            return self.command("wiki.ran", {}, self.wiki, actor="agent-b")

    def test_new_keeper_replaces_only_the_previous_open_scheduled_wait(self):
        first = self.change_keeper()
        prior = self.source({"kind": "message", "id": first}, actor="owner")
        self.assertEqual(prior["wiki_done"]["keeper_id"], "agent-a")
        self.rejected(self.command("message.withdraw", {}, {"message_id": first}, actor="agent-b"), "FORBIDDEN")
        self.committed(self.finish_handoff())
        self.committed(self.finish_handoff())
        old, new = self.asks()
        self.assertEqual(old, first)
        self.assertEqual([item["root_id"] for item in self.store.view("owner", "for_you", {})["items"]], [new])
        self.assertEqual(self.schedule(self.wiki)["completion_ask_id"], new)
        previous = self.source({"kind": "message", "id": old}, actor="owner")
        feed = self.store.view("owner", "topic_messages", {"topic_id": "t1"})["items"]
        authors = {row["id"]: row["author_id"] for row in feed}
        self.assertEqual((authors[old], authors[new]), ("agent-a", "agent-b"))
        self.assertEqual(previous["question"]["state"], "withdrawn")
        self.assertEqual(previous["withdrawal"]["by"], "theseus")
        self.assertEqual(previous["withdrawal"]["note"], "Replaced by the newer run")
        self.assertEqual(self.store.view("owner", "dossier_cover", {"message_id": old})["cover"]["waiting"], [])
        self.assertEqual(self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})
                         ["counts"]["wait_counts"]["questions"], 1)
        self.assertEqual(self.wait(new)["revision"], 1)
        current = self.source({"kind": "message", "id": new}, actor="owner")
        self.assertEqual(current["wiki_done"]["keeper_id"], "agent-b")
        self.assertEqual(self.committed(self.choose(new, 1, 1))["choice"]["option"], "Needs changes")

    def test_handoff_does_not_withdraw_an_answered_ask(self):
        first = self.change_keeper()
        self.committed(self.choose(first, 1, 1))
        self.committed(self.finish_handoff())
        previous = self.source({"kind": "message", "id": first}, actor="owner")
        self.assertFalse(previous["withdrawal"])
        self.assertEqual(previous["question"]["state"], "answered")
        self.assertEqual(len(self.asks()), 2)

    def test_unsent_replacement_keeps_the_previous_wait(self):
        first = self.change_keeper()
        with patch.object(self.store, "_publish", side_effect=Refusal("FORBIDDEN", "Fixture refusal")):
            self.rejected(self.finish_handoff(), "FORBIDDEN")
        self.assertEqual(self.schedule(self.wiki)["completion_ask_id"], first)
        self.assertEqual(self.wait(first)["revision"], 1)
        self.assertFalse(self.source({"kind": "message", "id": first}, actor="owner")["withdrawal"])
        self.committed(self.finish_handoff())
        self.assertEqual(len(self.asks()), 2)
