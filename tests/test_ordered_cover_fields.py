from __future__ import annotations

import json
from unittest.mock import patch

from aim_next import Store
import test_agent_verbs


MISSING_LEAD = "TLDR_MISSING: add --stands: one sentence the reader needs first\n"


class OrderedCoverCase(test_agent_verbs.AgentVerbCase):
    def setUp(self):
        super().setUp()
        self.root = self.post("Weekend planting")
        self.answer = self.post("The north beds are ready", actor="agent-a", reply_to=self.root,
                                reply_without_quote="Fixture records the delivered plan.")

    def post(self, body, actor="owner", **args):
        return self.committed(self.command("message.post", dict(body=body, **args),
                                          target={"topic_id": "t1"}, actor=actor))["message_id"]

    def write(self, args, revision=0, root=None, actor="agent-a"):
        if revision == 0 and set(args) - {"note"}:
            args = {"nature": "Tracking", **args}
        return self.command("stack.cover", args, target={"message_id": root or self.root},
                            expected={"cover_revision": revision}, actor=actor)

    def read(self, root=None, actor="owner"):
        return self.store.view(actor, "dossier_cover", {"message_id": root or self.root})

    def test_section_times_follow_named_writes_with_identical_words_and_retries(self):
        sections = {"what": "North beds", "when": "Saturday", "who": "Crew",
                    "how": "| Slot | Work |\n| --- | --- |\n| Now | Inspect |"}
        with patch("aim_next.covers._now_ms", return_value=1000):
            initial = self.committed(self.write({"sections": sections}))["cover"]
        self.assertEqual({row["at_ms"] for row in initial["sections"]}, {1000})
        self.assertEqual(initial["at_ms"], 1000)

        with patch("aim_next.covers._now_ms", return_value=2000):
            code, out, err = self.run_cli("cover", self.root, "--now", "Water")
            self.assertEqual((code, err), (0, MISSING_LEAD), out)
        partial = self.read()["cover"]
        times = {row["key"]: row["at_ms"] for row in partial["sections"]}
        self.assertEqual(times, {"what": 1000, "when": 1000, "who": 1000, "how": partial["at_ms"]})

        sections["how"] = sections["how"].replace("Inspect", "Water")
        signals = self.signals()
        read_args = {"topic_id": "t1", "limit": 10}
        prior = self.store.view("owner", "topic_messages", read_args)["items"]
        write = ("stack.cover", {"sections": sections}, {"message_id": self.root}, {"cover_revision": 2})
        with patch("aim_next.covers._now_ms", return_value=3000):
            first = self.committed(self.command(*write, actor="agent-a", op="repeat-cover"))
        with patch("aim_next.covers._now_ms", return_value=4000):
            retry = self.committed(self.command(*write, actor="agent-a", op="repeat-cover"))
        self.assertEqual(retry, first)
        self.assertEqual(first["cover_revision"], 3)
        revision = self.history()["items"][0]
        self.assertEqual(revision["changed_fields"], [])
        self.assertEqual(revision["restated_fields"], ["section.what", "section.how", "section.when", "section.who"])
        self.assertEqual(self.signals(), signals)
        current = self.store.view("owner", "topic_messages", read_args)["items"]
        self.assertEqual([(m["id"], m["unread"]) for m in current], [(m["id"], m["unread"]) for m in prior])
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        self.assertEqual({row["at_ms"] for row in self.read()["cover"]["sections"]}, {3000})

        self.committed(self.write({"sections": {"what": None}}, 3))
        with patch("aim_next.covers._now_ms", return_value=5000):
            restored = self.committed(self.write({"sections": {"what": "North beds"}}, 4))["cover"]
        self.assertEqual(restored["sections"][0]["at_ms"], 5000)
        self.assertEqual(self.read()["cover"]["sections"], restored["sections"])

    def test_legacy_sections_recover_their_last_authored_change(self):
        with patch("aim_next.covers._now_ms", return_value=1000):
            self.committed(self.write({"sections": {"what": "North beds", "when": "Saturday"}}))
        with patch("aim_next.covers._now_ms", return_value=2000):
            self.committed(self.write({"sections": {"when": "Sunday"}}, 1))
        self.committed(self.write({"note": "Record note"}, 2))
        self.sql("UPDATE message_acts SET value=json_remove(value,'$.section_written_ms','$.revision_entry') "
                 "WHERE kind='cover' AND message_id=?", (self.root,))
        sections = self.read()["cover"]["sections"]
        self.assertEqual(sections, [
            {"key": "what", "text": "North beds", "at_ms": 1000},
            {"key": "when", "text": "Sunday", "at_ms": 2000},
        ])
        self.committed(self.write({"stands": "Revised lead"}, 3))
        self.assertEqual(self.read()["cover"]["sections"], sections)

    def test_open_dossier_list_skips_legacy_time_recovery(self):
        self.committed(self.write({"sections": {"what": "North beds"}}))
        self.sql("UPDATE message_acts SET value=json_remove(value,'$.section_written_ms') "
                 "WHERE kind='cover' AND message_id=?", (self.root,))
        with patch("aim_next.cover_values.section_written_times", side_effect=AssertionError("history read")):
            view = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})
        self.assertIn(self.root, {item["root_id"] for item in view["items"]})

    def test_ordered_section_patch_keeps_the_existing_cover_and_owner_acceptance(self):
        self.committed(self.write({"stands": "Existing cover", "waiting": [{"text": "Plant?", "default": "Saturday"}],
                                   "payload": {"text": "The north beds", "message_id": self.answer, "kind": "answer"}}))
        owner_name = self.sql("SELECT name FROM actors WHERE id='owner'")[0][0]
        proposed = self.read()["cover"]
        self.assertEqual(proposed["owner_name"], owner_name)
        self.assertIsNone(proposed["payload"]["done"])
        self.committed(self.command("message.thumb", {"thumbed": True}, target={"message_id": self.answer},
                                   expected={"thumb_revision": 0}))
        old = self.read()["cover"]
        self.assertNotIn("sections", old)
        self.assertEqual(old["payload"]["done"]["by"], "owner")

        self.committed(self.write({"sections": {"where": "North beds", "who": "Garden crew", "when": "Saturday",
                                               "how": "Water before planting", "what": "Two beds\r\n\r\nSix trays",
                                               "why": "Prepare for winter"}}, revision=2))
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        found = self.read()["cover"]
        self.assertEqual(found["owner_name"], owner_name)
        self.assertEqual(found["sections"], [{"key": key, "text": text, "at_ms": found["at_ms"]} for key, text in [
            ("why", "Prepare for winter"), ("what", "Two beds\n\nSix trays"), ("how", "Water before planting"),
            ("when", "Saturday"), ("who", "Garden crew"), ("where", "North beds")]])
        for field in ("stands", "waiting", "payload"):
            self.assertEqual(found[field], old[field])
        positions = self.store.view("owner", "stack_positions", {"topic_id": "t1",
                                                                 "message_ids": [self.root, self.answer]})
        for item in positions["items"]:
            self.assertEqual(item["stack_position"]["cover"]["sections"], found["sections"])
        self.committed(self.write({"sections": {"what": "Four beds", "where": None}}, revision=3))
        final = self.read()["cover"]
        self.assertEqual(final["sections"][1], {"key": "what", "text": "Four beds", "at_ms": final["at_ms"]})
        self.assertEqual([item["key"] for item in final["sections"]], ["why", "what", "how", "when", "who"])

    def test_cli_settled_patches_the_same_cover_and_preserves_markdown(self):
        code, _, usage = self.run_cli("--help")
        self.assertEqual(code, 2)
        self.assertIn("--settled TEXT", usage)
        original = self.committed(self.write({"stands": "Existing cover", "sections": {"log": "Checked Tuesday"}}))["cover"]
        log = original["sections"][0]
        words = "✓ Team agreed  \r\n  Keep the **north beds**.\r\n\r\nPlain authored text."
        expected_text = words.replace("\r\n", "\n")
        options = ("cover", self.answer, "--settled", words)
        code, output, error = self.run_cli(*options)
        self.assertEqual((code, error), (0, ""), output)
        self.assertIn("  Settled: ✓ Team agreed\n", output)
        self.assertIn("  untouched sections: Log\n", output)
        read = self.read()
        self.assertEqual(read["cover_revision"], 2)
        self.assertEqual(read["cover"]["stands"], "Existing cover")
        self.assertEqual(read["cover"]["sections"], [
            {"key": "settled", "text": expected_text, "at_ms": read["cover"]["at_ms"]}, log,
        ])
        stored = self.sql("SELECT value FROM message_acts WHERE message_id=? AND kind='cover' AND revision=2",
                          (self.root,))[0][0]
        self.assertEqual(json.loads(stored)["sections"], {"settled": expected_text, "log": "Checked Tuesday"})
        code, output, error = self.run_cli(*options)
        self.assertEqual((code, error), (0, ""), output)
        self.assertIn("revision 3", output)
        refreshed = self.read()["cover"]
        self.assertEqual(refreshed["sections"], [
            {"key": "settled", "text": expected_text, "at_ms": refreshed["at_ms"]}, log,
        ])

        code, output, error = self.run_cli("cover", self.root, "--expected", "3", "--settled", "")
        self.assertEqual((code, error), (0, ""), output)
        self.assertEqual(self.read()["cover"]["sections"], [log])

    def test_section_writes_respect_revision_shape_and_aggregate_length(self):
        self.committed(self.write({"sections": {"why": "Care for the beds"}}))
        before = self.read()
        for args, revision, expected in [
            ({"sections": {"who": "The crew"}}, 0, "REVISION_CONFLICT"),
            ({"sections": {"note": "Not a section"}}, 1, "INVALID_ARGUMENT"),
            ({"sections": []}, 1, "INVALID_ARGUMENT"),
            ({"sections": {"why": False}}, 1, "INVALID_ARGUMENT"),
            ({"sections": {"what": "a" * 32000}}, 1, "INVALID_ARGUMENT"),
        ]:
            with self.subTest(code=expected, revision=revision):
                self.rejected(self.write(args, revision), expected)
        self.assertEqual(self.read(), before)
        self.assertFalse(self.committed(self.write({"sections": {"when": ""}}, 1))["changed"])
        self.committed(self.write({"sections": {"why": ""}}, 1))
        self.assertIsNone(self.read()["cover"])
        self.assertEqual(self.read()["nature"], "Tracking")

    def test_whisper_sections_are_visible_only_to_the_whisper_readers(self):
        root = self.post("Between us", addressees=["agent-a"], whisper=True)
        words = "Private planting plan"
        saved = self.committed(self.write({"sections": {"what": words}}, root=root))["cover"]
        sections = [{"key": "what", "text": words, "at_ms": saved["at_ms"]}]
        self.assertEqual(self.read(root, actor="agent-a")["cover"]["sections"], sections)
        self.assertEqual(self.read(root)["cover"]["sections"], sections)
        self.assertEqual(self.read(root, actor="agent-b")["error"]["code"], "FORBIDDEN")
        public = self.store.view("agent-b", "topic_messages", {"topic_id": "t1", "limit": 20})
        self.assertNotIn(words, json.dumps(public))

    def test_cli_reads_sections_in_order_and_sets_each_field_on_the_cover_root(self):
        code, out, err = self.run_cli("cover", self.answer, "--expected", "0", "--nature", "Tracking", "--where", "North beds",
                                      "--why", "Water before planting", "--what", "Two beds\nSix trays", "--log", "Checked Tuesday")
        self.assertEqual((code, err), (0, MISSING_LEAD), (code, out, err))
        expected = ("  Why: Water before planting", "  What: Two beds", "  Where: North beds", "  Log: Checked Tuesday")
        self.assertEqual(sorted(expected, key=out.index), list(expected))
        self.assertNotIn("Six trays", out)
        receipt = self.read()
        self.assertEqual(receipt["root_id"], self.root)
        self.assertEqual(receipt["cover_revision"], 1)
        self.assertEqual(receipt["cover"]["sections"][1]["text"], "Two beds\nSix trays")
        code, raw, err = self.run_cli("--json", "cover", self.root)
        self.assertEqual((code, err), (0, ""), (code, raw, err))
        self.assertEqual(json.loads(raw)["cover"]["sections"], receipt["cover"]["sections"])

    def test_cli_echo_lists_retained_named_sections_omitted_from_the_write(self):
        code, output, error = self.run_cli(
            "cover", self.answer, "--nature", "Tracking", "--where", "North beds", "--when", "Saturday",
            "--why", "Water before planting", "--what", "Two beds", "--log", "Checked Tuesday")
        self.assertEqual((code, error), (0, MISSING_LEAD), output)
        self.assertNotIn("untouched sections:", output)

        code, output, error = self.run_cli(
            "cover", self.answer, "--what", "Four beds", "--when", "", "--log", "Checked Tuesday")
        self.assertEqual((code, error), (0, MISSING_LEAD), output)
        self.assertIn("  untouched sections: Why, Where\n", output)
        self.assertEqual(
            [section["key"] for section in self.read()["cover"]["sections"]],
            ["why", "what", "where", "log"],
        )

        code, output, error = self.run_cli("cover", self.answer, "--what", "Four beds")
        self.assertEqual((code, error), (0, MISSING_LEAD), output)
        self.assertIn("revision 3", output)
        self.assertIn("  untouched sections: Why, Where, Log\n", output)

        code, output, error = self.run_cli("cover", self.answer)
        self.assertEqual((code, error), (0, ""), output)
        self.assertNotIn("untouched sections:", output)

        code, output, error = self.run_cli("--json", "cover", self.answer, "--stands", "Checks begun")
        self.assertEqual((code, error), (0, ""), output)
        read, write = map(json.loads, output.splitlines())
        self.assertEqual(write["result"]["cover"]["sections"], read["cover"]["sections"])
        self.assertNotIn("untouched", output)

    def test_short_markdown_is_preserved_and_log_is_optional_and_last(self):
        text = "- First step  \r\n    - Nested step\r\n\r\n| Bed | Status |\r\n| --- | --- |\r\n| North | Ready |"
        self.committed(self.write({"sections": {"log": "Earlier plan", "where": "North garden", "what": text,
                                               "who": " \n \t"}}))
        cover = self.read()["cover"]
        self.assertEqual(cover["sections"], [
            {"key": "what", "text": text.replace("\r\n", "\n"), "at_ms": cover["at_ms"]},
            {"key": "where", "text": "North garden", "at_ms": cover["at_ms"]},
            {"key": "log", "text": "Earlier plan", "at_ms": cover["at_ms"]}])
        self.committed(self.write({"sections": {"log": ""}}, 1))
        self.assertEqual([part["key"] for part in self.read()["cover"]["sections"]], ["what", "where"])

    def test_acceptance_keeps_its_display_attribution_after_an_owner_transfer(self):
        self.committed(self.write({"payload": {"text": "The north beds", "message_id": self.answer}}))
        self.committed(self.command("message.thumb", {"thumbed": True}, target={"message_id": self.answer},
                                   expected={"thumb_revision": 0}))
        before = self.read()["cover"]
        target = {"workspace_id": "w1"}
        revision = self.store.view("owner", "workspace", target)["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    target=target, expected={"workspace_revision": revision}))
        revision = self.store.view("owner", "workspace", target)["workspace"]["version"]
        self.committed(self.command("workspace.owner_set", {"owner_id": "other-reader"}, target=target,
                                    expected={"workspace_revision": revision}))
        after = self.read()["cover"]
        self.assertEqual((after["owner"], after["owner_name"]), ("other-reader", "Other fixture reader"))
        self.assertEqual(after["payload"]["done"], before["payload"]["done"])
        self.assertEqual(after["accepted_by_name"], before["owner_name"])
        self.committed(self.write({"sections": {"why": "Prepare for fall"}}, revision=2))
        updated = self.read()["cover"]
        self.assertEqual(updated["payload"], after["payload"])
        self.assertEqual(updated["accepted_by_name"], before["owner_name"])

    def test_sections_only_complete_a_refresh_when_there_are_still_cover_words(self):
        self.committed(self.write({"sections": {"what": "Plant Saturday"}}))
        self.committed(self.command("stack.cover_refresh", target={"message_id": self.root},
                                    expected={"cover_revision": 1}))
        self.assertEqual(self.read()["cover_revision"], 1)
        self.committed(self.write({"sections": {"what": None}}, 1))
        cleared = self.read()
        self.assertEqual(cleared["refresh"]["state"], "pending")
        self.assertNotIn("sections", cleared["cover"])
        self.committed(self.write({"sections": {"when": "Sunday"}}, 2))
        self.assertEqual(self.read()["refresh"]["state"], "completed")

    def history(self, root=None, actor="owner", **args):
        return self.store.view(actor, "dossier_cover_revisions", {"message_id": root or self.root, **args})

    def signals(self):
        return tuple(self.sql("SELECT count(*) FROM " + table)[0][0] for table in ("messages", "deliveries"))

    def test_cli_note_and_actual_fields_belong_only_to_the_written_revision(self):
        signals = self.signals()
        unread = self.store.view("owner", "topic_messages", {"topic_id": "t1", "limit": 10})["items"]
        code, output, err = self.run_cli("cover", self.answer, "--expected", "0", "--nature", "Tracking", "--what", "Trail checked",
                                         "--note", " Signs   verified ")
        self.assertEqual((code, err), (0, MISSING_LEAD), output)
        self.assertIn("revision 1", output)
        self.committed(self.write({"sections": {"what": "Trail checked", "when": "Saturday"}}, 1))
        self.assertFalse(self.committed(self.write({"sections": {"who": ""}}, 2))["changed"])
        code, output, err = self.run_cli("cover", self.answer, "--expected", "2", "--note", "Corrected the trail label")
        self.assertEqual((code, err), (0, MISSING_LEAD), output)
        page = self.history()
        self.assertEqual([item["revision"] for item in page["items"]], [3, 2, 1])
        self.assertEqual([item["changed_fields"] for item in page["items"]], [[], ["section.when"], ["nature", "section.what"]])
        self.assertEqual([item.get("note") for item in page["items"]], ["Corrected the trail label", None, "Signs verified"])
        self.assertTrue(all(isinstance(item["at_ms"], int) and item["by"] == "agent-a" for item in page["items"]))
        self.assertEqual(self.signals(), signals)
        after = self.store.view("owner", "topic_messages", {"topic_id": "t1", "limit": 10})["items"]
        self.assertEqual([(item["id"], item["unread"]) for item in after], [(item["id"], item["unread"]) for item in unread])
        self.assertNotIn("Signs verified", json.dumps(self.read()))
        exposure = self.sql("SELECT * FROM message_first_exposures WHERE message_id=?", (self.root,))
        self.assertEqual(len(self.history(actor="agent-a")["items"]), 3)
        self.assertEqual(self.sql("SELECT * FROM message_first_exposures WHERE message_id=?", (self.root,)), exposure)

    def test_legacy_page_boundary_and_clearing_keep_the_record(self):
        self.committed(self.write({"stands": "Initial cover"}))
        self.committed(self.write({"stands": "Initial cover", "sections": {"why": "Preserve this"}}, 1))
        self.committed(self.write({"stands": None, "sections": {"why": ""}, "note": "Cleared"}, 2))
        self.sql("UPDATE message_acts SET value=json_remove(value,'$.revision_entry') "
                 "WHERE kind='cover' AND message_id=? AND revision<=2", (self.root,))
        current = self.history(limit=1)
        self.assertEqual(current["next_cursor"], 3)
        self.assertEqual(current["items"][0]["changed_fields"], ["stands", "section.why"])
        older = self.history(cursor=current["next_cursor"], limit=1)
        self.assertEqual(older["next_cursor"], 2)
        self.assertEqual(older["items"][0]["changed_fields"], ["section.why"])
        first = self.history(cursor=older["next_cursor"], limit=1)
        self.assertEqual(first["next_cursor"], None)
        self.assertEqual(first["items"][0]["changed_fields"], ["stands", "nature"])
        self.assertIsNone(self.read()["cover"])

    def test_history_follows_the_existing_whisper_and_root_fences(self):
        private = self.post("Between us", addressees=["agent-a"], whisper=True)
        self.committed(self.write({"stands": "Private cover", "note": "Private note"}, root=private))
        self.assertEqual(self.history(private, actor="agent-a")["items"][0]["note"], "Private note")
        self.assertEqual(self.history(private, actor="agent-b")["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.history(self.answer)["error"]["code"], "STACK_CHANGED")
        for args in ({"limit": 0}, {"cursor": True}, {"cursor": 2**65}):
            self.assertEqual(self.history(**args)["error"]["code"], "INVALID_ARGUMENT")

    def test_one_revision_returns_only_the_changed_words_at_that_revision(self):
        private = self.post("Privately delivered", addressees=["agent-a"], whisper=True)
        self.committed(self.write({"stands": "A private cover."}, root=private))
        self.committed(self.write({"stands": "The trail is open.", "sections": {"what": "First table"},
                                   "waiting": [{"text": "Approve the trail", "default": "Wait", "message_id": self.answer}],
                                   "payload": {"message_id": self.answer, "text": "Public result"}}))
        self.committed(self.write({"stands": "The trail is closed.", "sections": {"what": "Second table"},
                                   "waiting": [], "payload": None}, 1))
        self.committed(self.write({"stands": "The trail reopened.",
                                   "waiting": [{"text": "Approve the trail", "default": "Wait"}]}, 2))
        self.committed(self.write({"waiting": [{"text": "Approve the trail", "default": "Continue"}]}, 3))
        args = {"message_id": self.root, "revision": 2}
        result = self.store.view("agent-b", "dossier_cover_revision", args)
        self.assertEqual(result["revision"], 2)
        self.assertEqual(result["fields"], [
            {"field": "stands", "before": "The trail is open.", "after": "The trail is closed."},
            {"field": "waiting", "before": "Approve the trail\n\nDefault: Wait", "after": None},
            {"field": "payload", "before": "Public result", "after": None},
            {"field": "section.what", "before": "First table", "after": "Second table"},
        ])
        self.assertNotIn(self.answer, json.dumps(result))
        self.assertEqual(self.store.view("agent-b", "dossier_cover_revision", dict(args, revision=4))["fields"], [
            {"field": "waiting", "before": "Approve the trail\n\nDefault: Wait",
             "after": "Approve the trail\n\nDefault: Continue"},
        ])
        self.assertEqual(self.store.view("agent-b", "dossier_cover_revision",
                                         {"message_id": private, "revision": 1})["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.store.view("owner", "dossier_cover_revision",
                                         dict(args, message_id=self.answer))["error"]["code"], "STACK_CHANGED")
        self.assertEqual(self.store.view("owner", "dossier_cover_revision",
                                         dict(args, revision=9))["error"]["code"], "COVER_REVISION_NOT_FOUND")

    def test_note_validation_and_fence_leave_previous_revision_untouched(self):
        self.rejected(self.write({"note": "A note without any cover yet"}), "INVALID_ARGUMENT")
        self.committed(self.write({"stands": "Checks started"}))
        for value, revision, code in [("patched", 0, "REVISION_CONFLICT"),
                                      (" ", 1, "INVALID_ARGUMENT"),
                                      ("x" * 301, 1, "INVALID_ARGUMENT"),
                                      ({}, 1, "INVALID_ARGUMENT")]:
            with self.subTest(revision=revision, code=code):
                self.rejected(self.write({"note": value}, revision), code)
        self.assertEqual([row["revision"] for row in self.history()["items"]], [1])
