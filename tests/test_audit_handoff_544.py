from __future__ import annotations

from unittest.mock import patch

from aim_next.audit_handoff import HANDOFF_MS
from aim_next.cover_values import STANDS_CHARS
from aim_next.piece_freeze import HANDOFF, RETURN_OFFER
from test_pipeline_steering import PipelineCase


WORKSPACE = {"workspace_id": "w1"}
BASE = "1" * 40
HEAD = "2" * 40


class AuditHandoffCase(PipelineCase):
    def setUp(self):
        super().setUp()
        self.now = 1_800_000_000_000
        for module in ("agent_roles", "audit_handoff", "conversation", "delivery", "piece_freeze", "pipeline"):
            clock = patch(f"aim_next.{module}._now_ms", side_effect=lambda: self.now)
            clock.start()
            self.addCleanup(clock.stop)
        self.store.register_actor("tony", "human", "Recorded agent owner")
        self.committed(self.command("agent_roles.set", {"roles": ["audit"]}, {"actor_id": "agent-b"},
                                    {"role_revision": 0}, actor="tony"))
        self.committed(self.on(ships_in_releases=True, sized=False))
        self.stages(dict(stage_id="build", name="Build"),
                    dict(stage_id="review", name="Review", rounds="together"),
                    dict(stage_id="wait", name="Wait to combine"))
        self.committed(self.command("stack.cover", {"stands": "Keep this day note.", "nature": "Tracking"},
                                    {"message_id": self.opening["id"]}, {"cover_revision": 0}))
        self.committed(self.command("pipeline.day_cover_set", {"message_id": self.opening["id"]},
                                    WORKSPACE, {"day_cover_revision": 0}))
        self.topic = "t-audit-handoff"
        self.build_topic(self.topic)
        self.number = self.add("Make recovery labels clear", section="now")
        self.piece = self.committed(self.command("pipeline.piece_start", {
            "numbers": [self.number], "topic_id": self.topic, "stage_id": "build",
        }, WORKSPACE))["piece_id"]

    def freeze(self, head=HEAD, files=("aim_next/sample.py",)):
        target = {"piece_id": self.piece}
        before = self.store.view("agent-a", "pipeline_freeze", target)
        self.committed(self.command("pipeline.freeze", {
            "base_commit": BASE, "head_commit": head, "files": list(files),
        }, target, {"piece_revision": before["piece_revision"]}, actor="agent-a"))

    def handoff(self, head=HEAD):
        return self.post(f"Frozen at `{head}`. The recovery checks passed.", topic=self.topic)

    def tick(self, elapsed):
        self.now += elapsed
        with self.store.runner_guard("audit-handoff-test") as guard:
            token = self.store.acquire_runner(guard)["runner_token"]
            self.assertEqual(self.store.renew_runner(guard, token)["status"], "renewed")
            self.store.stop_runner(guard, token)

    def asks(self):
        return self.sql("SELECT author_id,body FROM messages WHERE topic_id=? AND intent='ask' ORDER BY seq",
                        (self.topic,))

    def cover_words(self):
        answer = self.store.view("owner", "dossier_cover", {"message_id": self.opening["id"]})
        return (answer["cover"] or {}).get("stands") or ""

    def window(self, open_, actor="agent-a", revision=None):
        if revision is None:
            revision = self.store.view("agent-a", "pipeline_audit_window", WORKSPACE)["revision"]
        return self.command("pipeline.audit_window_set", {"open": open_}, WORKSPACE,
                            {"audit_window_revision": revision}, actor=actor)

    def test_due_freeze_sends_one_source_bound_request_and_opens_review(self):
        self.freeze()
        handoff = self.handoff()
        self.tick(HANDOFF_MS - 1)
        self.assertEqual(self.asks(), [])
        self.tick(1)
        (author, body), = self.asks()
        self.assertEqual(author, "theseus")
        self.assertIn(f"round 1, at `{HEAD}`", body)
        self.assertIn(f"?topic={self.topic}&message={handoff}", body)
        self.assertEqual(self.item(self.number)["stage"]["stage_id"], "review")
        self.tick(60_000)
        self.assertEqual(self.asks(), [(author, body)])

    def add_auditor(self, actor="carbon"):
        self.committed(self.command("agent_roles.set", {"roles": ["build"]}, {"actor_id": "agent-a"},
                                    {"role_revision": 0}, actor="tony"))
        workspace = self.store.view("owner", "workspace", WORKSPACE)["workspace"]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": "agent-a"}, WORKSPACE,
                                    {"workspace_revision": workspace["version"]}, actor="owner"))
        self.store.register_actor(actor, "agent", "Second Auditor")
        workspace = self.store.view("owner", "workspace", WORKSPACE)["workspace"]
        self.committed(self.command("workspace.member_set", {"actor_id": actor, "present": True},
                                    WORKSPACE, {"workspace_revision": workspace["version"]}))
        self.now += 1
        self.committed(self.command("agent_roles.set", {"roles": ["audit", "build"]}, {"actor_id": actor},
                                    {"role_revision": 0}, actor="tony"))

    def gate_review(self):
        # Keep Review check-gated so exact verdicts do not auto-advance (item 887)
        # and the stale-verdict cover-wait fallback is exercised directly.
        self.stages(dict(stage_id="build", name="Build"),
                    dict(stage_id="review", name="Review", rounds="together", gate={"checks": ["review-gate"]}),
                    dict(stage_id="wait", name="Wait to combine"))

    def test_shared_audit_routes_to_primary_and_reads_the_newest_other_verdict(self):
        self.gate_review()
        self.add_auditor()
        self.freeze()
        self.handoff()
        self.tick(HANDOFF_MS)
        self.assertEqual(self.sql("SELECT addressees FROM messages WHERE topic_id=? AND intent='ask'",
                                  (self.topic,)), [('["agent-b"]',)])
        self.post(f"(codex) ship item {self.number}, round 1 at {HEAD}", topic=self.topic, actor="carbon")
        self.tick(HANDOFF_MS)
        self.assertIn("act on the Audit approval", self.cover_words())
        self.post(f"(codex) hold item {self.number}, round 1 at {HEAD}", topic=self.topic, actor="agent-b")
        for number in range(64):
            self.post(f"Follow-up {number}", topic=self.topic, actor="agent-b")
        self.tick(HANDOFF_MS)
        self.assertIn("act on the Audit hold", self.cover_words())
        self.assertEqual(len(self.asks()), 1)

    def test_primary_freezer_cannot_review_and_handoff_asks_the_next_holder(self):
        self.add_auditor()
        self.sql("UPDATE topics SET creator_id=? WHERE id=?", ("agent-b", self.topic))
        target = {"piece_id": self.piece}
        before = self.store.view("agent-b", "pipeline_freeze", target)
        self.committed(self.command("pipeline.freeze", {
            "base_commit": BASE, "head_commit": HEAD, "files": ["aim_next/sample.py"],
        }, target, {"piece_revision": before["piece_revision"]}, actor="agent-b"))
        self.post(f"Frozen at {HEAD}.", topic=self.topic, actor="agent-b")
        self.post(f"(codex) ship item {self.number}, round 1 at {HEAD}", topic=self.topic, actor="agent-b")
        self.tick(HANDOFF_MS)
        self.assertEqual(self.sql("SELECT addressees FROM messages WHERE topic_id=? AND intent='ask'",
                                  (self.topic,)), [('["carbon"]',)])
        self.assertNotIn("act on the Audit approval", self.cover_words())

    def test_close_flushes_a_new_freeze_without_waiting_ten_minutes(self):
        self.rejected(self.window(True, actor="agent-b"), "FORBIDDEN")
        self.committed(self.window(True))
        self.freeze()
        self.handoff()
        self.tick(60_000)
        self.assertEqual(self.asks(), [])
        self.rejected(self.window(False, revision=0), "REVISION_CONFLICT")
        self.committed(self.window(False))
        self.tick(60_000)
        self.assertEqual(len(self.asks()), 1)

    def test_open_window_allows_ordinary_audit_and_holds_wait(self):
        self.committed(self.window(True))
        self.freeze()
        self.handoff()
        self.tick(HANDOFF_MS + 1)
        self.assertEqual(len(self.asks()), 1)
        self.assertEqual(self.item(self.number)["stage"]["stage_id"], "review")
        self.post(f"(codex) ship item {self.number}, round 1 at {HEAD}", topic=self.topic, actor="agent-b")
        wait = {"stage_id": "wait", "left_outcome": "approved"}
        self.rejected(self.command("pipeline.stage_enter", wait, {"piece_id": self.piece}, actor="agent-a"),
                      "JUDGED_WINDOW_OPEN")
        self.assertEqual(self.item(self.number)["stage"]["stage_id"], "review")
        self.committed(self.window(False))
        self.committed(self.command("pipeline.stage_enter", wait, {"piece_id": self.piece}, actor="agent-a"))
        self.tick(60_000)
        self.assertEqual(len(self.asks()), 1)

    def test_take_next_reuses_exact_ordinary_approval_and_marks_a_send_back(self):
        self.freeze()
        self.handoff()
        self.tick(HANDOFF_MS)
        self.build_topic("t-dependent")
        source = self.post("Build subject to the upstream change.", topic="t-dependent")
        item = self.add("Follow the approved work", needs=[self.number])
        args = {"numbers": [item], "topic_id": "t-dependent", "stage_id": "build", "take_next": True,
                "clock": {"lane": "agent-a", "work_class": "core", "forecasts": [],
                          "source": {"kind": "message", "id": source, "revision": 1}}}
        self.rejected(self.command("pipeline.piece_start", args, WORKSPACE, actor="agent-a"), "NO_STARTABLE_ITEM")
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "wait", "left_outcome": "approved"},
                                    {"piece_id": self.piece}, actor="agent-a"))
        self.post(f"(codex) ship item {self.number}, round 1 at {'3' * 40}", topic=self.topic, actor="agent-b")
        self.post(f"(codex) ship item {self.number}, round 1 at {HEAD}", topic=self.topic, actor="agent-a")
        self.rejected(self.command("pipeline.piece_start", args, WORKSPACE, actor="agent-a"), "NO_STARTABLE_ITEM")
        vote = self.post(f"(codex) ship item {self.number}, round 1 at {HEAD}", topic=self.topic, actor="agent-b")
        with patch("aim_next.ordinary_landing.is_held", side_effect=lambda db, message, ms: message == vote):
            self.rejected(self.command("pipeline.piece_start", args, WORKSPACE, actor="agent-a"), "NO_STARTABLE_ITEM")
        self.committed(self.edit(self.number, title="First change [SCHEMA]"))
        self.rejected(self.command("pipeline.piece_start", args, WORKSPACE, actor="agent-a"), "NO_STARTABLE_ITEM")
        self.committed(self.edit(self.number, title="First change"))
        result = self.committed(self.command("pipeline.piece_start", args, WORKSPACE, actor="agent-a"))
        base = result["build_base"]
        self.assertEqual(base["head_commit"], HEAD)
        self.assertEqual(base["needs"][0]["number"], self.number)
        self.assertEqual(base["needs"][0]["piece_id"], self.piece)
        self.assertEqual(base["needs"][0]["audit"], {"message_id": vote, "revision": 1})
        self.assertEqual(self.item(item)["piece"]["build_base"],
                         dict(base, needs_recheck=[], waiting_for_live=[self.number]))
        context = self.store.view("agent-a", "work_context", {"piece_id": result["piece_id"]})["contexts"][0]
        self.assertEqual(context["source"]["base"], HEAD)
        self.stages(dict(stage_id="build", name="Build"),
                    dict(stage_id="review", name="Review", rounds="together"),
                    dict(stage_id="wait", name="Wait to combine"),
                    dict(stage_id="combine", name="Combine", scope="release"))
        descendant = result["piece_id"]
        child_head = "4" * 40
        revision = self.store.view("agent-a", "pipeline_freeze", {"piece_id": descendant})["piece_revision"]
        self.committed(self.command("pipeline.freeze", {
            "base_commit": HEAD, "head_commit": child_head, "files": ["aim_next/child.py"],
        }, {"piece_id": descendant}, {"piece_revision": revision}, actor="agent-a"))
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                    {"piece_id": descendant}, actor="agent-a"))
        self.post(f"(codex) ship item {item}, round 1 at {child_head}", topic="t-dependent", actor="agent-b")
        self.assertEqual(self.item(item)["stage"]["stage_id"], "wait")
        self.build_topic("t-release")
        self.rejected(self.command("pipeline.combine", {"topic_id": "t-release", "piece_ids": [descendant]},
                                   WORKSPACE, actor="agent-a"), "BUILD_BASE_WAITING")
        self.build_topic("t-descendant")
        grandchild = self.add("Follow the stacked work", needs=[item])
        next_source = self.post("Use the stacked build.", topic="t-descendant")
        next_args = dict(args, numbers=[grandchild], topic_id="t-descendant",
                         clock=dict(args["clock"], source={"kind": "message", "id": next_source, "revision": 1}))
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "build", "left_outcome": "sent back"},
                                    {"piece_id": self.piece}, actor="agent-a"))
        self.assertEqual(self.item(item)["piece"]["build_base"]["needs_recheck"], [self.number])
        self.rejected(self.command("pipeline.piece_start", next_args, WORKSPACE, actor="agent-a"), "NO_STARTABLE_ITEM")

    def test_ordinary_stack_can_land_after_its_exact_source_goes_live(self):
        self._stacked_ordinary_release()

    def test_ordinary_stack_can_land_after_reapproval_of_the_same_freeze(self):
        self._stacked_ordinary_release(round_two="ship")

    def test_ordinary_stack_keeps_recheck_after_an_unapproved_return_to_wait(self):
        self._stacked_ordinary_release(round_two="hold")

    def test_ordinary_stack_keeps_recheck_when_a_return_reuses_the_old_round(self):
        self._stacked_ordinary_release(review_again=1)

    def test_ordinary_stack_keeps_recheck_if_original_approval_is_held_before_combine(self):
        self._stacked_ordinary_release(hold_original=True)

    def _stacked_ordinary_release(self, round_two=None, review_again=2, hold_original=False):
        self.stages(dict(stage_id="build", name="Build"),
                    dict(stage_id="review", name="Review", rounds="together"),
                    dict(stage_id="wait", name="Wait to combine"),
                    dict(stage_id="combine", name="Combine", scope="release"))
        self.freeze()
        self.handoff()
        self.tick(HANDOFF_MS)
        self.post(f"(codex) ship item {self.number}, round 1 at {HEAD}", topic=self.topic, actor="agent-b")
        wait = {"stage_id": "wait", "left_outcome": "approved"}
        self.assertEqual(self.item(self.number)["stage"]["stage_id"], "wait")
        self.build_topic("t-after-live")
        source = self.post("Build on the reviewed changes.", topic="t-after-live")
        item = self.add("Work stacked on the prerequisite", needs=[self.number])
        result = self.committed(self.command("pipeline.piece_start", {
            "numbers": [item], "topic_id": "t-after-live", "stage_id": "build", "take_next": True,
            "clock": {"lane": "agent-a", "work_class": "core", "forecasts": [],
                      "source": {"kind": "message", "id": source, "revision": 1}},
        }, WORKSPACE, actor="agent-a"))
        child = result["piece_id"]
        self.assertFalse(self.sql("SELECT value FROM metadata WHERE key=?", (HANDOFF + child,)))
        recheck = [self.number] if round_two == "hold" or review_again == 1 or hold_original else []
        if hold_original:
            self.post(f"(codex) hold item {self.number}, round 1 at {HEAD}", topic=self.topic, actor="agent-b")
            self.assertEqual(self.item(self.number)["stage"]["stage_id"], "wait")
            self.assertEqual(self.item(item)["piece"]["build_base"]["needs_recheck"], recheck)
        if round_two is not None or review_again == 1:
            target = {"piece_id": self.piece}
            self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "round": review_again,
                                                                 "left_outcome": "sent back"}, target, actor="agent-a"))
            self.assertEqual(self.item(item)["piece"]["build_base"]["needs_recheck"], [self.number])
            blocked, = self.sql("SELECT json_extract(value,'$.reason') FROM metadata WHERE key=?", (HANDOFF + child,))
            self.assertEqual(blocked[0], "blocked")
            if round_two is not None:
                self.post(f"(codex) {round_two} item {self.number}, round 2 at {HEAD}", topic=self.topic, actor="agent-b")
            if round_two == "ship":
                self.assertEqual(self.item(self.number)["stage"]["stage_id"], "wait")
                self.assertFalse(self.sql("SELECT value FROM metadata WHERE key=?", (HANDOFF + child,)))
                returned, = self.sql("SELECT json_extract(value, ?) FROM metadata WHERE key=?",
                                     ('$."' + child + '".piece', RETURN_OFFER + "agent-a"))
                self.assertEqual(returned[0], child)
            else:
                self.committed(self.command("pipeline.stage_enter", wait, target, actor="agent-a"))
            self.assertEqual(self.item(item)["piece"]["build_base"]["needs_recheck"], recheck)
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                    {"piece_id": child}, actor="agent-a"))
        self.committed(self.command("pipeline.stage_enter", wait, {"piece_id": child}, actor="agent-a"))
        self.build_topic("t-source-release")
        commit = "5" * 40
        self.committed(self.command("pipeline.combine", {"topic_id": "t-source-release", "piece_ids": [self.piece],
                                                        "commit_sha": commit}, WORKSPACE, actor="agent-a"))
        pending = self.item(item)["piece"]["build_base"]
        self.assertEqual((pending["waiting_for_live"], pending["needs_recheck"]), ([self.number], recheck))
        self.assertTrue(self.store.record_release({"release": 1, "commit": commit, "items": [self.number],
                                                  "source": "deploy", "deployed_at": "2026-11-06T05:28:35-08:00"})["recorded"])
        base = self.item(item)["piece"]["build_base"]
        self.assertEqual(base["waiting_for_live"], [])
        self.build_topic("t-child-release")
        combine = self.command("pipeline.combine", {"topic_id": "t-child-release", "piece_ids": [child]},
                               WORKSPACE, actor="agent-a")
        self.assertEqual(base["needs_recheck"], recheck)
        if recheck:
            self.rejected(combine, "BUILD_BASE_WAITING")
        else:
            self.committed(combine)

    def test_unlabelled_schema_freeze_still_needs_live_after_manual_finish(self):
        self.freeze(files=("aim_next/migrations.py",))
        self.committed(self.command("pipeline.piece_finish", {"note": "Build work done"},
                                    {"piece_id": self.piece}, actor="agent-a"))
        self.build_topic("t-schema-dependent")
        source = self.post("Wait for the schema release.", topic="t-schema-dependent")
        item = self.add("Use the migrated schema", needs=[self.number])
        args = {"numbers": [item], "topic_id": "t-schema-dependent", "stage_id": "build", "take_next": True,
                "clock": {"lane": "agent-a", "work_class": "core", "forecasts": [],
                          "source": {"kind": "message", "id": source, "revision": 1}}}
        self.rejected(self.command("pipeline.piece_start", args, WORKSPACE, actor="agent-a"), "NO_STARTABLE_ITEM")
        self.assertTrue(self.store.record_release({"release": 1, "commit": HEAD, "items": [self.number],
                                                  "source": "deploy", "deployed_at": "2026-11-06T05:28:35-08:00"})["recorded"])
        result = self.committed(self.command("pipeline.piece_start", args, WORKSPACE, actor="agent-a"))
        self.assertNotIn("build_base", result)

    def test_manual_ask_for_frozen_source_is_not_duplicated(self):
        self.freeze()
        self.handoff()
        self.post(f"Please review `{HEAD[:8]}`.", topic=self.topic, intent="ask", addressees=["agent-b"])
        before = self.asks()
        self.tick(HANDOFF_MS)
        self.assertEqual(self.asks(), before)

    def test_departed_rounds_manual_ask_does_not_suppress_same_head_handoff(self):
        self.freeze()
        handoff = self.handoff()
        target = {"piece_id": self.piece}
        self.committed(self.command("pipeline.stage_enter", {
            "stage_id": "review", "left_outcome": "passed",
        }, target, actor="agent-a"))
        self.post(f"Please review `{HEAD}`.", topic=self.topic, intent="ask", addressees=["agent-b"])
        self.post(f"(codex) hold — item {self.number}, round 1 at {HEAD}", topic=self.topic, actor="agent-b")
        self.committed(self.command("pipeline.stage_enter", {
            "stage_id": "review", "round": 2, "left_outcome": "sent back",
        }, target, actor="agent-a"))

        self.tick(HANDOFF_MS)
        before = self.asks()
        self.assertEqual([author for author, _ in before], ["agent-a", "theseus"])
        self.assertIn(f"round 2, at `{HEAD}`", before[-1][1])
        self.assertIn(f"?topic={self.topic}&message={handoff}", before[-1][1])
        self.assertNotIn("Audit handoffs:", self.cover_words())
        self.tick(60_000)
        self.assertEqual(self.asks(), before)

    def test_manual_ask_in_build_counts_for_next_review_at_same_head(self):
        self.freeze()
        handoff = self.handoff()
        target = {"piece_id": self.piece}
        for stage, outcome in (("review", "passed"), ("build", "sent back")):
            self.committed(self.command("pipeline.stage_enter", {
                "stage_id": stage, "left_outcome": outcome,
            }, target, actor="agent-a"))
        self.post("Please review this freeze.\n\n## Round 1: prior findings\n\nAudit round 1 held on missing evidence.",
                  topic=self.topic, intent="ask", addressees=["agent-b"],
                  reply_to=handoff, reply_without_quote="Use the linked handoff.")
        self.committed(self.command("pipeline.stage_enter", {
            "stage_id": "review", "round": 2, "left_outcome": "passed",
        }, target, actor="agent-a"))

        before = self.asks()
        self.tick(HANDOFF_MS)
        self.assertEqual(self.asks(), before)
        self.assertNotIn("Audit handoffs:", self.cover_words())

    def test_historical_review_boundary_with_tied_ask_needs_owner_confirmation(self):
        self.freeze()
        self.handoff()
        target = {"piece_id": self.piece}
        self.committed(self.command("pipeline.stage_enter", {
            "stage_id": "review", "left_outcome": "passed",
        }, target, actor="agent-a"))
        self.post(f"Please review `{HEAD}`.", topic=self.topic, intent="ask", addressees=["agent-b"])
        # Older Core versions closed Review without recording message order.
        with patch.object(self.store, "_record_audit_review_departure"):
            self.committed(self.command("pipeline.stage_enter", {
                "stage_id": "review", "round": 2, "left_outcome": "sent back",
            }, target, actor="agent-a"))

        before = self.asks()
        self.tick(HANDOFF_MS)
        self.assertEqual(self.asks(), before)
        self.assertIn("confirm the existing Audit request", self.cover_words())

    def test_explicit_ask_for_next_round_can_be_sent_before_the_transition(self):
        self.freeze()
        self.handoff()
        target = {"piece_id": self.piece}
        self.committed(self.command("pipeline.stage_enter", {
            "stage_id": "review", "left_outcome": "passed",
        }, target, actor="agent-a"))
        self.post(f"Please Audit item {self.number}, round 2, at `{HEAD}`.",
                  topic=self.topic, intent="ask", addressees=["agent-b"])
        self.committed(self.command("pipeline.stage_enter", {
            "stage_id": "review", "round": 2, "left_outcome": "sent back",
        }, target, actor="agent-a"))

        before = self.asks()
        self.tick(HANDOFF_MS)
        self.assertEqual(self.asks(), before)
        self.assertNotIn("Audit handoffs:", self.cover_words())

    def test_round_heading_can_preannounce_the_next_review_request(self):
        self.freeze()
        self.handoff()
        target = {"piece_id": self.piece}
        self.committed(self.command("pipeline.stage_enter", {
            "stage_id": "review", "left_outcome": "passed",
        }, target, actor="agent-a"))
        self.post(f"Please review this freeze.\n\nRound 2 · `{HEAD}`",
                  topic=self.topic, intent="ask", addressees=["agent-b"])
        self.committed(self.command("pipeline.stage_enter", {
            "stage_id": "review", "round": 2, "left_outcome": "sent back",
        }, target, actor="agent-a"))

        before = self.asks()
        self.tick(HANDOFF_MS)
        self.assertEqual(self.asks(), before)
        self.assertNotIn("Audit handoffs:", self.cover_words())

    def test_verdict_from_manual_ask_raises_a_wait_before_review_is_opened(self):
        self.freeze()
        self.handoff()
        self.post(f"Please review `{HEAD}`.", topic=self.topic, intent="ask", addressees=["agent-b"])
        self.post(f"(codex) ship — item {self.number}, round 1 at {HEAD}", topic=self.topic, actor="agent-b")
        self.tick(HANDOFF_MS)
        self.assertIn("act on the Audit approval", self.cover_words())
        self.assertEqual(self.item(self.number)["stage"]["stage_id"], "build")
        self.assertEqual(len(self.asks()), 1)
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                    {"piece_id": self.piece}, actor="agent-a"))
        self.tick(60_000)
        self.assertIn("act on the Audit approval", self.cover_words())
        self.assertEqual(len(self.asks()), 1)

    def test_open_review_without_request_gets_one_ask_in_the_existing_round(self):
        self.freeze()
        self.handoff()
        self.committed(self.command("pipeline.stage_enter", {
            "stage_id": "review", "left_outcome": "passed", "round": 2,
        }, {"piece_id": self.piece}, actor="agent-a"))
        self.tick(HANDOFF_MS)
        (author, body), = self.asks()
        self.assertEqual(author, "theseus")
        self.assertIn("round 2", body)
        self.tick(60_000)
        self.assertEqual(self.asks(), [(author, body)])
        self.assertEqual(self.item(self.number)["stage"]["round"], 2)

    def test_moving_review_to_a_new_topic_does_not_reuse_the_send_id(self):
        self.freeze()
        self.handoff()
        self.tick(HANDOFF_MS)
        self.build_topic("t-moved-audit")
        result = self.store.view("agent-a", "pipeline_freeze", {"piece_id": self.piece})
        self.committed(self.command("pipeline.piece_move", {"topic_id": "t-moved-audit"},
                                    {"piece_id": self.piece}, {"piece_revision": result["piece_revision"]},
                                    actor="agent-a"))
        self.post(f"Frozen at `{HEAD}`; the verification is ready.", topic="t-moved-audit")
        self.tick(60_000)
        self.assertEqual(len(self.asks()), 1)
        self.assertEqual(self.sql("SELECT id FROM messages WHERE topic_id='t-moved-audit' AND intent='ask'"), [])
        self.assertIn("confirm the existing Audit request", self.cover_words())

    def test_withdrawn_manual_request_leaves_the_freeze_eligible(self):
        self.freeze()
        self.handoff()
        ask = self.post(f"Please review `{HEAD}`.", topic=self.topic, intent="ask", addressees=["agent-b"])
        self.committed(self.command("message.withdraw", {}, {"message_id": ask}, actor="agent-a"))
        self.tick(HANDOFF_MS)
        self.assertEqual([author for author, _ in self.asks()], ["agent-a", "theseus"])

    def test_manual_review_replies_to_the_older_of_two_exact_handoffs(self):
        self.freeze()
        original = self.handoff()
        self.handoff()
        self.post("Please review this freeze.", topic=self.topic, intent="ask", addressees=["agent-b"],
                  reply_to=original, reply_without_quote="Use the linked handoff.")
        self.tick(HANDOFF_MS)
        self.assertEqual(len(self.asks()), 1)

    def test_manual_review_survives_a_reassigned_audit_station(self):
        self.freeze()
        self.handoff()
        self.post(f"Please review `{HEAD}`.", topic=self.topic, intent="ask", addressees=["agent-b"])
        self.store.register_actor("new-auditor", "agent", "New Auditor")
        workspace = self.store.view("owner", "workspace", WORKSPACE)["workspace"]
        self.committed(self.command("workspace.member_set", {"actor_id": "new-auditor", "present": True},
                                    WORKSPACE, {"workspace_revision": workspace["version"]}))
        self.now += 1
        self.committed(self.command("agent_roles.set", {"roles": []}, {"actor_id": "agent-b"},
                                    {"role_revision": 1}, actor="tony"))
        self.committed(self.command("agent_roles.set", {"roles": ["audit"]}, {"actor_id": "new-auditor"},
                                    {"role_revision": 0}, actor="tony"))
        self.tick(HANDOFF_MS)
        self.assertEqual(len(self.asks()), 1)
        self.assertIn("confirm the existing Audit request", self.cover_words())

    def test_two_windows_between_runner_checks_keep_the_first_held_freeze(self):
        self.committed(self.window(True))
        self.freeze()
        self.handoff()
        for state in (False, True, False):
            self.now += 1
            self.committed(self.window(state))
        self.tick(60_000)
        self.assertEqual(len(self.asks()), 1)

    def test_a_new_judged_approval_fences_an_old_close(self):
        self.committed(self.window(False))
        self.freeze(files=("tools/deploy.py",))
        self.handoff()
        self.build_topic("t-judged")
        number = self.add("A different guarded change", section="now")
        guarded = self.committed(self.command("pipeline.piece_start", {
            "numbers": [number], "topic_id": "t-judged", "stage_id": "build",
        }, WORKSPACE))["piece_id"]
        state = self.store.view("agent-a", "pipeline_freeze", {"piece_id": guarded})
        self.committed(self.command("pipeline.freeze", {
            "base_commit": BASE, "head_commit": "3" * 40, "files": ["aim_next/migrations.py"],
        }, {"piece_id": guarded}, {"piece_revision": state["piece_revision"]}, actor="agent-a"))
        for stage, outcome in (("review", "passed"), ("wait", "approved")):
            self.committed(self.command("pipeline.stage_enter", {"stage_id": stage, "left_outcome": outcome},
                                        {"piece_id": guarded}, actor="agent-a"))
        self.assertTrue(self.store.view("agent-a", "pipeline_audit_window", WORKSPACE)["open"])
        self.tick(HANDOFF_MS)
        self.assertEqual(self.asks(), [])
        self.committed(self.window(False))
        self.tick(60_000)
        self.assertEqual(len(self.asks()), 1)

    def test_release_scoped_review_is_neither_opened_nor_sent(self):
        self.stages(dict(stage_id="build", name="Build"),
                    dict(stage_id="review", name="Release review", scope="release"))
        self.freeze()
        self.handoff()
        self.tick(HANDOFF_MS)
        self.assertEqual(self.asks(), [])
        self.assertEqual(self.item(self.number)["stage"]["stage_id"], "build")
        self.assertIn("complete the Audit handoff", self.cover_words())

    def test_audit_wait_preserves_the_authored_line_and_cover_budget(self):
        def cover(stands):
            target = {"message_id": self.opening["id"]}
            current = self.store.view("owner", "dossier_cover", target)
            self.committed(self.command("stack.cover", {"stands": stands}, target,
                                        {"cover_revision": current["cover_revision"]}))
        authored = "Audit handoffs: this is the owner's note."
        full = authored + " " + "a" * (STANDS_CHARS - len(authored) - 1)
        cover(full)
        self.freeze()
        self.tick(HANDOFF_MS)
        self.assertEqual(self.cover_words(), full)
        cover(authored)
        self.tick(60_000)
        self.assertIn(authored, self.cover_words())
        self.assertIn("to record the builder’s Audit handoff", self.cover_words())
        self.handoff()
        self.tick(60_000)
        self.assertEqual(self.cover_words(), authored)

    def test_missing_handoff_waits_on_builder_then_recovers(self):
        self.freeze()
        self.tick(HANDOFF_MS)
        self.assertIn(f"#{self.number} waiting on", self.cover_words())
        self.assertIn("record the builder’s Audit handoff", self.cover_words())
        self.assertEqual(self.asks(), [])
        self.handoff()
        self.tick(60_000)
        self.assertEqual(len(self.asks()), 1)
        self.assertEqual(self.cover_words(), "Keep this day note.")

    def test_only_current_round_and_head_can_raise_a_stale_verdict_wait(self):
        self.gate_review()
        self.freeze()
        self.handoff()
        self.tick(HANDOFF_MS)
        self.post(f"(codex) ship — item {self.number}, round 2 at {HEAD}", topic=self.topic, actor="agent-b")
        self.post(f"(codex) hold — item {self.number}, round 1 at {BASE}", topic=self.topic, actor="agent-b")
        self.tick(HANDOFF_MS)
        self.assertNotIn("Audit handoffs:", self.cover_words())
        self.post(f"(codex) ship — item {self.number}, round 1 at {HEAD}", topic=self.topic, actor="agent-b")
        self.tick(HANDOFF_MS - 1)
        self.assertNotIn("Audit handoffs:", self.cover_words())
        self.tick(1)
        self.assertIn("act on the Audit approval", self.cover_words())
        self.assertEqual(self.item(self.number)["stage"]["stage_id"], "review")
        self.stages(dict(stage_id="build", name="Build"),
                    dict(stage_id="review", name="Review", rounds="together"),
                    dict(stage_id="wait", name="Wait to combine"))
        self.committed(self.command("pipeline.stage_enter", {
            "stage_id": "wait", "left_outcome": "approved",
        }, {"piece_id": self.piece}, actor="agent-a"))
        self.tick(30_000)
        self.assertNotIn("Audit handoffs:", self.cover_words())

    def test_hold_left_in_review_raises_a_wait(self):
        self.gate_review()
        self.freeze()
        self.handoff()
        self.tick(HANDOFF_MS)
        self.post(f"(codex) hold — item {self.number}, round 1 at {HEAD}", topic=self.topic, actor="agent-b")
        self.tick(HANDOFF_MS)
        self.assertIn("act on the Audit hold", self.cover_words())

    def test_irrelevant_edits_do_not_hide_or_restart_an_exact_verdict(self):
        self.gate_review()
        self.freeze()
        self.handoff()
        self.tick(HANDOFF_MS)
        verdict = f"(codex) ship — item {self.number}, round 1 at {HEAD}"
        message = self.post(verdict, topic=self.topic, actor="agent-b")
        self.tick(HANDOFF_MS - 1)
        self.committed(self.command("message.edit", {"body": verdict + "\n\nClarify the evidence."},
                                    {"message_id": message}, {"message_revision": 1}, actor="agent-b"))
        self.tick(1)
        self.assertIn("act on the Audit approval", self.cover_words())
        other = self.post("An unrelated follow-up.", topic=self.topic, actor="agent-b")
        self.committed(self.command("message.edit", {"body": "An unrelated correction."},
                                    {"message_id": other}, {"message_revision": 1}, actor="agent-b"))
        self.tick(30_000)
        self.assertIn("act on the Audit approval", self.cover_words())

    def test_return_to_build_needs_a_new_freeze_even_at_the_same_time(self):
        self.freeze()
        self.handoff()
        self.post(f"Please review `{HEAD}`.", topic=self.topic, intent="ask", addressees=["agent-b"])
        self.committed(self.command("pipeline.stage_enter", {
            "stage_id": "review", "left_outcome": "passed",
        }, {"piece_id": self.piece}, actor="agent-a"))
        self.committed(self.command("pipeline.stage_enter", {
            "stage_id": "build", "left_outcome": "sent back",
        }, {"piece_id": self.piece}, actor="agent-a"))
        self.tick(HANDOFF_MS)
        self.assertEqual(len(self.asks()), 1)
        self.assertNotIn("Audit handoffs:", self.cover_words())
        self.freeze()
        self.handoff()
        self.tick(HANDOFF_MS)
        self.assertEqual(len(self.asks()), 2)
        self.assertIn("round 2", self.asks()[-1][1])
