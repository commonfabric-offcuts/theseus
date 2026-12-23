"""Publication, edit and self-setting boundaries for agent messages to people."""
import io
import json
from pathlib import Path
import sqlite3
import unittest
from unittest.mock import patch

from aim_next import cli, delegation, message_edit
from aim_next.health import report_lines
import test_agent_cli
import test_store

BRIEF = "🪴" * 600
LONG = BRIEF + "!"
REASON = "The exact text must be in the message."


class ProseCase(unittest.TestCase):
    workspace = test_store.StoreCase.workspace
    create_topic = test_store.StoreCase.create_topic
    save_draft = test_store.StoreCase.save_draft
    prepare = test_store.StoreCase.prepare
    command = test_store.StoreCase.command
    sql = test_store.StoreCase.sql

    def setUp(self):
        test_store.StoreCase.setUp(self)
        self.opening = self.create_topic()

    def sent(self, receipt):
        self.assertEqual(receipt["status"], "committed", receipt)
        return receipt["result"]

    def refused(self, receipt, code="TOO_LONG_FOR_PERSON"):
        self.assertEqual(receipt.get("error", {}).get("code"), code, receipt)
        return receipt["error"]["message"]

    def post(self, body, recipients=("owner",), *, actor="agent-a", op=None, **extra):
        args = {"body": body, "addressees": list(recipients), **extra}
        if recipients and not args.get("whisper"):
            args["intent"] = "tell"
        return self.command("message.post", args, {"topic_id": "t1"}, actor=actor, op=op)

    def overrides(self):
        return self.store.view("owner", "health", {}).get("agent_prose_override")

    def other_person(self):
        self.store.register_actor("other", "human", "Other person")
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        self.sent(self.command("workspace.member_set", {"actor_id": "other", "present": True},
                               {"workspace_id": "w1"}, {"workspace_revision": workspace["version"]}))

    def test_brief_and_detailed_boundaries_and_independent_lead_advisory(self):
        self.assertEqual(self.sent(self.post(BRIEF))["warnings"][0]["code"], "TLDR_MISSING")
        self.assertIn("600 characters (their setting: Brief)", self.refused(self.post(LONG, no_tldr=REASON)))
        self.assertEqual(self.store.view("owner", "capabilities", {})["prose"], "brief")
        self.assertEqual(self.sent(self.command("person.prose_set", {"mode": "detailed"}))["prose"], "detailed")
        self.assertEqual(self.store.view("owner", "capabilities", {})["prose"], "detailed")
        self.assertEqual(self.sent(self.post("a" * 1500))["warnings"][0]["code"], "TLDR_MISSING")
        self.assertIn("1500 characters (their setting: Detailed)", self.refused(self.post("a" * 1501)))
        self.sent(self.command("person.prose_set", {"mode": "brief"}))
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='prose.v1:owner'"), [])
        self.refused(self.post(LONG))

    def test_only_the_reader_can_choose_and_strictest_enabled_person_wins(self):
        self.other_person()
        self.refused(self.command("person.prose_set", {"mode": "detailed"}, actor="agent-a"), "FORBIDDEN")
        self.refused(self.command("person.prose_set", {"mode": "detailed"}, {"actor_id": "other"}), "INVALID_ARGUMENT")
        self.refused(self.command("person.prose_set", {"mode": "other"}), "INVALID_ARGUMENT")
        self.sent(self.command("person.prose_set", {"mode": "detailed"}))
        for names in (["other", "owner"], ["owner", "agent-b", "other"]):
            self.assertIn("Messages to Other person", self.refused(self.post(LONG, names)))
        self.sent(self.command("person.prose_set", {"mode": "detailed"}, actor="other"))
        self.sent(self.post(LONG, ["other", "owner"]))

    def test_edit_uses_current_preferences_and_ignores_disabled_people(self):
        self.other_person()
        targets = ["owner", "other"]
        message = self.sent(self.post("short", targets))["message_id"]
        self.sent(self.command("person.prose_set", {"mode": "detailed"}))
        def edit():
            return self.command("message.edit", {"body": LONG}, {"message_id": message},
                                {"message_revision": 1}, actor="agent-a")
        self.assertIn("Other person", self.refused(edit()))
        self.sql("UPDATE actors SET enabled=0 WHERE id='other'")
        self.sent(edit())

    def test_count_labels_mentions_and_protected_quote_on_send_and_edit(self):
        parent = self.sent(self.post(BRIEF, ["agent-a"], actor="owner"))["message_id"]
        reply = {"reply_to": parent, "reply_passage": {"source": {"kind": "message", "id": parent,
                 "revision": 1}, "start": 0, "end": 600}}
        body = "@owner, @agent-b: " + "a" * 595 + "[a](https://example.org/(a))[link](https://example.org/b)"
        self.sent(self.post("a" * 596 + "[link](<https://example.org/a(b(c))>)"))
        self.refused(self.post(body + "!", **reply))
        message = self.sent(self.post(body, **reply))["message_id"]
        original = self.sql("SELECT body FROM messages WHERE id=?", (message,))[0][0]
        self.assertGreater(len(original), 1200)
        self.sent(self.command("message.edit", {"body": original.replace("a" * 595, "b" * 595)},
                               {"message_id": message}, {"message_revision": 1}, actor="agent-a"))
        self.refused(self.command("message.edit", {"body": original + "!"}, {"message_id": message},
                                  {"message_revision": 2}, actor="agent-a"))
        for literal in ("[link](https://example.org/no close", "`[link](https://example.org/)`",
                        "\\[link](https://example.org/)", "https://example.org/"):
            self.refused(self.post("a" * 595 + literal))

    def test_literal_web_destinations_count_in_full_on_send_and_edit(self):
        def words(target):
            return "x" * 596 + f"[read]({target})"

        def edit(target):
            message = self.sent(self.post("short"))["message_id"]
            return self.command("message.edit", {"body": words(target)}, {"message_id": message},
                                {"message_revision": 1}, actor="agent-a")

        for target in ("https://", "https://example.org:bad/", "https://example.org:65536/",
                       "https://example.org:+80/", "https://[::1]junk/", "https://[127.0.0.1]/",
                       "https://[broken/", "https://bad%20host/", "http://999.1.2.3/"):
            with self.subTest(target=target, action="send"):
                self.refused(self.post(words(target)))
            with self.subTest(target=target, action="edit"):
                self.refused(edit(target))
        for target in ("https://example.org:8443/a", "http://[::1]/", "<https://example.org/a b>"):
            with self.subTest(target=target):
                self.sent(self.post(words(target)))
                self.sent(edit(target))
                self.refused(self.post(words(target) + "!"))

    def test_exempt_public_writing_and_private_reply(self):
        for recipients in ([], ["agent-b"]):
            self.assertEqual(self.sent(self.post(BRIEF * 3, recipients))["warnings"][0]["code"], "TLDR_MISSING")
        self.sent(self.post(BRIEF * 3, ["agent-a"], actor="owner"))
        private = self.sent(self.post("Please check.", ["agent-a"], actor="owner", whisper=True))["message_id"]
        reply = dict(whisper=True, reply_to=private, reply_without_quote="Private question")
        self.refused(self.post(LONG, **reply))
        self.sent(self.post(BRIEF, **reply))

    def test_core_generated_notices_are_exempt_even_when_addressed(self):
        with sqlite3.connect(str(self.path)) as db:
            db.row_factory = sqlite3.Row
            message_edit.register(db)
            db.execute("INSERT INTO actors(id,kind,name,enabled) VALUES ('theseus','agent','Theseus',0)")
            topic = db.execute("SELECT * FROM topics WHERE id='t1'").fetchone()
            for key, actor, flags in (
                ("health", "theseus", {"topic": topic}),
                ("internal", "agent-a", {"topic": topic}),
                ("record", "agent-a", {"record_only": True}),
                ("run", "agent-a", {"topic": topic, "record_only": True, "run_notice": True, "addressed_only": True}),
            ):
                snapshot = {"body": LONG, "attachments": [], "quotes": [], "addressees": ["owner"], "intent": "tell"}
                if key == "run":
                    snapshot["reply_to"] = self.opening["id"]
                elif key == "record":
                    snapshot.update(reply_to=self.opening["id"], reply_without_quote="Record only")
                result, _ = self.store._publish(db, actor, key, "t1", snapshot, **flags)
                self.assertIn("message_id", result)
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='agent_prose.override'"), [])

    def test_prepared_override_is_frozen_and_counted_only_on_send(self):
        draft = dict(source_ref=self.opening, topic_id="t1", generation="one", body=LONG, intent="tell",
                     addressees=["owner"], reply_without_quote="Whole response", long_reason="  " + REASON)
        self.sent(self.command("draft.save", draft, {"draft_id": "reply"}, {"draft_revision": 0}, actor="agent-a"))
        prepare = {"draft_id": "reply", "submission_id": "prepared", "send_operation_id": "answer"}
        self.refused(self.command("submission.prepare", dict(prepare, long_reason="Changed"), {"topic_id": "t1"},
                                  {"draft_revision": 1}, actor="agent-a"), "REVISION_CONFLICT")
        self.sent(self.command("submission.prepare", prepare, {"topic_id": "t1"}, {"draft_revision": 1}, actor="agent-a"))
        self.assertEqual(self.overrides(), {"count": 0, "last_ms": None})
        self.assertEqual(json.loads(self.sql("SELECT snapshot FROM submissions WHERE id='prepared'")[0][0])["long_reason"], REASON)
        for _ in range(2):
            self.sent(self.command("message.send", {"submission_id": "prepared"}, {"topic_id": "t1"},
                                   actor="agent-a", op="answer"))
        self.assertEqual(self.overrides()["count"], 1)

    def test_override_is_one_use_atomic_and_idempotent_on_send_and_edit(self):
        for bad in ("  ", None, 1):
            self.refused(self.post(LONG, long_reason=bad), "INVALID_ARGUMENT")
        self.assertEqual(self.post(LONG, long_reason=REASON, subjects=[{}])["status"], "rejected")
        self.assertEqual(self.overrides(), {"count": 0, "last_ms": None})
        first = self.post(LONG, op="one", long_reason=" " + REASON)
        message = self.sent(first)["message_id"]
        self.assertEqual(self.post(LONG, op="one", long_reason=" " + REASON), first)
        self.refused(self.post(LONG))
        self.assertEqual(self.overrides()["count"], 1)

        def edit(op, **extra):
            return self.command("message.edit", {"body": LONG + "!", **extra}, {"message_id": message},
                                {"message_revision": 1}, actor="agent-a", op=op)
        self.refused(edit("missing"))
        self.refused(edit("blank", long_reason=" "), "INVALID_ARGUMENT")
        saved = edit("two", long_reason=REASON)
        self.sent(saved)
        self.assertEqual(edit("two", long_reason=REASON), saved)
        self.assertEqual(self.overrides()["count"], 2)
        self.assertGreater(self.overrides()["last_ms"], 0)
        health = self.store.view("owner", "health", {})
        self.assertIn("Long message overrides: 2", "\n".join(report_lines(health, str)))
        self.assertNotIn(REASON, json.dumps(health))

    @patch.object(delegation, "ENABLED", True)
    def test_delegated_agent_writing_uses_the_writer(self):
        self.other_person()
        self.sent(self.command("workspace.delegation_set", {"writer_id": "agent-a", "present": True},
                               {"workspace_id": "w1"}))
        request = {"v": 1, "instance_id": "test-instance", "operation_id": "delegated", "kind": "message.post",
                   "for_actor": "owner", "for_workspace": "w1", "target": {"topic_id": "t1"},
                   "expected": {"authority": self.pin}, "args": {"body": LONG, "intent": "tell", "addressees": ["other"]}}
        self.refused(self.store.command("agent-a", request))


class ProseCLI(test_agent_cli.AgentCLIBase):
    def run_cli(self, *args):
        out, err = io.StringIO(), io.StringIO()
        code = cli.main(["--profile", str(self.profiles["agent-a"]), "--json", *args],
                        stdin=io.BytesIO(), stdout=out, stderr=err)
        self.assertEqual(code, 0, err.getvalue() or out.getvalue())
        return [json.loads(line) for line in out.getvalue().splitlines()]

    def test_attachment_bytes_and_names_do_not_count(self):
        file = Path(self.temp.name) / "results.log"
        file.write_text("Evidence " * 300)
        records = self.run_cli("reply", self.opening["id"], "--tells", "owner", "--quote", "Opening message",
                               "--attach", str(file), BRIEF)
        message = next(row["result"]["message_id"] for row in records if row.get("kind") == "message.post")
        source = self.store.view("agent-a", "source", {"kind": "message", "id": message})
        self.assertEqual(source["attachments"][0]["name"], file.name)

    def test_post_and_whisper_use_long_only_for_this_message(self):
        self.run_cli("post", "t1", "--tells", "owner", "--divergence-reason", "Separate subject",
                     "--long", REASON, LONG)
        parent = self.committed(self.command("message.post", {"body": "A question", "whisper": True,
                                                              "addressees": ["agent-a"]}, {"topic_id": "t1"}))
        self.run_cli("whisper", "t1", "--to", "owner", "--reply-to", parent["message_id"],
                     "--quote", "A question", "--long", REASON, LONG)
        self.assertEqual(self.store.view("owner", "health", {})["agent_prose_override"]["count"], 2)

    def test_reply_edit_and_start(self):
        records = self.run_cli("reply", self.opening["id"], "--tells", "owner", "--quote", "Opening message",
                               "--long", REASON, LONG)
        message = next(row["result"]["message_id"] for row in records if row.get("kind") == "message.post")
        words = self.store.view("agent-a", "source", {"kind": "message", "id": message})["body"]
        self.run_cli("edit", message, "--expected", "1", "--long", REASON, words + "!")
        self.run_cli("start", "w1", "--title", "Separate work", "--long", REASON, LONG)
        self.assertEqual(self.store.view("owner", "health", {})["agent_prose_override"]["count"], 2)
