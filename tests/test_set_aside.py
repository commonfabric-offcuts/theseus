from __future__ import annotations

import sqlite3
import unittest

from aim_next import Store
from reader_fixture import ReaderCase

TOPIC = {"kind": "topic", "id": "t1"}


class SetAside(ReaderCase):
    """A reply in doubt set aside by its own author (item 548, docs/replies-in-doubt.md)."""

    def reply(self, index, sent=False):
        state = self.store.view("owner", "editor_state", {"source_ref": TOPIC, "topic_id": "t1"})
        draft = state["draft"]
        draft_id, revision, generation = (draft["id"], draft["revision"], draft["generation"]) if draft else ("td", 0, "gA")
        self.committed(self.save_draft(draft_id, TOPIC, "t1", "Message %d" % index, revision=revision, generation=generation))
        self.committed(self.prepare(draft_id, "t1", revision=revision + 1, submission="sub-%02d" % index, send_op="send-%02d" % index))
        if sent:
            self.committed(self.command("message.send", {"submission_id": "sub-%02d" % index}, target={"topic_id": "t1"}, op="send-%02d" % index))
        return "sub-%02d" % index

    def aside(self, submission, aside=True, actor="owner", op=None, **more):
        self.serial += 1
        return self.command("submission.set_aside", dict({"submission_id": submission, "aside": aside}, **more), actor=actor,
                            op=op or "aside:%s:%d" % (submission, self.serial))

    def kept(self, actor="owner"):
        """The writing's replies set aside, as the unsent page lists them: (id, body, restored)."""
        lists = []
        for view in ("editor_state", "submissions"):
            answer = self.store.view(actor, view, {"source_ref": TOPIC, "topic_id": "t1", "limit": 20, "unsent": True})
            page = answer["submissions"] if view == "editor_state" else answer
            self.assertIn("aside", page, "the unsent page of a writing lists its replies set aside")
            lists.append([(item["id"], item["body"], item["restored"]) for item in page["aside"]])
        self.assertEqual(lists[0], lists[1])
        return lists[0]

    def unsent(self, actor="owner"):
        ids = {}
        for view in ("editor_state", "submissions"):
            answer = self.store.view(actor, view, {"source_ref": TOPIC, "topic_id": "t1", "limit": 20, "unsent": True})
            self.assertNotIn("error", answer, answer)
            page = answer["submissions"] if view == "editor_state" else answer
            ids[view] = [item["id"] for item in page["items"]]
        self.assertEqual(ids["editor_state"], ids["submissions"])
        return ids["submissions"]

    def test_a_reply_set_aside_leaves_the_unsent_list_and_undo_puts_it_back(self):
        first, second = self.reply(0), self.reply(1)
        self.assertEqual(self.unsent(), [first, second])
        result = self.committed(self.aside(first))
        self.assertEqual(result, {"submission_id": first, "aside": True, "restored": False, "changed": True})
        self.assertEqual(self.unsent(), [second], "set aside, it is not in doubt; the other reply still is")
        self.committed(self.aside(first, aside=False))
        self.assertEqual(self.unsent(), [first, second], "Undo puts it back in doubt")

    def test_the_reply_and_its_words_stay_as_they_were(self):
        first = self.reply(0)
        before = self.sql("SELECT * FROM submissions ORDER BY seq")
        words = self.store.view("owner", "submission", {"submission_id": first})
        self.committed(self.aside(first))
        self.assertEqual(self.sql("SELECT * FROM submissions ORDER BY seq"), before, "no submission row changes")
        after = self.store.view("owner", "submission", {"submission_id": first})
        self.assertEqual(after, words, "its words are kept, and the view of it keeps its shape")

    def test_setting_aside_twice_changes_nothing_more(self):
        first = self.reply(0)
        self.committed(self.aside(first))
        again = self.committed(self.aside(first))
        self.assertEqual(again, {"submission_id": first, "aside": True, "restored": False, "changed": False})
        self.assertEqual(self.unsent(), [])
        # The same operation again answers its first receipt and records nothing new.
        op = "aside:%s:same" % first
        receipt = self.aside(first, aside=False, op=op)
        self.assertEqual(self.aside(first, aside=False, op=op), receipt)
        self.assertEqual(self.unsent(), [first])

    def test_a_reply_set_aside_is_listed_with_its_words_and_whether_they_went_back(self):
        first, second, third = self.reply(0), self.reply(1), self.reply(2)
        self.assertEqual(self.kept(), [])
        self.committed(self.aside(first))
        self.committed(self.aside(second, restored=True))
        self.assertEqual(self.kept(), [(first, "Message 0", False), (second, "Message 1", True)],
                         "each reply set aside, with its words, kept on its line or back in the writing; the reply in doubt is not listed")
        self.assertEqual(self.unsent(), [third])
        # Its words went back into the writing after all: the same reply, recorded again, changes.
        self.assertEqual(self.committed(self.aside(first, restored=True))["changed"], True)
        self.assertEqual(self.committed(self.aside(first, restored=True))["changed"], False)
        self.assertEqual(self.kept(), [(first, "Message 0", True), (second, "Message 1", True)])
        self.committed(self.aside(second, aside=False))
        self.assertEqual(self.kept(), [(first, "Message 0", True)], "Undo takes it off the list")
        self.assertEqual(self.unsent(), [second, third])
        other = self.store.view("other-reader", "submissions", {"source_ref": TOPIC, "topic_id": "t1", "limit": 20, "unsent": True})
        self.assertEqual(other.get("aside", []), [], "another reader is listed none of them")

    def test_a_second_client_cannot_publish_a_reply_set_aside(self):
        first = self.reply(0)
        self.committed(self.aside(first, restored=True))
        public = self.public_state()
        other_client = Store(self.path, "test-instance", expected_binding=self.binding)

        receipt = other_client.command("owner", self.envelope(
            "message.send", {"topic_id": "t1"}, {"submission_id": first}, op="send-00"))

        self.rejected(receipt, "REPLY_SET_ASIDE")
        self.assertEqual(receipt["error"]["message"], "This reply is set aside. Put it back before sending.")
        self.assertFalse(receipt["recorded"])
        self.assertEqual(self.public_state(), public)
        self.assertEqual(self.kept(), [(first, "Message 0", True)])
        self.assertIsNone(self.store.view("owner", "submission", {"submission_id": first})["send_receipt"])

    def test_only_a_reply_set_aside_has_its_words_back_in_the_writing(self):
        first = self.reply(0)
        self.rejected(self.aside(first, aside=False, restored=True), "INVALID_ARGUMENT")
        self.rejected(self.aside(first, restored="yes"), "INVALID_ARGUMENT")
        self.rejected(self.aside(first, restored=True, words=True), "INVALID_ARGUMENT")
        self.assertEqual(self.kept(), [])
        self.assertEqual(self.unsent(), [first])

    def test_only_the_replys_author_can_set_it_aside(self):
        first = self.reply(0)
        self.rejected(self.aside(first, actor="other-reader"), "FORBIDDEN")
        self.assertEqual(self.unsent(), [first], "another reader's act changes nothing")

    def test_a_reply_that_went_cannot_be_set_aside(self):
        sent, unsent = self.reply(0, sent=True), self.reply(1)
        self.rejected(self.aside(sent), "ALREADY_SENT")
        self.rejected(self.aside(sent, aside=False), "ALREADY_SENT")
        self.assertEqual(self.unsent(), [unsent])

    def test_undo_set_aside_allows_the_reserved_send(self):
        first = self.reply(0)
        envelope = self.envelope("message.send", {"topic_id": "t1"}, {"submission_id": first}, op="send-00")
        self.committed(self.aside(first))
        self.rejected(self.store.command("owner", envelope), "REPLY_SET_ASIDE")
        self.committed(self.aside(first, aside=False))

        receipt = self.store.command("owner", envelope)
        self.committed(receipt)
        self.assertEqual(self.store.command("owner", envelope), receipt)
        self.assertEqual(self.sql("SELECT body FROM messages WHERE operation_id='send-00'"), [("Message 0",)])
        self.assertEqual(self.kept(), [])
        self.assertEqual(self.unsent(), [])
        self.rejected(self.aside(first, aside=False), "ALREADY_SENT")

    def test_the_operation_names_the_reply_and_the_arguments_are_exact(self):
        first = self.reply(0)
        self.rejected(self.aside(first, op="plain-op"), "INVALID_ARGUMENT")
        self.rejected(self.aside(first, op="aside:%s:" % first), "INVALID_ARGUMENT")
        self.rejected(self.aside(first, op="aside:sub-01:x"), "INVALID_ARGUMENT")
        self.rejected(self.command("submission.set_aside", {"submission_id": first, "aside": 1}, op="aside:%s:n" % first), "INVALID_ARGUMENT")
        self.rejected(self.command("submission.set_aside", {"submission_id": first}, op="aside:%s:m" % first), "INVALID_ARGUMENT")
        self.rejected(self.command("submission.set_aside", {"submission_id": first, "aside": True}, target={"topic_id": "t1"},
                                   op="aside:%s:t" % first), "INVALID_ARGUMENT")
        self.assertEqual(self.unsent(), [first])

    def test_a_reply_whose_id_begins_another_s_is_not_set_aside_with_it(self):
        # aside:sub: begins aside:sub:1:..., so the read matches the id the operation names exactly.
        state = self.store.view("owner", "editor_state", {"source_ref": TOPIC, "topic_id": "t1"})
        self.assertIsNone(state["draft"])
        for submission, revision in (("sub", 0), ("sub:1", 2)):
            generation = "gA" if revision == 0 else self.store.view("owner", "editor_state", {"source_ref": TOPIC, "topic_id": "t1"})["draft"]["generation"]
            self.committed(self.save_draft("td", TOPIC, "t1", submission, revision=revision, generation=generation))
            self.committed(self.prepare("td", "t1", revision=revision + 1, submission=submission, send_op="send-" + submission))
        self.committed(self.aside("sub:1"))
        self.assertEqual(self.unsent(), ["sub"])
        self.committed(self.aside("sub"))
        self.committed(self.aside("sub:1", aside=False))
        self.assertEqual(self.unsent(), ["sub:1"])

    def test_no_schema_step(self):
        first = self.reply(0)
        with sqlite3.connect(str(self.path)) as db:
            tables = db.execute("SELECT sql FROM sqlite_master ORDER BY name").fetchall()
        self.committed(self.aside(first))
        with sqlite3.connect(str(self.path)) as db:
            self.assertEqual(db.execute("SELECT sql FROM sqlite_master ORDER BY name").fetchall(), tables)


if __name__ == "__main__":
    unittest.main()
