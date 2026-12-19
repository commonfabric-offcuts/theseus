from __future__ import annotations

import io
from pathlib import Path
from unittest.mock import patch

from aim_next import cli
from aim_next.health import committed_health_light
from aim_next.profile import write_profile
from reader_fixture import ReaderCase


HOST = "tony-hands"


class HostAttentionCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.store.register_actor(HOST, "agent", "Host")

    def attention(self, text, **kwargs):
        return self.command("health.attention", {"text": text}, actor=HOST, **kwargs)

    def check_alert(self, text):
        health = self.store.view("owner", "health", {})
        light = self.store.view("owner", "health_light", {})
        kept, = self.sql("SELECT value FROM metadata WHERE key='health_light'")[0]
        feed, _ = committed_health_light(kept, light["commit_seq"])
        self.assertEqual("host_attention" in health, text is not None)
        if text is not None:
            alert = health["host_attention"]
            self.assertEqual(alert["text"], text)
            self.assertEqual(alert["actor_id"], HOST)
            self.assertIsInstance(alert["set_ms"], int)
        self.assertEqual(health["red"], light["red"])
        self.assertEqual("host_attention" in light["red"], text is not None)
        self.assertEqual(feed, {"seq": light["commit_seq"], "red": light["red"]})
        self.assertNotIn("host_attention", light)
        return health.get("host_attention")

    def test_replace_and_clear_survive_other_commits_and_replaying_an_old_set(self):
        self.check_alert(None)
        first = self.attention("First report", op="first")
        self.assertEqual(self.committed(first), {"active": True})
        saved = self.check_alert("First report")
        message = "🚤" * 160
        replaced_ms = saved["set_ms"] + 60000
        with patch("aim_next.delivery._now_ms", return_value=replaced_ms):
            self.committed(self.attention(message))
        self.store.register_actor("new-reader", "human", "Reader")
        self.assertEqual(self.attention("First report", op="first"), first)
        self.assertEqual(self.check_alert(message)["set_ms"], replaced_ms)
        for _ in range(2):
            self.assertEqual(self.committed(self.attention(None)), {"active": False})
            self.check_alert(None)

    def test_only_the_host_agent_can_change_the_alert(self):
        self.committed(self.attention("Keep this"))
        self.store.register_actor("other-host", "agent", HOST)
        for actor in ("other-host", "agent-a", "owner"):
            for text in ("Replace", None):
                self.rejected(self.command("health.attention", {"text": text}, actor=actor), "FORBIDDEN")
        self.check_alert("Keep this")

    def test_bad_writes_cannot_replace_or_clear_the_report(self):
        self.committed(self.attention("Keep this"))
        for text in ("", "  ", "x" * 161, "a\nb", "a\r", "a\u2028b", "\x00", False, [], 8):
            with self.subTest(text=text):
                self.rejected(self.attention(text), "INVALID_ARGUMENT")
        for args in ({}, {"clear": True}, {"text": None, "unknown": 1}):
            self.rejected(self.command("health.attention", args, actor=HOST), "INVALID_ARGUMENT")
        self.rejected(self.attention(None, target={"actor_id": HOST}), "INVALID_ARGUMENT")
        self.check_alert("Keep this")

    def test_cli_sets_replaces_and_clears_the_first_line_in_health(self):
        profile = Path(self.temp.name).resolve() / "host.json"
        write_profile(profile, str(self.path.resolve()), "test-instance", HOST, binding=self.binding)

        def run(*words, success=True):
            out, err = io.StringIO(), io.StringIO()
            code = cli.main(["--profile", str(profile), *words], stdin=io.BytesIO(), stdout=out, stderr=err)
            self.assertEqual(code == 0, success, err.getvalue()[:250])
            return out.getvalue().splitlines()

        for text in ("One report", "A more recent report"):
            run("attention", text)
            self.assertEqual(run("health")[:2], ["Needs attention:", "  - " + text])
            self.check_alert(text)
        run("attention", success=False)
        run("attention", "Conflicting", "--clear", success=False)
        self.check_alert("A more recent report")
        run("attention", "--clear")
        self.check_alert(None)
