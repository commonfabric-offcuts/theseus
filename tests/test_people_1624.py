from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
import sqlite3
from threading import Barrier
from unittest.mock import patch

from aim_next.contract import LIMITS, Refusal
from aim_next.delivery import _now_ms
from aim_next.migrations import MigrationError, STEPS, migrate
from reader_fixture import ReaderCase
from tests.migration_fixtures import everything, schema


class PeopleCase(ReaderCase):
    def setUp(self):
        super().setUp()
        with closing(sqlite3.connect(str(self.path))) as db, db:
            db.execute("INSERT INTO actors(id,kind,name) VALUES ('third','human','Third Person')")
            db.execute("UPDATE actors SET name='Mira Lee' WHERE id='owner'")
            db.execute("UPDATE actors SET name='Sam North' WHERE id='other-reader'")

    def view(self, actor, name, **args):
        value = self.store.view(actor, name, args)
        self.assertNotIn("error", value, value)
        return value

    def people(self, actor="owner"):
        return {item["id"]: item for item in self.view(actor, "people")["items"]}

    def dm(self, person="other-reader", actor="owner"):
        return self.committed(self.command("dm.open", {"person_id": person}, actor=actor))["topic_id"]

    def ask(self, topic):
        return self.committed(self.command("message.post", {
            "body": "Vermilion parcel?", "addressees": ["owner"], "intent": "ask",
        }, {"topic_id": topic}, actor="other-reader"))["message_id"]

    def test_concurrent_opens_from_both_sides_and_replay(self):
        barrier = Barrier(2)
        calls = [(actor, self.envelope("dm.open", {}, {"person_id": partner}))
                 for actor, partner in (("owner", "other-reader"), ("other-reader", "owner"))]

        def run(call):
            barrier.wait(timeout=10)
            return self.store.command(*call)

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(run, calls))
        topic = self.committed(results[0])["topic_id"]
        for call, receipt in zip(calls, results):
            self.assertEqual(self.committed(receipt), {"topic_id": topic})
            self.assertEqual(self.store.command(*call), receipt)
        self.assertEqual(self.dm(), topic)
        self.assertEqual(self.sql("SELECT * FROM dm_pairs"), [("other-reader", "owner", topic)])
        self.assertEqual(self.sql("SELECT id FROM topics WHERE workspace_id='w-people'"), [(topic,)])
        self.assertEqual(self.sql("SELECT actor_id FROM topic_participants WHERE topic_id=? AND active=1 "
                                  "ORDER BY actor_id", (topic,)), [("other-reader",), ("owner",)])
        self.assertEqual(self.sql("SELECT * FROM workspace_members WHERE workspace_id='w-people'"), [])
        self.assertEqual(self.sql("SELECT owner_id FROM workspaces WHERE id='w-people'"), [("theseus",)])

    def test_only_two_distinct_enabled_people_and_no_actor_override(self):
        for reader, person in [("owner", "owner"), ("owner", "agent-a"), ("agent-a", "owner"),
                               ("owner", "missing"), ("owner", "theseus")]:
            self.rejected(self.command("dm.open", {"person_id": person}, actor=reader), "FORBIDDEN")
        self.rejected(self.command("dm.open", {"person_id": "other-reader", "actor": "third"}), "INVALID_ARGUMENT")
        self.rejected(self.command("dm.open", {"person_id": "other-reader"}, {"topic_id": "t1"}), "INVALID_ARGUMENT")
        with closing(sqlite3.connect(str(self.path))) as db, db:
            db.execute("UPDATE actors SET enabled=0 WHERE id='third'")
        self.rejected(self.command("dm.open", {"person_id": "third"}), "FORBIDDEN")
        self.assertEqual(self.sql("SELECT * FROM dm_pairs"), [])

    def test_private_even_from_a_person_who_shares_a_different_dm_with_each_partner(self):
        topic = self.dm()
        self.dm("third")
        self.dm("third", "other-reader")
        ask = self.ask(topic)
        for reader in ("third", "agent-a"):
            for name in ("topic", "topic_opening", "topic_messages", "reply_destination"):
                self.rejected(self.store.view(reader, name, {"topic_id": topic}), "FORBIDDEN")
            self.rejected(self.store.view(reader, "workspace_topics", {"workspace_id": "w-people"}), "FORBIDDEN")
            search = self.view(reader, "search", query="Vermilion", kinds=["dossier"], everywhere=True)
            self.assertEqual(search["groups"][0]["total"], 0)
            for result in (search["groups"], self.view(reader, "for_you", window=True),
                           self.view(reader, "workspaces")):
                for hidden in (topic, ask, "Vermilion", "w-people"):
                    self.assertNotIn(hidden, json.dumps(result))
        search = self.view("owner", "search", query="Vermilion", kinds=["dossier"], everywhere=True)
        self.assertIn(topic, json.dumps(search))
        self.assertEqual(sum(row["new"] for row in self.people("third").values()), 0)
        self.assertNotIn("w-people", json.dumps(self.view("owner", "workspaces")))

    def test_private_pair_cannot_be_changed_renamed_archived_or_moved(self):
        topic = self.dm()
        target = {"topic_id": topic}
        revision = {"topic_revision": self.view("owner", "topic", **target)["topic"]["version"]}
        for person, present in [("third", True), ("agent-a", True), ("other-reader", False)]:
            self.rejected(self.command("participation.set", {"actor_id": person, "present": present},
                                       target, revision), "FORBIDDEN")
        for args in [{"title": "Public"}, {"archived": True}]:
            self.rejected(self.command("topic.update", args, target, revision), "FORBIDDEN")
        for recipient in ("third", "agent-a"):
            for private in (False, True):
                result = self.command("message.post", dict(body="Private", addressees=[recipient],
                                                            whisper=private), target)
                self.rejected(result, "REPLY_PATH_UNAVAILABLE")
        self.assertEqual(self.sql("SELECT id FROM messages WHERE topic_id=?", (topic,)), [])
        message = self.ask(topic)
        self.rejected(self.command("stack.move", {"topic_id": self.dm("third")}, {"message_id": message},
                                   {"move_revision": 0, "source_topic_id": topic}), "FORBIDDEN")
        self.assertEqual(self.sql("SELECT topic_id FROM messages WHERE id=?", (message,)), [(topic,)])

    def test_first_message_uses_normal_private_draft_and_send(self):
        topic = self.dm()
        source = {"kind": "topic", "id": topic}
        self.committed(self.command("draft.save", {
            "source_ref": source, "topic_id": topic, "generation": "gA", "body": "Private note",
            "attachments": [], "quotes": [], "addressees": ["other-reader"], "intent": "tell",
        }, target={"draft_id": "dm-draft"}, expected={"draft_revision": 0}))
        self.committed(self.prepare("dm-draft", topic, submission="dm-submit", send_op="dm-send"))
        sent = self.committed(self.command("message.send", {"submission_id": "dm-submit"},
                                           {"topic_id": topic}, op="dm-send"))
        self.assertIn(sent["message_id"], json.dumps(self.view("other-reader", "topic_messages", topic_id=topic)))
        self.assertEqual(self.people("other-reader")["owner"]["new"], 1)

    def test_partner_name_is_reader_relative_and_follows_renames(self):
        topic = self.dm()
        stored = self.sql("SELECT title FROM topics WHERE id=?", (topic,))
        self.assertEqual(stored, [("Sam North & Mira Lee",)])
        with closing(sqlite3.connect(str(self.path))) as db, db:
            db.execute("UPDATE actors SET name='Sam Chen' WHERE id='other-reader'")
        for reader, title in [("owner", "Sam Chen"), ("other-reader", "Mira Lee")]:
            for route in ("topic", "reply_destination"):
                self.assertEqual(self.view(reader, route, topic_id=topic)["topic"]["title"], title)
            self.assertEqual(self.view(reader, "topic_opening", topic_id=topic)["header"]["topic"]["title"], title)
            self.assertEqual(self.view(reader, "topic_messages", topic_id=topic, window_snapshot=True)["topic_title"], title)
        self.assertEqual(self.sql("SELECT title FROM topics WHERE id=?", (topic,)), stored)
        self.assertEqual(self.view("owner", "topic", topic_id="t1")["topic"]["title"], "Topic")

    def test_ask_counts_are_independent_of_new_delivery_and_snooze(self):
        topic = self.dm()
        self.assertEqual(self.people()["other-reader"], {
            "id": "other-reader", "name": "Sam North", "initials": "SN", "color": None,
            "dm_topic_id": topic, "asks_waiting": 0, "new": 0})
        ask = self.ask(topic)

        def counts():
            item = self.people()["other-reader"]
            return item["asks_waiting"], item["new"]

        self.assertEqual(counts(), (1, 1))
        self.assertEqual(self.view("owner", "for_you", window=True)["items"][0]["topic_title"], "Sam North")
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (ask,))[0][0]
        self.committed(self.command("topic.read_through", {"seq": seq}, {"topic_id": topic}))
        self.assertEqual(counts(), (1, 0))
        self.committed(self.command("ask.snooze", {"until_ms": _now_ms() + 600000}, {"message_id": ask}))
        self.assertEqual(counts(), (0, 0))
        self.assertEqual(self.view("owner", "for_you", window=True)["snoozed"]["items"][0]["topic_title"],
                         "Sam North")
        self.committed(self.command("ask.unsnooze", target={"message_id": ask}))
        self.assertEqual(counts(), (1, 0))
        self.committed(self.command("message.resolve", target={"message_id": ask}, actor="other-reader"))
        self.assertEqual(counts(), (0, 0))

    def test_directory_uses_memberships_active_participation_and_private_colors(self):
        self.assertEqual(self.people(), {})
        self.participation("other-reader", True)
        self.assertIsNone(self.people()["other-reader"]["dm_topic_id"])
        self.participation("other-reader", False)
        self.assertEqual(self.people(), {})
        self.committed(self.command("workspace.create", {"title": "Shared", "team": ["third"]}))
        self.assertEqual(list(self.people()), ["third"])
        self.committed(self.command("color.set", {"color": "rose"}, {"actor_id": "third"}, {"color_revision": 0}))
        topic = self.dm("third")
        self.assertEqual(list(self.people()), ["third"])
        self.assertEqual(self.people()["third"]["color"], "rose")
        self.assertIsNone(self.people("third")["owner"]["color"])
        self.assertEqual(self.people("third")["owner"]["dm_topic_id"], topic)

    def test_counts_combine_places_without_counting_another_pairs_whisper(self):
        self.participation("other-reader", True)
        self.participation("third", True)
        self.ask("t1")
        private = self.ask(self.dm())
        self.committed(self.command("message.post", {
            "body": "Only for Third", "addressees": ["third"], "whisper": True,
        }, {"topic_id": "t1"}, actor="other-reader"))
        with patch.object(self.store, "_waiting_dossiers", wraps=self.store._waiting_dossiers) as walks:
            item = self.people()["other-reader"]
            self.assertEqual(walks.call_count, 1)
            self.assertEqual((item["asks_waiting"], item["new"]), (2, 2))
        self.committed(self.command("ask.snooze", {"until_ms": _now_ms() + 600000}, {"message_id": private}))
        item = self.people()["other-reader"]
        self.assertEqual((item["asks_waiting"], item["new"]), (1, 2))
        self.assertEqual(self.people("third")["other-reader"]["asks_waiting"], 0)

    def test_new_follows_access_even_when_a_direct_delivery_stays_pending(self):
        self.participation("other-reader", True)
        self.committed(self.command("workspace.create", {
            "id": "w2", "title": "Shared", "team": ["owner", "agent-a"], "coordinator": "agent-a",
        }, actor="other-reader"))
        topic, = self.sql("SELECT id FROM topics WHERE workspace_id='w2' AND kind='conversation'")[0]
        message = self.committed(self.command("message.post", {"body": "For you", "addressees": ["owner"]},
                                              {"topic_id": topic}, actor="other-reader"))["message_id"]
        self.assertEqual(self.people()["other-reader"]["new"], 1)
        for present in [False, True]:
            version = self.view("other-reader", "workspace", workspace_id="w2")["workspace"]["version"]
            self.committed(self.command("workspace.member_set", {"actor_id": "owner", "present": present},
                                        {"workspace_id": "w2"}, {"workspace_revision": version}, actor="other-reader"))
            if not present:
                self.rejected(self.store.view("owner", "topic", {"topic_id": topic}), "FORBIDDEN")
            self.assertEqual(self.sql("SELECT state FROM deliveries WHERE recipient_id='owner' AND message_id=?",
                                      (message,)), [("pending",)])
            self.assertEqual(self.people()["other-reader"]["new"], int(present))

    def test_new_follows_archive_and_retains_named_delivery_outside_outcome(self):
        self.participation("other-reader", True)
        self.ask("t1")
        self.committed(self.command("message.post", {"body": "For you", "addressees": ["other-reader"]},
                                    {"topic_id": "t1"}))
        self.assertEqual(self.people()["other-reader"]["new"], 1)
        for archived in [True, False]:
            version = self.view("owner", "topic", topic_id="t1")["topic"]["version"]
            self.committed(self.command("topic.update", {"archived": archived}, {"topic_id": "t1"},
                                        {"topic_revision": version}))
            self.assertEqual(self.people()["other-reader"]["new"], int(not archived))
            self.assertEqual(self.people("other-reader")["owner"]["new"], 1)

    def test_new_excludes_broadcasts_but_counts_replies_and_creator_subscriptions(self):
        self.participation("other-reader", True)
        self.committed(self.command("message.post", {"body": "Announcement"}, {"topic_id": "t1"}))
        self.assertEqual(self.people("other-reader")["owner"]["new"], 0)
        post = self.committed(self.command("message.post", {"body": "A new subject"},
                                           {"topic_id": "t1"}, actor="other-reader"))["message_id"]
        self.assertEqual(self.people()["other-reader"]["new"], 1)
        self.committed(self.command("message.post", {"body": "A reply", "reply_to": post}, {"topic_id": "t1"}))
        self.assertEqual(self.people("other-reader")["owner"]["new"], 1)
        with closing(sqlite3.connect(str(self.path))) as db, db:
            db.execute("UPDATE directed_deliveries SET unjoined_for_reader=NULL WHERE topic_id='t1'")
        self.assertEqual(self.people("other-reader")["owner"]["new"], 1)

    def test_large_names_and_more_than_fifty_people_fit_the_budget(self):
        with closing(sqlite3.connect(str(self.path))) as db, db:
            ids = ["person-%03d" % n for n in range(63)]
            db.executemany("INSERT INTO actors(id,kind,name) VALUES (?,'human',?)", [(i, "名" * 3000) for i in ids])
            db.executemany("INSERT INTO workspace_members VALUES ('w1',?)", [(i,) for i in ids])
        page = self.view("owner", "people")
        self.assertEqual([r["id"] for r in page["items"]], ids[:50])
        self.assertTrue(all(r["name"] == "名" * 341 for r in page["items"]))
        self.assertLessEqual(self.json_size(page), LIMITS["summary_utf8_bytes"])

    def test_additive_migration_round_trip_and_occupied_downgrade(self):
        from aim_next.people import PEOPLE_UP
        before, after = next(step[:2] for step in STEPS if step[2] is PEOPLE_UP)

        def change(version):
            return migrate(self.path, "test-instance", self.binding, version)

        # Keep this comparison at the People migration even after later schema changes.
        change(after)
        fresh = schema(self.path)
        change(before)
        previous = everything(self.path)
        for _ in range(2):
            change(after)
            self.assertEqual(schema(self.path), fresh)
            self.assertEqual([row[2] for row in self.sql("PRAGMA index_info(author_messages)")], ["author_id", "seq"])
            self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
            change(before)
            self.assertEqual(everything(self.path), previous)
            self.assertEqual(self.sql("SELECT id FROM search_documents WHERE source_id='w-people'"), [])
        # Core writes at the current schema. Check the People guard at its own boundary.
        migrate(self.path, "test-instance", self.binding)
        self.dm()
        change(after)
        records = self.records()
        with self.assertRaises(MigrationError) as refusal:
            change(before)
        self.assertEqual(refusal.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.records(), records)

    def test_migration_will_not_adopt_an_existing_outcome(self):
        from aim_next.people import PEOPLE_UP
        before, after = next(step[:2] for step in STEPS if step[2] is PEOPLE_UP)
        migrate(self.path, "test-instance", self.binding, before)
        with closing(sqlite3.connect(str(self.path))) as db, db:
            db.execute("INSERT INTO workspaces VALUES ('w-people','owner','Existing','',NULL,1)")
        records = self.records()
        with self.assertRaises(MigrationError) as refusal:
            migrate(self.path, "test-instance", self.binding, after)
        self.assertEqual(refusal.exception.code, "MIGRATION_FAILED")
        self.assertEqual(self.records(), records)

    def test_reserved_outcome_only_created_on_success_and_never_owned_by_a_real_account(self):
        self.rejected(self.command("workspace.create", {"id": "w-people", "title": "Mine"}), "INVALID_ARGUMENT")
        self.rejected(self.command("dm.open", {"person_id": "agent-a"}), "FORBIDDEN")
        self.assertEqual(self.sql("SELECT id FROM workspaces WHERE id='w-people'"), [])
        self.assertEqual(self.sql("SELECT id FROM actors WHERE id='theseus'"), [])
        with closing(sqlite3.connect(str(self.path))) as db, db:
            db.execute("INSERT INTO actors VALUES ('theseus','human','Someone else',1)")
        self.rejected(self.command("dm.open", {"person_id": "other-reader"}), "FORBIDDEN")
        self.assertEqual(self.sql("SELECT id FROM workspaces WHERE id='w-people'"), [])
        self.assertEqual(self.sql("SELECT * FROM dm_pairs"), [])

    def test_failed_first_open_leaves_no_system_rows_or_participant_updates(self):
        original = self.store._open_topic

        def fail_after_topic(*args, **kwargs):
            original(*args, **kwargs)
            raise Refusal("TEST_REFUSAL", "Simulated failure before the pair is saved")

        changes = self.sql("SELECT * FROM changes")
        with patch.object(self.store, "_open_topic", side_effect=fail_after_topic):
            self.rejected(self.command("dm.open", {"person_id": "third"}), "TEST_REFUSAL")
        self.assertEqual(self.sql("SELECT * FROM changes"), changes)
        self.assertEqual(self.sql("SELECT id FROM workspaces WHERE id='w-people'"), [])
        self.assertEqual(self.sql("SELECT id FROM actors WHERE id='theseus'"), [])
        self.assertEqual(self.sql("SELECT id FROM topics WHERE workspace_id='w-people'"), [])
        self.assertEqual(self.sql("SELECT * FROM dm_pairs"), [])
        self.assertEqual(self.dm("third"), self.dm("owner", "third"))
