from __future__ import annotations

"""Cover definitions are authored. Their run state belongs to Core."""

import json
import time
from pathlib import Path

from test_dossier_covers import CoverCase


CHECK = {"id": "check", "text": "Check the draft", "owner": "agent-a"}
SEND = {"id": "send", "text": "Send the draft", "owner": "agent-b", "risky": "This emails the team."}


class CoverActions(CoverCase):
    def test_actions_alone_are_a_cover_on_each_read_path(self):
        root, reply, _ = self.dossier()
        actions = [CHECK, SEND, dict(CHECK, id="a" * 64, text="x" * 80), dict(SEND, id="4_v1.0-x", text="Review 👩‍🔧", risky="y" * 200)]
        expected = [dict(action, open=None, runs=[]) for action in actions]
        self.rejected(self.command("stack.cover", {"actions": actions}, target={"message_id": root},
                                   expected={"cover_revision": 0}, actor="agent-a"), "INVALID_ARGUMENT")
        result = self.committed(self.cover(root, {"actions": actions}))
        self.assertEqual(result["cover"]["actions"], expected)
        for actor in ("owner", "agent-a", "agent-b"):
            self.assertEqual(self.shown(root, actor)["actions"], expected)
            self.assertEqual(self.store.view(actor, "dossier_cover", {"message_id": reply})["cover"]["actions"], expected)
            placed = self.store.view(actor, "stack_positions", {"topic_id": "t1", "message_ids": [reply]})
            self.assertEqual(placed["items"][0]["stack_position"]["cover"]["actions"], expected)
            acts = self.store.view(actor, "message_acts", {"topic_id": "t1"})
            item = next(i for i in acts["items"] if i["message_id"] == root)
            self.assertEqual(item["acts"]["cover"]["actions"], expected)
        self.rejected(self.store.view("outsider", "dossier_cover", {"message_id": root}), "FORBIDDEN")
        self.assertFalse(self.committed(self.cover(root, {"actions": actions}, 1))["changed"])
        self.assertIsNone(self.committed(self.cover(root, {"actions": []}, 1))["cover"])
        self.assertIsNone(self.shown(root))
        self.assertNotIn("actions", self.rows()[-1][0])

    def test_invalid_definitions_and_forged_state_refuse_the_entire_edit(self):
        root = self.post()
        self.committed(self.cover(root, {"stands": "Original", "actions": [CHECK]}))
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-b'")
        before = self.rows()
        invalid = [None, {}, "check", [None], [CHECK, dict(SEND, id="check", owner="agent-a")],
                   [dict(CHECK, id=str(n)) for n in range(5)], [dict(CHECK, extra=1)]]
        for key, values in {
            "id": [0, "", " ", "two words", "a\nb", "x" * 65],
            "text": [None, "", " ", "x\ny", "x\x00y", "x" * 81, 1],
            "risky": [None, "", " ", "x\ry", "x\u2028y", "x" * 201, False],
            "owner": [None, "", " ", "owner", "agent-b", "unknown", "x" * 201],
            "open": [None, {}, {"by": "owner"}], "runs": [[], None, [{"outcome": "done"}]],
        }.items():
            invalid.extend([dict(CHECK, **{key: value})] for value in values)
        invalid.extend([{k: v for k, v in CHECK.items() if k != key}] for key in CHECK)
        for actions in invalid:
            with self.subTest(actions=actions):
                self.rejected(self.cover(root, {"stands": "Replaced", "actions": actions}, 1), "INVALID_ARGUMENT")
        for state in ({"runs": []}, {"open": None}):
            self.rejected(self.cover(root, dict(state, actions=[CHECK]), 1), "INVALID_ARGUMENT")
        self.assertEqual(self.rows(), before)

    def set_stored_actions(self, root, actions):
        # Simulate the Core run writer in this test's isolated cover record.
        self.sql("UPDATE message_acts SET value=json_set(value,'$.actions',json(?)) "
                 "WHERE message_id=? AND kind='cover' AND revision=1", (json.dumps(actions), root))
        self.assertEqual(self.rows()[-1][0]["actions"], actions)

    def test_state_follows_ids_through_ordinary_writes_reorder_replacement_and_removal(self):
        root, reply, _ = self.dossier()
        self.committed(self.cover(root, {"actions": [CHECK, SEND]}))
        active = {"by": "owner", "at_ms": int(time.time() * 1000), "run_message_id": reply}
        history = [{"outcome": "failed", "at_ms": 90, "reply_message_id": reply}]
        original = [dict(CHECK, open=active, runs=history), dict(SEND, open=None, runs=[{"outcome": "done"}])]
        self.set_stored_actions(root, original)
        self.assertFalse(self.committed(self.cover(root, {"actions": [CHECK, SEND]}, 1))["changed"])
        for rev, patch in enumerate(({"stands": "Reviewing"}, {"steps": {"now": "Check", "next": "Send"}},
                                     {"note": "Checked again"}, {"payload": self.payload(reply)}), 1):
            result = self.committed(self.cover(root, patch, rev))
            self.assertEqual(result["cover"]["actions"], original)
            self.assertEqual(self.rows()[-1][0]["actions"], original)
            self.assertNotIn("actions", self.rows()[-1][0]["revision_entry"]["changed_fields"])
        self.committed(self.thumb(reply))
        self.assertEqual(self.shown(root)["actions"], original)
        edited = dict(CHECK, text="Review the draft", owner="agent-b", risky="Reviewers will be notified.")
        fresh = dict(CHECK, id="new")
        patch = {"actions": [SEND, fresh, edited]}
        self.rejected(self.cover(root, patch, 5), "REVISION_CONFLICT")
        self.rejected(self.cover(root, {"actions": original}, 6), "INVALID_ARGUMENT")
        expected = [original[1], dict(fresh, open=None, runs=[]), dict(edited, open=active, runs=history)]
        result = self.committed(self.cover(root, patch, 6, actor="agent-b"))
        self.assertEqual(result["cover"]["actions"], expected)
        self.assertEqual(self.rows()[-1][0]["actions"], expected)
        self.assertEqual(self.shown(root)["actions"], expected)
        self.assertEqual(self.rows()[-1][0]["revision_entry"]["changed_fields"], ["actions"])
        delta = self.store.view("owner", "dossier_cover_revision", {"message_id": root, "revision": 7})["fields"]
        self.assertEqual([field["field"] for field in delta], ["actions"])
        self.assertIn(edited["risky"], delta[0]["after"])
        self.assertNotIn(reply, json.dumps(delta))
        self.committed(self.cover(root, {"actions": [SEND]}, 7))
        self.assertEqual(self.rows()[-1][0]["actions"], [original[1]])
        self.committed(self.cover(root, {"actions": [CHECK, SEND]}, 8))
        self.assertEqual(self.shown(root)["actions"], [dict(CHECK, open=None, runs=[]), original[1]])

    def test_legacy_covers_and_missing_run_fields(self):
        root = self.post()
        old = self.committed(self.cover(root, {"stands": "Ready"}))["cover"]
        self.assertNotIn("actions", old)
        self.assertFalse(self.committed(self.cover(root, {"actions": []}, 1))["changed"])
        self.assertEqual(self.shown(root), old)
        self.set_stored_actions(root, [CHECK])
        self.assertEqual(self.shown(root)["actions"], [dict(CHECK, open=None, runs=[])])

    def test_disabled_owner_cannot_be_resubmitted_but_does_not_block_unrelated_edits(self):
        root = self.post()
        self.committed(self.cover(root, {"actions": [SEND]}))
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-b'")
        self.rejected(self.cover(root, {"actions": [SEND]}, 1), "INVALID_ARGUMENT")
        written = self.committed(self.cover(root, {"stands": "We need another sender."}, 1))
        self.assertEqual(written["cover"]["actions"], [dict(SEND, open=None, runs=[])])
        cleared = self.committed(self.cover(root, {"actions": []}, 2))
        self.assertNotIn("actions", cleared["cover"])
        self.assertEqual(cleared["cover"]["stands"], "We need another sender.")

    def test_whisper_stays_between_its_readers_even_if_owner_is_another_agent(self):
        root = self.post("Private draft", whisper=True, addressees=["agent-a"])
        self.committed(self.cover(root, {"actions": [SEND]}))
        self.assertEqual(self.shown(root)["actions"], [dict(SEND, open=None, runs=[])])
        self.assertEqual(self.shown(root, "agent-b"), "absent")
        for view in ("dossier_cover", "dossier_cover_revisions", "dossier_cover_revision"):
            args = {"message_id": root}
            if view == "dossier_cover_revision":
                args["revision"] = 1
            self.rejected(self.store.view("agent-b", view, args), "FORBIDDEN")

    def test_cli_sets_reads_and_clears_definitions_and_refuses_bad_files(self):
        root = self.post()
        path = Path(self.temp.name) / "actions.json"
        path.write_text(json.dumps([CHECK, SEND]))
        for incompatible in (("--parts", "--no-actions"), (root, "--refresh", "--actions", str(path)),
                             (root, "--no-actions", "--actions", str(path))):
            code, _, err = self.run_cli("cover", *incompatible)
            self.assertNotEqual(code, 0)
        self.assertEqual(self.rows(), [])
        code, out, err = self.run_cli("cover", root, "--nature", "Build", "--actions", str(path))
        self.assertEqual(code, 0, err)
        self.assertIn(SEND["risky"], out)
        code, out, err = self.run_cli("cover", root, "--actions", str(path))
        self.assertEqual(code, 0, err)
        self.assertIn("no change", out)
        self.assertIn(CHECK["text"], self.run_cli("cover", root)[1])
        for content in ("[", json.dumps([dict(CHECK, runs=[])]), "[]" + " " * 65534 + "x"):
            path.write_text(content)
            code, _, err = self.run_cli("cover", root, "--actions", str(path))
            self.assertNotEqual(code, 0)
            self.assertIn("INVALID_ARGUMENT", err)
        self.assertEqual(len(self.rows()), 1)
        self.assertEqual(self.run_cli("cover", root, "--no-actions")[0], 0)
        self.assertIsNone(self.shown(root))
