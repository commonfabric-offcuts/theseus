from __future__ import annotations

import hashlib
import json
from pathlib import Path
import sqlite3
from unittest.mock import patch

from aim_next.store import Store
from test_pipeline_steering import PipelineCase
from tools.landing.decisions import ordinary_group_transfer_refusal, ordinary_offer_refusal, ordinary_pair_transfer_refusal


class LandingPathCase(PipelineCase):
    def setUp(self):
        super().setUp()
        self.committed(self.on(ships_in_releases=True))
        self.stages({"stage_id": "build", "name": "Build"}, {"stage_id": "review", "name": "Review"},
                    {"stage_id": "wait", "name": "Wait"})
        self.build_topic("landing-piece")
        self.number = self.add("Read the piece's landing path", section="now", size="small")
        start = self.command("pipeline.piece_start",
                             {"numbers": [self.number], "topic_id": "landing-piece", "stage_id": "build"},
                             {"workspace_id": "w1"})
        self.piece = self.committed(start)["piece_id"]

    def view_reading(self, actor="owner"):
        return self.store.view(actor, "pipeline_landing_path", {"piece_id": self.piece})

    def observation(self):
        return self.view_reading()["observation"]

    def record(self, observation=None, actor="agent-a", **changes):
        reading_at = self.observation() if observation is None else observation
        args = {"path": "ordinary", "refusal": None, "base_commit": "a" * 40, "candidate_commit": "b" * 40,
                "guarded_paths": [], "evidence_required": ["Scoped Core checks"], "blocking_waiters": [],
                "observation": reading_at}
        return self.command("pipeline.landing_path_record", dict(args, **changes), {"piece_id": self.piece},
                            {"piece_revision": reading_at["piece_revision"]}, actor=actor)

    def shown(self):
        return self.store.view("owner", "pipeline", {"workspace_id": "w1"})["pieces"][0]["landing_path"]

    def compare(self, reading, **changes):
        args = {key: reading[key] for key in ("base_commit", "carry_commit", "candidate_commit", "observation")}
        args.update(status="passed", reason=None)
        args.update(changes)
        return self.command("pipeline.landing_path_compare", args, {"piece_id": self.piece},
                            {"piece_revision": args["observation"]["piece_revision"]}, actor="agent-a")

    def approve(self, files=None, head="b" * 40):
        self.committed(self.command("pipeline.freeze", {"base_commit": "a" * 40, "head_commit": head,
                                    "files": files or ["web/fixture.mjs"]}, {"piece_id": self.piece},
                                    {"piece_revision": self.observation()["piece_revision"]}))
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                    {"piece_id": self.piece}))
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "wait", "left_outcome": "approved"},
                                    {"piece_id": self.piece}))

    def test_comparison_needs_the_exact_approved_ordinary_path(self):
        self.committed(self.record(carry_commit="b" * 40))
        self.rejected(self.compare(self.shown()), "REVISION_CONFLICT")
        self.approve()
        self.rejected(self.compare(self.shown()), "REVISION_CONFLICT")
        self.committed(self.record(carry_commit="b" * 40, path="judged", guarded_paths=["tools/deploy.py"]))
        self.rejected(self.compare(self.shown()), "REVISION_CONFLICT")
        self.committed(self.record(carry_commit="b" * 40))
        current = self.shown()
        self.rejected(self.compare(current, carry_commit="c" * 40), "REVISION_CONFLICT")
        self.rejected(self.compare(current, candidate_commit="d" * 40), "REVISION_CONFLICT")
        self.rejected(self.compare(current, status="failed"), "INVALID_ARGUMENT")
        self.committed(self.compare(current, status="failed", reason="New failure\nexact Node case"))
        failed = self.shown()
        self.assertEqual(failed["at_ms"], current["at_ms"])
        self.assertEqual(failed["node_comparison"]["reason"], "New failure\nexact Node case")
        self.committed(self.compare(current))
        passed = self.shown()["node_comparison"]
        self.assertEqual(passed["status"], "passed")
        self.assertIsNone(passed["reason"])
        self.assertEqual(passed["expires_ms"] - passed["at_ms"], 3 * 24 * 60 * 60 * 1000)

    def test_refresh_shows_the_old_base_and_a_new_source_clears_the_result(self):
        self.approve()
        self.committed(self.record(carry_commit="b" * 40))
        self.committed(self.compare(self.shown()))
        passed = self.shown()["node_comparison"]
        self.committed(self.record(carry_commit="b" * 40, candidate_commit="c" * 40))
        self.assertEqual(self.shown()["node_comparison"], passed)
        self.store.record_release({"release": 12, "commit": "1" * 40, "items": [], "source": "backfill",
                                   "deployed_at": "2026-11-12T08:00:00-08:00"})
        self.rejected(self.compare(self.shown()), "REVISION_CONFLICT")
        self.committed(self.record(base_commit="1" * 40, carry_commit="d" * 40))
        self.assertEqual(self.shown()["node_comparison"], passed)
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "sent back"},
                                    {"piece_id": self.piece}))
        self.committed(self.command("pipeline.freeze", {"base_commit": "1" * 40, "head_commit": "c" * 40,
                                    "files": ["web/fixture.mjs"]}, {"piece_id": self.piece},
                                    {"piece_revision": self.observation()["piece_revision"]}))
        self.committed(self.record(base_commit="1" * 40, carry_commit="c" * 40))
        self.assertNotIn("node_comparison", self.shown())

    def offer_fixture(self, files=None):
        self.store.register_actor("tony", "human", "Reserved owner")
        for actor, role in (("agent-a", "build"), ("agent-b", "audit")):
            self.committed(self.command("agent_roles.set", {"roles": [role]}, {"actor_id": actor},
                                        {"role_revision": 0}, actor="tony"))
        self.store.record_release({"release": 251, "commit": "a" * 40, "items": [], "source": "backfill",
                                   "deployed_at": "2026-11-12T08:00:00-08:00"})
        self.stages({"stage_id": "build", "name": "Build"}, {"stage_id": "review", "name": "Review"},
                    {"stage_id": "wait", "name": "Wait"}, {"stage_id": "combine", "name": "Combine", "scope": "release"},
                    {"stage_id": "checks", "name": "Checks", "scope": "release"})
        self.approve(files)

    def verdict(self, words, actor="agent-b", head="b" * 40):
        return self.post(f"(codex) {words} item {self.number}, round 1 at {head}", actor=actor, topic="landing-piece",
                         divergence_reason="Independently reviewed commit")

    def offer(self, audit_id, actor="agent-a", **updates):
        args = {"base_commit": "a" * 40, "carry_commit": "b" * 40, "audit": {"message_id": audit_id, "revision": 1},
                "argv": ["/usr/bin/python3", "-I", "/fixture/tools/landing/land_detached.py", f"/fixture/work/{self.number}-land"]}
        args.update(updates)
        return self.command("pipeline.landing_path_offer", args, {"piece_id": self.piece},
                            {"piece_revision": self.observation()["piece_revision"]}, actor=actor)

    def test_shared_audit_uses_the_newest_verdict_for_the_review_round(self):
        self.offer_fixture()
        self.committed(self.record(carry_commit="b" * 40))
        self.committed(self.compare(self.shown()))
        self.committed(self.command("agent_roles.set", {"roles": ["build", "audit"]},
                                    {"actor_id": "agent-a"}, {"role_revision": 1}, actor="tony"))
        self.verdict("ship", actor="agent-a")
        self.assertIsNone(self.view_reading()["offer"])
        self.store.register_actor("carbon", "agent", "Second Auditor")
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        self.committed(self.command("workspace.member_set", {"actor_id": "carbon", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": workspace["version"]}))
        self.committed(self.command("agent_roles.set", {"roles": ["audit", "build"]},
                                    {"actor_id": "carbon"}, {"role_revision": 0}, actor="tony"))
        self.verdict("ship")
        self.verdict("hold", actor="carbon")
        self.assertEqual(self.view_reading()["offer"], {"status": "held", "reason": "an Audit hold"})
        ship = self.verdict("ship", actor="carbon")
        self.post(f"(codex) hold item {self.number}, round 2 at {'b' * 40}", actor="agent-b",
                  topic="landing-piece", divergence_reason="A different review round")
        self.post(f"(codex) hold item {'9' * 5000}, round 1 at {'b' * 40}", actor="agent-b",
                  topic="landing-piece", divergence_reason="An unrelated number")
        self.verdict("hold", actor="agent-a")
        self.assertEqual(self.view_reading()["offer"]["audit"], {"message_id": ship, "revision": 1})
        self.committed(self.offer(ship))

    def test_dev_251_style_ordinary_landing_tells_build_once_and_hold_and_base_withdraw(self):
        self.offer_fixture()
        self.committed(self.record(carry_commit="b" * 40))
        self.committed(self.compare(self.shown()))
        self.verdict("ship", actor="agent-a")
        self.verdict("ship", head="c" * 40)
        self.assertIsNone(self.view_reading()["offer"])
        audit = self.verdict("ship")
        self.rejected(self.offer(audit, actor="owner"), "FORBIDDEN")
        self.rejected(self.offer(audit, argv=["/bin/sh", "-c", "unrelated"]), "INVALID_ARGUMENT")
        self.assertNotIn("landing_offer", self.item(self.number)["piece"])
        first = self.committed(self.offer(audit))
        self.assertTrue(first["changed"])
        self.assertEqual(self.item(self.number)["piece"]["landing_offer"]["message_id"], first["message_id"])
        self.assertEqual(self.committed(self.offer(audit)), dict(changed=False, message_id=first["message_id"]))
        sent = self.sql("SELECT d.recipient_id,d.state,m.body,m.intent FROM messages m JOIN deliveries d ON m.id=d.message_id "
                        "WHERE m.id=? AND d.recipient_id='agent-a'", (first["message_id"],))
        self.assertEqual(len(sent), 1)
        self.assertEqual((sent[0][0], sent[0][1], sent[0][3]), ("agent-a", "pending", "tell"))
        self.assertIn("b" * 40, sent[0][2])
        self.assertIn("land_detached.py", sent[0][2])
        hold = self.verdict("Hold")
        self.assertEqual(self.item(self.number)["piece"]["landing_offer"], {"status": "held", "reason": "an Audit hold"})
        self.rejected(self.offer(audit), "REVISION_CONFLICT")
        cleared = self.verdict("ship")
        self.assertNotEqual(hold, cleared)
        self.assertEqual(self.committed(self.offer(cleared)), dict(changed=False, message_id=first["message_id"]))
        self.store.record_release({"release": 252, "commit": "d" * 40, "items": [], "source": "backfill",
                                   "deployed_at": "2026-11-12T09:00:00-08:00"})
        self.assertNotIn("landing_offer", self.item(self.number)["piece"])
        self.rejected(self.offer(cleared), "REVISION_CONFLICT")

    def test_ordinary_offer_accepts_formatted_audit_sha(self):
        self.offer_fixture()
        head = "b" * 40
        self.committed(self.record(carry_commit=head))
        self.committed(self.compare(self.shown()))

        for rejected in ("c" * 40, "`" + "c" * 40 + "`.", "`" + head, head + "`", head + ".."):
            with self.subTest(rejected=rejected):
                verdict = self.verdict("ship —", head=rejected)
                self.assertIsNone(self.view_reading()["offer"])
                self.rejected(self.offer(verdict), "REVISION_CONFLICT")

        for spelling in (head, "`" + head + "`", head + ".", "`" + head + "`."):
            with self.subTest(spelling=spelling):
                verdict = self.verdict("ship —", head=spelling)
                self.committed(self.offer(verdict))

    def test_the_original_audit_authorizes_a_distinct_carry_with_its_exact_comparison(self):
        self.offer_fixture()
        original = self.verdict("ship")
        self.committed(self.record(carry_commit="d" * 40, candidate_commit="e" * 40))
        self.assertIsNone(self.view_reading()["offer"])
        self.committed(self.compare(self.shown()))
        sent = self.committed(self.offer(original, carry_commit="d" * 40))
        saved = self.view_reading()["offer"]
        self.assertEqual(saved["head"], "d" * 40)
        self.assertEqual(saved["audit"], {"message_id": original, "revision": 1})
        self.assertEqual(saved["message_id"], sent["message_id"])
        self.verdict("hold", head="d" * 40)
        self.assertEqual(self.view_reading()["offer"]["status"], "held")

    def pair_offer_fixture(self, carry="b" * 40):
        self.build_topic("landing-pair")
        first = self.add("Switch on scoped tags", section="now", size="small")
        second = self.add("Retire folded tags", section="now", size="small")
        self.number = first
        self.piece = self.committed(self.command("pipeline.piece_start",
            {"numbers": [first, second], "topic_id": "landing-pair", "stage_id": "build"},
            {"workspace_id": "w1"}))["piece_id"]
        self.offer_fixture()
        self.committed(self.record(carry_commit=carry))
        self.committed(self.compare(self.view_reading()["landing_path"]))
        return first, second

    def pair_verdict(self, status, items, head="b" * 40, round_number=1, actor="agent-b"):
        words = " and ".join(str(number) for number in items)
        return self.post(f"(codex) {status} — item {words}, round {round_number} at {head}",
                         actor=actor, topic="landing-pair", divergence_reason="Independently reviewed landing pair")

    def test_one_exact_audit_can_offer_and_transfer_both_members(self):
        first, second = self.pair_offer_fixture()
        self.pair_verdict("ship", [first])
        self.pair_verdict("ship", [second, second + 1])
        self.assertIsNone(self.view_reading()["offer"])
        self.pair_verdict("ship", [first, second], round_number=2)
        self.assertIsNone(self.view_reading()["offer"])
        self.pair_verdict("ship", [first, second], actor="agent-a")
        self.assertIsNone(self.view_reading()["offer"])
        verdict = self.pair_verdict("ship", [second, first])
        audit = [{"item": number, "message_id": verdict, "revision": 1} for number in (first, second)]
        self.rejected(self.offer(verdict), "REVISION_CONFLICT")
        sent = self.committed(self.offer(verdict, audit=audit))
        self.assertTrue(sent["changed"])
        self.assertEqual(self.view_reading()["offer"]["items"], [first, second])
        self.assertEqual(self.committed(self.offer(verdict, audit=audit)),
                         {"changed": False, "message_id": sent["message_id"]})

        first_view = self.item(first)
        self.assertIsNone(ordinary_offer_refusal(first_view, "b" * 40, "a" * 40))
        first_view["piece"]["landing_offer"]["items"] = [first]
        self.assertIn("both bound items", ordinary_offer_refusal(first_view, "b" * 40, "a" * 40))
        merge = "d" * 40
        combine = {"piece_ids": [self.piece], "commit_sha": merge, "topic_id": "landing-pair"}
        proof = {"offer_message_id": sent["message_id"], "parents": ["a" * 40, "b" * 40], "merge_commit": merge}
        target = {"workspace_id": "w1"}
        self.rejected(self.command("pipeline.combine", combine, target), "ORDINARY_PAIR_MERGE")
        self.rejected(self.command("pipeline.combine", dict(combine, ordinary_merge=dict(proof, parents=["b" * 40, "a" * 40])),
                                   target), "ORDINARY_PAIR_MERGE")
        self.rejected(self.command("pipeline.combine", dict(combine, ordinary_merge=dict(proof, offer_message_id=verdict)),
                                   target), "ORDINARY_PAIR_MERGE")
        release = self.committed(self.command("pipeline.combine", dict(combine, ordinary_merge=proof), target))["piece_id"]
        current = self.item(second)
        combined = current["piece"]
        self.assertEqual((combined["id"], combined["items"], combined["commit"]), (release, [first, second], merge))
        self.assertEqual(combined["landing_offer"]["items"], [first, second])
        self.assertEqual(combined["landing_offer"]["message_id"], sent["message_id"])
        self.assertEqual(combined["landing_offer"]["source_piece_id"], self.piece)
        spec = {"piece": self.piece, "topic": "landing-pair", "items": [first, second], "release": 252,
                "source": "b" * 40, "base": "a" * 40}
        message_id = sent["message_id"]
        self.assertIsNone(ordinary_pair_transfer_refusal(current, spec, merge, message_id))
        self.assertIn("verified merge", ordinary_pair_transfer_refusal(current, spec, "e" * 40, message_id))
        self.committed(self.command("pipeline.stage_note", {"note": "Both items approved"}, {"piece_id": release}))
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "checks", "left_outcome": "approved"}, {"piece_id": release}))
        self.assertIsNone(ordinary_pair_transfer_refusal(self.item(second), spec, merge, message_id))

        self.pair_verdict("hold", [second])
        self.assertEqual(self.item(first)["piece"]["landing_offer"], {"status": "held", "reason": "an Audit hold"})
        self.assertIn("Audit hold", ordinary_pair_transfer_refusal(self.item(first), spec, merge, message_id))
        self.pair_verdict("ship", [second])
        self.assertNotIn("landing_offer", self.item(first)["piece"], "the transferred pair cannot adopt a changed audit")

    def test_separate_item_approvals_must_name_the_same_head_and_live_base(self):
        first, second = self.pair_offer_fixture(carry="c" * 40)
        one = self.pair_verdict("ship", [first])
        self.pair_verdict("ship", [second], head="c" * 40)
        self.assertIsNone(self.view_reading()["offer"])
        two = self.pair_verdict("ship", [second])
        audit = [{"item": number, "message_id": verdict, "revision": 1}
                 for number, verdict in ((first, one), (second, two))]
        self.committed(self.offer(one, audit=audit, carry_commit="c" * 40))
        self.store.record_release({"release": 252, "commit": "d" * 40, "items": [], "source": "backfill",
                                   "deployed_at": "2026-11-12T09:00:00-08:00"})
        self.assertIsNone(self.view_reading()["offer"])
        self.rejected(self.offer(one, audit=audit, carry_commit="c" * 40), "REVISION_CONFLICT")

    def test_roles_schema_change_stays_on_the_judged_path(self):
        self.offer_fixture(["aim_next/migrations.py"])
        audit = self.verdict("ship")
        self.committed(self.record(carry_commit="b" * 40, path="judged", guarded_paths=["aim_next/migrations.py"]))
        self.rejected(self.compare(self.shown()), "REVISION_CONFLICT")
        self.assertIsNone(self.view_reading()["offer"])
        self.rejected(self.offer(audit), "REVISION_CONFLICT")

    def combine_offer(self):
        return self.committed(self.command("pipeline.combine", {"piece_ids": [self.piece], "commit_sha": "b" * 40,
                                     "topic_id": "landing-piece"}, {"workspace_id": "w1"}))["piece_id"]

    def test_combining_a_current_ordinary_offer_preserves_it_and_rechecks_a_later_audit_hold(self):
        self.offer_fixture()
        self.committed(self.record(carry_commit="b" * 40))
        self.committed(self.compare(self.shown()))
        audit = self.verdict("ship")
        original = self.committed(self.offer(audit))["message_id"]
        combined = self.combine_offer()
        self.assertTrue(self.view_reading()["landing_path"]["needs_checking_again"])
        release = self.item(self.number)["piece"]
        self.assertEqual((release["id"], release["kind"]), (combined, "release"))
        self.assertEqual(release["landing_offer"]["message_id"], original)
        self.assertEqual(release["landing_offer"]["source_piece_id"], self.piece)
        self.assertIsNone(ordinary_offer_refusal(self.item(self.number), "b" * 40, "a" * 40))
        self.verdict("Hold")
        self.assertIn("Audit hold", ordinary_offer_refusal(self.item(self.number), "b" * 40, "a" * 40))
        self.verdict("ship")
        self.store.record_release({"release": 252, "commit": "d" * 40, "items": [], "source": "backfill",
                                   "deployed_at": "2026-11-12T09:00:00-08:00"})
        self.assertIn("not current", ordinary_offer_refusal(self.item(self.number), "b" * 40, "a" * 40))

    def test_combining_without_a_sent_offer_does_not_manufacture_one(self):
        self.offer_fixture()
        self.committed(self.record(carry_commit="b" * 40))
        self.committed(self.compare(self.shown()))
        self.verdict("ship")
        self.combine_offer()
        self.assertIn("not current", ordinary_offer_refusal(self.item(self.number), "b" * 40, "a" * 40))

    def test_forecast_reads_current_stage_and_comparison_and_detects_a_stale_path(self):
        self.offer_fixture()

        def forecast(path, wait):
            expected = {"path": path, "waiting_on": wait}
            self.assertEqual(self.item(self.number)["forecast"], expected)
            items = self.store.view("owner", "pipeline", {"workspace_id": "w1", "section": "now"})["items"]
            self.assertEqual(items[0]["forecast"], expected)

        forecast("judged", "landing_path")
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "sent back"},
                                    {"piece_id": self.piece}))
        self.committed(self.record(carry_commit="b" * 40))
        forecast("ordinary", "auditor")
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "wait", "left_outcome": "approved"},
                                    {"piece_id": self.piece}))
        forecast("judged", "landing_path")
        self.committed(self.record(path="judged", guarded_paths=["tools/deploy.py"]))
        forecast("judged", "hosted_evidence")
        self.committed(self.record(carry_commit="b" * 40))
        forecast("ordinary", "local_comparison")
        self.committed(self.compare(self.shown()))
        forecast("ordinary", "auditor")
        verdict = self.verdict("ship")
        forecast("ordinary", "landing_offer")
        self.committed(self.offer(verdict))
        forecast("ordinary", None)
        expires = self.shown()["node_comparison"]["expires_ms"]
        with patch("aim_next.pipeline._now_ms", return_value=expires):
            forecast("ordinary", "local_comparison")

    def test_next_release_keeps_the_ready_fix_visible_with_an_unapproved_companion(self):
        self.offer_fixture()
        self.committed(self.record(carry_commit="b" * 40))
        self.committed(self.compare(self.shown()))
        self.committed(self.offer(self.verdict("ship")))
        self.build_topic("companion")
        companion = self.add("A possible companion", section="now", size="small")
        self.committed(self.command("pipeline.piece_start",
                                    {"numbers": [companion], "topic_id": "companion", "stage_id": "build"},
                                    {"workspace_id": "w1"}))

        def options():
            return self.store.view("owner", "pipeline", {"workspace_id": "w1"})["facts"]["release_options"]

        proposal = options()
        self.assertEqual(proposal["single"]["items"], [{"number": self.number, "title": "Read the piece's landing path"}])
        self.assertIsNone(proposal["single"]["blocker"])
        self.assertEqual([item["number"] for item in proposal["group"]["items"]], [self.number, companion])
        self.assertEqual(proposal["group"]["blocker"], "companion_approval")

        self.verdict("hold")
        self.assertIsNone(options())

    def release_plan_options(self, actor="owner", store=None):
        return (store or self.store).view(actor, "pipeline", {"workspace_id": "w1"})["facts"]["release_options"]

    def group_plan(self, *, cutoff_at_companion_expiry=False):
        self.offer_fixture()
        self.committed(self.record(carry_commit="b" * 40))
        self.committed(self.compare(self.shown()))
        self.committed(self.offer(self.verdict("ship")))
        first = self.piece
        self.build_topic("companion")
        companion = self.add("A second approved fix", section="now", size="small")
        second = self.committed(self.command("pipeline.piece_start",
                                {"numbers": [companion], "topic_id": "companion", "stage_id": "build"},
                                {"workspace_id": "w1"}))["piece_id"]
        primary = self.number
        self.piece, self.number = second, companion
        self.approve(head="c" * 40)
        self.committed(self.record(carry_commit="c" * 40, candidate_commit="c" * 40))
        self.committed(self.compare(self.item(companion)["piece"]["landing_path"]))
        companion_comparison = self.item(companion)["piece"]["landing_path"]["node_comparison"]
        verdict = self.post(f"(codex) ship item {companion}, round 1 at {'c' * 40}",
                            actor="agent-b", topic="companion")
        self.committed(self.offer(verdict, carry_commit="c" * 40))
        self.piece, self.number = first, primary
        if cutoff_at_companion_expiry:
            with patch("aim_next.piece_landing_path._now_ms", return_value=companion_comparison["at_ms"] + 1):
                self.committed(self.compare(self.shown()))
        comparison = self.shown()["node_comparison"]
        sources = [self.store.view("owner", "pipeline_landing_path", {"piece_id": piece_id})["release_group_source"]
                   for piece_id in (first, second)]
        fallback = companion_comparison["expires_ms"] if cutoff_at_companion_expiry else comparison["at_ms"] + 600000
        return {"piece_ids": [first, second], "sources": sources,
                "base_commit": "a" * 40, "candidate_commit": "d" * 40,
                "comparison_sha256": "f" * 64, "fallback_at_ms": fallback}

    def test_release_plan_saves_the_choice_and_keeps_the_ready_fix_on_expiry(self):
        candidate = self.group_plan()
        before = self.release_plan_options()
        self.assertIsNone(before["group"].get("token"))
        self.rejected(self.command("pipeline.release_group_record", candidate, {"workspace_id": "w1"},
                                    {"release_plan_revision": 0}, actor="agent-b"), "FORBIDDEN")
        changed = [candidate["sources"][0], dict(candidate["sources"][1], carry="f" * 40)]
        self.rejected(self.command("pipeline.release_group_record", dict(candidate, sources=changed),
                                    {"workspace_id": "w1"}, {"release_plan_revision": 0}, actor="agent-a"),
                      "RELEASE_PLAN_STALE")
        self.committed(self.command("pipeline.release_group_record", candidate, {"workspace_id": "w1"},
                                    {"release_plan_revision": 0}, actor="agent-a"))
        options = self.release_plan_options()
        self.assertIsNone(options["group"]["blocker"])
        self.assertIsNotNone(options["single"]["token"])
        select = {"option": "group", "token": options["group"]["token"]}
        self.rejected(self.command("pipeline.release_plan_choose", select, {"workspace_id": "w1"},
                                    {"release_plan_revision": 0}), "REVISION_CONFLICT")
        self.committed(self.command("pipeline.release_plan_choose", select, {"workspace_id": "w1"},
                                    {"release_plan_revision": 1}))
        fresh = Store(self.path, "test-instance", expected_binding=self.binding)
        saved = self.release_plan_options(actor="agent-a", store=fresh)["selected"]
        self.assertEqual(saved, self.release_plan_options()["selected"])
        self.assertEqual((saved["option"], saved["by"], saved["status"]), ("group", "owner", "ready"))
        self.assertEqual(saved["base_commit"], candidate["base_commit"])
        self.assertEqual([source["frozen_head"] for source in saved["sources"]], ["b" * 40, "c" * 40])
        with patch("aim_next.pipeline._now_ms", return_value=candidate["fallback_at_ms"]):
            expired = self.release_plan_options(actor="agent-a", store=fresh)
            self.assertEqual(expired["selected"]["status"], "fallback_time_passed")
            self.assertIsNotNone(expired["single"]["token"])
            self.assertIsNone(expired["group"].get("token"))
            self.rejected(self.command("pipeline.release_plan_choose", select, {"workspace_id": "w1"},
                                        {"release_plan_revision": 2}), "RELEASE_PLAN_STALE")

    def test_a_new_approval_or_predecessor_invalidates_the_exact_saved_group(self):
        candidate = self.group_plan()
        self.committed(self.command("pipeline.release_group_record", candidate, {"workspace_id": "w1"},
                                    {"release_plan_revision": 0}))
        selected = self.release_plan_options()["group"]["token"]
        self.committed(self.command("pipeline.release_plan_choose", {"option": "group", "token": selected},
                                    {"workspace_id": "w1"}, {"release_plan_revision": 1}))
        second = self.release_plan_options()["selected"]["sources"][1]
        self.post(f"(codex) hold item {second['number']}, round 1 at {'c' * 40}",
                  actor="agent-b", topic="companion")
        moved = self.release_plan_options()
        self.assertEqual(moved["selected"]["status"], "source_changed")
        self.assertIsNotNone(moved["single"]["token"])
        self.assertIsNone(moved["group"].get("token"))
        self.store.record_release({"release": 252, "commit": "e" * 40, "items": [], "source": "backfill",
                                   "deployed_at": "2026-11-12T09:00:00-08:00"})
        moved = self.release_plan_options()
        self.assertEqual(moved["selected"]["status"], "predecessor_changed")
        self.assertIsNone(moved["single"])

    def test_combine_transfers_the_chosen_group_and_rechecks_both_sources_after_reopen(self):
        self.check_group_recovery_at_comparison_expiry()

    def test_verified_merge_can_transfer_after_the_companion_comparison_expires(self):
        self.check_group_recovery_at_comparison_expiry(transfer_after_expiry=True)

    def check_group_recovery_at_comparison_expiry(self, *, transfer_after_expiry=False):
        candidate = self.group_plan(cutoff_at_companion_expiry=True)
        cutoff = candidate["fallback_at_ms"]
        first, companion = candidate["sources"]
        self.assertEqual(companion["comparison_expires_ms"], cutoff)
        self.assertGreater(first["comparison_expires_ms"], cutoff)
        self.committed(self.command("pipeline.release_group_record", candidate, {"workspace_id": "w1"},
                                    {"release_plan_revision": 0}))
        selected = self.release_plan_options()["group"]["token"]
        self.committed(self.command("pipeline.release_plan_choose", {"option": "group", "token": selected},
                                    {"workspace_id": "w1"}, {"release_plan_revision": 1}))
        items = self.release_plan_options()["selected"]["items"]
        argv = ["/usr/bin/python3", "-I", "/fixture/tools/landing/land_detached.py",
                "/fixture/work/" + "-".join(map(str, items)) + "-land"]
        target = {"workspace_id": "w1"}
        expected = {"release_plan_revision": 2}
        self.rejected(self.command("pipeline.release_group_offer", {"topic_id": "landing-piece", "argv": argv},
                                    target, expected, actor="owner"), "FORBIDDEN")
        offer = self.committed(self.command("pipeline.release_group_offer", {"topic_id": "landing-piece", "argv": argv},
                                            target, expected, actor="agent-a"))
        self.assertEqual(self.release_plan_options()["selected_offer"]["message_id"], offer["message_id"])
        merge = "e" * 40
        proof = {"offer_message_id": offer["message_id"], "parents": ["a" * 40, "d" * 40],
                 "merge_commit": merge, "plan_revision": 2}
        self.build_topic("group-release")
        args = {"release_number": 252, "piece_ids": candidate["piece_ids"], "topic_id": "group-release",
                "commit_sha": merge, "ordinary_group": proof}
        self.rejected(self.command("pipeline.combine", dict(args, ordinary_group=dict(proof, parents=["d" * 40, "a" * 40])),
                                    target, actor="agent-a"), "RELEASE_PLAN_STALE")
        self.rejected(self.command("pipeline.combine", args, target, actor="agent-a"), "RELEASE_PLAN_STALE")
        gate_args = {"action": "admit", "message_id": offer["message_id"]}
        self.rejected(self.command("pipeline.release_group_merge_gate", gate_args, target, expected), "RELEASE_PLAN_STALE")
        self.committed(self.command("pipeline.release_group_merge_gate", gate_args, target, expected, actor="agent-a"))
        self.assertEqual(self.release_plan_options()["selected"]["status"], "merge_admitted")
        if transfer_after_expiry:
            with patch("aim_next.pipeline._now_ms", return_value=cutoff), patch(
                "aim_next.ordinary_landing._now_ms", return_value=cutoff
            ):
                recovered = self.release_plan_options(store=Store(self.path, "test-instance", expected_binding=self.binding))
                self.assertEqual(recovered["selected"]["status"], "merge_admitted")
                self.assertEqual(recovered["selected_offer"]["message_id"], offer["message_id"])
                self.assertIsNone(recovered["single"])
                self.rejected(self.command("pipeline.release_group_merge_gate", gate_args, target, expected, actor="agent-a"),
                              "RELEASE_PLAN_STALE")
                result = self.committed(self.command("pipeline.combine", args, target, actor="agent-a"))
        else:
            result = self.committed(self.command("pipeline.combine", args, target, actor="agent-a"))
        fresh = Store(self.path, "test-instance", expected_binding=self.binding)

        def release():
            return fresh.view("agent-a", "pipeline", target)["release_piece"]

        reopened = release()
        self.assertEqual(reopened["id"], result["piece_id"])
        self.assertEqual(reopened["items"], items)
        self.assertEqual(reopened["landing_offer"]["merge_commit"], merge)
        self.assertEqual(reopened["landing_offer"]["source_piece_ids"], candidate["piece_ids"])
        self.assertEqual(reopened["landing_offer"]["message_id"], offer["message_id"])
        with patch("aim_next.pipeline._now_ms", return_value=cutoff), patch(
            "aim_next.ordinary_landing._now_ms", return_value=cutoff
        ):
            self.committed(self.command("pipeline.stage_enter", {"stage_id": "checks", "left_outcome": "approved"},
                                        {"piece_id": result["piece_id"]}, actor="agent-a"))
            checked = release()
            self.assertIn("landing_offer", checked)
            self.assertEqual(checked["landing_offer"]["message_id"], offer["message_id"])
            restarted = Store(self.path, "test-instance", expected_binding=self.binding)
            observed = restarted.view("agent-a", "pipeline_item", dict(target, number=items[0]))["item"]
            spec = {"release": 252, "items": items, "topic": "group-release", "source_piece_ids": candidate["piece_ids"],
                    "base": candidate["base_commit"], "source": candidate["candidate_commit"]}
            expected_offer = {"message_id": offer["message_id"], "plan_revision": 2}
            self.assertIsNone(ordinary_group_transfer_refusal(observed, spec, merge, expected_offer))
            self.post(f"(codex) hold item {items[1]}, round 1 at {'c' * 40}", actor="agent-b", topic="companion")
            self.assertNotIn("landing_offer", release())
        record = {"release": 252, "commit": merge, "items": items, "source": "backfill",
                  "deployed_at": "2026-11-12T09:00:00-08:00"}
        self.store.record_release(record)
        self.store.record_release(record)
        self.assertEqual(self.release_plan_options(actor="agent-a", store=fresh)["selected"]["status"], "shipped")
        self.assertEqual(self.sql("SELECT count(*) FROM releases WHERE number=252"), [(1,)])

    def test_stopped_checks_group_recovers_only_the_original_dropped_reservation(self):
        self.check_stopped_group(interleaved=False)

    def test_stopped_checks_group_recovers_after_each_drop_was_undone_immediately(self):
        self.check_stopped_group(interleaved=True)

    def check_stopped_group(self, *, interleaved):
        from tools.landing import release_group as group

        root = Path(self.temp.name).resolve()
        plan = self.group_plan()
        target, expected = {"workspace_id": "w1"}, {"release_plan_revision": 2}
        base, head, tree, merge = plan["base_commit"], plan["candidate_commit"], "1" * 40, "e" * 40
        items = [row["number"] for row in plan["sources"]]
        spec = dict(kind="ordinary", items=items, source_piece_ids=plan["piece_ids"], base=base, source=head,
                    tree=tree, pr=12, release=252, topic="stopped-group")
        folder = group.group_folder(root, spec)
        attempt = folder / "attempts" / "attempt-1"
        attempt.mkdir(parents=True)
        (folder / "deploy").mkdir()
        (attempt / "node-suite.exit").write_text("0\n")
        (attempt / "land.exit").write_text("1\n")
        archive = "refs/heads/archive"
        pr = dict(number=12, baseRefName="release", headRefOid=head, state="MERGED", mergeCommit={"oid": merge})
        comparison = dict(status="passed", base_commit=base, candidate_commit=head, tree=tree, sources=plan["sources"])
        plan["comparison_sha256"] = hashlib.sha256(group._json_bytes(comparison)).hexdigest()
        self.committed(self.command("pipeline.release_group_record", plan, target, {"release_plan_revision": 0}))
        self.committed(self.command("pipeline.release_plan_choose", {
            "option": "group", "token": self.release_plan_options()["group"]["token"]}, target, {"release_plan_revision": 1}))
        argv = ["/usr/bin/python3", "-I", "/fixture/tools/landing/land_detached.py", str(folder)]
        self.committed(self.command("pipeline.release_group_offer", {"topic_id": "landing-piece", "argv": argv},
                                    target, expected, actor="agent-a"))
        offer = dict(self.release_plan_options()["selected_offer"], comparison_sha256=plan["comparison_sha256"])
        recorder = object.__new__(group.Recorder)
        recorder.settings = dict(work=root, clone=root, live=root, remote="origin", repo="test/repo",
                                 release_branch="release", workspace="w1", seat="agent-a")
        recorder.work = root / "readings"
        recorder.binding = dict(self.binding, actor_id="agent-a", instance_id=self.store.instance_id)
        recorder.view = lambda name, args: self.store.view("agent-a", name, args)

        def send(path, operation):
            command = json.loads(path.read_bytes())["command"]
            self.assertEqual(command["operation_id"], operation)
            return self.store.command("agent-a", command)

        recorder._send = send
        kind = "pipeline.release_group_merge_gate"
        gate = recorder.group(kind, {"action": "admit", "message_id": offer["message_id"]}, 2,
                              identity=f"{attempt}:merge:1")["merge_gate"]
        self.build_topic(spec["topic"])
        proof = dict(offer_message_id=offer["message_id"], parents=[base, head], merge_commit=merge, plan_revision=2)
        release = self.committed(self.command("pipeline.combine", dict(release_number=252, piece_ids=plan["piece_ids"],
            topic_id=spec["topic"], commit_sha=merge, ordinary_group=proof), target, actor="agent-a"))["piece_id"]
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "checks", "left_outcome": "approved"},
                                    {"piece_id": release}, actor="agent-a"))
        saved = {"MERGED": pr, "GROUP-PREMERGE": dict(offer=offer, comparison=comparison), "ORDINARY-GROUP": proof,
                 "ITEM-STAGE-PREDEPLOY": dict(item=self.item(items[0], actor="agent-a")),
                 "CHECKS-STAGE": {"piece_id": release, "stage_id": "checks"},
                 "DEPLOY-START": dict(attempt=str(attempt), release=252, merge=merge, source=head, base=base, tree=tree),
                 "STOP": dict(phase="deploy", error="the release speed check could not compare the candidate: timeout; nothing was stopped"),
                 "deploy/02-checkout": dict(head=base, target=merge, tracked_changes="", fast_forward=True),
                 "deploy/02-speed": dict(live=base, candidate=merge, refused="timeout")}

        def save(name, value):
            (folder / (name + ".json")).write_text(json.dumps(value))

        for name, data in saved.items():
            save(name, data)

        def git(repo, *args):
            return {"check-ref-format": "", "-c": "", "show": base + " " + head, "rev-parse": tree,
                    "ls-remote": f"{merge} {archive}\n{base} refs/heads/release"}[args[0]]

        def recover():
            return group.clear_restored_gate(folder, spec, recorder, archive, after_checks=True)

        with patch.object(group.github_commands, "read_command", return_value=json.dumps(pr)), \
                patch.object(group, "git", side_effect=git), patch.object(group, "_head", return_value=base):
            with self.assertRaisesRegex(group.Refused, "Combine or deploy"):
                group.clear_restored_gate(folder, spec, recorder, archive)
            if interleaved:
                # The first Undo can precede the last Drop, which closes the release.
                now = saved["ITEM-STAGE-PREDEPLOY"]["item"]["stage"]["entered_ms"]
                for i, number in enumerate(items):
                    with patch("aim_next.pipeline._now_ms", return_value=now + 10 * i + 1):
                        event = self.committed(self.move(number, section="dropped", underway_confirmed=True))["event"]
                    with patch("aim_next.pipeline._now_ms", return_value=now + 10 * i + 2):
                        self.committed(self.move(number, undo_of=event))
                self.assertEqual(recover(), {"merge": merge, "changed": True})
                self.assertEqual(recover(), {"merge": merge, "changed": False})
                return
            drops = [self.committed(self.move(n, section="dropped", underway_confirmed=True))["event"] for n in items]
            for n, event in zip(items, drops):
                with self.assertRaises(group.Refused):
                    recover()
                self.committed(self.move(n, undo_of=event))
            self.assertEqual(self.release_plan_options()["merge_gate"], gate)
            for name, changes in (("DEPLOY-START", {"merge": head}), ("STOP", {"phase": "combine"}),
                                  ("deploy/02-speed", {"candidate": head}), ("deploy/02-speed", {"held": ["slow"]}),
                                  ("deploy/02-checkout", {"head": head}), ("ORDINARY-GROUP", {"plan_revision": 1})):
                with self.subTest(name=name, changes=changes):
                    save(name, dict(saved[name], **changes))
                    with self.assertRaises(group.Refused):
                        recover()
                    save(name, saved[name])
            for name in ("DEPLOY-END", "deploy/02-run", "deploy/02-passkey-helper", "deploy/02-future",
                         "deploy/03-stopped", "deploy/05-fast-forward"):
                with self.subTest(later=name):
                    save(name, {})
                    with self.assertRaises(group.Refused):
                        recover()
                    (folder / (name + ".json")).unlink()
            for path in (attempt / "land.exit", folder / "STOP.json", folder / "DEPLOY-START.json",
                         folder / "deploy/02-speed.json"):
                with self.subTest(incomplete=path.name):
                    original = path.read_bytes()
                    path.unlink()
                    with self.assertRaises(group.Refused):
                        recover()
                    path.write_text("incomplete")
                    with self.assertRaises(group.Refused):
                        recover()
                    path.write_bytes(original)
            (attempt / "land.exit").write_text("0\n")
            with self.assertRaises(group.Refused):
                recover()
            (attempt / "land.exit").write_text("1\n")
            with patch.dict(recorder.settings, seat="other"), self.assertRaises(group.Refused):
                recover()
            view = recorder.view
            with patch.object(recorder, "view", side_effect=lambda name, args: (
                    {"workspace_id": "w1", "checks": [{"readings": [{"commit": merge}]}]}
                    if name == "check_readings" else view(name, args))), self.assertRaises(group.Refused):
                recover()
            self.assertEqual(self.release_plan_options()["merge_gate"], gate)
            self.assertFalse(list(folder.glob("GROUP-RESTORED-*")))

            self.build_topic("independent")
            self.number = self.add("Ready to land independently", section="now", size="small")
            self.piece = self.committed(self.command("pipeline.piece_start", {
                "numbers": [self.number], "topic_id": "independent", "stage_id": "build"}, target))["piece_id"]
            self.approve(head="8" * 40)
            independent = dict(piece_ids=[self.piece], release_number=252, topic_id="independent", commit_sha="8" * 40)
            self.rejected(self.command("pipeline.combine", independent, target), "RELEASE_OPEN")
            pending = next(recorder.work.glob("*/lock")).parent / "pending.json"
            unrelated = recorder._request(kind, {"action": "admit", "message_id": offer["message_id"]},
                                          target, expected, "unrelated")
            pending.write_text(json.dumps(unrelated))
            with patch.object(recorder, "_send") as send_other, self.assertRaisesRegex(group.Refused, "other pending"):
                recover()
            send_other.assert_not_called()
            self.assertEqual(json.loads(pending.read_bytes()), unrelated)
            pending.unlink()

            def lose_reply(path, operation):
                self.committed(send(path, operation))
                raise group.Refused("lost clear reply")

            with patch.object(recorder, "_send", side_effect=lose_reply) as sent:
                with self.assertRaisesRegex(group.Refused, "lost clear reply"):
                    recover()
                self.assertFalse(self.release_plan_options().get("merge_gate"))
                self.assertEqual(recover(), {"merge": merge, "changed": False})
                self.assertFalse(recover()["changed"])
                sent.assert_called_once()
            receipt = json.loads((folder / f"GROUP-RESTORED-{merge}.receipt.json").read_bytes())
            self.assertEqual(receipt["operation_id"], sent.call_args.args[1])
            self.assertEqual(self.committed(receipt), {"changed": True, "merge_gate": None})
            self.assertEqual(json.loads((folder / f"GROUP-RESTORED-{merge}.json").read_bytes())["gate"], gate)
            for number in items:
                self.assertIsNone(self.item(number)["piece"])
                self.assertEqual(self.item(number)["section"], "now")
            self.committed(self.command("pipeline.combine", independent, target))

    def test_expired_unmerged_group_releases_the_single_fallback_after_recovery(self):
        group = self.group_plan(cutoff_at_companion_expiry=True)
        target = {"workspace_id": "w1"}
        self.committed(self.command("pipeline.release_group_record", group, target, {"release_plan_revision": 0}))
        options = self.release_plan_options()
        single = {"option": "single", "token": options["single"]["token"]}
        self.committed(self.command("pipeline.release_plan_choose", {"option": "group", "token": options["group"]["token"]},
                                    target, {"release_plan_revision": 1}))
        expected = {"release_plan_revision": 2}
        items = self.release_plan_options()["selected"]["items"]
        argv = ["/usr/bin/python3", "-I", "/fixture/tools/landing/land_detached.py", "/fixture/work/%s-%s-land" % tuple(items)]
        offer = self.committed(self.command("pipeline.release_group_offer", {"topic_id": "landing-piece", "argv": argv},
                                            target, expected, actor="agent-a"))["message_id"]
        admit = {"action": "admit", "message_id": offer}
        gate = self.committed(self.command("pipeline.release_group_merge_gate", admit, target, expected,
                                           actor="agent-a"))["merge_gate"]
        self.assertTrue(self.item(self.number)["release_merge_pending"])
        self.rejected(self.command("pipeline.release_plan_choose", single, target, expected), "RELEASE_OPEN")
        with patch("aim_next.pipeline._now_ms", return_value=group["fallback_at_ms"]), patch(
            "aim_next.ordinary_landing._now_ms", return_value=group["fallback_at_ms"]
        ):
            self.rejected(self.command("pipeline.release_group_merge_gate", admit, target, expected, actor="agent-a"),
                          "RELEASE_PLAN_STALE")
            clear = {"action": "clear", "message_id": offer, "at_ms": gate["at_ms"]}
            self.rejected(self.command("pipeline.release_group_merge_gate", dict(clear, at_ms=0), target, expected,
                                       actor="agent-a"), "RELEASE_PLAN_STALE")
            self.committed(self.command("pipeline.release_group_merge_gate", clear, target, expected, actor="agent-a"))
            options = self.release_plan_options()
            self.assertNotIn("release_merge_pending", self.item(self.number))
            self.assertEqual(options["selected"]["status"], "fallback_time_passed")
            self.assertEqual(options["single"]["token"], single["token"])
            self.committed(self.command("pipeline.release_plan_choose", single, target, expected))

    def test_forecast_reports_the_landing_slot_behind_an_active_release(self):
        self.offer_fixture()
        self.committed(self.record(carry_commit="b" * 40))
        self.committed(self.compare(self.shown()))
        self.committed(self.offer(self.verdict("ship")))
        self.combine_offer()
        self.assertEqual(self.item(self.number)["forecast"], {"path": "ordinary", "waiting_on": None})
        self.verdict("hold")
        self.assertEqual(self.item(self.number)["forecast"], {"path": "ordinary", "waiting_on": "auditor"})

        self.build_topic("next-piece")
        self.number = self.add("Carry after the active release", section="now", size="small")
        self.piece = self.committed(self.command("pipeline.piece_start",
                                    {"numbers": [self.number], "topic_id": "next-piece", "stage_id": "build"},
                                    {"workspace_id": "w1"}))["piece_id"]
        self.approve()
        self.committed(self.record(carry_commit="b" * 40))
        self.committed(self.compare(self.item(self.number)["piece"]["landing_path"]))
        verdict = self.post(f"(codex) ship item {self.number}, round 1 at {'b' * 40}", actor="agent-b", topic="next-piece",
                            divergence_reason="Independently reviewed commit")
        self.assertEqual(self.item(self.number)["forecast"], {"path": "ordinary", "waiting_on": "landing_offer"})
        self.committed(self.offer(verdict))
        self.assertEqual(self.item(self.number)["forecast"], {"path": "ordinary", "waiting_on": "landing_slot"})

    def test_forecast_keeps_the_judged_evidence_wait_when_the_release_is_in_checks(self):
        self.offer_fixture(["aim_next/migrations.py"])
        release = self.combine_offer()
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "checks", "left_outcome": "approved"},
                                    {"piece_id": release}))
        item = self.item(self.number)
        self.assertTrue(item["piece"]["freeze"]["judged"])
        self.assertEqual(item["forecast"], {"path": "judged", "waiting_on": "hosted_evidence"})

    def test_visible_reading_replaces_one_record_without_changing_the_piece(self):
        self.assertIsNone(self.view_reading()["landing_path"])
        self.assertIsNone(self.shown())
        observed = self.observation()
        old_revision = self.store.view("owner", "pipeline", {"workspace_id": "w1"})["pipeline"]["version"]
        record = self.committed(self.record())
        self.assertEqual(record["pipeline_revision"], old_revision + 1)
        self.assertEqual(self.observation(), observed)
        self.assertEqual(record["landing_path"], self.shown())
        self.assertEqual(self.shown()["by"], "agent-a")
        self.assertGreater(self.shown()["at_ms"], 0)
        self.assertFalse(self.shown()["needs_checking_again"])
        self.assertFalse(self.committed(self.record())["changed"])
        self.rejected(self.record(actor="agent-b"), "FORBIDDEN")
        self.assertIn("error", self.view_reading("outsider"))
        self.rejected(self.record(path="uncertain"), "INVALID_ARGUMENT")
        self.committed(self.record(actor="owner", path="uncertain", refusal="No matching verdict",
                                   guarded_paths=["tools/deploy.py"], evidence_required=["Protected Verdict"],
                                   blocking_waiters=[37]))
        self.assertEqual(self.shown()["refusal"], "No matching verdict")
        self.assertEqual(self.shown()["blocking_waiters"], [37])
        self.assertEqual(self.shown()["guarded_paths"], ["tools/deploy.py"])
        self.assertEqual(self.sql("SELECT key FROM metadata WHERE key LIKE 'landing_path.v1:%'"),
                         [("landing_path.v1:" + self.piece,)])

    def test_a_release_backfill_invalidates_a_reading_and_refuses_a_delayed_write(self):
        self.store.record_release({"release": 12, "commit": "1" * 40, "items": [], "source": "backfill",
                                   "deployed_at": "2026-11-12T08:00:00-08:00"})
        observed = self.observation()
        self.committed(self.record(observed))
        self.store.record_release({"release": 11, "commit": "2" * 40, "items": [], "source": "backfill",
                                   "deployed_at": "2026-11-11T08:00:00-08:00"})
        self.assertTrue(self.shown()["needs_checking_again"])
        self.rejected(self.record(observed, path="judged"), "REVISION_CONFLICT")
        self.assertEqual(self.shown()["path"], "ordinary")
        self.committed(self.record(path="judged", guarded_paths=["tools/deploy.py"]))
        self.assertFalse(self.shown()["needs_checking_again"])

    def test_the_topic_builder_can_record_without_steering_the_pipeline(self):
        from test_build_topics import BuildTopicsCase
        BuildTopicsCase.topic(self, "member-build", actor="agent-b")
        number = self.add("A member's piece", section="now", size="small")
        start = self.command("pipeline.piece_start", {"numbers": [number], "topic_id": "member-build",
                             "stage_id": "build"}, {"workspace_id": "w1"})
        self.piece = self.committed(start)["piece_id"]
        result = self.committed(self.record(actor="agent-b"))
        self.assertEqual(result["landing_path"]["by"], "agent-b")

    def test_freeze_and_review_movements_invalidate_the_reading(self):
        observed = self.observation()
        self.committed(self.record(observed))
        self.committed(self.command("pipeline.freeze", {"base_commit": "a" * 40, "head_commit": "b" * 40,
                                    "files": ["web/fixture.mjs"]}, {"piece_id": self.piece},
                                    {"piece_revision": observed["piece_revision"]}))
        self.assertTrue(self.shown()["needs_checking_again"])
        self.assertIsNotNone(self.observation()["freeze_revision"])
        self.rejected(self.record(observed), "REVISION_CONFLICT")
        self.committed(self.record())
        self.assertFalse(self.shown()["needs_checking_again"])
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                    {"piece_id": self.piece}))
        self.assertTrue(self.shown()["needs_checking_again"])
        self.committed(self.record())
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "wait", "left_outcome": "approved"},
                                    {"piece_id": self.piece}))
        approved = self.observation()
        self.assertIsNotNone(approved["approval"])
        self.assertTrue(self.shown()["needs_checking_again"])
        self.committed(self.record(approved))
        self.stages({"stage_id": "build", "name": "Build"}, {"stage_id": "review", "name": "Review"},
                    {"stage_id": "wait", "name": "Wait"}, {"stage_id": "later", "name": "Later"})
        self.assertEqual(self.observation()["piece_revision"], approved["piece_revision"])
        self.assertIsNone(self.observation()["approval"])
        self.assertTrue(self.shown()["needs_checking_again"])
        self.rejected(self.record(approved), "REVISION_CONFLICT")

    def _add_optimistic_piece(self, index, *, carry_commit=None, with_carry=True):
        topic = f"batch-topic-{index}"
        self.build_topic(topic)
        number = self.add(f"Batch fix {index}", section="now", size="small")
        piece_id = self.committed(self.command("pipeline.piece_start",
                                               {"numbers": [number], "topic_id": topic, "stage_id": "build"},
                                               {"workspace_id": "w1"}))["piece_id"]
        saved_piece, saved_number = self.piece, self.number
        head = carry_commit or f"{index + 10:040x}"
        try:
            self.piece, self.number = piece_id, number
            self.approve(head=head)
            if with_carry:
                self.committed(self.record(carry_commit=head, candidate_commit=head))
            else:
                self.committed(self.record(candidate_commit=head))
            self.post(f"(codex) ship item {number}, round 1 at {head}", actor="agent-b", topic=topic)
        finally:
            self.piece, self.number = saved_piece, saved_number
        return piece_id, number, head, topic

    def test_optimistic_four_item_ordinary_merge_train_lifecycle_and_invalidation(self):
        self.offer_fixture()
        # Start with base release 251 = 'a' * 40 and leave the initial piece without compare() too.
        self.committed(self.record(carry_commit="b" * 40))
        self.verdict("ship")
        # Create 3 more approved, carried ordinary pieces with NO individual compare() runs!
        members = [(self.piece, self.number, "b" * 40, "landing-piece")]
        for idx in (1, 2, 3):
            members.append(self._add_optimistic_piece(idx))

        # Every member has no single-item offer, yet exposes an optimistic release_group_source.
        sources = []
        for piece_id, _, _, _ in members:
            view = self.store.view("owner", "pipeline_landing_path", {"piece_id": piece_id})
            self.assertIsNone(view["offer"])
            snap = view["release_group_source"]
            self.assertIsNotNone(snap)
            self.assertIsNone(snap["comparison_expires_ms"])
            self.assertIsNone(snap["node_comparison_sha256"])
            sources.append(snap)

        preview = self.release_plan_options()
        self.assertIsNone(preview["single"])
        self.assertEqual([item["number"] for item in preview["group"]["items"]], [m[1] for m in members])
        self.assertEqual(preview["group"]["deploys_saved"], 3)
        self.assertEqual(preview["group"]["blocker"], "combined_evidence")

        # Refusal checks: >8 pieces, duplicates, and fallback beyond 72h window.
        target = {"workspace_id": "w1"}
        now_ms = int(self.store.view("owner", "pipeline_landing_path", {"piece_id": members[0][0]})["landing_path"]["at_ms"])
        too_far = now_ms + 4 * 24 * 60 * 60 * 1000
        base_group = {"piece_ids": [m[0] for m in members], "sources": sources,
                      "base_commit": "a" * 40, "candidate_commit": "d" * 40,
                      "comparison_sha256": "f" * 64, "fallback_at_ms": now_ms + 600000}
        self.rejected(self.command("pipeline.release_group_record", dict(base_group, fallback_at_ms=too_far),
                                   target, {"release_plan_revision": 0}, actor="agent-a"), "INVALID_ARGUMENT")
        self.rejected(self.command("pipeline.release_group_record",
                                   dict(base_group, piece_ids=[members[0][0], members[0][0]], sources=[sources[0], sources[0]]),
                                   target, {"release_plan_revision": 0}, actor="agent-a"), "INVALID_ARGUMENT")
        self.rejected(self.command("pipeline.release_group_record",
                                   dict(base_group, piece_ids=[f"p-fake-{i}" for i in range(9)]),
                                   target, {"release_plan_revision": 0}, actor="agent-a"), "INVALID_ARGUMENT")

        # Bisect subset test: skip item 0 and record [1, 2, 3], then overwrite with full 4-item group.
        bisect_group = dict(base_group, piece_ids=[m[0] for m in members[1:]], sources=sources[1:])
        self.committed(self.command("pipeline.release_group_record", bisect_group,
                                    target, {"release_plan_revision": 0}, actor="agent-a"))
        bisect_opts = self.release_plan_options()
        self.assertEqual([item["number"] for item in bisect_opts["group"]["items"]], [m[1] for m in members[1:]])
        self.assertEqual(bisect_opts["group"]["deploys_saved"], 2)
        self.assertIsNotNone(bisect_opts["group"].get("token"))

        # Record full 4-item optimistic batch, choose, offer, admit merge gate, combine, and ship.
        self.committed(self.command("pipeline.release_group_record", base_group,
                                    target, {"release_plan_revision": 1}, actor="agent-a"))
        # Running an individual comparison on item 0 afterward does not invalidate the optimistic batch.
        self.committed(self.compare(self.shown()))
        options = self.release_plan_options()
        self.assertEqual(options["group_status"], "ready")
        self.assertEqual(options["group"]["deploys_saved"], 3)
        self.committed(self.command("pipeline.release_plan_choose",
                                    {"option": "group", "token": options["group"]["token"]},
                                    target, {"release_plan_revision": 2}))
        items = [m[1] for m in members]
        folder = "-".join(map(str, items)) + "-land"
        argv = ["/usr/bin/python3", "-I", "/fixture/tools/landing/land_detached.py", f"/fixture/work/{folder}"]
        offer = self.committed(self.command("pipeline.release_group_offer",
                                            {"topic_id": "landing-piece", "argv": argv},
                                            target, {"release_plan_revision": 3}, actor="agent-a"))
        offer_msg = self.sql("SELECT body FROM messages WHERE id=?", (offer["message_id"],))[0][0]
        self.assertIn(f"Items {items[0]}, {items[1]}, {items[2]}, and {items[3]} are ready to land.", offer_msg)

        gate_args = {"action": "admit", "message_id": offer["message_id"]}
        self.committed(self.command("pipeline.release_group_merge_gate", gate_args,
                                    target, {"release_plan_revision": 3}, actor="agent-a"))
        merge = "e" * 40
        proof = {"offer_message_id": offer["message_id"], "parents": ["a" * 40, "d" * 40],
                 "merge_commit": merge, "plan_revision": 3}
        self.build_topic("group-release-4")
        result = self.committed(self.command("pipeline.combine", {
            "release_number": 252, "piece_ids": base_group["piece_ids"],
            "topic_id": "group-release-4", "commit_sha": merge, "ordinary_group": proof,
        }, target, actor="agent-a"))
        self.assertEqual(result["numbers"], items)
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "checks", "left_outcome": "approved"},
                                    {"piece_id": result["piece_id"]}, actor="agent-a"))
        fresh = Store(self.path, "test-instance", expected_binding=self.binding)
        checked = fresh.view("agent-a", "pipeline", target)["release_piece"]
        self.assertEqual(checked["items"], items)
        self.assertEqual(checked["landing_offer"]["message_id"], offer["message_id"])

        # An Audit hold on the 4th item immediately invalidates the combined offer!
        self.post(f"(codex) hold item {items[3]}, round 1 at {members[3][2]}", actor="agent-b", topic=members[3][3])
        self.assertNotIn("landing_offer", fresh.view("agent-a", "pipeline", target)["release_piece"])

        # Recording the shipped release marks the selected 4-item plan as shipped and
        # exposes all 4 train items in order on the release record and release notes view.
        self.store.record_release({"release": 252, "commit": merge, "items": items, "source": "backfill",
                                   "deployed_at": "2026-11-12T09:00:00-08:00"})
        with sqlite3.connect(self.path) as conn:
            conn.execute("INSERT INTO release_notes(release_label, position, text) VALUES (?, ?, ?)",
                         ("252", 0, "Four ordinary fixes shipped together"))
        self.assertEqual(self.release_plan_options(actor="agent-a", store=fresh)["selected"]["status"], "shipped")
        latest_rel = fresh.view("agent-a", "releases", {"limit": 5})["items"][0]
        self.assertEqual((latest_rel["release"], latest_rel["commit"], latest_rel["items"]), (252, merge, items))
        shipped_group = fresh.view("agent-a", "pipeline", {"workspace_id": "w1", "section": "shipped"})["groups"][0]
        self.assertEqual((shipped_group["label"], shipped_group["record"]), ("Release 252", 252))
        self.assertEqual([row["number"] for row in shipped_group["items"]], items)
        self.assertEqual(shipped_group["notes"], ["Four ordinary fixes shipped together"])

    def test_optimistic_batch_rejects_piece_without_carry_commit(self):
        self.offer_fixture()
        piece_id, _, _, _ = self._add_optimistic_piece(1, with_carry=False)
        view = self.store.view("owner", "pipeline_landing_path", {"piece_id": piece_id})
        self.assertIsNone(view["offer"])
        self.assertIsNone(view["release_group_source"])

    def test_audit_hold_on_optimistic_piece_surfaces_in_forecast_and_blocks_group_proposal(self):
        self.offer_fixture()
        self.committed(self.record(carry_commit="b" * 40))
        self.verdict("hold")
        p2, n2, h2, t2 = self._add_optimistic_piece(1)
        self.post(f"(codex) hold item {n2}, round 1 at {h2}", actor="agent-b", topic=t2)
        view1 = self.store.view("owner", "pipeline_landing_path", {"piece_id": self.piece})
        self.assertEqual(view1["offer"], {"status": "held", "reason": "an Audit hold"})
        self.assertIsNone(view1["release_group_source"])
        item_view = self.item(self.number)["piece"]
        self.assertEqual(item_view["landing_offer"], {"status": "held", "reason": "an Audit hold"})
        self.assertEqual(item_view["forecast"], {"path": "ordinary", "waiting_on": "auditor"})
        self.assertIsNone(self.release_plan_options())
