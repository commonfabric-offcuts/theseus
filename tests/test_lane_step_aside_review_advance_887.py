from __future__ import annotations

import sqlite3
import unittest
from unittest.mock import patch

from aim_next import hosted_notice, piece_freeze, queue_wake, wake_adapter
from test_pipeline_steering import PipelineCase
import test_ship_wake_511
from test_queue_wake import BUILDER, QueueWakeFixture


OTHER_LANE = test_ship_wake_511.OTHER_LANE
BASE = "1" * 40
HEAD = "2" * 40
HEAD2 = "3" * 40
CARRY = "4" * 40
CARRY2 = "5" * 40


class BlockedLaneStepAsideCase(QueueWakeFixture):
    topic = test_ship_wake_511.ShipWakeCase.topic
    start = test_ship_wake_511.ShipWakeCase.start
    review = test_ship_wake_511.ShipWakeCase.review
    freeze = test_ship_wake_511.ShipWakeCase.freeze
    add_item = test_ship_wake_511.ShipWakeCase.add_item
    record = test_ship_wake_511.ShipWakeCase.record
    clear = test_ship_wake_511.ShipWakeCase.clear

    def setUp(self):
        super().setUp()
        clock = patch("aim_next.store._now_ms", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        for module in ("conversation", "delivery", "piece_clock", "piece_freeze", "pipeline", "questions", "reactions", "withdrawal"):
            mclock = patch(f"aim_next.{module}._now_ms", side_effect=lambda: self.now)
            mclock.start()
            self.addCleanup(mclock.stop)
        self.assign(BUILDER, ["build"])
        self.assign(OTHER_LANE, ["build"])
        pipeline = self.store.view("owner", "pipeline", self.workspace)["pipeline"]
        self.committed(self.command("pipeline.configure", {"enabled": True, "ships_in_releases": True},
                                    self.workspace, {"pipeline_revision": pipeline["version"]}))
        pipeline = self.store.view("owner", "pipeline", self.workspace)["pipeline"]
        self.committed(self.command("pipeline.stages_set", {"stages": [
            {"stage_id": "build", "name": "Build"},
            {"stage_id": "review", "name": "Review"},
            {"stage_id": "checks", "name": "Release checks", "scope": "release"},
        ]}, self.workspace, {"pipeline_revision": pipeline["version"]}))
        self.move_item(self.next, section="now")
        self.original = self.committed(self.start(self.next, BUILDER, "first-build"))["piece_id"]

    def _ask_wait(self, to, body):
        return {
            "root_id": None, "cover_revision": 0,
            "questions": [{
                "actor_id": member, "text": body, "options": [], "default": None,
                "reason": "Blocked Build piece needs an answer.",
            } for member in to if member == "owner"],
        }

    def holding_ask(self, piece, to=("owner",), *, actor=BUILDER, topic="first-build", body="Need a decision to unblock."):
        args = {"body": body, "intent": "ask", "addressees": list(to), "blocks": {"kind": "piece", "ref": piece}}
        if actor != "owner" and "owner" in to:
            args["ask_wait"] = self._ask_wait(to, body)
        return self.committed(self.command("message.post", args, {"topic_id": topic}, actor=actor))["message_id"]

    def edit_needs(self, number, needs):
        item = self.store.view("owner", "pipeline_item", dict(self.workspace, number=number))["item"]
        return self.committed(self.command("pipeline.item_edit", {"needs": list(needs)},
                                           dict(self.workspace, number=number),
                                           {"item_revision": item["version"]}))

    def handoff_record(self, piece):
        with sqlite3.connect(self.path) as db:
            return queue_wake._record(db, piece_freeze.HANDOFF + piece)

    def test_holding_ask_frees_lane_coder_takes_next_and_answer_offers_piece_back(self):
        ready = self.add_next("First independent item")
        following = self.add_next("Second independent item")
        source = self.topic("blocked-next", BUILDER)
        self.clear(BUILDER)

        busy = self.start(ready, BUILDER, "blocked-next", actor=BUILDER, source=source, take=True)
        self.assertEqual(busy["error"]["code"], "LANE_BUSY")

        ask_id = self.holding_ask(self.original, to=("owner",))
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")
        self.assertEqual(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"], self.now)

        claim, = self.claims()
        wake_adapter._claim(claim)
        self.assertEqual(claim["builder_wake"]["kind"], "handoff")
        self.assertEqual(claim["builder_wake"]["reason"], "blocked")
        self.assertEqual(claim["builder_wake"]["next_item"]["number"], ready)
        notice = hosted_notice.builder_notice(claim["builder_wake"], claim["captured_seq"], lane=BUILDER)
        self.assertIn("stepped aside a blocked Build piece", notice["input"][0]["text"])
        self.hand(claim, "blocked-handoff-turn")

        next_piece = self.committed(self.start(ready, BUILDER, "blocked-next",
                                               actor=BUILDER, source=source, take=True))["piece_id"]
        still_busy = self.start(following, BUILDER, "blocked-next", actor=BUILDER, source=source, take=True)
        self.assertEqual(still_busy["error"]["code"], "LANE_BUSY")
        self.assertIn(next_piece, still_busy["error"]["message"])
        self.end("blocked-handoff-turn")

        self.now += 10
        self.committed(self.command("message.post", {
            "body": "Go ahead with option A.", "intent": "tell", "addressees": [BUILDER],
            "reply_to": ask_id,
        }, {"topic_id": "first-build"}, actor="owner"))
        self.assertIsNone(self.handoff_record(self.original))
        self.clear(BUILDER)

        # While next_piece is still active in Build, unblocking the first piece preserves next_piece's lane.
        self.assertEqual(self.claims(), [])
        still_building_second = self.start(following, BUILDER, "blocked-next", actor=BUILDER, source=source, take=True)
        self.assertEqual(still_building_second["error"]["code"], "LANE_BUSY")
        self.assertIn(next_piece, still_building_second["error"]["message"])

        # Freezing the second piece and asking Audit on its topic still returns the unblocked original piece.
        self.now += 10
        self.assign(OTHER_LANE, ["audit"], 1)
        self.freeze(next_piece)
        self.committed(self.command("message.post", {
            "body": "Please Audit the frozen second piece.", "intent": "ask", "addressees": [OTHER_LANE],
        }, {"topic_id": "blocked-next"}, actor=BUILDER))
        reclaimed = self.start(following, BUILDER, "blocked-next", actor=BUILDER, source=source, take=True)
        self.assertEqual(reclaimed["error"]["code"], "LANE_BUSY")
        self.assertIn(self.original, reclaimed["error"]["message"])

        returned, = self.claims()
        wake_adapter._claim(returned)
        self.assertEqual(returned["builder_wake"], {
            "kind": "idle", "reason": "unblocked", "item": self.next, "topic": "first-build",
            "release": None, "with_deliveries": False,
        })
        ret_notice = hosted_notice.builder_notice(returned["builder_wake"], returned["captured_seq"], lane=BUILDER)
        self.assertIn("blocker cleared on your bound Build piece", ret_notice["input"][0]["text"])
        self.hand(returned, "returned-turn")
        self.end("returned-turn")
        self.assertEqual(self.claims(), [])

    def test_holding_ask_answered_by_thumb_immediately_offers_piece_back_on_free_lane(self):
        self.clear(BUILDER)
        ask_id = self.holding_ask(self.original, to=("owner",))
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")

        self.now += 10
        rev = self.store.view("owner", "reactions", {"message_id": ask_id})["reactions"]["thumb_revision"]
        self.committed(self.command("message.thumb", {"thumbed": True},
                                    {"message_id": ask_id}, {"thumb_revision": rev}, actor="owner"))
        self.assertIsNone(self.handoff_record(self.original))
        self.clear(BUILDER)

        next_item = self.add_next("Cannot jump ahead of unblocked piece")
        source = self.topic("after-thumb", BUILDER)
        busy = self.start(next_item, BUILDER, "after-thumb", actor=BUILDER, source=source, take=True)
        self.assertEqual(busy["error"]["code"], "LANE_BUSY")
        self.assertIn(self.original, busy["error"]["message"])

        returned, = self.claims()
        wake_adapter._claim(returned)
        self.assertEqual(returned["builder_wake"]["reason"], "unblocked")
        self.assertEqual(returned["builder_wake"]["item"], self.next)

    def test_holding_ask_addressed_only_to_own_lane_does_not_step_aside(self):
        ready = self.add_next("Blocked lane must not take this")
        source = self.topic("own-ask-next", BUILDER)
        self.clear(BUILDER)

        self.holding_ask(self.original, to=(BUILDER,), actor="owner", body="Can you check this on your own lane?")
        self.assertIsNone(self.handoff_record(self.original))
        busy = self.start(ready, BUILDER, "own-ask-next", actor=BUILDER, source=source, take=True)
        self.assertEqual(busy["error"]["code"], "LANE_BUSY")

    def test_multiple_holding_asks_thumb_takeback_withdraw_and_resolve(self):
        self.clear(BUILDER)
        ask1 = self.holding_ask(self.original, to=("owner",), body="Question one?")
        ask2 = self.holding_ask(self.original, to=(OTHER_LANE,), body="Question two?")
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")

        # Answering ask1 leaves ask2 holding the piece.
        rev = self.store.view("owner", "reactions", {"message_id": ask1})["reactions"]["thumb_revision"]
        self.committed(self.command("message.thumb", {"thumbed": True},
                                    {"message_id": ask1}, {"thumb_revision": rev}, actor="owner"))
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")

        # Taking back the thumb restores ask1; withdrawing ask1 still leaves ask2.
        rev = self.store.view("owner", "reactions", {"message_id": ask1})["reactions"]["thumb_revision"]
        self.committed(self.command("message.thumb", {"thumbed": False},
                                    {"message_id": ask1}, {"thumb_revision": rev}, actor="owner"))
        self.committed(self.command("message.withdraw", {}, {"message_id": ask1}, actor=BUILDER))
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")

        # Resolving ask2 clears the last blocker and offers the piece back.
        self.committed(self.command("message.resolve", {}, {"message_id": ask2}, actor=BUILDER))
        self.assertIsNone(self.handoff_record(self.original))
        self.clear(BUILDER)
        returned, = self.claims()
        self.assertEqual(returned["builder_wake"]["reason"], "unblocked")
        self.assertEqual(returned["builder_wake"]["item"], self.next)

    def test_unmet_needs_steps_aside_and_shipping_prerequisite_offers_piece_back(self):
        dep = self.add_item("Unshipped prerequisite", section="later")
        ready = self.add_next("Independent item while waiting on dep")
        following = self.add_next("Item after ready")
        source = self.topic("needs-next", BUILDER)
        self.clear(BUILDER)

        self.edit_needs(self.next, [dep])
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")

        claim, = self.claims()
        self.assertEqual(claim["builder_wake"]["kind"], "handoff")
        self.assertEqual(claim["builder_wake"]["reason"], "blocked")
        self.assertEqual(claim["builder_wake"]["next_item"]["number"], ready)
        self.hand(claim, "needs-take-turn")
        next_piece = self.committed(self.start(ready, BUILDER, "needs-next",
                                               actor=BUILDER, source=source, take=True))["piece_id"]
        self.end("needs-take-turn")

        # Freeze second piece while dep is still unshipped; lane is free until dep ships.
        self.now += 10
        self.freeze(next_piece)
        self.now += 10
        self.record(dep, release=1)
        self.assertIsNone(self.handoff_record(self.original))

        # Original piece reclaims the lane and is offered back ahead of following.
        busy = self.start(following, BUILDER, "needs-next", actor=BUILDER, source=source, take=True)
        self.assertEqual(busy["error"]["code"], "LANE_BUSY")
        self.assertIn(self.original, busy["error"]["message"])
        returned, = self.claims()
        self.assertEqual(returned["builder_wake"]["reason"], "unblocked")
        self.assertEqual(returned["builder_wake"]["item"], self.next)

    def link_bundle_slice(self, bundle, child):
        item = self.store.view("owner", "pipeline_item", dict(self.workspace, number=bundle))["item"]
        self.committed(self.command("pipeline.item_edit", {"slices": {"mode": "bundle", "children": [child]}},
                                    dict(self.workspace, number=bundle), {"item_revision": item["version"]}))

    def test_shipped_bundle_offers_build_piece_waiting_on_its_slice_back(self):
        bundle = self.add_item("Bundle", section="later")
        slice_item = self.add_item("Child slice", section="later")
        self.link_bundle_slice(bundle, slice_item)
        self.clear(BUILDER)
        self.edit_needs(self.next, [slice_item])
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")

        self.now += 10
        self.record(bundle, release=1)

        self.assertIsNone(self.handoff_record(self.original))
        returned, = self.claims()
        self.assertEqual(returned["builder_wake"]["reason"], "unblocked")
        self.assertEqual(returned["builder_wake"]["item"], self.next)

    def test_linking_shipped_bundle_offers_build_piece_waiting_on_its_slice_back(self):
        bundle = self.add_item("Shipped bundle", section="later")
        slice_item = self.add_item("Unlinked child slice", section="later")
        self.record(bundle, release=1)
        self.clear(BUILDER)
        self.edit_needs(self.next, [slice_item])
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")

        self.now += 10
        self.link_bundle_slice(bundle, slice_item)

        self.assertIsNone(self.handoff_record(self.original))
        returned, = self.claims()
        self.assertEqual(returned["builder_wake"]["reason"], "unblocked")
        self.assertEqual(returned["builder_wake"]["item"], self.next)

    def test_removing_unmet_needs_via_item_edit_offers_piece_back(self):
        dep = self.add_item("Prerequisite later removed", section="later")
        self.clear(BUILDER)
        self.edit_needs(self.next, [dep])
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")

        self.now += 10
        self.edit_needs(self.next, [])
        self.assertIsNone(self.handoff_record(self.original))
        returned, = self.claims()
        self.assertEqual(returned["builder_wake"]["reason"], "unblocked")
        self.assertEqual(returned["builder_wake"]["item"], self.next)

    def test_same_piece_prerequisite_does_not_self_block(self):
        self.review(self.original)
        first = self.add_item("First member", section="now")
        second = self.add_item("Second member needing first", section="now", needs=[first])
        ready = self.add_next("Next item")
        source = self.topic("pair-build", BUILDER)
        pair_piece = self.committed(self.command("pipeline.piece_start", {
            "numbers": [first, second], "topic_id": "pair-build", "stage_id": "build", "size": "small",
            "clock": {"lane": BUILDER, "work_class": "core", "source": source, "forecasts": []},
        }, self.workspace))["piece_id"]
        self.assertIsNone(self.handoff_record(pair_piece))
        busy = self.start(ready, BUILDER, "pair-next", actor=BUILDER, take=True)
        self.assertEqual(busy["error"]["code"], "LANE_BUSY")
        self.assertIn(pair_piece, busy["error"]["message"])

    def test_freeze_handoff_survives_clearing_an_earlier_holding_ask(self):
        ready = self.add_next("Ready after freeze")
        source = self.topic("after-freeze-ask", BUILDER)
        self.clear(BUILDER)

        ask_id = self.holding_ask(self.original, to=("owner",))
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")
        self.now += 10
        self.freeze(self.original)
        self.assertNotIn("reason", self.handoff_record(self.original))

        self.now += 10
        self.committed(self.command("message.post", {
            "body": "Answered after freeze.", "intent": "tell", "addressees": [BUILDER], "reply_to": ask_id,
        }, {"topic_id": "first-build"}, actor="owner"))
        self.assertIsNotNone(self.handoff_record(self.original))
        self.assertNotIn("reason", self.handoff_record(self.original))
        self.committed(self.start(ready, BUILDER, "after-freeze-ask", actor=BUILDER, source=source, take=True))

    def test_reblock_in_same_build_entry_emits_fresh_offer(self):
        ready = self.add_next("Waiting item")
        self.clear(BUILDER)

        ask1 = self.holding_ask(self.original, to=("owner",), body="First blocker?")
        first_claim, = self.claims()
        self.hand(first_claim, "first-block-turn")
        self.end("first-block-turn")
        self.assertEqual(self.claims(), [])

        self.now += 10
        self.committed(self.command("message.withdraw", {}, {"message_id": ask1}, actor=BUILDER))
        ret_claim, = self.claims()
        self.assertEqual(ret_claim["builder_wake"]["reason"], "unblocked")
        self.hand(ret_claim, "return-turn")
        self.end("return-turn")

        self.now += 10
        self.holding_ask(self.original, to=("owner",), body="Second blocker?")
        second_claim, = self.claims()
        self.assertEqual(second_claim["builder_wake"]["kind"], "handoff")
        self.assertEqual(second_claim["builder_wake"]["reason"], "blocked")
        self.assertEqual(second_claim["builder_wake"]["next_item"]["number"], ready)

    def test_lane_transfer_moves_blocked_handoff_to_new_lane(self):
        other_dest = dict(self.destination, thread_id="b0ff6768-c1f0-43dd-ab8a-7ceb70a936e8")
        self.add_hosted_route(OTHER_LANE, other_dest)
        ready = self.add_next("Eligible item")
        self.clear(BUILDER, OTHER_LANE)

        self.holding_ask(self.original, to=("owner",))
        self.assertEqual(self.handoff_record(self.original)["lane"], BUILDER)
        clock = self.store.view("owner", "pipeline_clock", {"piece_id": self.original})["record"]
        source = self.topic("transfer-note", OTHER_LANE)
        self.committed(self.command("pipeline.clock_record", {
            "kind": "lane", "lane": OTHER_LANE, "work_class": "core", "source": source,
        }, {"piece_id": self.original}, {"clock_revision": clock["revision"]}))

        self.assertEqual(self.handoff_record(self.original)["lane"], OTHER_LANE)
        claims = self.claims(routed=[BUILDER, OTHER_LANE])
        self.assertEqual([c["recipient_id"] for c in claims], [OTHER_LANE])
        self.assertEqual(claims[0]["builder_wake"]["next_item"]["number"], ready)

    def test_superseding_holding_ask_with_new_holding_ask_keeps_single_handoff(self):
        ready = self.add_next("Eligible item")
        self.clear(BUILDER)

        ask1 = self.holding_ask(self.original, to=(OTHER_LANE,), body="First question?")
        first_handoff = self.handoff_record(self.original)
        claim, = self.claims()
        self.assertEqual(claim["builder_wake"]["next_item"]["number"], ready)
        self.hand(claim, "supersede-turn")
        self.end("supersede-turn")
        self.assertEqual(self.claims(), [])

        self.now += 10
        self.committed(self.command("message.post", {
            "body": "Updated question?", "intent": "ask", "addressees": [OTHER_LANE],
            "reply_to": ask1, "reply_without_quote": "Superseding earlier holding Ask.",
            "blocks": {"kind": "piece", "ref": self.original},
        }, {"topic_id": "first-build"}, actor=BUILDER))
        self.assertEqual(self.handoff_record(self.original), first_handoff)
        self.assertEqual(self.claims(), [])

    def test_workspace_member_removal_unblocks_holding_ask_and_offers_piece_back(self):
        self.store.register_actor("helper", "agent", "Workspace Helper")
        ws = self.store.view("owner", "workspace", self.workspace)["workspace"]
        self.committed(self.command("workspace.member_set", {"actor_id": "helper", "present": True},
                                    self.workspace, {"workspace_revision": ws["version"]}))
        self.clear(BUILDER)

        self.holding_ask(self.original, to=("helper",), body="Can helper confirm?")
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")

        self.now += 10
        ws = self.store.view("owner", "workspace", self.workspace)["workspace"]
        self.committed(self.command("workspace.member_set", {"actor_id": "helper", "present": False},
                                    self.workspace, {"workspace_revision": ws["version"]}))
        self.assertIsNone(self.handoff_record(self.original))
        returned, = self.claims()
        self.assertEqual(returned["builder_wake"]["reason"], "unblocked")
        self.assertEqual(returned["builder_wake"]["item"], self.next)

    def _update_topic(self, topic_id, args, *, actor="owner"):
        version = self.store.view(actor, "topic", {"topic_id": topic_id})["topic"]["version"]
        return self.committed(self.command("topic.update", args, {"topic_id": topic_id},
                                           {"topic_revision": version}, actor=actor))

    def test_archiving_blocked_piece_topic_keeps_lane_free_and_unarchiving_preserves_active_next_piece(self):
        ready = self.add_next("Eligible item after archive")
        following = self.add_next("Third item behind active second")
        source = self.topic("after-archive-next", BUILDER)
        self.clear(BUILDER)

        ask_id = self.holding_ask(self.original, to=("owner",), topic="first-build")
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")

        # Archiving the blocked piece's own topic keeps the lane free for Next and does not record a return wake.
        self.now += 10
        self._update_topic("first-build", {"archived": True})
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")
        with sqlite3.connect(self.path) as db:
            self.assertIsNone(queue_wake._record(db, piece_freeze.RETURN_OFFER + BUILDER))

        claim, = self.claims()
        self.assertEqual(claim["builder_wake"]["kind"], "handoff")
        self.assertEqual(claim["builder_wake"]["reason"], "blocked")
        self.assertEqual(claim["builder_wake"]["next_item"]["number"], ready)
        self.hand(claim, "archived-next-turn")

        next_piece = self.committed(self.start(ready, BUILDER, "after-archive-next",
                                               actor=BUILDER, source=source, take=True))["piece_id"]
        self.end("archived-next-turn")
        busy = self.start(following, BUILDER, "after-archive-next", actor=BUILDER, source=source, take=True)
        self.assertEqual(busy["error"]["code"], "LANE_BUSY")
        self.assertIn(next_piece, busy["error"]["message"])

        # Unarchiving first-build while next_piece is building preserves next_piece on the lane.
        self.now += 10
        self._update_topic("first-build", {"archived": False})
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")
        self.assertEqual(self.claims(), [])
        still_busy = self.start(following, BUILDER, "after-archive-next", actor=BUILDER, source=source, take=True)
        self.assertEqual(still_busy["error"]["code"], "LANE_BUSY")
        self.assertIn(next_piece, still_busy["error"]["message"])

        # Answering the ask after unarchiving still preserves next_piece until next_piece leaves Build.
        self.now += 10
        self.committed(self.command("message.post", {
            "body": "Decision settled.", "intent": "tell", "addressees": [BUILDER], "reply_to": ask_id,
        }, {"topic_id": "first-build"}, actor="owner"))
        self.assertIsNone(self.handoff_record(self.original))
        self.clear(BUILDER)
        self.assertEqual(self.claims(), [])
        still_second = self.start(following, BUILDER, "after-archive-next", actor=BUILDER, source=source, take=True)
        self.assertEqual(still_second["error"]["code"], "LANE_BUSY")
        self.assertIn(next_piece, still_second["error"]["message"])

        self.now += 10
        self.review(next_piece)
        returned, = self.claims()
        self.assertEqual(returned["builder_wake"]["reason"], "unblocked")
        self.assertEqual(returned["builder_wake"]["item"], self.next)

    def test_unarchiving_topic_whose_blocker_cleared_while_archived_preserves_active_second_piece(self):
        prereq = self.add_item("Prerequisite shipped while archived", section="now")
        ready = self.add_next("Second item while archived")
        following = self.add_next("Third item")
        source = self.topic("needs-archived-next", BUILDER)
        self.clear(BUILDER)

        self.edit_needs(self.next, [prereq])
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")

        self.now += 10
        self._update_topic("first-build", {"archived": True})
        claim, = self.claims()
        self.assertEqual(claim["builder_wake"]["next_item"]["number"], ready)
        self.hand(claim, "needs-archived-turn")
        next_piece = self.committed(self.start(ready, BUILDER, "needs-archived-next",
                                               actor=BUILDER, source=source, take=True))["piece_id"]
        self.end("needs-archived-turn")

        # Ship prereq while first-build is archived: no premature return offer while archived.
        self.now += 10
        self.record(prereq, release=1)
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")
        self.assertEqual(self.claims(), [])

        # Unarchiving first-build syncs via pipeline_pieces.topic_id, clears blocked handoff,
        # and keeps next_piece as the active lane until next_piece leaves Build.
        self.now += 10
        self._update_topic("first-build", {"archived": False})
        self.assertIsNone(self.handoff_record(self.original))
        self.assertEqual(self.claims(), [])
        busy = self.start(following, BUILDER, "needs-archived-next", actor=BUILDER, source=source, take=True)
        self.assertEqual(busy["error"]["code"], "LANE_BUSY")
        self.assertIn(next_piece, busy["error"]["message"])

        self.now += 10
        self.review(next_piece)
        returned, = self.claims()
        self.assertEqual(returned["builder_wake"]["reason"], "unblocked")
        self.assertEqual(returned["builder_wake"]["item"], self.next)

    def test_marking_blocked_piece_topic_done_keeps_lane_free_and_reopening_preserves_active_piece(self):
        ready = self.add_next("Eligible item after done")
        following = self.add_next("Third item after done")
        source = self.topic("after-done-next", BUILDER)
        self.clear(BUILDER)

        self.holding_ask(self.original, to=("owner",), topic="first-build")
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")

        self.now += 10
        self._update_topic("first-build", {"state": "done"})
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")
        claim, = self.claims()
        self.assertEqual(claim["builder_wake"]["next_item"]["number"], ready)
        self.hand(claim, "done-next-turn")
        next_piece = self.committed(self.start(ready, BUILDER, "after-done-next",
                                               actor=BUILDER, source=source, take=True))["piece_id"]
        self.end("done-next-turn")

        self.now += 10
        self._update_topic("first-build", {"state": "active"})
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")
        self.assertEqual(self.claims(), [])
        busy = self.start(following, BUILDER, "after-done-next", actor=BUILDER, source=source, take=True)
        self.assertEqual(busy["error"]["code"], "LANE_BUSY")
        self.assertIn(next_piece, busy["error"]["message"])

    def test_archiving_external_holding_ask_topic_still_unblocks_active_build_piece(self):
        self.topic("external-ask", BUILDER)
        ready = self.add_next("Cannot take after external archive unblocks")
        source = self.topic("external-next", BUILDER)
        self.clear(BUILDER)

        self.holding_ask(self.original, to=("owner",), topic="external-ask")
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")

        self.now += 10
        self._update_topic("external-ask", {"archived": True})
        self.assertIsNone(self.handoff_record(self.original))
        busy = self.start(ready, BUILDER, "external-next", actor=BUILDER, source=source, take=True)
        self.assertEqual(busy["error"]["code"], "LANE_BUSY")
        self.assertIn(self.original, busy["error"]["message"])
        returned, = self.claims()
        self.assertEqual(returned["builder_wake"]["reason"], "unblocked")
        self.assertEqual(returned["builder_wake"]["item"], self.next)

    def test_reblocking_returned_earlier_piece_after_newer_piece_froze_emits_fresh_offer(self):
        ready = self.add_next("Second item")
        third = self.add_next("Third item after reblock")
        source = self.topic("reblock-after-freeze", BUILDER)
        self.clear(BUILDER)

        ask1 = self.holding_ask(self.original, to=("owner",), body="First blocker?")
        claim1, = self.claims()
        self.hand(claim1, "take-second-turn")
        next_piece = self.committed(self.start(ready, BUILDER, "reblock-after-freeze",
                                               actor=BUILDER, source=source, take=True))["piece_id"]
        self.end("take-second-turn")

        # Freeze second piece (entry=2) and deliver its Next offer for third without taking third.
        self.now += 10
        self.freeze(next_piece)
        claim2, = self.claims()
        self.assertEqual(claim2["builder_wake"]["kind"], "handoff")
        self.assertEqual(claim2["builder_wake"]["next_item"]["number"], third)
        self.hand(claim2, "freeze-offer-turn")
        self.end("freeze-offer-turn")
        self.assertEqual(self.claims(), [])

        # Unblock original piece (entry=1), resume it, then hit a second blocker on original piece.
        self.now += 10
        self.committed(self.command("message.post", {
            "body": "Answered first blocker.", "intent": "tell", "addressees": [BUILDER], "reply_to": ask1,
        }, {"topic_id": "first-build"}, actor="owner"))
        self.clear(BUILDER)
        returned, = self.claims()
        self.assertEqual(returned["builder_wake"]["reason"], "unblocked")
        self.hand(returned, "resume-original-turn")
        self.end("resume-original-turn")

        self.now += 10
        self.holding_ask(self.original, to=("owner",), body="Second blocker after resume?")
        fresh, = self.claims()
        self.assertEqual(fresh["builder_wake"]["kind"], "handoff")
        self.assertEqual(fresh["builder_wake"]["reason"], "blocked")
        self.assertEqual(fresh["builder_wake"]["next_item"]["number"], third)

    def test_reopening_done_topic_by_message_syncs_unblock_and_future_reblock(self):
        prereq = self.add_item("Prereq shipped while done", section="now")
        ready = self.add_next("Eligible item after reblock")
        self.clear(BUILDER)

        self.edit_needs(self.next, [prereq])
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")

        # Mark topic done, ship prereq while done, then reopen topic via a regular message post.
        self.now += 10
        self._update_topic("first-build", {"state": "done"})
        self.now += 10
        self.record(prereq, release=1)
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")

        self.now += 10
        self.committed(self.command("message.post", {
            "body": "Reopening build topic.", "intent": "tell", "addressees": [BUILDER],
        }, {"topic_id": "first-build"}, actor="owner"))
        self.assertIsNone(self.handoff_record(self.original))
        self.clear(BUILDER)
        returned, = self.claims()
        self.assertEqual(returned["builder_wake"]["reason"], "unblocked")
        self.assertEqual(returned["builder_wake"]["item"], self.next)
        self.hand(returned, "reopened-return-turn")
        self.end("reopened-return-turn")

        # Subsequent blocking Ask on the reopened piece must emit a fresh blocked handoff offer.
        self.now += 10
        self.holding_ask(self.original, to=("owner",), body="New blocker after message reopen?")
        self.assertEqual(self.handoff_record(self.original)["reason"], "blocked")
        fresh, = self.claims()
        self.assertEqual(fresh["builder_wake"]["kind"], "handoff")
        self.assertEqual(fresh["builder_wake"]["reason"], "blocked")
        self.assertEqual(fresh["builder_wake"]["next_item"]["number"], ready)


class ReviewVerdictAdvanceCase(PipelineCase):
    def setUp(self):
        super().setUp()
        self.now = 1_800_000_000_000
        for module in ("agent_roles", "conversation", "delivery", "ordinary_landing", "piece_clock", "piece_freeze", "pipeline"):
            clock = patch(f"aim_next.{module}._now_ms", side_effect=lambda: self.now)
            clock.start()
            self.addCleanup(clock.stop)
        self.store.register_actor("tony", "human", "Reserved owner")
        self.store.register_actor("coder-1", "agent", "Builder One")
        self.store.register_actor("auditor-2", "agent", "Second Auditor")
        for member in ("coder-1", "auditor-2"):
            ws = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
            self.committed(self.command("workspace.member_set", {"actor_id": member, "present": True},
                                        {"workspace_id": "w1"}, {"workspace_revision": ws["version"]}))
        self.committed(self.command("agent_roles.set", {"roles": ["build"]}, {"actor_id": "agent-a"},
                                    {"role_revision": 0}, actor="tony"))
        self.committed(self.command("agent_roles.set", {"roles": ["audit"]}, {"actor_id": "agent-b"},
                                    {"role_revision": 0}, actor="tony"))
        self.committed(self.command("agent_roles.set", {"roles": ["build"]}, {"actor_id": "coder-1"},
                                    {"role_revision": 0}, actor="tony"))
        self.committed(self.command("agent_roles.set", {"roles": ["audit"]}, {"actor_id": "auditor-2"},
                                    {"role_revision": 0}, actor="tony"))
        self.committed(self.on(ships_in_releases=True))
        self.stages({"stage_id": "build", "name": "Build"},
                    {"stage_id": "review", "name": "Review", "rounds": "together"},
                    {"stage_id": "wait", "name": "Wait to combine"})
        self.store.record_release({"release": 1, "commit": BASE, "items": [], "source": "backfill",
                                   "deployed_at": "2026-11-12T08:00:00-08:00"})

    def make_piece(self, numbers, topic, *, lane=None, enter_review=True, freeze_by="agent-a", head=HEAD):
        self.build_topic(topic)
        args = {"numbers": list(numbers), "topic_id": topic, "stage_id": "build", "size": "small"}
        if lane is not None:
            anchor = self.post("Bind lane.", topic=topic, actor=lane)
            args["clock"] = {"lane": lane, "work_class": "core",
                             "source": {"kind": "message", "id": anchor, "revision": 1}, "forecasts": []}
        piece = self.committed(self.command("pipeline.piece_start", args, {"workspace_id": "w1"}))["piece_id"]
        self.freeze_piece(piece, head=head, actor=freeze_by)
        if enter_review:
            self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                        {"piece_id": piece}))
        return piece

    def freeze_piece(self, piece, *, head=HEAD, actor="agent-a"):
        rev = self.store.view(actor, "pipeline_freeze", {"piece_id": piece})["piece_revision"]
        self.committed(self.command("pipeline.freeze", {
            "base_commit": BASE, "head_commit": head, "files": ["aim_next/sample.py"],
        }, {"piece_id": piece}, {"piece_revision": rev}, actor=actor))

    def record_carry(self, piece, *, head=HEAD, carry=CARRY, actor="agent-a"):
        obs = self.store.view(actor, "pipeline_landing_path", {"piece_id": piece})["observation"]
        self.committed(self.command("pipeline.landing_path_record", {
            "path": "ordinary", "refusal": None, "base_commit": BASE, "candidate_commit": head,
            "carry_commit": carry, "guarded_paths": [], "evidence_required": ["Scoped checks"],
            "blocking_waiters": [], "observation": obs,
        }, {"piece_id": piece}, {"piece_revision": obs["piece_revision"]}, actor=actor))

    def test_independent_ship_moves_review_to_wait_and_records_approval(self):
        num = self.add("Auto-advance on ship", section="now", size="small")
        piece = self.make_piece([num], "t-ship")
        self.now += 100
        self.post(f"(codex) ship — item {num}, round 1 at `{HEAD}`.", topic="t-ship", actor="agent-b")
        view = self.item(num)
        self.assertEqual(view["stage"]["stage_id"], "wait")
        self.assertEqual(view["piece"]["stages_so_far"][-1]["left_outcome"], "approved")
        self.assertIsNotNone(view["piece"]["approval"])

    def test_independent_hold_moves_review_to_build_clears_handoff_and_sets_priority(self):
        num1 = self.add("First piece held in review", section="now", size="small")
        num2 = self.add("Second piece occupying lane", section="now", size="small")
        num3 = self.add("Queued item in Next", section="next", size="small")
        piece1 = self.make_piece([num1], "t-hold-1", lane="coder-1", freeze_by="coder-1")
        with sqlite3.connect(self.path) as db:
            self.assertIsNotNone(queue_wake._record(db, piece_freeze.HANDOFF + piece1))
        self.make_piece([num2], "t-hold-2", lane="coder-1", enter_review=False, freeze_by="agent-a")
        # Clear piece2's freeze handoff by making a fresh unfrozen piece2 instead.
        num2b = self.add("Unfrozen active build on lane", section="now", size="small")
        self.build_topic("t-hold-2b")
        anchor = self.post("Start unfrozen piece.", topic="t-hold-2b", actor="coder-1")
        self.committed(self.command("pipeline.piece_start", {
            "numbers": [num2b], "topic_id": "t-hold-2b", "stage_id": "build", "size": "small",
            "clock": {"lane": "coder-1", "work_class": "core",
                      "source": {"kind": "message", "id": anchor, "revision": 1}, "forecasts": []},
        }, {"workspace_id": "w1"}))

        self.now += 100
        self.post(f"(codex) hold — item {num1}, round 1 at {HEAD}", topic="t-hold-1", actor="agent-b")
        view = self.item(num1)
        self.assertEqual(view["stage"]["stage_id"], "build")
        self.assertEqual(view["piece"]["stages_so_far"][-1]["left_outcome"], "sent back")
        self.assertIn("takes priority", view["stage"]["note"])
        with sqlite3.connect(self.path) as db:
            self.assertIsNone(queue_wake._record(db, piece_freeze.HANDOFF + piece1))

        self.build_topic("t-hold-3")
        src3 = self.post("Try taking Next.", topic="t-hold-3", actor="coder-1")
        busy = self.command("pipeline.piece_start", {
            "numbers": [num3], "topic_id": "t-hold-3", "stage_id": "build", "size": "small", "take_next": True,
            "clock": {"lane": "coder-1", "work_class": "core",
                      "source": {"kind": "message", "id": src3, "revision": 1}, "forecasts": []},
        }, {"workspace_id": "w1"}, actor="coder-1")
        self.assertEqual(busy["error"]["code"], "LANE_BUSY")
        self.assertIn(piece1, busy["error"]["message"])

    def test_carry_head_verdict_advances_review_and_stale_carry_is_ignored(self):
        num = self.add("Advance on exact carry head", section="now", size="small")
        piece = self.make_piece([num], "t-carry")
        self.record_carry(piece, head=HEAD, carry=CARRY)
        self.now += 100
        self.post(f"(codex) ship — item {num}, round 1 at {CARRY}", topic="t-carry", actor="agent-b")
        self.assertEqual(self.item(num)["stage"]["stage_id"], "wait")

        # Send back, freeze a new head WITHOUT refreshing carry, and confirm old carry does not match.
        num2 = self.add("Stale carry from prior freeze", section="now", size="small")
        piece2 = self.make_piece([num2], "t-stale-carry")
        self.record_carry(piece2, head=HEAD, carry=CARRY)
        self.post(f"(codex) hold — item {num2}, round 1 at {HEAD}", topic="t-stale-carry", actor="agent-b")
        self.assertEqual(self.item(num2)["stage"]["stage_id"], "build")
        self.now += 100
        self.freeze_piece(piece2, head=HEAD2)
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "round": 2, "left_outcome": "passed"},
                                    {"piece_id": piece2}))
        self.post(f"(codex) ship — item {num2}, round 2 at {CARRY}", topic="t-stale-carry", actor="agent-b")
        self.assertEqual(self.item(num2)["stage"]["stage_id"], "review")
        self.post(f"(codex) ship — item {num2}, round 2 at {HEAD2}", topic="t-stale-carry", actor="agent-b")
        self.assertEqual(self.item(num2)["stage"]["stage_id"], "wait")

    def test_mismatched_item_round_head_stage_or_whisper_changes_nothing(self):
        num = self.add("Strict verdict matching", section="now", size="small")
        other = self.add("Unrelated item", section="now", size="small")
        piece = self.make_piece([num], "t-mismatch")
        self.now += 100

        self.post(f"(codex) ship — item {other}, round 1 at {HEAD}", topic="t-mismatch", actor="agent-b")
        self.post(f"(codex) ship — item {num} and {other}, round 1 at {HEAD}", topic="t-mismatch", actor="agent-b")
        self.post(f"(codex) ship — item {num}, round 2 at {HEAD}", topic="t-mismatch", actor="agent-b")
        self.post(f"(codex) ship — item {num}, round 1 at {BASE}", topic="t-mismatch", actor="agent-b")
        self.post(f"(codex) hold — item {num}, round 1 at {'9' * 40}", topic="t-mismatch", actor="agent-b")
        self.post("Looks good, ship it!", topic="t-mismatch", actor="agent-b")
        owner_whisper = self.post("Quick private check?", topic="t-mismatch", actor="owner",
                                  addressees=["agent-b"], whisper=True)
        self.post(f"(codex) ship — item {num}, round 1 at {HEAD}", topic="t-mismatch", actor="agent-b",
                  addressees=["owner"], whisper=True, reply_to=owner_whisper,
                  reply_without_quote="Private whisper must not advance review")
        self.assertEqual(self.item(num)["stage"]["stage_id"], "review")

        # Verdict while piece is still in Build does not advance it.
        num_build = self.add("Still in Build", section="now", size="small")
        self.make_piece([num_build], "t-still-build", enter_review=False)
        self.post(f"(codex) ship — item {num_build}, round 1 at {HEAD}", topic="t-still-build", actor="agent-b")
        self.assertEqual(self.item(num_build)["stage"]["stage_id"], "build")

    def test_non_independent_or_non_auditor_verdict_is_ignored(self):
        # Give coder-1 BOTH build and audit roles so we can verify builder independence.
        self.committed(self.command("agent_roles.set", {"roles": ["build", "audit"]}, {"actor_id": "coder-1"},
                                    {"role_revision": 1}, actor="tony"))
        self.committed(self.command("agent_roles.set", {"roles": ["build", "audit"]}, {"actor_id": "agent-a"},
                                    {"role_revision": 1}, actor="tony"))
        num = self.add("Require independent auditor", section="now", size="small")
        # Coordinator (agent-a) freezes, coder-1 is the bound Build lane.
        self.make_piece([num], "t-indep", lane="coder-1", freeze_by="agent-a")
        self.now += 100

        # Non-auditor owner cannot advance.
        self.post(f"(codex) ship — item {num}, round 1 at {HEAD}", topic="t-indep", actor="owner")
        self.assertEqual(self.item(num)["stage"]["stage_id"], "review")
        # Freezer/coordinator (agent-a) cannot approve even with audit role.
        self.post(f"(codex) ship — item {num}, round 1 at {HEAD}", topic="t-indep", actor="agent-a")
        self.assertEqual(self.item(num)["stage"]["stage_id"], "review")
        # Piece's bound Build lane (coder-1) cannot approve even with audit role and even though agent-a froze it.
        self.post(f"(codex) ship — item {num}, round 1 at {HEAD}", topic="t-indep", actor="coder-1")
        self.assertEqual(self.item(num)["stage"]["stage_id"], "review")
        self.post(f"(codex) hold — item {num}, round 1 at {HEAD}", topic="t-indep", actor="coder-1")
        self.assertEqual(self.item(num)["stage"]["stage_id"], "review")

        # Independent auditor advances cleanly.
        self.post(f"(codex) ship — item {num}, round 1 at {HEAD}", topic="t-indep", actor="agent-b")
        self.assertEqual(self.item(num)["stage"]["stage_id"], "wait")

    def test_multi_item_piece_needs_all_members_on_same_head_for_ship_and_any_member_for_hold(self):
        a = self.add("Pair member A", section="now", size="small")
        b = self.add("Pair member B", section="now", size="small")
        piece = self.make_piece([a, b], "t-pair-ship")
        self.record_carry(piece, head=HEAD, carry=CARRY)
        self.now += 100

        self.post(f"(codex) ship — item {a}, round 1 at {HEAD}", topic="t-pair-ship", actor="agent-b")
        self.assertEqual(self.item(a)["stage"]["stage_id"], "review")
        # Different allowed head for sibling does not advance.
        self.post(f"(codex) ship — item {b}, round 1 at {CARRY}", topic="t-pair-ship", actor="auditor-2")
        self.assertEqual(self.item(a)["stage"]["stage_id"], "review")
        # Matching head for sibling completes approval.
        self.post(f"(codex) ship — item {b}, round 1 at {HEAD}", topic="t-pair-ship", actor="auditor-2")
        self.assertEqual(self.item(a)["stage"]["stage_id"], "wait")

        # On a second pair, a hold on one member returns the whole piece to Build.
        c = self.add("Pair member C", section="now", size="small")
        d = self.add("Pair member D", section="now", size="small")
        self.make_piece([c, d], "t-pair-hold")
        self.post(f"(codex) ship — item {c}, round 1 at {HEAD}", topic="t-pair-hold", actor="agent-b")
        self.assertEqual(self.item(c)["stage"]["stage_id"], "review")
        self.post(f"(codex) hold — item {d}, round 1 at {HEAD}", topic="t-pair-hold", actor="agent-b")
        self.assertEqual(self.item(c)["stage"]["stage_id"], "build")

    def test_editing_mismatched_verdict_advances_review(self):
        num = self.add("Edit typo in verdict", section="now", size="small")
        self.make_piece([num], "t-edit-verdict")
        self.now += 100
        msg = self.post(f"(codex) ship — item {num}, round 2 at {HEAD}", topic="t-edit-verdict", actor="agent-b")
        self.assertEqual(self.item(num)["stage"]["stage_id"], "review")
        self.committed(self.command("message.edit", {"body": f"(codex) ship — item {num}, round 1 at {HEAD}"},
                                    {"message_id": msg}, {"message_revision": 1}, actor="agent-b"))
        self.assertEqual(self.item(num)["stage"]["stage_id"], "wait")

    def test_missing_wait_stage_or_owner_gated_review_fails_closed(self):
        self.stages({"stage_id": "build", "name": "Build"},
                    {"stage_id": "review", "name": "Review", "rounds": "together"})
        num = self.add("No wait stage", section="now", size="small")
        self.make_piece([num], "t-no-wait")
        self.post(f"(codex) ship — item {num}, round 1 at {HEAD}", topic="t-no-wait", actor="agent-b")
        self.assertEqual(self.item(num)["stage"]["stage_id"], "review")

        self.stages({"stage_id": "build", "name": "Build"},
                    {"stage_id": "review", "name": "Review", "rounds": "together", "gate": {"owner": True}},
                    {"stage_id": "wait", "name": "Wait to combine"})
        num2 = self.add("Owner-gated review", section="now", size="small")
        self.build_topic("t-owner-gate")
        piece2 = self.committed(self.command("pipeline.piece_start", {
            "numbers": [num2], "topic_id": "t-owner-gate", "stage_id": "build", "size": "small",
        }, {"workspace_id": "w1"}))["piece_id"]
        self.freeze_piece(piece2)
        ask = self.post("Ready for owner-gated review?", topic="t-owner-gate", intent="ask",
                        addressees=["owner"], actor="agent-a",
                        ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                            "actor_id": "owner", "text": "Ready for owner-gated review?",
                            "options": [], "default": None, "reason": "Owner gate test.",
                        }]})
        self.committed(self.command("pipeline.stage_enter", {
            "stage_id": "review", "left_outcome": "passed", "ask_message_id": ask,
        }, {"piece_id": piece2}, actor="agent-a"))
        self.post(f"(codex) ship — item {num2}, round 1 at {HEAD}", topic="t-owner-gate", actor="agent-b")
        self.assertEqual(self.item(num2)["stage"]["stage_id"], "review")
        self.post(f"(codex) hold — item {num2}, round 1 at {HEAD}", topic="t-owner-gate", actor="agent-b")
        self.assertEqual(self.item(num2)["stage"]["stage_id"], "review")

    def test_judged_piece_ignores_carry_commit_and_requires_exact_frozen_head(self):
        num = self.add("Judged piece ignores carry", section="now", size="small")
        self.build_topic("t-judged-carry")
        piece = self.committed(self.command("pipeline.piece_start", {
            "numbers": [num], "topic_id": "t-judged-carry", "stage_id": "build", "size": "small",
        }, {"workspace_id": "w1"}))["piece_id"]
        rev = self.store.view("agent-a", "pipeline_freeze", {"piece_id": piece})["piece_revision"]
        self.committed(self.command("pipeline.freeze", {
            "base_commit": BASE, "head_commit": HEAD, "files": ["aim_next/migrations.py"],
        }, {"piece_id": piece}, {"piece_revision": rev}, actor="agent-a"))
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                    {"piece_id": piece}))
        obs = self.store.view("agent-a", "pipeline_landing_path", {"piece_id": piece})["observation"]
        self.committed(self.command("pipeline.landing_path_record", {
            "path": "judged", "refusal": None, "base_commit": BASE, "candidate_commit": HEAD,
            "carry_commit": CARRY, "guarded_paths": ["aim_next/migrations.py"],
            "evidence_required": ["Hosted checks"], "blocking_waiters": [], "observation": obs,
        }, {"piece_id": piece}, {"piece_revision": obs["piece_revision"]}, actor="agent-a"))

        self.post(f"(codex) ship — item {num}, round 1 at {CARRY}", topic="t-judged-carry", actor="agent-b")
        self.assertEqual(self.item(num)["stage"]["stage_id"], "review")
        self.post(f"(codex) ship — item {num}, round 1 at {HEAD}", topic="t-judged-carry", actor="agent-b")
        self.assertEqual(self.item(num)["stage"]["stage_id"], "wait")

    def test_departed_review_hold_does_not_bounce_reentered_review_same_round(self):
        a = self.add("Departed hold member A", section="now", size="small")
        b = self.add("Departed hold member B", section="now", size="small")
        piece = self.make_piece([a, b], "t-departed-hold")
        self.now += 100
        self.post(f"(codex) hold — item {a}, round 1 at {HEAD}", topic="t-departed-hold", actor="agent-b")
        self.assertEqual(self.item(a)["stage"]["stage_id"], "build")
        self.now += 100
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "round": 1, "left_outcome": "passed"},
                                    {"piece_id": piece}))
        self.post(f"(codex) ship — item {b}, round 1 at {HEAD}", topic="t-departed-hold", actor="agent-b")
        self.assertEqual(self.item(a)["stage"]["stage_id"], "review")
        self.post(f"(codex) ship — item {a}, round 1 at {HEAD}", topic="t-departed-hold", actor="agent-b")
        self.assertEqual(self.item(a)["stage"]["stage_id"], "wait")

    def test_prior_bound_lane_after_transfer_cannot_self_approve(self):
        self.committed(self.command("agent_roles.set", {"roles": ["build", "audit"]}, {"actor_id": "coder-1"},
                                    {"role_revision": 1}, actor="tony"))
        num = self.add("Transferred lane stays non-independent", section="now", size="small")
        piece = self.make_piece([num], "t-transferred-indep", lane="coder-1", enter_review=False, freeze_by="agent-a")
        clock = self.store.view("owner", "pipeline_clock", {"piece_id": piece})["record"]
        transfer_msg = self.post("Transfer lane to agent-a.", topic="t-transferred-indep", actor="agent-a")
        self.committed(self.command("pipeline.clock_record", {
            "kind": "lane", "lane": "agent-a", "work_class": "core",
            "source": {"kind": "message", "id": transfer_msg, "revision": 1},
        }, {"piece_id": piece}, {"clock_revision": clock["revision"]}))
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                    {"piece_id": piece}))
        self.post(f"(codex) ship — item {num}, round 1 at {HEAD}", topic="t-transferred-indep", actor="coder-1")
        self.assertEqual(self.item(num)["stage"]["stage_id"], "review")
        self.post(f"(codex) ship — item {num}, round 1 at {HEAD}", topic="t-transferred-indep", actor="agent-b")
        self.assertEqual(self.item(num)["stage"]["stage_id"], "wait")

    def test_verdict_post_commits_cleanly_even_with_corrupt_clock_metadata(self):
        num = self.add("Fail-closed savepoint isolation", section="now", size="small")
        piece = self.make_piece([num], "t-corrupt-clock")
        self.sql("INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)", ("piece_clock.v1:" + piece, "{not-json"))
        posted = self.post(f"(codex) ship — item {num}, round 1 at {HEAD}", topic="t-corrupt-clock", actor="agent-b")
        self.assertTrue(posted.startswith("m-"))
        self.assertEqual(self.item(num)["stage"]["stage_id"], "review")


if __name__ == "__main__":
    unittest.main()
