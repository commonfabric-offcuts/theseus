from __future__ import annotations

import io
from pathlib import Path

from aim_next.cli import main
from aim_next.profile import write_profile
from reader_fixture import ReaderCase


PROMPT = 'Label this reply so the dossier can fold settled exchanges: --exchange "<label>" '


class BusyExchangeCase(ReaderCase):
    def post(self, parent, *, actor="agent-a", op=None, **options):
        fields = dict(body="Check complete.", **options)
        if parent:
            fields["reply_to"] = parent
            if actor == "agent-a":
                fields["reply_without_quote"] = "Testing a whole discussion."
        return self.command("message.post", fields, {"topic_id": "t1"}, actor=actor, op=op)

    def sent(self, parent, **options):
        return self.committed(self.post(parent, **options))["message_id"]

    def missing(self, parent, hint):
        before = self.sql("SELECT count(*) FROM messages")
        receipt = self.post(parent)
        self.rejected(receipt, "EXCHANGE_REQUIRED")
        self.assertEqual(receipt["error"]["message"], PROMPT + hint)
        self.assertEqual(self.sql("SELECT count(*) FROM messages"), before)

    def test_cli_both_verbs_at_boundary_and_existing_distinct_labels(self):
        profile = Path(self.temp.name) / "profile.json"
        write_profile(profile, str(self.path), "test-instance", "agent-a", binding=self.binding)
        root = self.opening["id"]

        def call(*args, hint=None):
            out, errors = io.StringIO(), io.StringIO()
            code = main(["--profile", str(profile), *args, "--without-quote", "Whole discussion.", "Done."],
                        stdin=io.BytesIO(), stdout=out, stderr=errors)
            if hint is None:
                self.assertEqual(code, 0, errors.getvalue())
            else:
                self.assertNotEqual(code, 0)
                self.assertIn(PROMPT + hint, errors.getvalue())

        other = self.sent(None, actor="owner")
        self.sent(other, exchange="Other subject")
        third = self.sent(self.sent(self.sent(root)))
        call("post", "t1", "--reply-to", third)
        call("reply", root, hint="(start one)")
        call("post", "t1", "--reply-to", third, hint="(start one)")
        call("reply", third, "--exchange", "School run")
        call("post", "t1", "--reply-to", root, "--exchange", "Pricing")
        self.sent(root, exchange="SCHOOL   RUN")
        self.missing(third, "(used here: School run, Pricing)")
        call("reply", root, "--no-exchange", "Single acknowledgement")
        call("post", "t1", "--reply-to", third, "--no-exchange", "Standalone correction")

    def test_people_count_but_are_exempt_and_whispers_stay_private(self):
        root = self.opening["id"]
        for _ in range(3):
            self.sent(root, actor="owner")
        private = self.sent(root, actor="owner", whisper=True, addressees=["agent-a"])
        self.sent(root)
        self.missing(root, "(start one)")
        self.sent(root, actor="owner")
        self.sent(private, whisper=True, addressees=["owner"])
        self.missing(root, "(start one)")

    def test_one_off_reason_is_only_in_the_replayable_receipt(self):
        root = self.opening["id"]
        for _ in range(4):
            self.sent(root)
        for fields in ({"no_exchange": " \t "}, {"no_exchange": None}, {"no_exchange": 5},
                       {"no_exchange": "One-off", "exchange": "Plans"},
                       {"no_exchange": "One-off", "continues": root}):
            self.rejected(self.post(root, **fields), "INVALID_ARGUMENT")
        self.rejected(self.post(None, no_exchange="One-off"), "INVALID_ARGUMENT")
        self.rejected(self.post(root, actor="owner", no_exchange="One-off"), "INVALID_ARGUMENT")
        receipt = self.post(root, op="one-off", no_exchange="  A single correction  ")
        result = self.committed(receipt)
        self.assertEqual(result["no_exchange"], "A single correction")
        self.assertEqual(self.post(root, op="one-off", no_exchange="  A single correction  "), receipt)
        message = result["message_id"]
        self.assertEqual(self.sql("SELECT label FROM message_exchanges WHERE message_id=?", (message,)), [])
        self.assertNotIn("A single correction", str(self.source({"kind": "message", "id": message})))
        self.missing(root, "(start one)")

    def test_retracting_a_persons_reply_leaves_only_surviving_replies_to_count(self):
        root = self.opening["id"]
        removed = self.sent(root, actor="owner")
        child = self.sent(removed, exchange="School run")
        self.sent(child)
        self.sent(root)
        self.missing(root, "(used here: School run)")
        self.committed(self.command("message.retract", target={"message_id": removed}))
        self.sent(child)
        self.missing(root, "(used here: School run)")

    def test_join_moves_replies_and_their_labels_into_the_current_dossier(self):
        root = self.opening["id"]
        other = self.sent(None, actor="owner")
        child = self.sent(other, exchange="Supplies")
        self.sent(root)
        self.sent(root)
        self.committed(self.command("stack.join", {"into": root}, {"message_id": other}, {"join_revision": 0}))
        self.missing(child, "(used here: Supplies)")
        self.committed(self.command("stack.join", {"into": None}, {"message_id": other}, {"join_revision": 1}))
        self.sent(root)
        self.sent(child)
