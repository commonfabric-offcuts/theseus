from __future__ import annotations

import json
import sqlite3

from reader_fixture import ReaderCase


BROADSHEET = {
    "family": "broadsheet", "palette": {"ground": "#f2eee5", "ink": "#271f1b", "accent": "#892e2d"},
    "face": "playfair-display", "crop": "whole", "loudness": 1, "seed": 42,
}


class MessageDesignTest(ReaderCase):
    def setUp(self):
        super().setUp()
        self.participation("other-reader", True)

    def post(self, **writing):
        args = {"body": "Read [the news](https://example.com/news).",
                "intent": "tell", "addressees": ["other-reader"], **writing}
        return self.command("message.post", args, {"topic_id": "t1"})

    def redesign(self, message, design, expected, actor="owner"):
        return self.command("message.design", {"design": design}, {"message_id": message},
                            {"design_revision": expected}, actor=actor)

    def item(self, message, actor):
        result = self.store.view(actor, "topic_messages", {"topic_id": "t1", "message_ids": [message]})
        self.assertNotIn("error", result, result)
        return result["items"][0]

    def test_revisions_preserve_words_and_deliveries_and_only_reach_people(self):
        message = self.committed(self.post(design=BROADSHEET))["message_id"]
        original = self.item(message, "other-reader")
        self.assertEqual((original["design"], original["design_revision"]), (BROADSHEET, 1))
        row = self.sql("SELECT * FROM messages WHERE id=?", (message,))
        deliveries = self.sql("SELECT * FROM deliveries ORDER BY seq")
        before = self.sql("SELECT coalesce(max(seq),0) FROM changes")[0][0]
        updated = dict(BROADSHEET, crop="headline")
        self.assertEqual(self.committed(self.redesign(message, updated, 1))["design_revision"], 2)
        self.rejected(self.redesign(message, None, 1), "REVISION_CONFLICT")
        self.assertEqual(self.item(message, "other-reader")["design"], updated)
        self.assertEqual(self.committed(self.redesign(message, None, 2))["design_revision"], 3)
        removed = self.item(message, "other-reader")
        self.assertEqual((removed["design"], removed["design_revision"], removed["revision"]), (None, 3, 1))
        self.assertEqual(self.sql("SELECT * FROM messages WHERE id=?", (message,)), row)
        self.assertEqual(self.sql("SELECT * FROM deliveries ORDER BY seq"), deliveries)
        changes = self.sql("SELECT scope_id,version FROM changes WHERE seq>? AND resource_kind='message_design' "
                           "AND resource_id=? ORDER BY version,scope_id", (before, message))
        self.assertEqual(changes, [("other-reader", 2), ("owner", 2), ("other-reader", 3), ("owner", 3)])
        self.assertNotIn("design", self.item(message, "agent-a"))
        self.assertNotIn("design_revision", self.item(message, "agent-a"))
        self.assertNotIn("design", json.dumps(self.store.view("agent-a", "deliveries", {})))
        for statement in ("UPDATE message_designs SET record=NULL WHERE message_id=?",
                          "DELETE FROM message_designs WHERE message_id=?"):
            with self.subTest(statement=statement), self.assertRaises(sqlite3.IntegrityError):
                self.sql(statement, (message,))

    def test_refuses_replies_other_authors_and_bad_records(self):
        opening = self.opening["id"]
        count = self.sql("SELECT count(*) FROM messages")[0][0]
        self.rejected(self.post(design=BROADSHEET, reply_to=opening), "INVALID_ARGUMENT")
        self.assertEqual(self.sql("SELECT count(*) FROM messages")[0][0], count)
        for wrong in (dict(BROADSHEET, face="anton"), dict(BROADSHEET, loudness=True),
                      dict(BROADSHEET, seed=2**53), dict(BROADSHEET, palette={"ground": "#0000"})):
            with self.subTest(record=wrong):
                self.rejected(self.post(design=wrong), "INVALID_ARGUMENT")
        message = self.committed(self.post(design=BROADSHEET))["message_id"]
        self.rejected(self.redesign(message, BROADSHEET, 1, "other-reader"), "FORBIDDEN")
        reply = self.committed(self.post(reply_to=message))["message_id"]
        self.rejected(self.redesign(reply, BROADSHEET, 0), "INVALID_ARGUMENT")

    def test_public_openings_can_take_a_design_without_human_recipients(self):
        for names, intent in (([], None), (["agent-a"], "tell")):
            with self.subTest(names=names):
                message = self.committed(self.post(design=BROADSHEET, addressees=names, intent=intent))["message_id"]
                self.assertEqual(self.item(message, "other-reader")["design"], BROADSHEET)
                plain = self.committed(self.post(addressees=names, intent=intent))["message_id"]
                self.assertEqual(self.committed(self.redesign(plain, BROADSHEET, 0))["design_revision"], 1)

    def test_durable_send_records_the_frozen_design_once(self):
        self.committed(self.command("draft.save", {
            "source_ref": {"kind": "topic", "id": "t1"}, "topic_id": "t1", "generation": "generation",
            "body": "Cover story", "addressees": [],
        }, {"draft_id": "story"}, {"draft_revision": 0}))
        self.committed(self.command("submission.prepare", {
            "draft_id": "story", "submission_id": "story-send", "send_operation_id": "send-story",
            "design": BROADSHEET,
        }, {"topic_id": "t1"}, {"draft_revision": 1}))
        def send():
            return self.committed(self.command("message.send", {"submission_id": "story-send"},
                                               {"topic_id": "t1"}, op="send-story"))
        published = send()
        self.assertEqual(send()["message_id"], published["message_id"])
        self.assertEqual(self.item(published["message_id"], "other-reader")["design"], BROADSHEET)
        records = self.sql("SELECT revision,author_id,operation_id,record FROM message_designs")
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0][:3], (1, "owner", "send-story"))
        self.assertEqual(json.loads(records[0][3]), BROADSHEET)

    def test_visible_composer_freezes_the_design_with_its_send(self):
        self.committed(self.command("submission.prepare", {
            "draft_id": "visible", "submission_id": "visible-send", "send_operation_id": "send-visible",
            "visible_reply": {"source_ref": {"kind": "topic", "id": "t1"}, "body": "Cover story",
                              "intent": "tell", "addressees": ["other-reader"]},
            "design": BROADSHEET,
        }, {"topic_id": "t1"}, {"draft_revision": 0, "reply_through": 0}))
        result = self.committed(self.command("message.send", {"submission_id": "visible-send"},
                                             {"topic_id": "t1"}, op="send-visible"))
        message = self.item(result["message_id"], "other-reader")
        self.assertEqual((message["body"], message["design"]), ("Cover story", BROADSHEET))

    def test_migration_adds_only_design_storage_and_keeps_occupied_history(self):
        from aim_next.message_design import DESIGN_UP
        from aim_next.migrations import MigrationError, STEPS, migrate
        from tests.migration_fixtures import everything

        previous, current = next(step[:2] for step in STEPS if step[2] is DESIGN_UP)
        self.assertEqual(migrate(self.path, "test-instance", self.binding, previous)["schema_version"], previous)
        old = everything(self.path)
        self.assertEqual(migrate(self.path, "test-instance", self.binding, current)["schema_version"], current)
        upgraded = everything(self.path)
        self.assertEqual(upgraded.pop("message_designs"), [])
        self.assertEqual(upgraded, old)
        migrate(self.path, "test-instance", self.binding, previous)
        self.assertEqual(everything(self.path), old)
        migrate(self.path, "test-instance", self.binding)
        self.committed(self.post(design=BROADSHEET))
        with self.assertRaises(MigrationError) as refusal:
            migrate(self.path, "test-instance", self.binding, previous)
        self.assertEqual(refusal.exception.code, "RECORDS_WOULD_BE_LOST")

    def test_word_edits_keep_the_design_and_agents_get_the_edited_plain_text(self):
        message = self.committed(self.post(design=BROADSHEET, addressees=["agent-a", "other-reader"]))["message_id"]
        self.assertNotIn("design", self.source({"kind": "message", "id": message}, actor="agent-a"))
        self.committed(self.command("message.edit", {"body": "The updated story"},
                                    {"message_id": message}, {"message_revision": 1}))
        feed = self.store.view("other-reader", "topic_dossiers", {"topic_id": "t1"})
        rendered = next(item for item in feed["items"] if item["id"] == message)
        self.assertEqual((rendered["body"], rendered["revision"], rendered["design"], rendered["design_revision"]),
                         ("The updated story", 2, BROADSHEET, 1))
        agent = self.item(message, "agent-a")
        self.assertEqual((agent["body"], agent["revision"]), ("The updated story", 2))
        self.assertNotIn("design", agent)
        deliveries = self.store.view("agent-a", "deliveries", {})["items"]
        related = [item["message"] for item in deliveries if item.get("message", {}).get("id") == message]
        self.assertTrue(related)
        self.assertTrue(all("design" not in item for item in related))

    def test_joined_opening_reads_plain_while_it_is_inside_another_dossier(self):
        message = self.committed(self.post(design=BROADSHEET))["message_id"]
        self.committed(self.command("stack.join", {"into": self.opening["id"]},
                                    {"message_id": message}, {"join_revision": 0}))
        self.assertNotIn("design", self.item(message, "other-reader"))
        self.rejected(self.redesign(message, BROADSHEET, 1), "INVALID_ARGUMENT")
        self.committed(self.command("stack.join", {"into": None}, {"message_id": message}, {"join_revision": 1}))
        self.assertEqual(self.item(message, "other-reader")["design"], BROADSHEET)
