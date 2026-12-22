from __future__ import annotations

from contextlib import closing
import json
import sqlite3

from aim_next.contract import LIMITS
from aim_next.delivery import _now_ms
from reader_fixture import ReaderCase
import test_ask_choice


class PeopleReadsCase(ReaderCase):
    def setUp(self):
        super().setUp()
        with closing(sqlite3.connect(str(self.path))) as db, db:
            db.execute("INSERT INTO actors(id,kind,name) VALUES ('third','human','Third Reader')")
        self.participation("other-reader", True)
        self.participation("third", True)

    def read(self, view, reader="owner", person="other-reader", **args):
        answer = self.store.view(reader, view, dict(args, person_id=person))
        self.assertNotIn("error", answer, answer)
        return answer

    def note(self, body, author="other-reader", topic="t1", **args):
        return self.committed(self.command("message.post", dict(args, body=body),
                                           {"topic_id": topic}, actor=author))["message_id"]

    def dm(self, person="other-reader", actor="owner"):
        return self.committed(self.command("dm.open", {"person_id": person}, actor=actor))["topic_id"]

    def ask(self, body, who, author="other-reader", topic="t1"):
        return self.note(body, author=author, topic=topic, addressees=[who], intent="ask")

    def test_waiting_uses_real_asks_without_the_other_persons_timers(self):
        incoming = self.ask("When can you review this?", "owner")
        outgoing = self.ask("When is the handoff?", "other-reader", author="owner")
        self.committed(self.command("ask.snooze", {"until_ms": _now_ms() + 600000},
                                    {"message_id": outgoing}, actor="other-reader"))
        forward = self.read("person", part="waiting_on_me")
        reverse = self.read("person", part="waiting_on_them")
        self.assertEqual((forward["total"], reverse["total"]), (1, 1))
        self.assertEqual(forward["items"][0]["message_id"], incoming)
        self.assertTrue(forward["items"][0]["question"]["can_answer_by_reply"])
        self.assertEqual(reverse["items"][0]["message_id"], outgoing)
        self.assertEqual(reverse["items"][0]["question"]["waiting_on"], ["other-reader"])
        self.assertNotIn("snoozed", reverse["items"][0]["question"])
        self.assertNotIn("until_ms", json.dumps(reverse))
        self.assertEqual(self.read("person", "third", "other-reader", part="waiting_on_me")["total"], 0)
        self.assertEqual(self.read("person", "third", "owner", part="waiting_on_them")["total"], 0)

        with_choices = test_ask_choice.AskChoiceCase.ask(self, people=("other-reader",), options=("Today", "Tomorrow"))
        agent_view = self.read("person", "agent-a", part="waiting_on_them")
        choice_ask = next(row for row in agent_view["items"] if row["message_id"] == with_choices)
        choices = choice_ask["question"]["choice_rows"][0]
        self.assertEqual(choices["options"], ["Today", "Tomorrow"])
        self.assertFalse(choices["can_choose"])

    def test_activity_audience_delivery_marks_and_tells_include_only_the_readers_dm(self):
        root = self.note("The release is ready")
        named = self.note("For you", addressees=["owner"], intent="tell", reply_to=root)
        other = self.note("For another reader", addressees=["third"], intent="tell")
        whisper = self.note("For Third alone", addressees=["third"], whisper=True)
        dm = self.dm()
        dm_tell = self.note("Between our two accounts", topic=dm, addressees=["owner"], intent="tell")
        second_dm = self.dm("third", "other-reader")
        second_tell = self.note("For the other pair", topic=second_dm, addressees=["third"], intent="tell")
        activity = self.read("person", part="activity")["items"]
        self.assertEqual([row["message_id"] for row in activity], [other, named, root])
        self.assertEqual([row["audience"] for row in activity], ["others", "reader", "everyone"])
        self.assertEqual(activity[0]["addressees"], [{"id": "third", "name": "Third Reader"}])
        self.assertEqual(activity[1]["dossier_id"], root)
        self.assertEqual(activity[1]["dossier_title"], "The release is ready")
        self.assertFalse(activity[1]["read"])
        self.committed(self.command("topic.read_through", {"seq": activity[1]["seq"]}, {"topic_id": "t1"}))
        self.assertTrue(self.read("person", part="activity")["items"][1]["read"])
        for marked, version in ((True, 0), (False, 1)):
            self.committed(self.command("message.mark", {"marked": marked},
                                        {"message_id": named}, {"mark_revision": version}))
            for part in ("activity", "tells"):
                items = self.read("person", part=part)["items"]
                self.assertEqual(next(row["read"] for row in items if row["message_id"] == named), not marked)
        tells = self.read("person", part="tells")["items"]
        self.assertEqual([row["message_id"] for row in tells], [dm_tell, named])
        self.assertTrue(tells[0]["is_dm"])
        self.assertEqual(tells[0]["topic_title"], "Other fixture reader")
        for view, args in (("person", {"part": "tells"}), ("person", {"part": "activity"}), ("person_shared", {})):
            for hidden in (dm, dm_tell, "Between our two accounts"):
                self.assertNotIn(hidden, json.dumps(self.read(view, "third", "other-reader", **args)))
            for hidden in (second_dm, second_tell, "For the other pair", whisper, "For Third alone"):
                self.assertNotIn(hidden, json.dumps(self.read(view, **args)))

    def private_outcome(self):
        self.committed(self.command("workspace.create", {
            "id": "w2", "title": "Temporary access", "team": ["owner", "agent-a"], "coordinator": "agent-a",
        }, actor="other-reader"))
        return self.sql("SELECT id FROM topics WHERE workspace_id='w2' AND kind='conversation'")[0][0]

    def test_access_revocation_drops_outgoing_and_incoming_rows_and_shared_places(self):
        topic = self.private_outcome()
        self.note("Reviewed together", author="owner", topic=topic)
        told = self.note("Before removal", topic=topic, addressees=["owner"], intent="tell")
        inbound = self.ask("Please check this", "owner", topic=topic)
        outbound = self.ask("Is this ready?", "other-reader", author="owner", topic=topic)
        for part, message in (("activity", told), ("tells", told), ("waiting_on_me", inbound), ("waiting_on_them", outbound)):
            self.assertIn(message, {row["message_id"] for row in self.read("person", part=part)["items"]})
        self.assertIn(topic, {row["id"] for row in self.read("person_shared")["topics"]})
        version = self.store.view("other-reader", "workspace", {"workspace_id": "w2"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "owner", "present": False},
                                    {"workspace_id": "w2"}, {"workspace_revision": version}, actor="other-reader"))
        for part in ("activity", "tells", "waiting_on_me", "waiting_on_them"):
            self.assertNotIn(topic, json.dumps(self.read("person", part=part)))
        self.assertNotIn(topic, json.dumps(self.read("person_shared")))

    def seed_messages(self, db, rows):
        db.executemany(
            "INSERT INTO messages(id,topic_id,author_id,body,reply_to,attachments,quotes,addressees,operation_id,sent_ms) "
            "VALUES (?,?,?,?,?,'[]','[]','[]',?,?)", rows)

    def test_filtered_author_window_returns_a_cursor_and_keeps_older_visible_rows(self):
        visible = self.note("Older visible words")
        hidden = self.dm("third", "other-reader")
        with closing(sqlite3.connect(str(self.path))) as db, db:
            self.seed_messages(db, [(f"hidden-{i}", hidden, "other-reader", "Hidden", None, f"op-hidden-{i}", i)
                                    for i in range(500)])
        empty = self.read("person", part="activity")
        self.assertEqual(empty["items"], [])
        self.assertIsInstance(empty["next_cursor"], int)
        older = self.read("person", part="activity", cursor=empty["next_cursor"])
        self.assertEqual([row["message_id"] for row in older["items"]], [visible])
        self.assertIsNone(older["next_cursor"])
        self.rejected(self.store.view("owner", "person", {"person_id": "other-reader", "part": "activity",
                                                          "cursor": True}), "INVALID_ARGUMENT")

    def test_full_author_window_counts_the_continuation_in_its_byte_budget(self):
        dm = self.dm()
        public_seqs = range(100450, 100500)

        def message_id(seq):
            return f"m-{seq:032d}"

        insert = ("INSERT INTO messages(seq,id,topic_id,author_id,body,attachments,quotes,addressees,"
                  "operation_id,sent_ms) VALUES (?,?,?,'other-reader',?,'[]','[]','[]',?,1)")
        with closing(sqlite3.connect(str(self.path))) as db, db:
            db.execute("UPDATE topics SET title=? WHERE id='t1'", ("T" * 1000,))
            db.execute("UPDATE workspaces SET title=? WHERE id='w1'", ("W" * 1000,))
            last = public_seqs[-1]
            db.execute(insert, (last, message_id(last), "t1", "A" * 100, message_id(last)))

        sample = self.read("person", part="activity")
        remaining = public_seqs[:-1]
        base_size = self.json_size(sample) + len(remaining) * (self.json_size(sample["items"][0]) + 1)
        # Each ASCII letter adds one byte to the excerpt and one to the dossier title.
        cap = LIMITS["summary_utf8_bytes"]
        extra, remainder = divmod((cap - base_size) // 2, len(remaining))
        with closing(sqlite3.connect(str(self.path))) as db, db:
            db.executemany(insert, [(seq, message_id(seq), "t1", "A" * (100 + extra + (i < remainder)), message_id(seq))
                                    for i, seq in enumerate(remaining)])
        full = self.read("person", part="activity")
        self.assertEqual(len(full["items"]), 50)
        self.assertIsNone(full["next_cursor"])
        self.assertIn(self.json_size(full), (cap, cap - 1))
        with closing(sqlite3.connect(str(self.path))) as db, db:
            db.executemany(insert, [(seq, message_id(seq), dm, "Private fixture", message_id(seq))
                                    for seq in range(100000, 100450)])
            db.execute(insert, (99999, message_id(99999), "t1", "Older public fixture", message_id(99999)))

        first = self.read("person", part="activity")
        self.assertLessEqual(self.json_size(first), cap)
        self.assertEqual([row["seq"] for row in first["items"]], list(reversed(public_seqs[1:])))
        self.assertEqual(first["next_cursor"], 100451)
        second = self.read("person", part="activity", cursor=first["next_cursor"])
        self.assertEqual([row["seq"] for row in second["items"]], [100450, 99999])
        self.assertIsNone(second["next_cursor"])

    def test_shared_wikis_require_outcome_access_even_when_the_topic_is_shared(self):
        self.note("Working together", author="owner")
        self.note("A second contribution")
        wiki = self.committed(self.command("wiki.create", {"name": "Project notebook", "purpose": "keeps"},
                                           {"topic_id": "t1"}))["wiki_id"]

        def shared():
            return self.read("person_shared", reader="other-reader", person="owner")

        direct = self.store.view("other-reader", "knowledge_wikis", {"topic_id": "t1"})
        self.rejected(direct, "FORBIDDEN")
        restricted = shared()
        self.assertEqual([row["id"] for row in restricted["topics"]], ["t1"])
        self.assertEqual((restricted["wikis"], restricted["totals"]["wikis"]), ([], 0))
        self.assertNotIn(wiki, json.dumps(restricted))

        owned = self.read("person_shared")
        self.assertEqual([row["id"] for row in owned["wikis"]], [wiki])
        self.assertEqual(owned["totals"]["wikis"], 1)
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        member = shared()
        self.assertEqual([row["id"] for row in member["wikis"]], [wiki])
        self.assertEqual(member["totals"]["wikis"], 1)

    def test_shared_topic_counts_dossiers_and_caps_use_only_visible_writing(self):
        root = self.note("A shared dossier")
        self.note("I have a response", author="owner", reply_to=root)
        self.ask("One open Ask", "owner")
        dm = self.dm()
        dm_root = self.note("Private root", topic=dm)
        self.note("Private reply", author="owner", topic=dm, reply_to=dm_root)
        shared = self.read("person_shared")
        self.assertEqual(shared["totals"], {"topics": 1, "outcomes": 1, "wikis": 0, "dossiers": 1})
        self.assertEqual(shared["topics"][0]["id"], "t1")
        self.assertEqual(shared["topics"][0]["wait_counts"]["questions"], 1)
        self.assertEqual(shared["topics"][0]["keeper"]["id"], "owner")
        self.assertEqual(shared["dossiers"][0]["id"], root)
        self.assertNotIn(dm, json.dumps(shared))
        with closing(sqlite3.connect(str(self.path))) as db, db:
            ids = [f"bounded-topic-{i}" for i in range(60)]
            title = "長" * 1000
            db.executemany("INSERT INTO workspaces(id,owner_id,title,purpose,version) VALUES (?,'owner',?,'',1)",
                           [(f"w-{id_}", title) for id_ in ids])
            db.executemany("INSERT INTO topics(id,workspace_id,creator_id,title,version) VALUES (?,?,'owner',?,1)",
                           [(id_, f"w-{id_}", title) for id_ in ids])
            db.executemany("INSERT INTO knowledge_wikis(id,topic_id,workspace_id,name,mode) VALUES (?,?,?,?,'records')",
                           [(f"wiki-{id_}", id_, f"w-{id_}", title) for id_ in ids])
            self.seed_messages(db, [(f"{id_}-{actor}", id_, actor, title,
                                     f"{id_}-owner" if actor == "other-reader" else None, f"op-{id_}-{actor}", 1700)
                                    for id_ in ids for actor in ("owner", "other-reader")])
        shared = self.read("person_shared")
        self.assertEqual(shared["totals"], {"topics": 61, "outcomes": 61, "wikis": 60, "dossiers": 61})
        self.assertTrue(all(0 < len(shared[part]) <= 50 for part in shared["totals"]))
        self.assertLessEqual(self.json_size(shared), LIMITS["summary_utf8_bytes"])
        page = self.read("person", part="activity")
        self.assertTrue(0 < len(page["items"]) < 50)
        self.assertLessEqual(self.json_size(page), LIMITS["summary_utf8_bytes"])
        older = self.read("person", part="activity", cursor=page["next_cursor"])
        self.assertFalse({i["message_id"] for i in page["items"]} & {i["message_id"] for i in older["items"]})
