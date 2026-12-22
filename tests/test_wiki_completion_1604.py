from __future__ import annotations

import json
import time
from unittest.mock import patch

from aim_next import owner_signal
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
            self.committed(self.command("knowledge.wiki_questions", {"questions": ["When is high tide?"]}, self.wiki))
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
            self.committed(first)
            mid, = self.asks()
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
        self.assertEqual(source["revision"], 1)
        wait = self.wait(mid)
        self.assertEqual(wait["default"], "Looks right")
        self.assertEqual(wait["options"], ["Looks right", "Needs changes"])
        self.assertIn(mid, json.dumps(self.store.view("owner", "for_you", {})))
        counts = self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})["counts"]
        self.assertEqual(counts["wait_counts"]["questions"], 1)
        self.committed(self.command("ask.snooze", {"until_ms": int(time.time() * 1000) + 3600000},
                                    {"message_id": mid}))
        self.assertTrue(self.source({"kind": "message", "id": mid}, actor="owner")["question"]["snoozed"])

    def test_same_wall_time_revises_counts_choices_and_both_views(self):
        self.wake(14)
        self.committed(self.ran(14))
        mid, = self.asks()
        self.proposal()
        self.wake(15)
        self.committed(self.ran(15))
        self.assertEqual(self.asks(), [mid])
        self.assertEqual(self.wait(mid)["options"], ["Review proposals", "Looks right", "Needs changes"])
        feed = self.store.view("owner", "topic_messages", {"topic_id": "t1", "message_ids": [mid]})
        for row in (feed["items"][0], self.source({"kind": "message", "id": mid}, actor="owner")):
            self.assertEqual(row["revision"], 2)
            self.assertEqual(row["wiki_done"]["proposed"], 1)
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
        mid, = self.asks()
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

    def test_manual_wakes_do_not_create_or_refresh_an_ask(self):
        self.committed(self.ran(13))
        with self.clock("2026-12-13T21:00:00Z"):
            tell = self.committed(self.command("wiki.tell_keeper", {}, self.wiki))["keeper_tell"]
        self.read_tell(tell["message_id"])
        self.committed(self.ran(13, end="22:00"))
        self.assertEqual(self.asks(), [])
        self.wake(14)
        self.committed(self.ran(14))
        mid, = self.asks()
        self.committed(self.command("wiki.tell_keeper", {"ask_again": True}, self.wiki))
        self.committed(self.ran(15))
        self.assertEqual(self.asks(), [mid])
        self.assertEqual(self.wait(mid)["revision"], 1)
