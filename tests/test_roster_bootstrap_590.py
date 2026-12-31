from __future__ import annotations

import io
import json
import shutil
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from aim_next import admin, bootstrap, broker_routes, sqlite_runtime
from tools import sqlite_build
from aim_next.profile import load_profile


ROOT = Path(__file__).resolve().parents[1]


class RosterBootstrap(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.destination = self.root / "new-instance"
        self.roster = {
            "v": 1, "instance_id": "workshop",
            "owner": {"id": "mira", "name": "Mira"},
            "outcomes": [{"id": "delivery", "title": "Delivery"}, {"id": "lab", "title": "Lab", "coordinator": "harbor-builder"}],
            "pipeline": {"outcome": "delivery", "title": "Ship work", "ships_in_releases": True},
            "agents": [{
                "name": "Harbor Builder", "harness": "claude-code", "color": "blue",
                "roles": ["build"], "outcomes": ["delivery", "lab"], "prompt": "Build the next item.",
                "skills": ["theseus-team-assessment"],
            }],
        }

    def bootstrap(self, *extra):
        source = self.root / "team.json"
        source.write_text(json.dumps(self.roster), encoding="utf-8")
        out, err = io.StringIO(), io.StringIO()
        status = admin.main(["bootstrap", "--roster", str(source), "--destination", str(self.destination),
                             "--origin", "https://workshop.example.ts.net", *extra], stdout=out, stderr=err)
        return status, out.getvalue(), err.getvalue()

    def test_invalid_sqlite_build_refuses_before_creating_an_instance(self):
        build = self.root / "output"
        build.mkdir()
        (build / sqlite_runtime.FILENAME).write_bytes(b"unreviewed")
        with patch.object(bootstrap, "CHECKOUT", self.root / "checkout"):
            self.roster["agents"][0].pop("skills")
            code, out, _ = self.bootstrap("--sqlite-build", str(build))
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(out)["error"]["code"], "SQLITE_UNSUPPORTED")
        self.assertFalse(self.destination.exists())
        self.assertFalse((self.root / sqlite_runtime.DIRECTORY).exists())

    def test_first_install_restarts_the_isolated_admin_before_initialization(self):
        build = self.root / "output"
        checkout = self.root / "checkout"
        with patch.object(bootstrap, "CHECKOUT", checkout), patch.object(sqlite_runtime, "BINARY", None), \
                patch.object(sqlite_runtime, "check_abi"), patch.object(sqlite_runtime, "check_binary"), \
                patch.object(sqlite_build, "publish") as publish, \
                patch.object(bootstrap.os, "execv", side_effect=SystemExit) as restart, \
                patch.object(bootstrap, "initialize") as initialize:
            # Use a roster without checkout-relative skills in the private tree.
            self.roster["agents"][0].pop("skills")
            with self.assertRaises(SystemExit):
                self.bootstrap("--sqlite-build", str(build), "--template", "extra=/unused")
        publish.assert_called_once_with(self.root, sqlite_runtime.DIRECTORY, output=build)
        interpreter, command = restart.call_args.args
        self.assertEqual(command, [interpreter, "-IB", str(checkout / "bin/aim-next-admin"), "bootstrap",
                                   "--sqlite-build", str(build), "--roster", str(self.root / "team.json"),
                                   "--destination", str(self.destination), "--origin", "https://workshop.example.ts.net",
                                   "--template", "extra=/unused"])
        self.assertFalse(self.destination.exists())
        initialize.assert_not_called()

    def test_failed_managed_probe_cannot_create_or_provision_an_instance(self):
        with patch.object(sqlite_runtime, "BINARY", self.root / "binding"), \
                patch.object(sqlite_build, "verify", side_effect=ValueError("wrong engine")) as verify:
            code, out, _ = self.bootstrap()
        verify.assert_called_once_with(ROOT)
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(out)["error"]["code"], "SQLITE_UNSUPPORTED")
        self.assertFalse(self.destination.exists())

    def test_creates_a_bound_owner_pipeline_and_agent_records(self):
        code, out, err = self.bootstrap()
        self.assertEqual(code, 0, (out, err))
        receipt = json.loads(out)
        runners = self.destination / "runner-sources"
        if sqlite_runtime.BINARY is not None:
            binary = sqlite_runtime.installed(runners)
            self.assertEqual(binary.read_bytes(), sqlite_runtime.BINARY.read_bytes())
        else:
            self.assertFalse(runners.exists())
        owner = load_profile(receipt["owner_profile"])
        agent = load_profile(receipt["agents"]["harbor-builder"]["profile"])
        self.assertEqual(owner.actor_id, "mira")
        self.assertEqual(agent.binding, owner.binding)
        self.assertEqual(agent.instance_id, "workshop")
        store = owner.store()
        for outcome in ("delivery", "lab"):
            workspace = store.view("mira", "workspace", {"workspace_id": outcome})["workspace"]
            self.assertEqual(workspace["owner_id"], "mira")
            self.assertEqual(store.view(agent.actor_id, "workspace", {"workspace_id": outcome})["workspace"]["id"], outcome)
        self.assertEqual(workspace["coordinator_id"], "harbor-builder")
        pipeline = store.view("mira", "pipeline", {"workspace_id": "delivery"})["pipeline"]
        self.assertTrue(pipeline["ships_in_releases"])
        self.assertEqual(pipeline["title"], "Ship work")
        roles = store.view("mira", "agent_roles", {"actor_id": agent.actor_id})
        self.assertEqual(roles["roles"], ["build"])
        self.assertEqual(store.view("mira", "colors", {})["items"][0]["color"], "blue")
        prompt = store.view("mira", "agent_prompt", {"actor_id": agent.actor_id})["prompt"]
        self.assertIn("Build the next item.", prompt["body"])
        skill = ROOT / "skills/theseus-team-assessment/SKILL.md"
        self.assertTrue(skill.is_file())
        self.assertIn("Read %s before you use it." % skill, prompt["body"])
        route_map = json.loads(Path(receipt["routes"]).read_text())
        self.assertEqual(route_map["routes"], {})
        setup = Path(receipt["owner_setup"])
        self.assertEqual(setup.stat().st_mode & 0o777, 0o600)
        setup_body = json.loads(setup.read_text())
        self.assertIn("setup_url", setup_body)
        self.assertNotIn(setup_body["setup_url"], out)
        self.assertEqual(json.loads((self.destination / "roster.json").read_text()), self.roster)
        owner_contents = Path(receipt["owner_profile"]).read_bytes()
        self.assertEqual(self.bootstrap()[0], 2)
        self.assertEqual(Path(receipt["owner_profile"]).read_bytes(), owner_contents)

    def test_carbon_agent_bootstraps_without_template_and_refuses_a_template(self):
        self.roster["agents"][0]["harness"] = "carbon"
        code, out, err = self.bootstrap()
        self.assertEqual(code, 0, (out, err))
        receipt = json.loads(out)
        self.assertEqual(load_profile(receipt["agents"]["harbor-builder"]["profile"]).actor_id, "harbor-builder")
        self.destination = self.root / "carbon-with-template"
        self.roster["agents"][0]["template"] = "codex-home"
        code, out, err = self.bootstrap()
        self.assertEqual(code, 2, (out, err))
        error = json.loads(out)["error"]
        self.assertEqual(error["code"], "INVALID_ROSTER")
        self.assertIn("Claude Code and Carbon agents use their own watcher.", error["message"])
        self.assertFalse(self.destination.exists())

    def test_legacy_roster_roles_project_to_the_current_catalog(self):
        self.roster["agents"][0]["roles"] = ["design", "preview", "triage", "filing", "coordinate", "build"]
        self.roster["agents"].append({
            "name": "Harbor Coordinator", "harness": "claude-code",
            "roles": ["coordinate"], "outcomes": ["delivery"],
        })
        code, out, err = self.bootstrap()
        self.assertEqual(code, 0, (out, err))
        receipt = json.loads(out)
        owner = load_profile(receipt["owner_profile"])
        store = owner.store()
        builder = store.view("mira", "agent_roles", {"actor_id": "harbor-builder"})
        coordinator = store.view("mira", "agent_roles", {"actor_id": "harbor-coordinator"})
        self.assertEqual(builder["roles"], ["intake", "build", "preview"])
        self.assertEqual(coordinator["roles"], [])
        self.assertEqual(coordinator["role_revision"], 0)
        self.assertEqual(json.loads((self.destination / "roster.json").read_text()), self.roster)

    def test_unknown_role_refuses_before_creating_the_destination(self):
        self.roster["agents"][0]["roles"] = ["design", "superuser"]
        code, out, err = self.bootstrap()
        self.assertEqual(code, 2, (out, err))
        self.assertEqual(json.loads(out)["error"]["code"], "INVALID_ROSTER")
        self.assertFalse(self.destination.exists())

    def test_invalid_agent_does_not_create_the_destination(self):
        self.roster["agents"][0]["outcomes"] = ["missing"]
        code, out, err = self.bootstrap()
        self.assertEqual(code, 2, (out, err))
        self.assertEqual(json.loads(out)["error"]["code"], "INVALID_ROSTER")
        self.assertFalse(self.destination.exists())

    def codex_template(self):
        agent = self.roster["agents"][0]
        agent.update(harness="codex", template="builder", model="test-model", effort="medium")
        home = self.root / "codex-home"
        home.mkdir(mode=0o700)
        codex = self.root / "codex"
        shutil.copyfile(ROOT / "tests/fixtures/fake_codex_app_server.py", codex)
        codex.chmod(0o700)
        return home, ("--codex-executable", str(codex), "--template", "builder=" + str(home))

    def test_provisions_a_real_route_with_the_scripted_codex_host(self):
        home, args = self.codex_template()
        self.roster["agents"].append({
            "name": "Harbor Auditor", "harness": "codex", "template": "builder",
            "outcomes": ["delivery"], "roles": ["audit"], "prompt": "Review the candidate.",
        })
        status, out, err = self.bootstrap(*args)
        self.assertEqual(status, 0, (out, err))
        receipt = json.loads(out)
        owner = load_profile(receipt["owner_profile"])
        map_file = json.loads(Path(receipt["routes"]).read_text())
        route = broker_routes.load_hosted_config(map_file["routes"]["harbor-builder"])
        self.assertEqual(route.profile.binding, owner.binding)
        self.assertEqual(route.profile.actor_id, "harbor-builder")
        self.assertEqual(route.destination["codex_home"], str(home))
        self.assertEqual(route.model, "test-model")
        self.assertEqual(route.reasoning_effort, "medium")
        start = next(request for request in self.wire(home) if request["method"] == "thread/start")
        startup = start["params"]["developerInstructions"]
        self.assertIn("Use the standing prompt if Core includes one with your first work delivery.", startup)
        self.assertNotIn("docs/seats/harbor-builder.md", startup)
        self.assertEqual(Path(route.cwd).parent.parent.parent, self.destination)
        auditor = broker_routes.load_hosted_config(map_file["routes"]["harbor-auditor"])
        self.assertEqual(auditor.profile.binding, owner.binding)
        self.assertNotEqual(auditor.cwd, route.cwd)
        self.assertNotEqual(auditor.destination["thread_id"], route.destination["thread_id"])
        self.assertEqual(owner.store().view("mira", "agent_roles", {"actor_id": auditor.profile.actor_id})["roles"], ["audit"])
        self.assertEqual(self.bootstrap(*args)[0], 2)
        self.assertEqual(broker_routes.load_hosted_config(route.config_path).destination, route.destination)

    def test_codex_template_refusal_occurs_before_the_destination_is_created(self):
        self.roster["agents"][0].update(harness="codex", template="builder")
        code, out, err = self.bootstrap()
        self.assertEqual(code, 2, (out, err))
        self.assertEqual(json.loads(out)["error"]["code"], "INVALID_ROSTER")
        self.assertFalse(self.destination.exists())

    def wire(self, home):
        return [entry["in"] for line in (home / "fake-wire.jsonl").read_text().splitlines()
                for entry in [json.loads(line)] if "in" in entry]

    def two_templates(self, second_settings):
        first, args = self.codex_template()
        second = self.root / "second-home"
        second.mkdir(mode=0o700)
        (second / "fake-script.json").write_text(json.dumps(second_settings))
        self.roster["agents"].append({
            "name": "Harbor Auditor", "harness": "codex", "template": "auditor",
            "outcomes": ["delivery"], "roles": ["audit"],
        })
        return first, second, args + ("--template", "auditor=" + str(second))

    def test_signed_out_second_template_leaves_no_destination_or_threads(self):
        first, second, args = self.two_templates({"signed_in": False})
        code, out, err = self.bootstrap(*args)
        self.assertEqual(code, 2, (out, err))
        self.assertEqual(json.loads(out)["error"]["code"], "BOOTSTRAP_HOST_REFUSED")
        self.assertFalse(self.destination.exists())
        for home in (first, second):
            methods = [request["method"] for request in self.wire(home)]
            self.assertEqual(methods.count("account/read"), 1)
            self.assertNotIn("thread/start", methods)

    def test_host_refusal_preserves_the_attempt_and_publishes_no_route_map(self):
        _, _, args = self.two_templates({"echo_widened": True})
        code, out, err = self.bootstrap(*args)
        self.assertEqual(code, 2, (out, err))
        self.assertEqual(json.loads(out)["error"]["code"], "BOOTSTRAP_HOST_REFUSED")
        refusal = self.destination / "provision-refusal.json"
        failure = json.loads(refusal.read_text())
        self.assertEqual((failure["agent"], failure["reason"]), ("harbor-auditor", "thread_settings_not_applied"))
        path = self.destination / "seats/harbor-builder/route.json"
        first = broker_routes.load_hosted_config(path)
        self.assertEqual(failure["provisioned"], [{"actor_id": "harbor-builder",
                                                  "thread_id": first.destination["thread_id"], "config": str(path)}])
        self.assertTrue(failure["orphan_thread_id"])
        self.assertNotEqual(failure["orphan_thread_id"], first.destination["thread_id"])
        self.assertFalse((self.destination / "routes.json").exists())
        self.assertFalse((self.destination / "owner-setup.json").exists())
        self.assertFalse((self.destination / "bootstrap.json").exists())
        self.assertEqual(self.bootstrap(*args)[0], 2)
        self.assertTrue(refusal.is_file())

    def test_fresh_instances_get_distinct_bindings_and_enrollment_links(self):
        code, out, err = self.bootstrap()
        self.assertEqual(code, 0, (out, err))
        first = json.loads(out)
        self.destination = self.root / "other-instance"
        code, out, err = self.bootstrap()
        self.assertEqual(code, 0, (out, err))
        second = json.loads(out)
        self.assertNotEqual(load_profile(first["owner_profile"]).binding, load_profile(second["owner_profile"]).binding)
        self.assertNotEqual(Path(first["owner_setup"]).read_bytes(), Path(second["owner_setup"]).read_bytes())
