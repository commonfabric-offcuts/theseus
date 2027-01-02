from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
import uuid
from pathlib import Path
import unittest
from unittest import mock

from aim_next import Store
from aim_next import hosted_notice
from aim_next.cover_refresh import HANDED_REFRESHES, QUIET_MS, UNCHANGED_MS
from aim_next.profile import write_profile
from test_cover_refresh import CoverRefreshCase


class RequestCase(CoverRefreshCase):
    def request(self, target_type="cover", op=None):
        return self.refresh(op=op) if target_type == "cover" else self.command(
            "message.refresh", target={"message_id": self.answer}, expected={"message_revision": 1}, op=op)

    def unchanged_message_effects(self):
        tables = ("messages", "message_addressees", "message_marks", "message_exposures", "reply_horizons",
                  "topic_waiting", "conversation_waits", "conversation_items", "conversation_takes", "dossier_order",
                  "ask_cover_links", "cover_waiting", "topics", "topic_participants")
        return {name: self.sql('SELECT * FROM "' + name + '" ORDER BY rowid') for name in tables}

    def delivery(self, refresh, actor="agent-b"):
        items = self.store.view(actor, "deliveries", {"limit": 100})["items"]
        found = [item for item in items if item.get("request", {}).get("id") == refresh["request_id"]]
        self.assertEqual(len(found), 1, "the addressed agent must have exactly one durable request delivery")
        return found[0]

    def control_clock(self):
        self.now = 2_000_000_000_000
        for name in ("aim_next.cover_refresh._now_ms", "aim_next.delivery._now_ms"):
            patch = mock.patch(name, side_effect=lambda: self.now)
            patch.start()
            self.addCleanup(patch.stop)

    def complete(self, refresh, actor="agent-b", op=None):
        return self.command("refresh.complete", target={"request_id": refresh["request_id"]}, actor=actor, op=op)

    def status(self, kind, actor="owner"):
        if kind == "cover":
            return self.read(actor=actor)["refresh"]
        return self.source({"kind": "message", "id": self.answer}, actor)["acts"]["message_refresh"]

    def ack_request(self, refresh):
        self.committed(self.command("delivery.ack", target={"delivery_id": self.delivery(refresh)["id"]}, actor="agent-b"))

    def open_runner(self):
        guard = self.store.runner_guard("fixture-2328")
        guard.__enter__()
        self.addCleanup(guard.close)
        thread = "12345678-1234-4234-8234-123456789abc"
        home = Path(self.temp.name).resolve() / "home"
        home.mkdir()
        self.assertEqual(self.store.provision_route_pin(guard, "agent-b", {
            "kind": "codex-hosted-stdio", "protocol_version": 1, "thread_id": thread,
            "codex_home": str(home),
        })["status"], "provisioned")
        return guard, self.store.acquire_runner(guard)["runner_token"], thread

    def hand(self, runner, turn_id, *, exact_deliveries=None):
        guard, token, thread = runner
        claim, = self.store.claim_wakes(guard, token, ["agent-b"])["claims"]
        items = self.store.view("agent-b", "deliveries", {"limit": 100})["items"]
        notice = hosted_notice.notice(items, claim["handed_seq"], "agent-b", claim["attempt_id"])
        hand = self.store.finish_wake(guard, token, claim["claim_token"], "handed", turn={
            "thread_id": thread, "turn_id": turn_id, "mode": "start", "client_id": "theseus:" + claim["attempt_id"],
            "announced_seq": notice["announced_seq"],
            "refresh_deliveries": notice["refresh_deliveries"] if exact_deliveries is None else exact_deliveries,
        })
        self.assertEqual(hand["status"], "settled", hand)
        return claim["attempt_id"]

    def drain_agent_inbox(self):
        for item in self.store.view("agent-b", "deliveries", {"limit": 100})["items"]:
            self.committed(self.command("delivery.ack", target={"delivery_id": item["id"]}, actor="agent-b"))

    def test_real_turn_handoff_and_every_terminal_status_are_versioned(self):
        self.control_clock()
        self.drain_agent_inbox()
        runner = self.open_runner()
        guard, token, thread = runner
        for index, status in enumerate(("completed", "failed", "interrupted", "lost")):
            kind = "cover" if index % 2 == 0 else "message"
            with self.subTest(kind=kind, status=status):
                request = self.committed(self.request(kind))["refresh"]
                self.assertEqual(request["phase"], "asked")
                self.now += 100
                attempt = self.hand(runner, "refresh-" + status)
                active = self.status(kind)
                self.assertEqual((active["phase"], active["taken_ms"], active["attempt_id"], active["quiet_at_ms"]),
                                 ("updating", self.now, attempt, None))
                self.ack_request(request)
                self.now += 100
                self.assertEqual(self.status(kind), active)
                with mock.patch("aim_next.cover_refresh._now_ms", return_value=self.now + QUIET_MS * 2):
                    self.assertEqual(self.status(kind)["phase"], "updating")
                    self.assertEqual(self.committed(self.request(kind))["refresh"], active)
                ended = self.store.end_hosted_turn(guard, token, thread, "refresh-" + status, status)
                self.assertEqual(ended["status"], "ended")
                asked = self.status(kind)
                self.assertEqual((asked["request_id"], asked["phase"], asked["taken_ms"], asked["attempt_id"],
                                  asked["last_turn_ms"], asked["quiet_at_ms"]),
                                 (request["request_id"], "asked", None, None, self.now, self.now + QUIET_MS))
                self.assertEqual(self.sql("SELECT key FROM metadata WHERE key=?", (HANDED_REFRESHES + attempt,)), [])
                self.committed(self.complete(asked))
                self.now += 100

    def test_handoff_is_bounded_to_its_notice_and_older_end_cannot_clear_a_newer_attempt(self):
        self.control_clock()
        runner = self.open_runner()
        first = self.committed(self.refresh())["refresh"]
        first_delivery = self.delivery(first)
        second = self.committed(self.request("message"))["refresh"]
        attempt = self.hand(runner, "first", exact_deliveries=[first_delivery["id"]])
        self.assertEqual(self.status("cover")["attempt_id"], attempt)
        self.assertEqual(self.status("message"), second)
        with sqlite3.connect(str(self.path)) as db:
            db.row_factory = sqlite3.Row
            self.store._refreshes_handed(db, "newer", "agent-b", [first_delivery["id"]],
                                         first_delivery["seq"], self.now + 1)
        guard, token, thread = runner
        self.assertEqual(self.store.end_hosted_turn(guard, token, thread, "first", "lost")["status"], "ended")
        self.assertEqual(self.status("cover")["attempt_id"], "newer")
        self.assertEqual(self.status("message"), second)

    def test_exact_handoff_survives_release_of_unrelated_held_delivery(self):
        self.control_clock()
        self.drain_agent_inbox()
        held_message = self.post("Check the travel dates", addressees=["agent-b"], intent="tell")
        holder = {"holder": "fixture-editor"}
        target = {"message_id": held_message}
        self.committed(self.command("message.edit_open", holder, target=target))
        request = self.committed(self.request())["refresh"]
        refresh_delivery = self.delivery(request)
        guard, token, thread = self.open_runner()
        claim, = self.store.claim_wakes(guard, token, ["agent-b"])["claims"]
        items = self.store.view("agent-b", "deliveries", {"limit": 100})["items"]
        notice = hosted_notice.notice(items, claim["handed_seq"], "agent-b", claim["attempt_id"])
        self.assertEqual(notice["refresh_deliveries"], [refresh_delivery["id"]])
        self.now += 100
        self.committed(self.command("message.edit_close", holder, target=target))
        hand = self.store.finish_wake(guard, token, claim["claim_token"], "handed", turn={
            "thread_id": thread, "turn_id": "unrelated-release", "mode": "start",
            "client_id": "theseus:" + claim["attempt_id"], "announced_seq": notice["announced_seq"],
            "refresh_deliveries": notice["refresh_deliveries"],
        })
        self.assertEqual((hand["status"], hand["handed_seq"], hand["next_due_ms"]),
                         ("settled", None, self.now))
        self.assertEqual((self.status("cover")["phase"], self.status("cover")["attempt_id"]),
                         ("updating", claim["attempt_id"]))
        self.now += 100
        self.assertEqual(self.store.end_hosted_turn(guard, token, thread, "unrelated-release", "completed")["status"],
                         "ended")
        current = self.status("cover")
        self.assertEqual((current["phase"], current["last_turn_ms"], current["quiet_at_ms"]),
                         ("asked", self.now, self.now + QUIET_MS))

    def test_prompt_recovery_adopts_exact_refresh_on_a_live_turn(self):
        self.control_clock()
        self.drain_agent_inbox()
        self.store.register_actor("tony", "human", "Reserved owner")
        self.committed(self.command("agent_prompt.save", {"body": "Check refresh requests"},
                                    target={"actor_id": "agent-b"}, expected={"prompt_revision": 0}, actor="tony"))
        guard, token, thread = self.open_runner()
        child = self.store.record_hosted_child(guard, token, str(Path(self.temp.name).resolve() / "home"),
                                               1001, "fixture-start")["child_id"]
        request = self.committed(self.request())["refresh"]
        first, = self.store.claim_wakes(guard, token, ["agent-b"])["claims"]
        self.post("Notice arrived during the claim", addressees=["agent-b"], intent="tell")
        items = self.store.view("agent-b", "deliveries", {"limit": 100})["items"]
        notice = hosted_notice.notice(items, first["handed_seq"], "agent-b", first["attempt_id"])
        self.assertGreater(notice["announced_seq"], first["captured_seq"])
        before = {"turn_id": None, "active": False, "clients": [], "settled_client": None,
                  "announced_seq": notice["announced_seq"], "refresh_deliveries": notice["refresh_deliveries"]}
        prepared = self.store.hosted_prompt_for_start(guard, token, "agent-b", thread,
                                                      first["claim_token"], child, before)
        self.assertEqual(prepared["status"], "prepared")
        self.ack_request(request)
        self.assertEqual(self.store.finish_wake(guard, token, first["claim_token"], "unavailable",
                                                reason="child_exited")["status"], "settled")
        second, = self.store.claim_wakes(guard, token, ["agent-b"])["claims"]
        self.assertTrue(second.get("recover_refresh_start"))
        inspect = self.store.hosted_prompt_for_start(guard, token, "agent-b", thread, second["claim_token"], child)
        self.assertTrue(inspect["pending_start"]["refresh_handoff"])
        client = "theseus:" + first["attempt_id"]
        observed = {"turn_id": "recovered-refresh", "active": True, "clients": [client],
                    "settled_client": None, "turn_status": "inProgress"}
        self.now += 100
        recovered = self.store.hosted_prompt_for_start(guard, token, "agent-b", thread,
                                                       second["claim_token"], child, observed)
        self.assertEqual(recovered["status"], "active")
        self.assertEqual(recovered["recovered_start"], {"turn_id": "recovered-refresh", "client_id": client})
        active = self.status("cover")
        self.assertEqual((active["phase"], active["attempt_id"]), ("updating", first["attempt_id"]))
        self.assertEqual(self.sql("SELECT claim_token FROM recipient_schedule WHERE recipient_id='agent-b'"),
                         [(second["claim_token"],)])
        self.now += 100
        self.assertEqual(self.store.end_hosted_turn(guard, token, thread, "recovered-refresh", "completed")["status"],
                         "ended")
        self.assertEqual(self.status("cover")["last_turn_ms"], self.now)

    def test_non_hosted_ack_leaves_asked_and_quiet_ask_again_replaces_old_delivery_atomically(self):
        self.control_clock()
        self.drain_agent_inbox()
        cover = self.committed(self.refresh())["refresh"]
        message = self.committed(self.request("message"))["refresh"]
        delivery = self.delivery(message)
        self.ack_request(cover)
        self.now += QUIET_MS - 1
        self.assertEqual(self.status("cover"), cover)
        self.assertTrue(self.committed(self.request("message"))["coalesced"])
        self.now += 1
        self.assertEqual(self.status("cover")["phase"], "quiet")
        self.assertEqual(self.status("message")["phase"], "quiet")
        selection = self.store.view("owner", "dossier_selection", {"topic_id": "t1", "message_ids": [self.root]})
        self.assertTrue(selection["items"][0]["cover_refresh_eligible"])
        self.assertFalse(selection["items"][0]["cover_refresh_pending"])
        self.rejected(self.command("message.refresh", target={"message_id": self.answer},
                                   expected={"message_revision": 1}, actor="outsider"), "FORBIDDEN")
        self.rejected(self.command("message.refresh", target={"message_id": self.answer},
                                   expected={"message_revision": 1}, actor="agent-b"), "UPDATE_AUTHOR_REQUIRED")
        self.rejected(self.command("message.refresh", target={"message_id": self.answer},
                                   expected={"message_revision": 0}), "REVISION_CONFLICT")
        with sqlite3.connect(str(self.path)) as db:
            db.execute("CREATE TRIGGER reject_replacement BEFORE INSERT ON refresh_requests "
                       "BEGIN SELECT RAISE(ABORT,'forced replacement rollback'); END")
        failed = self.request("message", op="try-again")
        self.rejected(failed, "INTERNAL_ERROR")
        self.assertFalse(failed["recorded"])
        self.assertEqual(self.delivery(message), delivery)
        self.assertEqual(self.sql("SELECT closed FROM health_watches WHERE source_id=?", (message["request_id"],)), [(0,)])
        with sqlite3.connect(str(self.path)) as db:
            db.execute("DROP TRIGGER reject_replacement")
        receipt = self.request("message", op="try-again")
        renewed = self.committed(receipt)["refresh"]
        self.assertNotEqual(renewed["request_id"], message["request_id"])
        self.assertEqual(renewed["phase"], "asked")
        self.assertGreater(self.delivery(renewed)["seq"], delivery["seq"])
        self.assertEqual(self.sql("SELECT state FROM deliveries WHERE id=?", (delivery["id"],)), [("cancelled",)])
        self.assertEqual(self.sql("SELECT closed FROM health_watches WHERE source_id IN (?,?) ORDER BY closed",
                                  (message["request_id"], renewed["request_id"])), [(0,), (1,)])
        self.assertEqual(self.request("message", op="try-again"), receipt)
        self.assertEqual(self.store.runner_schedule(["agent-b"])["next_due_ms"], self.now)
        guard, token, _ = self.open_runner()
        wake, = self.store.claim_wakes(guard, token, ["agent-b"])["claims"]
        self.assertEqual(wake["captured_seq"], self.delivery(renewed)["seq"])

    def test_an_agent_finish_without_edit_expires_or_gives_way_to_a_content_edit(self):
        self.control_clock()
        for kind in ("cover", "message"):
            with self.subTest(kind=kind):
                request = self.committed(self.request(kind))["refresh"]
                self.rejected(self.complete(request, actor="owner"), "FORBIDDEN")
                self.rejected(self.complete(request, actor="agent-a"), "FORBIDDEN")
                before = self.unchanged_message_effects()
                self.now += 100
                receipt = self.complete(request, op="done-" + kind)
                ready = self.committed(receipt)["refresh"]
                self.assertEqual((ready["phase"], ready["completed_ms"], ready["completed_revision"]),
                                 ("up_to_date", self.now, None))
                self.assertEqual(self.unchanged_message_effects(), before)
                self.assertEqual(self.sql("SELECT closed FROM health_watches WHERE source_id=?", (request["request_id"],)), [(1,)])
                self.assertEqual(self.complete(request, op="done-" + kind), receipt)
                with mock.patch("aim_next.cover_refresh._now_ms", return_value=self.now + UNCHANGED_MS - 1):
                    self.assertEqual(self.status(kind), ready)
                with mock.patch("aim_next.cover_refresh._now_ms", return_value=self.now + UNCHANGED_MS):
                    self.assertIsNone(self.status(kind))

                # Even before the result expires, an intentional request wakes
                # the agent again. Its predecessor cannot complete the new one.
                second = self.committed(self.request(kind))["refresh"]
                self.assertEqual(second["phase"], "asked")
                self.assertNotEqual(second["request_id"], request["request_id"])
                self.rejected(self.complete(ready), "RESOURCE_NOT_CURRENT")
                self.committed(self.complete(second))
                if kind == "cover":
                    self.write({"stands": "Road opened early"}, actor="owner")
                else:
                    body = self.source({"kind": "message", "id": self.answer})["body"]
                    edited = body.replace("The lake opens in May", "We open early")
                    self.committed(self.command("message.edit", {"body": edited}, {"message_id": self.answer},
                                                {"message_revision": 1}, actor="agent-b"))
                self.assertIsNone(self.status(kind))

    def test_no_pickup_from_cleanup_and_no_whisper_status_for_other_readers(self):
        self.control_clock()
        runner = self.open_runner()
        public = self.post("Source eligible for unsend")
        self.write({"stands": "Public road"}, root=public)
        request = self.committed(self.refresh(root=public))["refresh"]
        self.committed(self.command("message.unsend", target={"message_id": public}))
        self.assertEqual(self.sql("SELECT state FROM deliveries WHERE request_id=?", (request["request_id"],)), [("cancelled",)])
        self.assertEqual(self.sql("SELECT count(*) FROM message_acts WHERE message_id=? AND kind='cover_refresh'", (public,)), [(1,)])
        hidden = self.post("Private cabin details", addressees=["agent-b"], whisper=True)
        self.write({"stands": "Private road"}, root=hidden)
        secret = self.committed(self.refresh(root=hidden))["refresh"]
        self.participation("other-reader", True)
        scope = {"kind": "actor", "id": "other-reader"}
        baseline = self.store.view("other-reader", "changes", {"scope": scope})["checkpoint"]
        attempt = self.hand(runner, "private")
        self.assertEqual(self.read(hidden)["refresh"]["attempt_id"], attempt)
        self.assertEqual(self.read(hidden, "agent-b")["refresh"]["request_id"], secret["request_id"])
        self.rejected(self.read(hidden, "other-reader"), "FORBIDDEN")
        page = self.store.view("other-reader", "changes", {"scope": scope, "cursor": baseline})
        self.assertFalse(any(row["resource_kind"] == "acts" for row in page["items"]))
        self.assertEqual(self.sql("SELECT count(*) FROM message_acts WHERE message_id=? AND kind='cover_refresh'", (public,)), [(1,)])

    def test_readers_get_live_refresh_acts_for_both_pinned_target_kinds(self):
        self.control_clock()
        self.participation("other-reader", True)
        readers = ("owner", "other-reader")
        pins = {"cover": self.root, "message": self.answer}
        for reader in readers:
            for kind, mid in pins.items():
                self.committed(self.command("topic_pin.set", {"kind": kind, "pinned": True},
                                            {"topic_id": "t1", "message_id": mid}, actor=reader))
        cursors = {}
        for reader in readers:
            cursors[reader] = self.store.view(reader, "changes", {"scope": {"kind": "actor", "id": reader}})["checkpoint"]

        def observe(phase):
            for reader in readers:
                observed = self.store.view(reader, "changes", {
                    "scope": {"kind": "actor", "id": reader}, "cursor": cursors[reader], "pin_topic": "t1",
                })
                self.assertEqual(len([r for r in observed["items"] if r["resource_kind"] == "acts" and r["pin_hit"]]), 2)
                cursors[reader] = observed["checkpoint"]
                summaries = self.store.view(reader, "topic_pins", {"topic_id": "t1"})["pins"]
                self.assertEqual({pin["kind"] for pin in summaries}, set(pins))
                for pin in summaries:
                    self.assertEqual(pin["refresh"]["phase"], phase)
                    self.assertEqual(pin["refresh"], self.status(pin["kind"], reader))
                rail = self.store.view(reader, "rail_pins", {})["items"]
                message, = [pin for pin in rail if pin["id"] == self.answer]
                self.assertEqual(message["refresh"], self.status("message", reader))

        requests = [self.committed(self.request(kind))["refresh"] for kind in pins]
        observe("asked")
        runner = self.open_runner()
        guard, token, thread = runner
        self.hand(runner, "both")
        observe("updating")
        self.store.end_hosted_turn(guard, token, thread, "both", "completed")
        observe("asked")
        for request in requests:
            self.committed(self.complete(request))
        observe("up_to_date")

    def test_failed_route_and_restart_keep_the_same_request_for_existing_runner_recovery(self):
        for actor in ("agent-a", "agent-b"):
            for item in self.store.view(actor, "deliveries", {"limit": 100})["items"]:
                self.committed(self.command("delivery.ack", target={"delivery_id": item["id"]}, actor=actor))
        now = [2000000000000]
        with mock.patch("aim_next.delivery._now_ms", side_effect=lambda: now[0]):
            refresh = self.committed(self.refresh())["refresh"]
            delivery = self.delivery(refresh)
            with self.store.runner_guard("fixture-request829") as guard:
                acquired = self.store.acquire_runner(guard)
                self.assertEqual(acquired["status"], "acquired")
                token = acquired["runner_token"]
                self.assertEqual(self.store.claim_wakes(guard, token, ["agent-a"])["claims"], [])
                claims = self.store.claim_wakes(guard, token, ["agent-b"])["claims"]
                self.assertEqual(len(claims), 1)
                claim = claims[0]
                self.assertEqual((claim["recipient_id"], claim["captured_seq"]), ("agent-b", delivery["seq"]))
                self.assertNotIn(delivery["request"]["body"], json.dumps(claim))
                settled = self.store.finish_wake(guard, token, claim["claim_token"], "unavailable", reason="route_unavailable")
                self.assertEqual(settled["status"], "settled")
                self.assertGreater(settled["next_due_ms"], now[0])
                self.assertEqual(self.delivery(refresh), delivery)
                self.pending()
                now[0] = settled["next_due_ms"]
            self.store = Store(self.path, "test-instance", expected_binding=self.binding)
            with self.store.runner_guard("fixture-request829-restarted") as guard:
                token = self.store.acquire_runner(guard)["runner_token"]
                retry = self.store.claim_wakes(guard, token, ["agent-b"])["claims"]
                self.assertEqual(len(retry), 1)
                self.assertNotEqual(retry[0]["attempt_id"], claim["attempt_id"])
                self.assertEqual(retry[0]["captured_seq"], delivery["seq"])
                self.assertEqual(self.store.finish_wake(guard, token, claim["claim_token"], "accepted")["status"], "stale")
                self.assertEqual(self.delivery(refresh), delivery)
                self.committed(self.command("delivery.ack", target={"delivery_id": delivery["id"]}, actor="agent-b"))
                self.assertEqual(self.store.finish_wake(guard, token, retry[0]["claim_token"], "accepted")["status"], "settled")
                self.assertEqual(self.store.runner_schedule(["agent-b"])["next_due_ms"], None)
                self.pending()

    def test_both_commands_are_one_durable_request_without_message_side_effects(self):
        for kind in ("cover", "message"):
            with self.subTest(kind=kind):
                before = self.unchanged_message_effects()
                old_deliveries = self.sql("SELECT * FROM deliveries ORDER BY seq")
                receipt = self.request(kind, op="request-" + kind)
                refresh = self.committed(receipt)["refresh"]
                self.assertEqual(self.unchanged_message_effects(), before, "a refresh must not publish an attributed reply or its effects")
                self.assertNotIn("request_message_id", refresh)
                self.assertNotIn("body", refresh)
                item = self.delivery(refresh)
                request = item["request"]
                self.assertEqual((request["requester_id"], request["recipient_id"], request["root_id"], request["observed_revision"]),
                                 ("owner", "agent-b", self.root, 1))
                self.assertEqual(request["message_id"], self.root if kind == "cover" else self.answer)
                self.assertNotIn("message", item)
                self.assertIsNone(item["message_id"])
                self.assertEqual(item["reasons"], ["request"])
                self.assertEqual(self.sql("SELECT * FROM deliveries ORDER BY seq")[:-1], old_deliveries)
                self.assertEqual(self.request(kind, op="request-" + kind), receipt)
                self.assertEqual(self.committed(self.request(kind))["refresh"], refresh)
                self.assertEqual(self.sql("SELECT count(*) FROM refresh_requests WHERE id=?", (refresh["request_id"],)), [(1,)])
                self.store = Store(self.path, "test-instance", expected_binding=self.binding)
                self.assertEqual(self.delivery(refresh), item)

    def test_instruction_words_are_exact_and_only_recipient_delivery_has_them(self):
        refresh = self.committed(self.refresh())["refresh"]
        item = self.delivery(refresh)
        expected = ("Please rewrite this dossier's cover from its latest facts. "
                    "Read the whole dossier and its current cover, retain source attribution, waits and defaults, "
                    "payload kind/link and the owner's Done record. "
                    "Put one sentence the reader needs first in --stands, or use --settled for a closed cover. "
                    "Put current facts and numbers in a simple table in plain language: one row per thing the reader "
                    "tracks, with its name in the first column; 2 to 4 columns and at most 7 rows; dates written out "
                    "(Nov 27, 3 PM), units in the column header, and no IDs or hashes. Place each table under the "
                    "heading it answers, usually What, When or Who. Use sentences, not a table, for reasons, decisions "
                    "and anything under three rows. Put history, step-by-step logs, raw output and superseded values "
                    "under a last heading, ## Log; like every section, it folds. "
                    "Use aim-next cover %s --expected N with the current cover revision. "
                    "This refresh observed revision 1. A changed agent cover write completes it. "
                    "If it is already up to date, run aim-next refresh-done %s. "
                    "After you handle the request, acknowledge its delivery." % (self.root, refresh["request_id"]))
        self.assertEqual(item["request"]["body"], expected)
        for actor in ("owner", "agent-a", "other-reader", "outsider"):
            self.assertEqual(self.store.view(actor, "delivery", {"delivery_id": item["id"]})["error"]["code"], "FORBIDDEN")
            self.assertNotIn(expected, json.dumps(self.store.view(actor, "deliveries", {"limit": 100})))
            self.assertNotIn(expected, json.dumps(self.store.view(actor, "topic_messages", {"topic_id": "t1", "limit": 100})))
            self.assertNotIn(expected, json.dumps(self.read(actor=actor)))
        notice = hosted_notice.notice([item], None, "agent-b", "fixture-attempt")
        self.assertIn("request in topic", notice["input"][0]["text"])
        self.assertIn(self.root, notice["input"][0]["text"])
        self.assertIn(expected, next(iter(notice["additionalContext"].values()))["value"])
        self.assertEqual(notice["announced_seq"], item["seq"])
        self.assertNotIn("from owner, message", notice["input"][0]["text"])

    def test_request_and_delivery_act_receipt_rollback_together(self):
        with sqlite3.connect(str(self.path)) as db:
            db.execute("CREATE TRIGGER reject_request_delivery BEFORE INSERT ON deliveries WHEN NEW.request_id IS NOT NULL "
                       "BEGIN SELECT RAISE(ABORT,'request delivery fixture'); END")
        before = self.records()
        failed = self.refresh(op="request-rollback")
        self.rejected(failed, "INTERNAL_ERROR")
        self.assertFalse(failed["recorded"])
        self.assertEqual(self.records(), before)
        with sqlite3.connect(str(self.path)) as db:
            db.execute("DROP TRIGGER reject_request_delivery")
        refresh = self.committed(self.refresh(op="request-rollback"))["refresh"]
        self.assertEqual(self.delivery(refresh)["state"], "pending")

    def test_ack_does_not_complete_and_next_real_write_keeps_request_identity(self):
        refresh = self.committed(self.refresh())["refresh"]
        item = self.delivery(refresh)
        ack = self.command("delivery.ack", target={"delivery_id": item["id"]}, actor="agent-b", op="request-ack")
        self.committed(ack)
        self.assertEqual(self.command("delivery.ack", target={"delivery_id": item["id"]}, actor="agent-b", op="request-ack"), ack)
        self.pending()
        self.write({"stands": "Actually checked the changed road"})
        done = self.read()["refresh"]
        self.assertEqual(done["state"], "completed")
        self.assertEqual(done["request_id"], refresh["request_id"])
        self.assertEqual(done["completed_by"], "agent-b")
        self.assertGreaterEqual(done["completed_ms"], refresh["at_ms"])
        self.assertEqual(self.store.view("agent-b", "delivery", {"delivery_id": item["id"]})["item"]["state"], "acknowledged")

    def test_message_edit_only_completes_its_own_request_and_keeps_instructions(self):
        refresh = self.committed(self.request("message"))["refresh"]
        item = self.delivery(refresh)
        self.assertEqual(item["request"]["body"], (
            "Please bring your same message %s up to date with what has happened since it was written. "
            "Read that message and the later facts, then edit that message in place with aim-next edit %s "
            "--expected N using its current ordinary message revision. Keep source attribution and exact "
            "message identity; do not post a replacement. This request observed revision 1. A new "
            "ordinary revision of that same message completes it. If it is already up to date, "
            "run aim-next refresh-done %s. After you handle the request, acknowledge its delivery."
            % (self.answer, self.answer, refresh["request_id"])))
        self.write({"stands": "A cover is a different target"})
        self.assertEqual(self.source({"kind": "message", "id": self.answer})["acts"]["message_refresh"]["state"], "pending")
        body = self.source({"kind": "message", "id": self.answer})["body"].replace("The lake opens in May", "The lake now opens in June")
        self.committed(self.command("message.edit", {"body": body}, target={"message_id": self.answer},
                                    expected={"message_revision": 1}, actor="agent-b"))
        done = self.source({"kind": "message", "id": self.answer})["acts"]["message_refresh"]
        self.assertEqual((done["state"], done["request_id"], done["completed_revision"]), ("completed", refresh["request_id"], 2))
        self.assertEqual(self.delivery(refresh)["request"]["body"], item["request"]["body"])

    def test_private_request_has_no_subscriber_or_read_through_side_effect(self):
        private = self.post("Private cabin details", addressees=["agent-b"], whisper=True)
        self.write({"stands": "Private checked road"}, root=private)
        before = self.unchanged_message_effects()
        refresh = self.committed(self.refresh(root=private))["refresh"]
        self.assertEqual(self.unchanged_message_effects(), before)
        item = self.delivery(refresh)
        self.assertEqual(item["request"]["root_id"], private)
        for actor in ("owner", "agent-a", "outsider"):
            self.assertIn("error", self.store.view(actor, "delivery", {"delivery_id": item["id"]}))
        self.assertEqual(self.sql("SELECT count(*) FROM deliveries WHERE request_id=?", (refresh["request_id"],)), [(1,)])
        for actor in ("owner", "agent-b"):
            self.committed(self.command("topic.read_through", {"seq": 999999}, target={"topic_id": "t1"}, actor=actor))
        self.assertEqual(self.delivery(refresh)["state"], "pending")

    def test_actual_cli_inbox_watch_and_ack_keep_full_request_and_normal_delivery(self):
        for item in self.store.view("agent-b", "deliveries", {"limit": 100})["items"]:
            self.committed(self.command("delivery.ack", target={"delivery_id": item["id"]}, actor="agent-b"))
        profile = Path(self.temp.name) / "request-agent.json"
        write_profile(profile, str(self.path.resolve()), "test-instance", "agent-b", binding=self.binding)
        observations = []
        def run(*args):
            cache = str(Path(self.temp.name) / ("cache-cli-" + uuid.uuid4().hex))
            argv = [sys.executable, "-I", "-X", "pycache_prefix=" + cache,
                    str(Path(__file__).resolve().parents[1] / "bin/aim-next"), "--profile", str(profile), *args]
            result = subprocess.run(argv, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=15)
            observations.append({"argv": argv, "exit": result.returncode, "stdout": result.stdout, "stderr": result.stderr})
            self.assertEqual(result.returncode, 0, observations[-1])
            self.assertEqual(result.stderr, "", observations[-1])
            return result.stdout
        for kind in ("cover", "message"):
            refresh = self.committed(self.request(kind))["refresh"]
            item = self.delivery(refresh)
            for text in (run("inbox"), run("watch", "--once")):
                self.assertTrue(text.startswith('request "'), text)
                self.assertIn(" ".join(item["request"]["body"].split()), text)
                self.assertIn(self.root, text)
                self.assertIn("observed revision 1", text)
                self.assertEqual(len(text.splitlines()), 1)
                self.assertFalse(text.startswith(("acknowledged", "change", "watching", "Fast Trains")))
            self.assertIn("Already up to date", run("refresh-done", refresh["request_id"]))
            self.assertIn("acknowledged", run("ack", item["id"]))
            self.assertEqual(run("inbox"), "inbox empty\n")
        ordinary = self.post("Ordinary words still arrive", addressees=["agent-b"], intent="tell")
        text = run("watch", "--once")
        self.assertTrue(text.startswith('delivery "'), text)
        self.assertIn("Ordinary words still arrive", text)
        self.assertTrue(self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-b'", (ordinary,)))
        print("CLI829_PROOF " + json.dumps(observations), flush=True)

    def test_new_cycle_keeps_history_and_delivery_keys_distinct_without_affecting_old_message(self):
        first = self.committed(self.refresh())["refresh"]
        first_delivery = self.delivery(first)
        self.write({"stands": "First completed write"})
        second = self.committed(self.refresh())["refresh"]
        second_delivery = self.delivery(second)
        self.assertNotEqual(first["request_id"], second["request_id"])
        self.assertNotEqual(first_delivery["id"], second_delivery["id"])
        self.assertGreater(second_delivery["seq"], first_delivery["seq"])
        self.assertEqual(self.sql("SELECT count(*) FROM refresh_requests WHERE message_id=?", (self.root,)), [(2,)])
        self.assertEqual(self.sql("SELECT count(*) FROM message_acts WHERE message_id=? AND kind='cover_refresh'", (self.root,)), [(3,)])
        self.assertEqual(self.store.view("agent-b", "delivery", {"delivery_id": first_delivery["id"]})["item"], first_delivery)

    def test_lost_source_reach_hides_request_without_granting_new_reach(self):
        refresh = self.committed(self.refresh())["refresh"]
        item = self.delivery(refresh)
        self.participation("agent-b", False)
        self.sql("DELETE FROM workspace_members WHERE workspace_id='w1' AND actor_id='agent-b'")
        # Existing source delivery may grant source reach; remove that fixture
        # row only, keeping the request as the subject of the permission check.
        with sqlite3.connect(str(self.path)) as db:
            db.execute("DELETE FROM delivery_reasons WHERE delivery_id IN (SELECT id FROM deliveries WHERE recipient_id='agent-b' AND message_id IS NOT NULL)")
            db.execute("DELETE FROM deliveries WHERE recipient_id='agent-b' AND message_id IS NOT NULL")
        self.assertNotIn(item["request"]["body"], json.dumps(self.store.view("agent-b", "deliveries", {"limit": 100})))
        direct = self.store.view("agent-b", "delivery", {"delivery_id": item["id"]})
        self.assertIn("error", direct)
        self.assertEqual(direct["error"]["code"], "FORBIDDEN")


def load_tests(loader, tests, pattern):
    return unittest.TestSuite(RequestCase(name) for name in RequestCase.__dict__ if name.startswith("test_"))
