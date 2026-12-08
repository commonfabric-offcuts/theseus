from __future__ import annotations

from dataclasses import replace
import io
import json
import shutil
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from aim_next import admin, bootstrap
from aim_next.contract import Refusal
from aim_next.first_start import RULES_TITLE, prepare, verify_bootstrap_rules
from aim_next.profile import load_profile
from tools import deploy, setup_instance


class RunnerEntered(Exception):
    pass


class FirstStart(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.instance = self.root / "instance"
        self.roster_path = self.root / "roster.json"
        self.rules = self.root / "rules.md"
        self.rules.write_text("# Rules\nKeep the checked path.\n")

    def bootstrap(self, pipeline="first-steps", *, on_pipeline=True, standing=True):
        names = ["Coder", "Auditor", "Build Master", "Tony Hands"] if standing else ["Harbor Builder"]
        self.roster_path.write_text(json.dumps({
            "v": 1, "instance_id": "first-start-fixture", "owner": {"id": "owner", "name": "Owner"},
            "outcomes": [{"id": pipeline, "title": "Build"}, {"id": "lab", "title": "Lab"}],
            "pipeline": {"outcome": pipeline, "title": "Ship work", "ships_in_releases": True},
            "agents": [
                {"name": name, "harness": "claude-code",
                 "outcomes": [pipeline] if on_pipeline or name != "Coder" else ["lab"]}
                for name in names
            ],
        }))
        return bootstrap.bootstrap(self.roster_path, self.instance, "https://workshop.example.ts.net", None, [])

    def call(self, stdout):
        return admin.main(["first-start", "--instance-dir", str(self.instance), "--rules", str(self.rules)],
                          stdout=stdout, stderr=io.StringIO())

    def assert_refuses(self, reason):
        output = io.StringIO()
        with patch("aim_next.admin.os.execv") as launch:
            self.assertEqual(self.call(output), 2)
        launch.assert_not_called()
        result = json.loads(output.getvalue())
        self.assertEqual(result["error"]["code"], reason, result)

    def test_first_start_publishes_rules_before_using_the_bootstrap_routes(self):
        receipt = self.bootstrap()
        seen = []

        def enter(executable, argv):
            self.assertEqual(executable, sys.executable)
            self.assertEqual(argv, [sys.executable, "-I", str(bootstrap.CHECKOUT / "bin" / "aim-next-runner"),
                                    "supervise", "--profile", receipt["owner_profile"],
                                    "--runner-id", receipt["runner_id"], "--routes", receipt["routes"]])
            scope = {"kind": "workspace", "id": "first-steps"}
            ids = set()
            for actor, seat in receipt["agents"].items():
                with self.subTest(actor=actor):
                    self.assertTrue((bootstrap.CHECKOUT / "docs" / "seats" / (actor + ".md")).is_file())
                    profile = load_profile(seat["profile"])
                    store = profile.store()
                    self.assertEqual(store.view(actor, "workspace", {"workspace_id": "first-steps"})["workspace"]["id"],
                                     "first-steps")
                    pages = store.view(actor, "memory_items", {"owner_scope": scope})["items"]
                    self.assertEqual([(page["title"], page["author"], page["revision"]) for page in pages],
                                     [(RULES_TITLE, "owner", 1)])
                    self.assertEqual(pages[0]["body"], self.rules.read_text())
                    ids.add(pages[0]["id"])
            self.assertEqual(len(ids), 1)
            seen.append(ids.pop())
            raise RunnerEntered()

        with patch("aim_next.admin.os.execv", side_effect=enter):
            for _ in range(2):
                with self.assertRaises(RunnerEntered):
                    self.call(io.StringIO())
        self.assertEqual(seen[0], seen[1])

        self.rules.write_text("A different rules file.")
        self.assert_refuses("FIRST_START_RULES_CONFLICT")
        profile = load_profile(receipt["owner_profile"])
        saved = profile.store().view(profile.actor_id, "memory_current", {"item_id": seen[0]})
        self.assertEqual((saved["body"], saved["version"]), ("# Rules\nKeep the checked path.\n", 1))

    def test_refuses_standing_seats_on_a_differently_named_pipeline(self):
        receipt = self.bootstrap("work")
        self.assert_refuses("FIRST_START_OUTCOME")
        owner = load_profile(receipt["owner_profile"])
        pages = owner.store().view(owner.actor_id, "memory_items", {"owner_scope": {"kind": "workspace", "id": "work"}})
        self.assertEqual(pages["items"], [])

    def test_refuses_a_standing_seat_without_first_steps_membership(self):
        self.bootstrap(on_pipeline=False)
        self.assert_refuses("FIRST_START_MEMBERS")

    def test_rejects_a_route_map_outside_the_bootstrapped_instance(self):
        receipt = self.bootstrap()
        receipt["routes"] = str(self.root / "different-routes.json")
        (self.instance / "bootstrap.json").write_text(json.dumps(receipt))
        self.assert_refuses("FIRST_START_RECEIPT")

    def test_refuses_a_misbound_owner_before_opening_a_store(self):
        self.bootstrap()
        other = bootstrap.bootstrap(self.roster_path, self.root / "other", "https://workshop.example.ts.net", None, [])
        shutil.copyfile(other["owner_profile"], self.instance / "owner.profile.json")
        with patch("aim_next.profile.Profile.store", side_effect=AssertionError("opened a foreign store")):
            self.assert_refuses("BINDING_MISMATCH")

    def test_managed_start_waits_for_rules_and_remembers_the_verified_start(self):
        receipt = self.bootstrap()
        config_path = self.instance / "deploy.json"
        config_path.write_text(json.dumps({
            "live": str(bootstrap.CHECKOUT), "instance": str(self.instance),
            "python": sys.executable, "port": 8765, "runner_id": receipt["runner_id"],
            "server_profile": "owner.profile.json", "runner_profile": "owner.profile.json",
            "routes": "routes.json",
        }))
        output = self.root / "staged"
        config = deploy.load_config(config_path)
        binding = setup_instance._binding_digest(*setup_instance._bound_profiles(config))
        with self.assertRaisesRegex(deploy.Refused, "Publish the outcome"):
            setup_instance.stage_boot(config_path, output)
        self.assertFalse(output.exists())
        with patch("tools.setup_instance._server", side_effect=AssertionError("started before rules")):
            with self.assertRaisesRegex(deploy.Refused, "Publish the outcome"):
                setup_instance.boot(config_path, "runner", binding)

        prepare(self.instance, self.rules)
        owner = load_profile(receipt["owner_profile"])
        store = owner.store()
        workspace = store.view(owner.actor_id, "workspace", {"workspace_id": "first-steps"})["workspace"]
        bootstrap._core(store, owner.actor_id, {"workspace_id": "first-steps"}, "workspace.member_set",
                        {"actor_id": "coder", "present": False}, workspace_revision=workspace["version"])
        self.assertEqual(len(setup_instance.stage_boot(config_path, output)), 2)

        scope = {"kind": "workspace", "id": "first-steps"}
        page = store.view(owner.actor_id, "memory_items", {"owner_scope": scope})["items"][0]
        bootstrap._core(store, owner.actor_id, {"item_id": page["id"]}, "memory.revise",
                        {"title": "Older rules", "body": self.rules.read_text(), "attachments": [], "references": []},
                        item_revision=page["revision"])
        with patch("tools.setup_instance._server", side_effect=AssertionError("started without current rules")):
            with self.assertRaisesRegex(deploy.Refused, "Publish the outcome"):
                setup_instance.boot(config_path, "runner", binding)

    def test_managed_readiness_refuses_a_different_authority_without_reading_rules(self):
        receipt = self.bootstrap()
        prepare(self.instance, self.rules)
        profile = load_profile(receipt["owner_profile"])
        with patch("aim_next.profile.Profile.store", side_effect=AssertionError("opened the old store")):
            with self.assertRaises(Refusal) as failure:
                verify_bootstrap_rules(self.instance, replace(profile, authority_epoch="different-epoch"))
        self.assertEqual(failure.exception.code, "BINDING_MISMATCH")

    def test_managed_generic_roster_keeps_its_existing_startup_contract(self):
        receipt = self.bootstrap("work", standing=False)
        profile = load_profile(receipt["owner_profile"])
        with patch("aim_next.first_start.read_binding", side_effect=AssertionError("read an archival owner profile")):
            verify_bootstrap_rules(self.instance, replace(profile, authority_epoch="different-epoch"))
