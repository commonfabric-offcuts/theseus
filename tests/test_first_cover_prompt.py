from __future__ import annotations

import shlex
from unittest import mock

from aim_next import Store
from aim_next import hosted_notice
from aim_next.contract import StoreError
import test_agent_verbs


class FirstCoverPromptCase(test_agent_verbs.AgentVerbCase):
    def setUp(self):
        super().setUp()
        self.participation("agent-b", True)
        self.root = self.post("Which cabin is available?", addressees=["agent-a"], intent="tell")

    def post(self, body, **args):
        return self.committed(self.command("message.post", dict(body=body, **args),
                                           target={"topic_id": "t1"}))["message_id"]

    def reply(self, actor="agent-a", recent_edit=None):
        code, out, err = self.run_cli("reply", self.root, "--without-quote", "Fixture measures the first cover prompt.",
                                      "Checking cabin availability.", actor=actor)
        expected = ("You posted in this dossier recently. aim-next edit %s --expected 1 - instead?\n" %
                    recent_edit) if recent_edit else ""
        self.assertEqual((code, err), (0, expected), (code, out, err))
        return self.latest()[0], out

    def tag_example(self, message, actor="owner", name="Example"):
        self.committed(self.command("stack.tag", {"name": name, "applied": True},
                                    {"message_id": message}, {"tag_revision": 0}, actor=actor))

    def test_keeper_sets_and_corrects_the_kind_independently_of_birth(self):
        code, out, err = self.run_cli("cover", self.root, "--stands", "Check the register.")
        self.assertNotEqual(code, 0, (out, err))
        self.assertIn("Question, Decision, Build, Fix, Check, Design, Release, Hand-off, Tracking", err)
        code, out, err = self.run_cli("cover", self.root, "--nature", "Feature", "--stands", "Check the register.")
        self.assertNotEqual(code, 0, (out, err))

        code, out, err = self.run_cli("cover", self.root, "--nature", "Question", "--stands", "Check the register.")
        self.assertEqual(code, 0, (out, err))
        self.assertIn("nature: Question", out)
        reply, prompt = self.reply()
        self.assertIn("--expected-cover 1", prompt)
        code, out, err = self.run_cli("birth", reply, "--root", self.root,
                                      "--expected-name", "0", "--expected-cover", "1", "--done-when", "A date is chosen.")
        self.assertEqual(code, 0, (out, err))

        code, out, err = self.run_cli("cover", self.root, "--nature", "Decision")
        self.assertEqual(code, 0, (out, err))
        self.assertIn("nature: Decision", out)
        self.assertIn("done when: A date is chosen.", out)
        self.assertIn("stands: Check the register.", out)
        row = self.sql("SELECT json_extract(value, '$.revision_entry.changed_fields[0]') "
                       "FROM message_acts WHERE kind='cover' AND revision=3 AND message_id=?", (self.root,))
        self.assertEqual(row, [("nature",)])

    def test_kind_only_write_keeps_the_card_kind_without_inventing_cover_words(self):
        code, out, err = self.run_cli("cover", self.root, "--nature", "Check")
        self.assertEqual(code, 0, (out, err))
        for options in ((), ("--nature", "Check")):
            with self.subTest(options=options):
                code, out, err = self.run_cli("cover", self.root, *options)
                self.assertEqual(code, 0, (out, err))
                self.assertIn("nature: Check", out)
        found = self.store.view("owner", "dossier_cover", {"message_id": self.root})
        self.assertEqual((found["cover"], found["nature"], found["cover_revision"]), (None, "Check", 1))

    def test_empty_cover_revision_does_not_supply_a_kind_for_first_words(self):
        code, out, err = self.run_cli("cover", self.root)
        self.assertEqual(code, 0, (out, err))
        self.assertIn("warning: the card has no kind", out)

        code, out, err = self.run_cli("cover", self.root, "--stands", "", "--note", "Draft")
        self.assertEqual(code, 0, (out, err))
        code, out, err = self.run_cli("cover", self.root, "--stands", "First words")
        self.assertNotEqual(code, 0, (out, err))
        self.assertIn("A card needs one of these kinds", err)
        found = self.store.view("owner", "dossier_cover", {"message_id": self.root})
        self.assertEqual((found["cover"], found["cover_revision"]), (None, 1))

    def test_birth_without_standing_words_warns_and_records_facts(self):
        reply, _ = self.reply()
        code, output, error = self.run_cli("birth", reply, "--root", self.root, "--expected-name", "0",
                                           "--expected-cover", "0", "--nature", "Build",
                                           "--done-when", "The route is ready.")
        self.assertEqual(code, 0, output)
        self.assertEqual(error, "TLDR_MISSING: add --stands: one sentence the reader needs first\n")
        self.assertEqual(self.store.view("owner", "dossier_cover", {"message_id": self.root})["cover"]["birth"],
                         {"nature": "Build", "done_when": "The route is ready."})

    def test_fresh_cover_keeps_steps_and_the_owner_wait_in_one_place(self):
        reply, prompt = self.reply()
        self.assertIn("The cover is the live interface", prompt)
        self.assertIn("Starter Example covers", prompt)
        code, out, err = self.run_cli("birth", reply, "--root", self.root, "--expected-name", "0",
                                      "--expected-cover", "0", "--nature", "Decision", "--done-when",
                                      "The owner chooses a cabin", "--stands", "Two cabins are available.")
        self.assertEqual(code, 0, (out, err))

        code, out, err = self.run_cli("cover", self.root, "--how", "Check the register first.",
                                      "--now", "Read the cabin register", "--next", "Ask about the cabin")
        self.assertEqual(code, 0, (out, err))
        self.assertIn("how: strip, Now · Next", out)
        code, out, err = self.run_cli("cover", self.root, "--now", "Cabins A | B are available")
        self.assertEqual(code, 0, (out, err))
        prior = self.store.view("owner", "dossier_cover", {"message_id": self.root})["cover"]

        code, out, err = self.run_cli("reply", self.root, "--asks", "owner", "--no-go-ahead",
                                      "--option", "Cabin A", "--option", "Cabin B", "--default", "Cabin A",
                                      "--without-quote", "The question follows the cover's current step.",
                                      "Which cabin should we book?")
        self.assertEqual(code, 0, (out, err))
        self.assertIn("Cover next · Which cabin should we book? · updated ", out)
        ask = self.latest()[0]
        cover = self.store.view("owner", "dossier_cover", {"message_id": self.root})["cover"]
        self.assertEqual(cover["waiting"][0]["ask_id"], ask)
        self.assertEqual(cover["waiting"][0]["default"], "Cabin A")
        self.assertEqual(cover["sections"], [{"key": "how", "text":
            "Check the register first.\n\n| Slot | Work |\n| --- | --- |\n"
            "| Now | Cabins A \\| B are available |\n| Next | Ask about the cabin |",
            "at_ms": prior["at_ms"]}])

        self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": ask},
                                    {"thumb_revision": 0}, actor="owner"))
        found = self.store.view("owner", "dossier_cover", {"message_id": self.root})
        self.assertFalse(found["cover"]["waiting"])
        code, out, err = self.run_cli("post", "t1", "--reply-to", self.root, "--tells", "owner",
                                      "--without-quote", "The status is on the cover.",
                                      "Progress update. The booking step is ready.")
        self.assertEqual(code, 0, (out, err))
        self.assertIn("Cover next · Ask about the cabin · updated ", out)
        self.assertIn(f"aim-next cover {self.root} --expected {found['cover_revision']} --now", out)

    def test_short_steps_edit_the_existing_detail_strip_and_read_its_next_row(self):
        stands = "| Slot | Work |\n| --- | --- |\n| Next | Old plan |"
        how = ("Keep this prose.\n\n| Slot | Work | Detail |\n| --- | --- | --- |\n"
               "\ufeff| Now | Check | [notes](https://example.com/notes) |\n"
               "| Next | Decide | Keep this detail |\n\nPast the strip.")
        code, out, err = self.run_cli("cover", self.root, "--nature", "Question", "--stands", stands, "--how", how)
        self.assertEqual(code, 0, (out, err))
        code, out, err = self.run_cli("cover", self.root, "--now", "Audit", "--next", "New plan")
        self.assertEqual(code, 0, (out, err))
        found = self.store.view("owner", "dossier_cover", {"message_id": self.root})["cover"]
        self.assertEqual(found["stands"], stands)
        self.assertEqual(found["sections"], [{"key": "how", "text":
            how.replace("Now | Check", "Now | Audit").replace("Next | Decide", "Next | New plan"),
            "at_ms": found["at_ms"]}])
        _, reply_output = self.reply()
        self.assertIn("Cover next · New plan · updated ", reply_output)

    def tagged_topic(self, workspace, topic, title, participants):
        opening = {"opening_id": topic}
        self.committed(self.command("opening.save", {
            "workspace_id": workspace, "topic_id": topic, "title": title, "body": title,
            "participants": participants, "attachments": [],
        }, opening, {"opening_revision": 0}))
        message = self.committed(self.command("opening.publish", {}, opening,
                                              {"opening_revision": 1}))["message_id"]
        self.tag_example(message)
        return message

    def test_prompt_looks_up_only_two_readable_owner_examples_in_this_outcome(self):
        oldest = self.post("Oldest example")
        middle = self.post("Middle example")
        newest = self.tagged_topic("w1", "t-examples", "Newest example topic", ["outsider"])
        saved_stands = "Verify the permit, then bring the dates to the owner."
        self.committed(self.command("stack.cover", {"nature": "Tracking", "stands": saved_stands}, {"message_id": newest},
                                    {"cover_revision": 0}))
        for message in (middle, oldest, self.root):
            self.tag_example(message)
        self.committed(self.command("stack.name", {"name": "Named middle example"},
                                    {"message_id": middle}, {"name_revision": 0}))
        prefix_only = self.post("A different tag")
        self.tag_example(prefix_only, name="Example draft")
        private = self.post("Private example words", addressees=["agent-b"], whisper=True)
        self.tag_example(private)
        hidden = self.tagged_topic("w1", "t-hidden", "Unreadable example topic", [])
        self.committed(self.command("workspace.create", {"id": "w-other", "title": "Other outcome"}))
        elsewhere = self.tagged_topic("w-other", "t-elsewhere", "Example outside this outcome", ["outsider"])
        self.participation("outsider", True)

        lookup = Store._birth_examples
        with mock.patch.object(Store, "_birth_examples", autospec=True, side_effect=lookup) as observed:
            reply, output = self.reply("outsider")
            self.assertEqual(observed.call_count, 1)
            ordinary = self.store.view("outsider", "stack_namer", {"message_id": reply})
            self.assertNotIn("examples", ordinary["birth_it"])
            self.store.view("outsider", "topic_messages", {"topic_id": "t1", "limit": 10})
            self.assertEqual(observed.call_count, 1)
            code, reread, err = self.run_cli("birth", reply, actor="outsider")
            self.assertEqual((code, err), (0, ""))
            self.assertEqual(observed.call_count, 2)
            facts = self.store.view("outsider", "stack_namer", {"message_id": reply, "include_examples": True})
            examples = facts["birth_it"]["examples"]
            self.assertEqual(observed.call_count, 3)
            code, _, err = self.run_cli("birth", reply, "--root", self.root, "--expected-name", "0",
                                         "--expected-cover", "0", "--nature", "Decision", actor="outsider")
            self.assertEqual((code, err), (0, "TLDR_MISSING: add --stands: one sentence the reader needs first\n"))
            self.assertEqual(observed.call_count, 3)
        for shown in (output, reread):
            command_line = next(line for line in shown.splitlines() if line.startswith("  Newest example topic · "))
            command = command_line.split(" · ", 1)[1]
            self.assertEqual(shlex.split(command), ["aim-next", "cover", newest])
            code, cover, err = self.run_cli(*shlex.split(command)[1:], actor="outsider")
            self.assertEqual((code, err), (0, ""))
            self.assertIn(saved_stands, cover)
            self.assertLess(shown.index("Newest example topic"), shown.index("Named middle example"))
            self.assertNotIn("Unreadable example topic", shown)
            self.assertNotIn("Example outside this outcome", shown)
        self.assertEqual([row["message_id"] for row in examples], [newest, middle])
        self.assertFalse({oldest, private, hidden, elsewhere, self.root, prefix_only}
                         & {row["message_id"] for row in examples})

    def test_bare_birth_uses_the_current_owners_tag(self):
        original = self.post("Original owner's example")
        self.tag_example(original)
        workspace = {"workspace_id": "w1"}
        version = self.store.view("owner", "workspace", workspace)["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    workspace, {"workspace_revision": version}))
        later = self.post("New owner's example")
        self.tag_example(later, actor="other-reader")
        reply, _ = self.reply()
        args = {"message_id": reply, "include_examples": True}
        def example_ids():
            found = self.store.view("agent-a", "stack_namer", args)
            return [row["message_id"] for row in found["birth_it"]["examples"]]

        self.assertEqual(example_ids(), [original])
        version = self.store.view("owner", "workspace", workspace)["workspace"]["version"]
        self.committed(self.command("workspace.owner_set", {"owner_id": "other-reader"}, workspace,
                                    {"workspace_revision": version}))
        self.assertEqual(example_ids(), [later])

    def test_actual_reply_prompts_birth_and_pinned_retry_returns_original_result(self):
        reply, out = self.reply()
        self.assertIn("birth %s --root %s --expected-name 0 --expected-cover 0" % (reply, self.root), out)
        self.assertIn("--name", out)
        self.assertIn("same turn", out)
        self.assertIn("mint %s --expected 0" % self.root, out)
        args = ("birth", reply, "--root", self.root, "--expected-name", "0", "--expected-cover", "0",
                "--operation", "first-cover-fixture", "--name", "Cabin availability", "--nature", "Decision",
                "--done-when", "Owner confirms cabin", "--stands", "-")
        code, written, err = self.run_cli(*args, stdin=b"Check the cabin.\nConfirm the dates.")
        self.assertEqual((code, err), (0, ""), (code, written, err))
        self.assertIn("name revision 1", written)
        self.assertEqual(self.run_cli(*args, stdin=b"Check the cabin.\nConfirm the dates."), (0, written, ""))
        cover = self.store.view("owner", "dossier_cover", {"message_id": self.root})
        self.assertEqual(cover["cover"]["birth"], {"nature": "Decision", "done_when": "Owner confirms cabin"})
        self.assertEqual(cover["cover"]["stands"], "Check the cabin.\nConfirm the dates.")
        self.assertNotIn(" --root ", self.run_cli("birth", reply)[1])
        self.assertNotIn(" --root ", self.reply(recent_edit=reply)[1])
        self.assertIn("Owner confirms cabin", self.run_cli("cover", self.root)[1])

    def test_other_first_responder_gets_cover_prompt_and_coordinator_gets_mint(self):
        reply, out = self.reply("agent-b")
        self.assertIn("birth %s --root" % reply, out)
        self.assertNotIn("--name", out)
        later, out = self.reply()
        self.assertIn("mint %s --expected 0" % self.root, out)
        self.assertNotIn("birth %s" % later, out)

    def test_typed_name_race_requires_explicit_reread(self):
        reply, out = self.reply()
        self.assertIn("--name", out)
        self.committed(self.command("stack.name", {"name": "My cabin plan"}, target={"message_id": self.root},
                                   expected={"name_revision": 0}))
        args = ("birth", reply, "--root", self.root, "--expected-cover", "0", "--nature", "Decision")
        code, _, err = self.run_cli(*args, "--expected-name", "0")
        self.assertEqual(code, 2, err)
        self.assertIn("REVISION_CONFLICT", err)
        code, out, err = self.run_cli("birth", reply)
        self.assertEqual((code, err), (0, ""), (code, out, err))
        self.assertIn("--expected-name 1", out)
        self.assertNotIn("--name", out)
        self.assertEqual(self.run_cli(*args, "--expected-name", "1")[0], 0)
        name = self.store.view("owner", "stack_namer", {"message_id": self.root})["name"]
        self.assertEqual(name["text"], "My cabin plan")

    def test_hosted_public_notice_and_recovery_guide_first_cover_without_leaking_whispers(self):
        items = self.store.view("agent-a", "deliveries", {})["items"]
        [delivery] = [item for item in items if item["message_id"] == self.root]

        def notice(item):
            return hosted_notice.notice([item], None, "agent-a", "fixture")["input"][0]["text"]

        self.assertIn("first public agent reply", notice(delivery))
        reply, _ = self.reply()
        recovered = dict(delivery, answer_recovery={"state": "answered", "source_revision": 1,
                                                   "message_id": reply, "seq": self.latest()[1]})
        self.assertIn("aim-next birth " + reply, notice(recovered))
        self.assertNotIn("aim-next birth", notice(dict(recovered, message=dict(delivery["message"], whisper=True))))
        self.assertNotIn("first public agent reply", notice(dict(delivery, message=dict(delivery["message"], whisper=True))))
        self.assertIn("birth REPLY", hosted_notice.developer_instructions("agent-a", "/cli", "/profile"))

    def test_whisper_reply_never_offers_shared_cover(self):
        private = self.post("Between the two of us", addressees=["agent-a"], whisper=True, reply_to=self.root)
        code, out, err = self.run_cli("whisper", "t1", "--to", "owner", "--reply-to", private,
                                      "--without-quote", "A private fixture.", "Checking privately.")
        self.assertEqual((code, err), (0, ""), (code, out, err))
        self.assertNotIn("birth", out)
        code, out, err = self.run_cli("birth", self.latest()[0])
        self.assertEqual((code, err), (0, ""), (code, out, err))
        self.assertNotIn(" --root ", out)

    def test_failed_post_commit_hint_read_can_recover_without_sending_another_reply(self):
        original = Store.view

        def blocked(store, actor, name, args):
            if name == "stack_namer":
                raise StoreError("Fixture interrupts the read after posting")
            return original(store, actor, name, args)

        with mock.patch.object(Store, "view", blocked):
            code, out, err = self.run_cli("reply", self.root, "--without-quote", "Fixture recovery.",
                                          "Checking the cabin.")
        self.assertEqual(code, 0, (out, err))
        reply = self.latest()[0]
        self.assertIn("posted " + reply, out)
        self.assertIn("aim-next birth " + reply, err)
        code, out, err = self.run_cli("birth", reply)
        self.assertEqual((code, err), (0, ""), (code, out, err))
        self.assertIn("--root " + self.root, out)
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE reply_to=?", (self.root,)), [(1,)])

    def test_nonretryable_hint_read_refusal_retains_the_code_and_reason(self):
        original = Store.view
        reason = "Binding changed: activate a recovery copy at a new path"

        def refused(store, actor, name, args):
            if name == "stack_namer":
                return {"error": {"code": "AUTHORITY_CHANGED", "message": reason, "retryable": False}}
            return original(store, actor, name, args)

        with mock.patch.object(Store, "view", refused):
            code, out, err = self.run_cli("reply", self.root, "--without-quote", "Fixture checks the bound read.",
                                          "Checking the cabin.")
        self.assertEqual(code, 0, (out, err))
        self.assertIn("posted " + self.latest()[0], out)
        self.assertIn("AUTHORITY_CHANGED", err)
        self.assertIn(reason, err)
        self.assertNotIn("aim-next birth", err)
