from __future__ import annotations

"""Real Core, isolated CLI profiles, local Git and release guard. No network."""

from pathlib import Path
import subprocess
import unittest
from types import SimpleNamespace

from tools import deploy
from tools.landing import admission_preflight, decisions, landing_path_reading
from test_judged_train_1087 import BRANCH, REPOSITORY, Remote
from test_gauntlet_987 import Freeze987
from test_gauntlet_source_987 import Binder987
from test_gauntlet_admission_987 import Admission987
from test_piece_landing_path import LandingPathCase


TARGET = {"workspace_id": "w1"}


class Mark:
    def mark(self, item=1, rev=0, actor="owner", reason="Ship before the batch", **kwargs):
        return self.command("pipeline.express_set", dict(item=item, reason=reason, **kwargs), TARGET,
                            {"release_plan_revision": rev}, actor=actor)

    def clear(self, rev=1, actor="owner", **kwargs):
        return self.command("pipeline.express_clear", kwargs, TARGET, {"release_plan_revision": rev}, actor=actor)

    def board(self):
        return self.store.view("owner", "pipeline", TARGET)

    def options(self):
        return self.board()["facts"]["release_options"]

    def ship(self, number, items):
        return self.store.record_release({"release": number, "items": items, "source": "deploy",
                                          "commit": "c" * 40, "deployed_at": "2026-12-23T10:00:00-08:00"})


class CoreExpress(Mark, Freeze987):
    def ready(self, item, judged=True):
        piece = self.piece([item], "work-%d" % item)
        self.committed(self.freeze(piece, None if judged else ["web/ordinary.mjs"]))
        self.wait(piece)
        return piece

    def test_owner_priority_duplicate_and_clear(self):
        old = self.ready(2, judged=False)
        piece = self.ready(1)
        before = self.board()["facts"]["approved_waiting"]
        mark = self.committed(self.mark())["release_plan"]["express"]
        self.assertEqual((mark["by"], mark["piece_id"], mark["head_commit"]), ("owner", piece, "b" * 40))
        self.assertEqual(self.item(1)["events"][-1]["payload"]["after"]["express"], mark)
        self.assertEqual(self.item(2)["express_required"], mark)
        self.assertEqual(self.options()["single"]["items"][0]["number"], 1)
        self.assertIsNone(self.options()["group"])
        self.rejected(self.mark(rev=1), "EXPRESS_TAKEN")
        self.rejected(self.clear(0), "REVISION_CONFLICT")
        self.rejected(self.clear(actor="agent-a"), "EXPRESS_AUTHORITY")
        self.rejected(self.combine([old]), "EXPRESS_REQUIRED")
        self.rejected(self.combine([piece, old]), "EXPRESS_REQUIRED")
        self.committed(self.clear())
        self.assertEqual(self.board()["facts"]["approved_waiting"], before)
        self.assertNotIn("express_required", self.item(2))
        self.committed(self.combine([old]))

    def test_authority_citation_and_shipped_history(self):
        piece = self.ready(1)
        not_owner = self.post("Express item 1", actor="agent-a")
        wrong = self.post("Express 11 and 2.1", actor="owner")
        for citation in (None, not_owner, wrong, "m-missing"):
            self.rejected(self.mark(actor="agent-a", authority_message_id=citation), "EXPRESS_AUTHORITY")
        citation = self.post("Please expedite #1", actor="owner")
        mark = self.committed(self.mark(actor="agent-a", authority_message_id=citation))["release_plan"]["express"]
        self.assertEqual((mark["by"], mark["authority_message_id"], mark["authority_revision"]),
                         ("agent-a", citation, 1))
        self.committed(self.combine([piece]))
        self.committed(self.command("message.edit", {"body": "Cancel Express for #1"}, {"message_id": citation},
                                    {"message_revision": 1}))
        self.assertEqual(self.board()["release_piece"]["express"], mark)
        self.assertEqual(self.options()["express"]["status"], "release_in_progress")
        self.ship(1, [1])
        self.assertNotIn("express", self.options())
        self.assertEqual(self.options()["revision"], 2)
        self.assertEqual(self.store.view("owner", "releases", {})["items"][0]["express"], mark)

    def test_revoked_citation_restores_ordinary_priority_before_combine(self):
        old = self.ready(2, judged=False)
        self.ready(1)
        citation = self.post("Express #1", actor="owner")
        self.committed(self.mark(actor="agent-a", authority_message_id=citation))
        self.rejected(self.combine([old]), "EXPRESS_REQUIRED")
        self.committed(self.command("message.edit", {"body": "Do not expedite #1"}, {"message_id": citation},
                                    {"message_revision": 1}))
        self.assertEqual(self.options()["express"]["status"], "stale")
        self.assertNotIn("express_required", self.item(2))
        self.committed(self.combine([old]))
        self.assertNotIn("express", self.board()["release_piece"])

    def test_removed_owner_message_makes_mark_stale(self):
        self.ready(1)
        citation = self.post("Please expedite #1", actor="owner")
        self.committed(self.mark(actor="agent-a", authority_message_id=citation))
        self.committed(self.command("message.unsend", {}, {"message_id": citation}))
        self.assertEqual(self.options()["express"]["status"], "stale")
        self.assertNotIn("express_required", self.item(1))

    def test_current_words_readability_outcome_and_private_evidence(self):
        self.ready(1)
        edited = self.post("Express 1", actor="owner")
        self.committed(self.command("message.edit", {"body": "Only 12"}, {"message_id": edited},
                                    {"message_revision": 1}))
        self.rejected(self.mark(actor="agent-a", authority_message_id=edited), "EXPRESS_AUTHORITY")
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Other", "team": ["agent-a"]}))
        source = {"kind": "new_topic", "id": "another", "workspace_id": "w2"}
        self.committed(self.save_draft("draft", source, "t2", "Expedite item 1",
            opening={"workspace_id": "w2", "title": "Other", "participants": ["agent-a"]}))
        self.committed(self.prepare("draft", "t2", submission="other", send_op="open-other"))
        foreign = self.committed(self.command("topic.create_and_send", {"submission_id": "other"},
                                             {"topic_id": "t2"}, op="open-other"))["message_id"]
        self.rejected(self.mark(actor="agent-a", authority_message_id=foreign), "EXPRESS_AUTHORITY")
        private = self.post("Express 1", actor="owner", whisper=True, addressees=["agent-a"])
        self.rejected(self.mark(actor="agent-b", authority_message_id=private), "EXPRESS_AUTHORITY")
        self.committed(self.mark(actor="agent-a", authority_message_id=private))
        self.assertEqual(self.options()["express"]["authority_message_id"], private)
        public = self.store.view("agent-b", "pipeline", TARGET)
        self.assertNotIn(private, str(public))
        visible = public["facts"]["release_options"]["express"]
        self.assertEqual(visible["status"], "current")
        self.assertIsNone(visible["authority_revision"])
        self.assertNotIn(private, str(self.item(1, actor="agent-b")))

    def test_requires_single_frozen_approval_and_reason(self):
        piece = self.piece([1])
        self.rejected(self.mark(), "PIECE_NOT_APPROVED")
        self.committed(self.freeze(piece))
        self.rejected(self.mark(), "PIECE_NOT_APPROVED")
        self.wait(piece)
        for value in ("", " ", "a" * 201, 1):
            self.rejected(self.mark(reason=value), "INVALID_ARGUMENT")
        other = self.piece([2, 3], "other")
        self.committed(self.freeze(other))
        self.wait(other)
        self.rejected(self.mark(item=2), "PIECE_NOT_APPROVED")

    def test_stale_refreeze_and_reapproval(self):
        piece = self.ready(1)
        self.committed(self.mark())
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "held"},
                                    {"piece_id": piece}, {"piece_revision": self.version(piece)}))
        self.assertEqual(self.options()["express"]["status"], "stale")
        self.committed(self.command("pipeline.freeze", {"base_commit": "a" * 40, "head_commit": "d" * 40,
                                    "files": ["tools/deploy.py"]}, {"piece_id": piece},
                                    {"piece_revision": self.version(piece)}))
        self.wait(piece)
        self.assertEqual(self.options()["express"]["status"], "stale")
        self.assertNotIn("express_required", self.item(1))
        self.committed(self.clear())
        self.committed(self.mark(rev=2))
        self.assertEqual(self.options()["express"]["head_commit"], "d" * 40)

    def test_open_release_keeps_slot_and_approval_order(self):
        old = self.ready(2, judged=False)
        self.ready(3, judged=False)
        target = self.ready(1)
        self.committed(self.combine([old]))
        self.committed(self.mark())
        self.assertEqual(self.options()["express"]["status"], "queued")
        self.assertNotIn("express_required", self.item(2))
        self.assertIsNone(self.options()["single"])
        self.rejected(self.combine([target]), "RELEASE_OPEN")
        self.ship(1, [2])
        self.assertEqual(self.options()["express"]["status"], "current")
        self.assertEqual(self.options()["single"]["items"][0]["number"], 1)
        self.committed(self.combine([target]))
        self.committed(self.clear())
        self.assertEqual(self.board()["release_piece"]["express"]["item"], 1)
        self.assertEqual(self.board()["facts"]["approved_waiting"], [3])


class GuardExpress(Admission987):
    def setUp(self):
        super().setUp()
        self.source = self.piece(987, True)
        self.source["freeze"].update(base_commit=self.base, head_commit=self.head)
        self.source["approval"] = {"at_ms": 2, "seq": 1}
        self.mark = {"item": 987, "piece_id": "p-987", "head_commit": self.head, "approved_at_ms": 2,
                     "by": "owner", "reason": "Time critical", "operation_id": "op", "at_ms": 3,
                     "authority_message_id": None, "status": "current"}
        self.blocker = self.piece(42)

    def publish(self, **changes):
        page = self.page([self.blocker, self.source], [42, 987])
        page["facts"]["release_options"] = {"express": dict(self.mark, **changes)}
        self.pages({0: page})

    def test_only_matching_source_can_defer_classified_ordinary(self):
        self.publish()
        answer = deploy.admit(self.config, self.head)
        self.assertEqual(answer["deferred_by_express"], [{"piece_id": "p-42", "items": [42]}])
        self.assertEqual(answer["sources"][0]["freeze"]["head_commit"], self.head)
        self.assertEqual(answer["guarded_paths"], ["tools/deploy.py"])
        for changes in ({"head_commit": "d" * 40}, {"piece_id": "p-other"}, {"item": 42},
                        {"approved_at_ms": 3}, {"status": "stale"}):
            self.publish(**changes)
            with self.assertRaises(deploy.Refused):
                deploy.admit(self.config, self.head)
        self.blocker["freeze"] = None
        self.publish()
        with self.assertRaisesRegex(deploy.Refused, "classification missing"):
            deploy.admit(self.config, self.head)

    def test_early_read_distinguishes_deferred_waiters_and_keeps_producer_checks(self):
        self.publish()
        self.config.repository, self.config.release_branch = REPOSITORY, BRANCH
        merge = self.proposed_merge(self.base, self.head, 987)
        report = admission_preflight.preflight(deploy, self.config, self.repo, merge, [987])
        self.assertEqual(report["status"], "ready for early checks", report)
        self.assertEqual(report["deferred_by_express"][0]["items"], [42])
        self.assertEqual(landing_path_reading.reading(report, self.base, merge, {})["blocking_waiters"], [])
        selectors = {"pr": 7, "run": 101, "check": 201}
        remote = Remote(self.head, self.base)
        self.assertEqual(deploy.admit(self.config, merge, producer=selectors, github=remote)["express"], self.mark)
        remote.row("/check-runs/201")["conclusion"] = "failure"
        with self.assertRaisesRegex(deploy.Refused, "Verdict"):
            deploy.admit(self.config, merge, producer=selectors, github=remote)

    def test_admitted_single_accepts_only_its_source_or_exact_merge(self):
        merge = self.proposed_merge(self.base, self.head, 987)
        self.config.repository, self.config.release_branch = REPOSITORY, BRANCH
        release = dict(self.source, id="release", kind="release", stage={"stage_id": "combine"},
                       release_number=1, train_sources=[self.source], express=self.mark)
        page = self.page([self.blocker], [42], release_piece=release)
        page["facts"]["next_release"] = {"release": 1, "piece_id": "release", "stage": release["stage"], "items": [987]}
        for candidate in (None, self.head, merge):
            release["train_candidate"] = candidate
            self.pages({0: page})
            self.assertEqual(deploy.admit(self.config, merge)["express"], self.mark)
            receipt = deploy.admit(self.config, merge, producer={"pr": 7, "run": 101, "check": 201},
                                   github=Remote(self.head, self.base))
            self.assertEqual(receipt["express"], self.mark)
        release["train_candidate"] = self.base
        self.pages({0: page})
        with self.assertRaisesRegex(deploy.Refused, "candidate/source snapshot"):
            deploy.admit(self.config, merge)
        release["train_candidate"] = None
        self.pages({0: page})
        self.git("checkout", "--detach", self.head)
        (self.repo / "extra").write_text("unapproved")
        extra = self.commit("extra change\n\nPipeline: 987")
        self.git("checkout", "--detach", self.base)
        with self.assertRaisesRegex(deploy.Refused, "exact approved head"):
            deploy.admit(self.config, extra)

    def test_merge_rechecks_ordinary_and_judged_source_before_github(self):
        spec = {"items": [987], "piece": "p-987", "approved_head": self.head, "source": self.head}
        current = {"express_required": self.mark, "piece": self.source}
        decisions.require_express_source(spec, current)
        carried = dict(spec, approved_head=self.base, carry=self.head)
        decisions.require_express_source(carried, current)
        for changed in (dict(spec, items=[987, 42]), dict(spec, piece="p-42"), dict(spec, approved_head=self.base),
                        dict(spec, source=self.base), dict(carried, source=self.base), dict(carried, carry=self.base)):
            with self.assertRaisesRegex(RuntimeError, "Express"):
                decisions.require_express_source(changed, current)
        self.source["approval"]["at_ms"] += 1
        with self.assertRaisesRegex(RuntimeError, "Express"):
            decisions.require_express_source(spec, current)

    def test_other_guarded_commit_with_matching_trailer_is_insufficient(self):
        self.publish()
        (self.repo / "tools").mkdir(exist_ok=True)
        (self.repo / "tools/deploy.py").write_text("different")
        other = self.commit("unapproved\n\nPipeline: 987")
        self.git("checkout", "--detach", self.base)
        with self.assertRaisesRegex(deploy.Refused, "fast-forward"):
            deploy.admit(self.config, other)


class GroupExpress(Mark, LandingPathCase):
    def selected_group(self):
        group = self.group_plan()
        self.committed(self.command("pipeline.release_group_record", group, TARGET, {"release_plan_revision": 0}))
        token = self.options()["group"]["token"]
        self.committed(self.command("pipeline.release_plan_choose", {"option": "group", "token": token},
                                    TARGET, {"release_plan_revision": 1}))
        argv = ["/usr/bin/python3", "-I", "/fixture/tools/landing/land_detached.py", "/fixture/work/1-2-land"]
        sent = self.committed(self.command("pipeline.release_group_offer", {"topic_id": "landing-piece", "argv": argv},
                                           TARGET, {"release_plan_revision": 2}, actor="agent-a"))
        return group, {"action": "admit", "message_id": sent["message_id"]}

    def test_preempts_chosen_group_then_rechecks_live_carries(self):
        group, gate = self.selected_group()
        self.committed(self.mark(item=2, rev=2))
        self.assertIsNone(self.options()["selected"])
        self.assertIsNone(self.options()["group"])
        self.assertEqual(self.options()["single"]["items"][0]["number"], 2)
        self.rejected(self.command("pipeline.release_group_merge_gate", gate, TARGET,
                                   {"release_plan_revision": 3}, actor="agent-a"), "EXPRESS_REQUIRED")
        self.build_topic("urgent")
        self.committed(self.command("pipeline.combine", {"piece_ids": [group["piece_ids"][1]], "topic_id": "urgent",
                                                         "commit_sha": "c" * 40}, TARGET))
        self.ship(252, [2])
        self.assertEqual(self.options()["selected"]["status"], "predecessor_changed")
        self.assertIsNone(self.options()["single"])
        remaining = self.item(1)["piece"]
        self.assertTrue(remaining["approval"])
        self.assertNotIn("landing_offer", remaining)
        self.assertNotIn("node_comparison", remaining["landing_path"] or {})

    def test_mark_and_clear_preserve_admitted_merge_through_transfer(self):
        group, gate = self.selected_group()
        number = self.add("Urgent", section="now", size="small")
        self.build_topic("third")
        self.piece = self.committed(self.command("pipeline.piece_start",
            {"numbers": [number], "topic_id": "third", "stage_id": "build"}, TARGET))["piece_id"]
        self.approve(head="f" * 40)
        def admit():
            return self.committed(self.command("pipeline.release_group_merge_gate", gate, TARGET,
                                               {"release_plan_revision": 2}, actor="agent-a"))
        admit()
        self.committed(self.mark(item=number, rev=2))
        self.assertEqual(self.options()["express"]["status"], "queued")
        self.assertEqual(self.options()["selected_offer"]["plan_revision"], 2)
        self.assertEqual(self.options()["selected_offer"]["message_id"], gate["message_id"])
        self.assertFalse(admit()["changed"])
        self.committed(self.clear(rev=3))
        self.committed(self.mark(item=number, rev=4))
        self.build_topic("release-group")
        proof = {"offer_message_id": gate["message_id"], "parents": ["a" * 40, "d" * 40],
                 "merge_commit": "e" * 40, "plan_revision": 2}
        self.committed(self.command("pipeline.combine", {"piece_ids": group["piece_ids"], "topic_id": "release-group",
                         "commit_sha": "e" * 40, "ordinary_group": proof}, TARGET, actor="agent-a"))
        self.assertEqual(self.board()["release_piece"]["landing_offer"]["message_id"], gate["message_id"])
        self.committed(self.clear(rev=5))
        self.assertEqual(self.board()["release_piece"]["landing_offer"]["plan_revision"], 2)


class ExpressEntry(Mark, Binder987):
    def verb(self, *args):
        result = subprocess.run(["/usr/bin/python3", "-I", "-B", str(Path(deploy.__file__).resolve().parents[1] /
                                "bin/aim-next"), "--profile", str(self.profile), *args], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout

    def test_cli_to_guard_before_and_after_combine(self):
        other = self.piece([2], "ordinary")
        self.committed(self.freeze(other, ["web/ordinary.mjs"]))
        self.wait(other)
        piece = self.piece([1])
        (self.repo / "tools/deploy.py").write_text("guarded change")
        self.git("add", ".")
        self.git("commit", "-qm", "urgent\n\nPipeline: 1")
        head = self.git("rev-parse", "HEAD")
        result = self.cli(piece, self.base, head)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.wait(piece)
        self.git("checkout", "--detach", self.base)
        (self.repo / "bin").mkdir()
        (self.repo / "bin/aim-next").symlink_to(Path(deploy.__file__).resolve().parents[1] / "bin/aim-next")
        config = SimpleNamespace(live=self.repo, python="/usr/bin/python3", pipeline_broker=None,
                                 pipeline_profile=self.profile, pipeline_instance="test-instance", pipeline_outcome="w1")
        citation = self.post("Please mark item 1 Express", actor="owner")
        with self.assertRaisesRegex(deploy.Refused, "ordinary heads first"):
            deploy.admit(config, head)
        self.verb("express-set", "w1", "1", "--expected", "0", "--reason", "urgent", "--authority", citation)
        self.assertIn("Express 1", self.verb("pipeline", "w1", "--section", "now"))
        self.assertIn("Express set by agent-a", self.verb("item", "w1", "1"))
        self.assertEqual(deploy.admit(config, head)["deferred_by_express"], [{"piece_id": other, "items": [2]}])
        self.committed(self.command("message.edit", {"body": "Cancel Express #1"}, {"message_id": citation},
                                    {"message_revision": 1}))
        with self.assertRaisesRegex(deploy.Refused, "ordinary heads first"):
            deploy.admit(config, head)
        self.committed(self.clear())
        renewed = self.post("Restore Express for #1", actor="owner")
        self.verb("express-set", "w1", "1", "--expected", "2", "--reason", "urgent", "--authority", renewed)
        self.build_topic("combined")
        self.committed(self.command("pipeline.combine", {"piece_ids": [piece], "topic_id": "combined",
                                                         "commit_sha": head}, TARGET))
        self.committed(self.command("message.edit", {"body": "Cancel request"}, {"message_id": renewed},
                                    {"message_revision": 1}))
        self.assertEqual(deploy.admit(config, head)["express"]["authority_revision"], 1)
        clear = self.post("Clear Express for #1", actor="owner")
        self.verb("express-clear", "w1", "--expected", "3", "--authority", clear)
        self.assertEqual(deploy.admit(config, head)["express"]["head_commit"], head)
        self.ship(1, [1])
        self.assertIn("Express 1 by agent-a", self.verb("releases", "--limit", "1"))


def load_tests(loader, tests, pattern):
    return unittest.TestSuite(cls(name) for cls in (CoreExpress, GuardExpress, GroupExpress, ExpressEntry)
                              for name in loader.getTestCaseNames(cls) if name in cls.__dict__)
