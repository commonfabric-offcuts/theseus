"""Batched, reader-scoped ID lookups against real temporary Core records."""
import sqlite3
from unittest import mock

import test_agent_verbs


def short(ident):
    return ident[:-24]


class IdLinksCase(test_agent_verbs.AgentVerbCase):
    def links(self, ids, actor="agent-a"):
        return self.store.view(actor, "id_links", {"ids": ids})

    def topic(self, ident, workspace="w1"):
        opening = {"opening_id": "opening-" + ident}
        self.committed(self.command("opening.save", {
            "workspace_id": workspace, "topic_id": ident, "title": "Harbor",
            "participants": [], "body": "Arrival", "attachments": [],
        }, opening, {"opening_revision": 0}))
        return self.committed(self.command("opening.publish", {}, opening,
                                           {"opening_revision": 1}))["message_id"]

    def destinations(self):
        self.committed(self.command("workspace.create", {
            "id": "harbor", "title": "Harbor team", "team": ["agent-a"],
        }))
        topic = "t-" + "f" * 32
        message = self.topic(topic, "harbor")
        note = "n-" + "9" * 32
        self.committed(self.memory(item=note, actor="owner", scope={"kind": "topic", "id": topic}))
        target = {"topic_id": topic}
        wiki = self.committed(self.command("wiki.create", {
            "name": "Guide", "purpose": "keeps",
        }, target))["wiki_id"]
        page = self.committed(self.command("knowledge.wiki_page_create", {
            "name": "Pier", "kind": "Place", "allow_duplicate": False,
            "instructions": "", "attachments": [], "photo_ref": None,
        }, {"wiki_id": wiki}))["page_id"]
        fact = self.committed(self.command("knowledge.add", {
            "subject": "Low tide", "words": "The pier is closed.", "sources": [],
        }, target))["fact_id"]
        return {"message": message, "topic": topic, "page": note,
                "wiki": wiki, "wiki_page": page, "fact": fact}

    def test_six_kinds_share_titles_routes_and_permissions_with_internal_link(self):
        targets = self.destinations()
        ids, expected = [], []
        for kind, full in targets.items():
            route = self.store.view("agent-a", "internal_link", {"kind": kind, "id": full})
            for ident in (short(full), full, full[:-1]):
                ids.append(ident)
                expected.append({"id": ident, "full_id": full, "kind": kind,
                                 "link": route["link"], "title": route["title"]})
        self.assertEqual(expected[0]["title"], "Message in Harbor")
        before = self.records()
        self.assertEqual(self.links(ids + ids), {"instance_id": self.store.instance_id, "items": expected})
        self.assertEqual(self.links(ids, "agent-b"), self.links([], "agent-b"))
        self.assertEqual(self.records(), before)
        message = targets["message"]
        self.committed(self.command("stack.name", {"name": "Harbor arrival"},
                                    {"message_id": message}, {"name_revision": 0}))
        self.assertEqual(self.links([short(message)])["items"][0]["title"], "Harbor arrival")

    def test_ambiguity_precedes_access_and_missing_or_private_ids_leave_no_row(self):
        private = self.destinations()["topic"]
        visible = short(private) + "a" * 24
        self.topic(visible)
        missing = "m-" + "0" * 32
        with mock.patch.object(self.store, "_link_destination", wraps=self.store._link_destination) as check:
            result = self.links([short(private), short(missing), missing, private, visible[:-1]], "agent-b")
        self.assertEqual([row["id"] for row in result["items"]], [visible[:-1]])
        self.assertEqual([call.args[3] for call in check.call_args_list], [missing, private, visible])

    def test_private_messages_and_drafts_in_a_readable_topic(self):
        private = self.committed(self.command("message.post", {
            "body": "For one reader", "addressees": ["agent-a"], "whisper": True,
        }, {"topic_id": "t1"}))["message_id"]
        draft = "n-" + "b" * 32
        self.committed(self.memory(item=draft, actor="owner", draft=True))
        ids = [private, short(private), draft, short(draft)]
        self.assertEqual([r["id"] for r in self.links(ids, "owner")["items"]], ids)
        self.assertEqual([r["id"] for r in self.links(ids)["items"]], ids[:2])
        self.assertEqual(self.links(ids, "agent-b")["items"], [])

    def test_lookup_does_not_expose_message_words_or_keep_an_unsent_link(self):
        message = self.committed(self.command("message.post", {
            "body": "Unseen words", "addressees": ["agent-a"], "intent": "tell",
        }, {"topic_id": "t1"}))["message_id"]
        ids = [message, short(message)]
        result = self.links(ids)
        self.assertEqual([row["id"] for row in result["items"]], ids)
        self.assertNotIn("Unseen words", str(result))
        self.assertEqual(self.sql("SELECT * FROM message_first_exposures WHERE message_id=?", (message,)), [])
        self.committed(self.command("message.unsend", target={"message_id": message}))
        self.assertEqual(self.links(ids)["items"], [])

    def test_a_legacy_topic_key_is_not_a_full_id(self):
        self.topic("t-01234567-legacy")
        self.assertEqual(self.links(["t-01234567"])["items"], [])

    def test_shape_and_distinct_batch_limit_before_resolution(self):
        ident = self.opening["id"]
        fifty = ["t-%08x" % i for i in range(49)] + [ident]
        with mock.patch.object(self.store, "_link_destination", wraps=self.store._link_destination) as check:
            for invalid in (None, ident, {}, [None], [[]], ["k-abcdefg0"], ["m-01234567\n"],
                            ["n-abcdefa"], ["m-" + "0" * 33], ["p-12345678"], ["t-ABCDEF00"],
                            fifty + ["t-ffffffff"]):
                with self.subTest(invalid=invalid):
                    self.rejected(self.links(invalid), "INVALID_ARGUMENT")
            self.rejected(self.store.view("agent-a", "id_links", {}), "INVALID_ARGUMENT")
            check.assert_not_called()
            self.assertEqual(self.links([])["items"], [])
            self.assertEqual([r["id"] for r in self.links(fifty * 2)["items"]], [ident])
            check.assert_called_once()

    def test_duplicates_are_collapsed_before_the_read_transaction(self):
        ident = short(self.opening["id"])
        with mock.patch.object(self.store, "_view_id_links", wraps=self.store._view_id_links) as read:
            result = self.links([ident] * 150000)
            self.assertEqual([row["id"] for row in result["items"]], [ident])
            read.assert_called_once()
            self.assertEqual(len(read.call_args.args[2]["ids"]), 1)

    def test_only_abbreviations_probe_indexes_with_two_row_limit_on_a_copy(self):
        ids = list(self.destinations().values())
        prefixes = list(map(short, ids))
        with sqlite3.connect(self.path) as source, sqlite3.connect(":memory:") as db:
            source.backup(db)
            db.row_factory = sqlite3.Row
            statements = []
            db.set_trace_callback(statements.append)
            result = self.store._view_id_links(db, "agent-a", {"ids": ids + prefixes})
            db.set_trace_callback(None)
            self.assertEqual(len(result["items"]), 12)
            probes = [sql for sql in statements if sql.startswith("SELECT id FROM ") and "id >=" in sql]
            self.assertEqual(len(probes), 6, probes)
            for sql in probes:
                self.assertIn("LIMIT 2", sql)
                plan = db.execute("EXPLAIN QUERY PLAN " + sql).fetchone()["detail"]
                self.assertRegex(plan, r"SEARCH .*USING .*INDEX .*\(id>\? AND id<\?\)")
