from __future__ import annotations

import hashlib
import io
import sqlite3
from pathlib import Path
from unittest.mock import patch

from aim_next import cli
from aim_next import store as core
from aim_next.contract import LIMITS
from aim_next.profile import write_profile
from reader_fixture import ReaderCase


class DataSubjectCase(ReaderCase):
    def add_fact(self):
        return self.committed(self.command("knowledge.add", {
            "subject": "Allergies", "words": "The sample is labelled.", "sources": [],
        }, {"topic_id": "t1"}))["fact_id"]

    def post(self, subjects=None, *, actor="owner", parent=None, topic="t1", **extra):
        args = dict(body="A note about the sample.", **extra)
        if subjects is not None:
            args["subjects"] = subjects
        if parent is not None:
            args["reply_to"] = parent
        if actor in ("agent-a", "agent-b") and parent is not None:
            args["reply_without_quote"] = "This comment is about the linked data."
        return self.command("message.post", args, {"topic_id": topic}, actor=actor)

    def about(self, subject, *, actor="owner", topic="t1", **extra):
        return self.store.view(actor, "knowledge_subject_messages", dict(subject, topic_id=topic, **extra))

    def file_counts(self, refs, *, actor="owner", kind="file"):
        return self.store.view(actor, "knowledge_subject_counts",
                               {"topic_id": "t1", "kind": kind, "refs": refs})

    def attach_file(self, ref, **extra):
        data = b"Fixture contents"
        publish = "publish-" + ref
        self.committed(self.command("media.begin", {
            "name": "sample.txt", "content_type": "text/plain", "size_bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "publish_operation_id": publish,
        }, {"media_id": ref}, {"media_revision": 0}))
        self.committed(self.store.publish_media("owner", self.envelope(
            "media.publish", {"media_id": ref}, {}, {"media_revision": 1}, op=publish),
            io.BytesIO(data)))
        return self.committed(self.post(attachments=[{"id": ref}], **extra))["message_id"]

    def item_subject(self):
        self.committed(self.command("pipeline.configure", {"enabled": True}, {"workspace_id": "w1"},
                                    {"pipeline_revision": 0}))
        number = self.committed(self.command("pipeline.item_add", {
            "title": "Fixture item", "sources": [{"note": "Fixture source"}],
        }, {"workspace_id": "w1"}))["number"]
        return {"kind": "item", "ref": number}

    def feed(self, actor="owner"):
        response = self.store.view(actor, "topic_opening", {"topic_id": "t1"})
        self.assertNotIn("error", response, response)
        messages = self.store.view(actor, "topic_messages", {"topic_id": "t1"})
        self.assertNotIn("error", messages, messages)
        return {message["id"]: message for message in messages["items"]}

    def test_wiki_subject_is_frozen_and_rechecks_the_keeper_before_sending(self):
        wiki = self.committed(self.command("wiki.create", {
            "name": "Household", "purpose": "keeps", "keeper_id": "agent-a",
        }, {"topic_id": "t1"}))["wiki_id"]
        page = self.committed(self.command("knowledge.wiki_page_create", {
            "name": "Sam Rivera", "kind": "Person", "allow_duplicate": False, "instructions": "",
            "attachments": [], "photo_ref": None,
        }, {"wiki_id": wiki}))["page_id"]
        subject = {"wiki_id": wiki, "page_id": page}
        saved = self.committed(self.command("draft.save", {
            "source_ref": {"kind": "topic", "id": "t1"}, "topic_id": "t1", "generation": "wiki-draft",
            "body": "Start a travel section.", "addressees": ["agent-a"], "intent": "tell",
            "wiki_subject": subject,
        }, {"draft_id": "wiki-draft"}, {"draft_revision": 0}))
        self.committed(self.prepare("wiki-draft", "t1", revision=saved["draft_revision"],
                                    submission="wiki-submission", send_op="wiki-send"))
        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("wiki.update", {"keeper_id": "agent-b"}, {"wiki_id": wiki},
                                    {"topic_revision": version}))
        before = self.public_state()
        subjects = self.sql("SELECT * FROM message_data_subjects ORDER BY message_id")
        self.assertEqual([row[1:] for row in subjects], [("w1", "wiki", wiki)])
        self.rejected(self.command("message.send", {"submission_id": "wiki-submission"},
                                   {"topic_id": "t1"}, op="wiki-send"), "INVALID_RECIPIENT")
        self.assertEqual(self.public_state(), before)
        self.assertEqual(self.sql("SELECT * FROM message_data_subjects ORDER BY message_id"), subjects)
        self.rejected(self.store.view("outsider", "knowledge_proposed",
                                     {"wiki_id": wiki, "request_page_id": page}), "FORBIDDEN")
        self.rejected(self.store.view("owner", "knowledge_proposed", {
            "wiki_id": wiki, "request_page_id": page, "table": {"page_id": page, "section": "Travel"},
        }), "INVALID_ARGUMENT")

    def test_paginated_messages_and_count_follow_visible_dossiers(self):
        subject = {"kind": "fact", "ref": self.add_fact()}
        root = self.committed(self.post([subject]))["message_id"]
        one = self.committed(self.post([subject], parent=root))["message_id"]
        private = self.committed(self.post([subject], whisper=True, addressees=["agent-b"]))["message_id"]
        visible = [one, root]
        page = self.about(subject, actor="agent-a", limit=1)
        self.assertEqual(page["thread_count"], 1)
        self.assertEqual([item["message_id"] for item in page["items"]], visible[:1])
        rest = self.about(subject, actor="agent-a", limit=1, cursor=page["next_cursor"])
        self.assertEqual([item["message_id"] for item in rest["items"]], visible[1:])
        self.assertIsNone(rest["next_cursor"])
        self.assertEqual(self.about(subject)["thread_count"], 2)
        self.assertEqual(self.feed()[root]["subjects"], [{**subject, "title": "Allergies"}])
        opening = self.store.view("owner", "topic_opening", {"topic_id": "t1"})
        opening_root = next(item for item in opening["feed"]["items"] if item["id"] == root)
        self.assertEqual(opening_root["subjects"], [{**subject, "title": "Allergies"}])
        self.assertNotIn(private, self.feed("agent-a"))

        self.committed(self.command("message.retract", target={"message_id": one}))
        self.assertEqual([item["message_id"] for item in self.about(subject, actor="agent-a")["items"]], [root])
        self.assertNotIn("subjects", self.feed()[one])

    def test_cli_reply_without_a_subject_and_its_descendants_appear_once(self):
        subject = {"kind": "fact", "ref": self.add_fact()}
        root = self.committed(self.post([subject]))["message_id"]
        profile = Path(self.temp.name) / "agent-a.json"
        write_profile(profile, self.path, "test-instance", "agent-a", binding=self.binding)
        out, err = io.StringIO(), io.StringIO()
        self.assertEqual(cli.main([
            "--profile", str(profile), "reply", root, "--without-quote", "Answering the sample question.",
            "The sample went to the lab.",
        ], stdout=out, stderr=err), 0, err.getvalue())
        reply = self.sql("SELECT id FROM messages WHERE reply_to=?", (root,))[0][0]
        self.assertNotIn("subjects", self.feed()[reply])
        nested = self.committed(self.post([subject], parent=reply))["message_id"]
        self.committed(self.post(parent=root, whisper=True, addressees=["agent-b"]))
        self.committed(self.post())

        first = self.about(subject, actor="agent-a", limit=2)
        self.assertEqual(first["thread_count"], 1)
        self.assertEqual([item["message_id"] for item in first["items"]], [nested, reply])
        older = self.about(subject, actor="agent-a", limit=2, cursor=first["next_cursor"])
        self.assertEqual([item["message_id"] for item in older["items"]], [root])
        self.assertIsNone(older["next_cursor"])

    def test_discussion_unread_is_scoped_and_clears_at_the_sighted_revision(self):
        wiki = self.committed(self.command("wiki.create", {
            "name": "Reference", "purpose": "keeps",
        }, {"topic_id": "t1"}))["wiki_id"]
        page = self.committed(self.command("knowledge.wiki_page_create", {
            "name": "Survey", "kind": "Project", "allow_duplicate": False, "instructions": "",
            "attachments": [], "photo_ref": None,
        }, {"wiki_id": wiki}))["page_id"]
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        self.committed(self.command("workspace.member_set", {"actor_id": "agent-b", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": workspace["version"]}))
        self.participation("agent-b", True)
        subject = {"kind": "fact", "ref": self.add_fact()}
        file = {"kind": "file", "ref": "survey-file"}
        self.attach_file(file["ref"])
        self.committed(self.command("knowledge.place", {"page_id": page, "field": "Lab", "section": "Results"},
                                    {"fact_id": subject["ref"]}, {"fact_revision": 1}))
        root = self.committed(self.post([subject, file]))["message_id"]
        reply = self.committed(self.post(actor="agent-a", parent=root))["message_id"]
        self.committed(self.post(parent=root, whisper=True, addressees=["agent-a"]))
        unrelated = self.committed(self.post([subject], actor="agent-a"))["message_id"]
        self.committed(self.post(actor="agent-b", parent=unrelated))

        def summaries():
            def marks(view, args):
                result = self.store.view("owner", view, args)
                self.assertNotIn("error", result, result)
                return result["unread_counts"]

            result = self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})
            return (
                marks("knowledge_wikis", {"topic_id": "t1"}).get(wiki, 0),
                marks("knowledge_wiki_contents", {"wiki_id": wiki}).get(page, 0),
                marks("knowledge_wiki_sections", {"wiki_id": wiki, "page_id": page}).get("Results", 0),
                result["counts"]["knowledge_unread"],
            )

        queries = []
        original = core._connect

        def traced(*args, **kwargs):
            db, lock = original(*args, **kwargs)
            db.set_trace_callback(queries.append)
            return db, lock

        with patch.object(core, "_connect", traced):
            self.assertEqual(summaries(), (1, 1, 1, 1))
            thread = self.about(subject)
            files = self.file_counts([file["ref"]])
        for view, args, ref in (
            ("knowledge_wikis", {"topic_id": "t1"}, wiki),
            ("knowledge_wiki_contents", {"wiki_id": wiki}, page),
            ("knowledge_wiki_sections", {"wiki_id": wiki, "page_id": page}, "Results"),
        ):
            self.assertEqual(self.store.view("owner", view, dict(args, unread_refs=[ref]))["unread_counts"], {ref: 1})
            self.assertEqual(self.store.view("owner", view, dict(args, unread_refs=["other"]))["unread_counts"], {})
        many = {f"page-not-in-window-{index:050d}": 1 for index in range(3000)}
        with patch("aim_next.wiki_frame.contents_unread", return_value={page: 1, **many}):
            result = self.store.view("owner", "knowledge_wiki_contents", {"wiki_id": wiki, "limit": 1})
            self.assertEqual(result["unread_counts"], {page: 1})
        self.assertEqual(thread["message_count"], 5)
        self.assertEqual([item["message_id"] for item in thread["items"] if item["unread"]], [reply])
        self.assertEqual(files["message_counts"], {file["ref"]: 3})
        self.assertEqual(files["unread_counts"], {file["ref"]: 1})
        self.assertEqual(self.about(subject, actor="agent-b")["message_count"], 4)
        plans = [statement for statement in queries if "topic_scope(id) AS" in statement
                 or "SELECT member.ref,count(*) FROM members" in statement]
        self.assertGreaterEqual(len(plans), 6)
        db, _ = original(self.path)
        try:
            for statement in plans:
                plan = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + statement)]
                aliases = {"g", "d", "m", "tag", "seed", "f", "w", "k", "t"}
                scans = [line for line in plan if line.startswith("SCAN ") and line.split()[1] in aliases]
                self.assertEqual(scans, [], plan)
        finally:
            db.close()

        message = self.feed()[reply]
        sighting = {"seq": message["seq"], "from_seq": message["seq"], "seen_revisions": {reply: 2}}

        def settle():
            return self.committed(self.command(
                "topic.read_through", sighting, {"topic_id": "t1"}))["acknowledged"]

        self.assertEqual(settle(), 0)
        self.assertEqual(summaries(), (1, 1, 1, 1))
        sighting["seen_revisions"][reply] = 1
        self.assertEqual(settle(), 1)
        self.assertEqual(summaries(), (0, 0, 0, 0))
        self.assertEqual(self.file_counts([file["ref"]])["unread_counts"], {})
        self.assertEqual(self.about(subject)["message_count"], 5)

        plain_root = self.committed(self.post())["message_id"]
        tagged = self.committed(self.post([subject], actor="agent-a", parent=plain_root))["message_id"]
        late = self.committed(self.post(actor="agent-b", parent=tagged))["message_id"]
        self.assertEqual([item["message_id"] for item in self.about(subject)["items"] if item["unread"]],
                         [late, tagged])
        self.assertEqual(summaries(), (2, 2, 2, 2))

        destination = "t-moved-discussion"
        opening = {"opening_id": "moving-wiki-discussion"}
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": destination, "title": "Moved discussion",
            "participants": ["agent-a", "agent-b"], "body": "", "attachments": [],
        }, opening, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", target=opening, expected={"opening_revision": 1}))
        count = self.about(subject)["message_count"]
        self.committed(self.command("stack.move", {"topic_id": destination}, {"message_id": plain_root},
                                    {"source_topic_id": "t1", "move_revision": 0}))

        moved = self.about(subject)
        self.assertEqual(moved["message_count"], count)
        self.assertEqual(moved["unread_count"], 2)
        unread = [item for item in moved["items"] if item["unread"]]
        self.assertEqual([(item["message_id"], item["topic_id"]) for item in unread],
                         [(late, destination), (tagged, destination)])
        self.assertEqual(summaries(), (2, 2, 2, 2))

        for item in unread:
            self.committed(self.command("topic.read_through", {
                "seq": item["seq"], "from_seq": item["seq"],
                "seen_revisions": {item["message_id"]: item["revision"]},
            }, {"topic_id": destination}))
        self.assertEqual(summaries(), (0, 0, 0, 0))
        self.assertEqual(self.about(subject)["unread_count"], 0)
        self.assertEqual(self.about(subject)["message_count"], count)

    def test_for_you_shows_the_newest_unread_answer_to_each_own_data_question(self):
        wiki = self.committed(self.command("wiki.create", {
            "name": "Reference", "purpose": "keeps",
        }, {"topic_id": "t1"}))["wiki_id"]
        page = self.committed(self.command("knowledge.wiki_page_create", {
            "name": "Survey", "kind": "Project", "allow_duplicate": False, "instructions": "",
            "attachments": [], "photo_ref": None,
        }, {"wiki_id": wiki}))["page_id"]
        fact = {"kind": "fact", "ref": self.add_fact()}
        self.committed(self.command("knowledge.place", {"page_id": page, "field": "Lab", "section": "About"},
                                    {"fact_id": fact["ref"]}, {"fact_revision": 1}))
        self.attach_file("survey-file")
        file = {"kind": "file", "ref": "survey-file"}

        def ask(subject, body, **more):
            return self.committed(self.command("message.post", {"body": body, "subjects": [subject], **more},
                                               {"topic_id": "t1"}))["message_id"]

        def reply(parent, actor="agent-a", **more):
            return self.committed(self.post(parent=parent, actor=actor, **more))["message_id"]

        wiki_question = ask(fact, "When is the survey due?", intent="ask", addressees=["agent-a"])
        file_question = ask(file, "What size is the file?")
        self.participation("other-reader", True)
        old = reply(wiki_question, actor="other-reader")
        new = reply(wiki_question, actor="other-reader")
        file_answer = reply(file_question)
        reply(wiki_question, actor="owner")
        tell = ask(fact, "This is an announcement.", divergence_reason="A separate announcement.")
        reply(tell)
        other = self.committed(self.command("message.post", {
            "body": "When does the session start?", "subjects": [fact], "intent": "ask", "addressees": ["owner"],
            "divergence_reason": "An unrelated reader's question.",
            "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [
                {"actor_id": "owner", "text": "When does the session start?", "options": ["Early", "Late"],
                 "default": "Early", "reason": None},
            ]},
        }, {"topic_id": "t1"}, actor="agent-a"))["message_id"]
        reply(other, actor="agent-a")
        self.participation("agent-b", True)
        hidden = reply(wiki_question, actor="other-reader", whisper=True, addressees=["agent-b"])
        removed = reply(wiki_question, actor="other-reader")
        self.committed(self.command("message.retract", target={"message_id": removed}, actor="other-reader"))

        def answers(**args):
            result = self.store.view("owner", "for_you", {"window": True, **args})
            self.assertNotIn("error", result, result)
            return result

        queries = []
        original = core._connect

        def traced(*args, **kwargs):
            db, lock = original(*args, **kwargs)
            db.set_trace_callback(queries.append)
            return db, lock

        with patch.object(core, "_connect", traced):
            listed = answers()
            self.assertEqual({row[0] for row in self.sql(
                "SELECT message_id FROM message_first_exposures WHERE by='owner' AND message_id IN (?,?)",
                (old, new),
            )}, {new})
            counted = self.store.view("owner", "topic_opening", {"topic_id": "t1"})["feed"]["counts"]
        self.assertEqual(listed["count"], 1)
        self.assertEqual(listed["answer_count"], counted["answer_count"])
        self.assertEqual(listed["answer_count"], 2)
        self.assertEqual([(item["message_id"], item["question_id"], item["label"]) for item in listed["answers"]],
                         [(file_answer, file_question, "sample.txt"), (new, wiki_question, "Survey")])
        self.assertEqual(listed["answers"][0]["excerpt"], "A note about the sample.")
        self.assertNotIn(hidden, [item["message_id"] for item in listed["answers"]])

        with original(self.path)[0] as db:
            checked = [query for query in queries if "ranked_answers AS" in query]
            self.assertGreaterEqual(len(checked), 2)
            for query in checked:
                plan = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + query)]
                aliases = {"g", "d", "m", "q", "tag", "seed", "f", "p", "w", "k", "t", "i", "carrier", "member", "o"}
                self.assertEqual([line for line in plan if line.startswith("SCAN ") and line.split()[1] in aliases],
                                 [], plan)

        for args in ({}, {"answer_cursor": 2**62}):
            included = answers(workspace_ids=["w2", "w1"], **args)
            self.assertEqual(included["answers"], listed["answers"])
            self.assertEqual(included["counts"], {"w1": 1, "w2": 0})
            self.assertEqual(answers(workspace_ids=["w2"], **args)["answer_count"], 0)
        self.assertEqual(answers(dismissed_answers={new: 1})["answer_count"], 1)
        self.assertIn(new, {item["message_id"] for item in self.about(fact)["items"] if item["unread"]})
        message = self.feed()[new]
        self.committed(self.command("topic.read_through", {
            "seq": message["seq"], "from_seq": message["seq"], "seen_revisions": {new: 1},
        }, {"topic_id": "t1"}))
        self.assertEqual([item["message_id"] for item in answers()["answers"]], [file_answer, old])
        self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": file_answer},
                                    {"thumb_revision": 0, "message_revision": 1}))
        self.assertEqual([item["message_id"] for item in answers()["answers"]], [old])

    def test_a_linked_wiki_counts_the_file_discussion_from_its_facts_topic(self):
        other = "t-wiki-source"
        self.committed(self.command("workspace.create", {
            "id": "w-file-source", "title": "Surveys", "team": ["agent-a"],
        }))
        opening = {"opening_id": "file-source"}
        self.committed(self.command("opening.save", {
            "workspace_id": "w-file-source", "topic_id": other, "title": "Field notes",
            "participants": ["agent-a"], "body": "Survey files", "attachments": [],
        }, opening, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", target=opening, expected={"opening_revision": 1}))
        wiki = self.committed(self.command("wiki.create", {
            "name": "Reference", "purpose": "keeps",
        }, {"topic_id": "t1"}))["wiki_id"]
        page = self.committed(self.command("knowledge.page_create", {
            "name": "Harbor", "kind": "Place",
        }, {"topic_id": other}))["page_id"]
        with sqlite3.connect(self.path) as setup:
            setup.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,0)", (wiki, page))

        file = {"kind": "file", "ref": "survey-source"}
        self.attach_file(file["ref"], topic=other)
        fact = self.committed(self.command("knowledge.add", {
            "subject": "Samples", "words": "Labeled and stored.", "sources": [file],
        }, {"topic_id": other}))
        self.committed(self.command("knowledge.place", {"page_id": page, "field": "Sample", "section": "Lab"},
                                    {"fact_id": fact["fact_id"]}, {"fact_revision": 1}))
        root = self.committed(self.command("message.post", {
            "body": "Where are the survey files?",
            "subjects": [file],
        }, {"topic_id": other}))["message_id"]
        reply = self.committed(self.post(actor="agent-a", parent=root, topic=other))["message_id"]
        counts = self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})["counts"]
        self.assertEqual(counts["knowledge_unread"], 1)
        self.assertEqual(counts["answer_count"], 1)
        scope = {"workspace_id": "w1", "window": True}
        answer = self.store.view("owner", "for_you", {**scope, "answer_topic_id": "t1"})
        self.assertEqual([(row["message_id"], row["topic_id"]) for row in answer["answers"]], [(reply, other)])
        for ids in (["w1"], ["w1", "w2"], ["w1", "w-file-source"]):
            selected = dict(window=True, answer_topic_id="t1", workspace_ids=ids)
            for extra in ({}, {"answer_cursor": 2**62}):
                linked = self.store.view("owner", "for_you", {**selected, **extra})
                self.assertEqual((linked["answer_count"], linked["answers"]), (1, answer["answers"]))
        unscoped = dict(window=True, workspace_ids=["w1", "w2"])
        self.assertEqual(self.store.view("owner", "for_you", unscoped)["answers"], [])
        self.assertEqual(self.store.view("owner", "for_you", scope)["answers"], [])
        self.assertEqual(self.store.view("owner", "knowledge_wikis", {"topic_id": "t1"})["unread_counts"], {})

    def test_untagged_descendants_follow_the_current_join_and_visibility(self):
        subject = {"kind": "fact", "ref": self.add_fact()}
        root = self.committed(self.post([subject]))["message_id"]
        joined = self.committed(self.post())["message_id"]
        reply = self.committed(self.post(parent=joined))["message_id"]

        self.committed(self.command("stack.join", {"into": root},
                                    {"message_id": joined}, {"join_revision": 0}))
        result = self.about(subject)
        self.assertEqual(result["thread_count"], 1)
        self.assertEqual([item["message_id"] for item in result["items"]], [reply, joined, root])

        self.committed(self.command("message.edit_open", {"holder": "h-laptop"}, {"message_id": reply}))
        self.assertEqual([item["message_id"] for item in self.about(subject, actor="agent-a")["items"]],
                         [joined, root])
        self.assertEqual([item["message_id"] for item in self.about(subject)["items"]], [reply, joined, root])
        self.committed(self.command("message.edit_close", {"holder": "h-laptop"}, {"message_id": reply}))
        self.committed(self.command("message.retract", target={"message_id": reply}))
        self.assertEqual([item["message_id"] for item in self.about(subject)["items"]], [joined, root])

        self.committed(self.command("stack.join", {"into": None},
                                    {"message_id": joined}, {"join_revision": 1}))
        self.assertEqual([item["message_id"] for item in self.about(subject)["items"]], [root])

    def subject_read_across_hold_deadline(self, *, backward):
        subject = {"kind": "fact", "ref": self.add_fact()}
        root = self.committed(self.post([subject]))["message_id"]
        reply = self.committed(self.post(parent=root))["message_id"]
        self.committed(self.command("message.edit_open", {"holder": "clock-test"}, {"message_id": reply}))
        renewed, = self.sql("SELECT renewed_ms FROM message_edit_sessions WHERE message_id=?", (reply,))[0]
        deadline = renewed + LIMITS["edit_hold_ms"]
        now = deadline if backward else deadline - 1
        before = self.sql("SELECT value FROM metadata WHERE key='commit_seq'")
        seen = []
        read_subject = self.store._view_knowledge_subject_messages

        def read(db, actor, args):
            answer = read_subject(db, actor, args)
            seen.append([row["message_id"] for row in answer["items"]])
            return answer

        def move_clock():
            nonlocal now
            self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='commit_seq'"), before)
            now += -1 if backward else 1

        with (patch("aim_next.delivery._now_ms", side_effect=lambda: now),
              patch.object(self.store, "_view_knowledge_subject_messages", side_effect=read)):
            answer = self.store._view("agent-a", "knowledge_subject_messages",
                                      dict(subject, topic_id="t1", limit=1), between=move_clock)
        self.assertNotIn("error", answer, answer)
        first, final = (reply, root) if backward else (root, reply)
        self.assertEqual(seen, [[first], [final]])
        self.assertEqual([row["message_id"] for row in answer["items"]], [final])
        self.assertEqual(self.sql("SELECT message_id FROM message_exposures WHERE actor_id='agent-a' "
                                  "AND message_id IN (?,?)", (root, reply)), [(final,)])

    def test_lapsed_hold_adds_an_omitted_subject_message_before_exposure(self):
        self.subject_read_across_hold_deadline(backward=False)

    def test_backward_clock_step_omits_a_held_subject_message_before_exposure(self):
        self.subject_read_across_hold_deadline(backward=True)

    def test_keeper_reads_the_page_and_wiki_names_and_ids_in_the_cli(self):
        wiki = self.committed(self.command("wiki.create", {
            "name": "Household", "purpose": "keeps", "keeper_id": "agent-a",
        }, {"topic_id": "t1"}))["wiki_id"]
        page = self.committed(self.command("knowledge.wiki_page_create", {
            "name": "Sam Rivera", "kind": "Person", "allow_duplicate": False, "instructions": "",
            "attachments": [], "photo_ref": None,
        }, {"wiki_id": wiki}))["page_id"]
        message = self.committed(self.post([{"kind": "page", "ref": page}, {"kind": "wiki", "ref": wiki}],
                                           intent="tell", addressees=["agent-a"]))["message_id"]
        self.participation("other-reader", True)
        printed = "  (about page Sam Rivera %s, in wiki Household %s)\n" % (page, wiki)
        for actor in ("agent-a", "other-reader"):
            profile = Path(self.temp.name) / (actor + ".json")
            write_profile(profile, self.path, "test-instance", actor, binding=self.binding)
            out, err = io.StringIO(), io.StringIO()
            self.assertEqual(cli.main(["--profile", str(profile), "read", "t1"], stdout=out, stderr=err),
                             0, err.getvalue())
            self.assertIn(message, out.getvalue())
            self.assertEqual(printed in out.getvalue(), actor == "agent-a")
            if actor == "other-reader":
                self.assertNotIn(page, out.getvalue())
                self.assertNotIn(wiki, out.getvalue())

    def test_topic_participant_without_workspace_access_cannot_post_or_see_fact_subject(self):
        subject = {"kind": "fact", "ref": self.add_fact()}
        root = self.committed(self.post([subject, self.item_subject()]))["message_id"]
        self.participation("other-reader", True)
        self.assertNotIn("subjects", self.feed("other-reader")[root])
        before = self.public_state()
        for target in (subject, {"kind": "fact", "ref": "unknown"}):
            self.rejected(self.about(target, actor="other-reader"), "FORBIDDEN")
            self.rejected(self.post([target], actor="other-reader", parent=root), "FORBIDDEN")
        self.assertEqual(self.public_state(), before)

    def test_prepared_fact_reply_keeps_its_own_draft_and_subject(self):
        fact = self.add_fact()
        source = {"kind": "fact", "id": fact}
        self.committed(self.command("draft.save", {
            "source_ref": source, "topic_id": "t1", "generation": "data-generation", "body": "About the sample",
        }, {"draft_id": "data-draft"}, {"draft_revision": 0}))
        view = self.store.view("owner", "editor_state", {"source_ref": source, "topic_id": "t1"})
        self.assertEqual(view["draft"]["body"], "About the sample")
        ordinary = self.store.view("owner", "editor_state", {"source_ref": {"kind": "topic", "id": "t1"}, "topic_id": "t1"})
        self.assertIsNone(ordinary["draft"])
        self.committed(self.command("submission.prepare", {
            "draft_id": "data-draft", "submission_id": "data-frozen", "send_operation_id": "data-send",
        }, {"topic_id": "t1"}, {"draft_revision": 1}))
        envelope = self.envelope("message.send", {"topic_id": "t1"}, {"submission_id": "data-frozen"}, op="data-send")
        result = self.committed(self.store.command("owner", envelope))
        self.assertEqual(self.committed(self.store.command("owner", envelope)), result)
        message = self.feed()[result["message_id"]]
        subject = {"kind": "fact", "ref": fact}
        self.assertEqual(message["subjects"], [{**subject, "title": "Allergies"}])
        self.assertEqual(self.about(subject)["thread_count"], 1)

    def test_data_draft_rejects_the_topic_composers_wiki_page_subject(self):
        fact = self.add_fact()
        self.rejected(self.command("draft.save", {
            "source_ref": {"kind": "fact", "id": fact}, "topic_id": "t1",
            "generation": "data-generation", "body": "About the sample",
            "wiki_subject": {"wiki_id": "wiki-fixture", "page_id": "page-fixture"},
        }, {"draft_id": "mixed-data-draft"}, {"draft_revision": 0}), "INVALID_ARGUMENT")

    def test_mixed_subjects_use_their_own_indexes_and_share_the_cap(self):
        page = self.committed(self.command("knowledge.page_create", {"name": "Sam Rivera", "kind": "Person"},
                                           {"topic_id": "t1"}))["page_id"]
        wiki = self.committed(self.command("wiki.create", {"name": "Reference", "purpose": "keeps"},
                                          {"topic_id": "t1"}))["wiki_id"]
        fact = self.add_fact()
        self.committed(self.command("knowledge.place", {"page_id": page, "field": "Allergy Notes", "section": "Health"},
                                    {"fact_id": fact}, {"fact_revision": 1}))
        subjects = [self.item_subject(), {"kind": "page", "ref": page},
                    {"kind": "wiki", "ref": wiki}, {"kind": "fact", "ref": fact}]
        self.rejected(self.post(subjects * 5), "INVALID_ARGUMENT")
        message = self.committed(self.post(subjects))["message_id"]
        self.assertEqual(self.sql("SELECT kind FROM message_subjects WHERE message_id=?", (message,)), [("item",)])
        self.assertEqual(self.sql("SELECT kind FROM message_data_subjects WHERE message_id=?", (message,)),
                         [("fact",), ("page",), ("wiki",)])
        self.assertCountEqual(self.feed()[message]["subjects"], [
            subjects[0], {**subjects[1], "title": "Sam Rivera"},
            {**subjects[2], "title": "Reference"},
            {**subjects[3], "title": "Allergies", "page": "Sam Rivera", "field": "Allergy Notes"},
        ])

    def test_move_keeps_fact_discussion_and_projects_its_chip_only_in_the_origin(self):
        other = "t-other"
        opening = {"opening_id": "opening-other"}
        self.committed(self.command("opening.save", {"workspace_id": "w1", "topic_id": other, "title": "Other",
                                                    "participants": [], "body": "", "attachments": []},
                                    opening, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", target=opening, expected={"opening_revision": 1}))
        subject = {"kind": "fact", "ref": self.add_fact()}
        self.rejected(self.post([subject], topic=other), "FORBIDDEN")
        message = self.committed(self.post([subject]))["message_id"]

        def move(source, destination, revision):
            return self.committed(self.command("stack.move", {"topic_id": destination}, {"message_id": message},
                                               {"source_topic_id": source, "move_revision": revision}))

        move("t1", other, 0)
        row = self.store.view("owner", "topic_messages", {"topic_id": other, "message_ids": [message]})["items"][0]
        self.assertNotIn("subjects", row)
        discussion = self.about(subject)
        self.assertEqual(discussion["thread_count"], 1)
        self.assertEqual([(item["message_id"], item["topic_id"]) for item in discussion["items"]],
                         [(message, other)])
        self.assertEqual(self.sql("SELECT ref FROM message_data_subjects WHERE message_id=?", (message,)),
                         [(subject["ref"],)])
        move(other, "t1", 1)
        self.assertEqual(self.feed()[message]["subjects"], [{**subject, "title": "Allergies"}])
        self.assertEqual(self.about(subject)["thread_count"], 1)

    def test_file_subject_rechecks_its_carrier_for_each_reader(self):
        carrier = self.attach_file("sample-file", whisper=True, addressees=["agent-b"])
        subject = {"kind": "file", "ref": "sample-file"}
        public = self.committed(self.post([subject]))["message_id"]
        self.assertEqual(self.feed("agent-b")[public]["subjects"], [{**subject, "title": "sample.txt"}])
        self.assertNotIn("subjects", self.feed("agent-a")[public])
        self.rejected(self.about(subject, actor="agent-a"), "FORBIDDEN")
        self.rejected(self.post([subject], actor="agent-a"), "FORBIDDEN")
        self.committed(self.command("message.retract", target={"message_id": carrier}))
        self.rejected(self.about(subject), "FORBIDDEN")
        self.assertNotIn("subjects", self.feed()[public])

    def test_file_counts_follow_joins_and_recheck_file_and_message_visibility(self):
        other_topic = "t-other-file"
        opening = {"opening_id": "opening-other-file"}
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": other_topic, "title": "Other files",
            "participants": [], "body": "", "attachments": [],
        }, opening, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", target=opening, expected={"opening_revision": 1}))
        self.attach_file("other-file", topic=other_topic)
        self.assertEqual(self.about({"kind": "file", "ref": "other-file"}, topic=other_topic)["thread_count"], 0)
        self.attach_file("public-file")
        self.attach_file("shared-file")
        self.attach_file("quiet-file")
        carrier = self.attach_file("private-file", whisper=True, addressees=["agent-b"])
        public = {"kind": "file", "ref": "public-file"}
        shared = {"kind": "file", "ref": "shared-file"}
        private = {"kind": "file", "ref": "private-file"}
        root = self.committed(self.post([public, shared]))["message_id"]
        merged = self.committed(self.post([public]))["message_id"]
        self.committed(self.post([public], parent=root))
        self.committed(self.post([public, private], whisper=True, addressees=["agent-b"]))
        refs = ["public-file", "shared-file", "quiet-file", "private-file", "other-file", "unknown-file", "public-file"]

        self.assertEqual(self.file_counts(refs, actor="agent-a")["counts"],
                         {"public-file": 2, "shared-file": 1, "quiet-file": 0})
        self.committed(self.command("stack.join", {"into": root}, {"message_id": merged}, {"join_revision": 0}))
        for reader, expected in (("agent-a", {"public-file": 1, "shared-file": 1, "quiet-file": 0}),
                                 ("agent-b", {"public-file": 2, "shared-file": 1, "quiet-file": 0,
                                              "private-file": 1})):
            counts = self.file_counts(refs, actor=reader)["counts"]
            self.assertEqual(counts, expected)
            for ref, count in counts.items():
                self.assertEqual(self.about({"kind": "file", "ref": ref}, actor=reader)["thread_count"], count)
        self.rejected(self.file_counts(refs, actor="outsider"), "FORBIDDEN")
        self.committed(self.command("message.retract", target={"message_id": carrier}))
        self.assertNotIn("private-file", self.file_counts(refs, actor="agent-b")["counts"])

    def test_one_panel_count_uses_bounded_indexed_subject_and_carrier_reads(self):
        refs = ["panel-file-%d" % i for i in range(50)]
        for ref in refs:
            self.attach_file(ref)
        for ref in refs[::10]:
            self.committed(self.post([{"kind": "file", "ref": ref}]))
        self.assertEqual(self.file_counts([])["counts"], {})
        for malformed in (refs + [refs[0]], "file", [None], [""]):
            self.rejected(self.file_counts(malformed), "INVALID_ARGUMENT")
        self.rejected(self.file_counts(refs, kind="fact"), "INVALID_ARGUMENT")

        traced = []
        original = core._connect

        def connect(*args, **kwargs):
            db, lock = original(*args, **kwargs)
            db.set_trace_callback(traced.append)
            return db, lock

        with patch.object(core, "_connect", connect):
            self.assertEqual(self.file_counts(refs)["counts"],
                             {ref: int(i % 10 == 0) for i, ref in enumerate(refs)})
            self.assertTrue(any("ancestors(ref,id,parent)" in sql for sql in traced), traced)
            self.assertTrue(any("FROM message_file_carriers carrier" in sql for sql in traced), traced)
            opening_start = len(traced)
            self.assertNotIn("error", self.store.view("owner", "topic_opening", {"topic_id": "t1"}))
        counts = [sql for sql in traced[:opening_start] if "ancestors(ref,id,parent)" in sql]
        carriers = [sql for sql in traced[:opening_start] if "FROM message_file_carriers carrier" in sql]
        self.assertEqual(len(counts), 1)
        self.assertEqual(len(carriers), 1)
        self.assertFalse(any("ancestors(ref,id,parent)" in sql for sql in traced[opening_start:]))
        db, _ = original(self.path)
        try:
            count_plan = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + counts[0])]
            carrier_plan = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + carriers[0])]
            self.assertTrue(any("SEARCH s USING COVERING INDEX message_data_subject_ref" in step
                                and "workspace_id=? AND kind=? AND ref=?" in step
                                for step in count_plan), count_plan)
            self.assertTrue(any("SEARCH carrier USING" in step and "media_id=?" in step
                                for step in carrier_plan), carrier_plan)
        finally:
            db.close()

    def test_fact_panel_helper_reuses_the_same_visible_root_count(self):
        from aim_next.data_subjects import fact_thread_counts

        fact = self.add_fact()
        quiet = self.add_fact()
        subject = {"kind": "fact", "ref": fact}
        root = self.committed(self.post([subject]))["message_id"]
        joined = self.committed(self.post([subject]))["message_id"]
        self.committed(self.command("stack.join", {"into": root}, {"message_id": joined}, {"join_revision": 0}))
        self.committed(self.post([subject], whisper=True, addressees=["agent-b"]))
        db, _ = core._connect(self.path)
        try:
            for reader in ("agent-a", "agent-b"):
                counts = fact_thread_counts(db, reader, "w1", [fact, quiet])
                self.assertEqual(counts, {fact: self.about(subject, actor=reader)["thread_count"]})
        finally:
            db.close()

    def test_opening_and_reverse_subject_queries_probe_their_indexes(self):
        subject = {"kind": "fact", "ref": self.add_fact()}
        self.committed(self.post([subject]))
        traced = []
        original = core._connect

        def connect(*args, **kwargs):
            db, lock = original(*args, **kwargs)
            db.set_trace_callback(traced.append)
            return db, lock

        with patch.object(core, "_connect", connect):
            self.assertNotIn("error", self.store.view("owner", "topic_opening", {"topic_id": "t1"}))
            self.assertEqual(self.about(subject)["thread_count"], 1)
            self.assertNotIn("error", self.about(subject, cursor="m-ffffffffffffffffffffffffffffffff"))
        front = [sql for sql in traced if " AS pipeline_subjects" in sql]
        reverse = [sql for sql in traced if "INDEXED BY message_data_subject_ref" in sql]
        self.assertTrue(front and reverse)
        db, _ = original(self.path)
        try:
            for sql in front:
                steps = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + sql)]
                self.assertTrue(any("SEARCH data USING" in step and "(message_id=?)" in step for step in steps), steps)
                self.assertTrue(any("SEARCH s USING" in step and "(message_id=?)" in step for step in steps), steps)
                self.assertFalse(any("SCAN data" in step or "SCAN s " in step or "AUTOMATIC " in step
                                     or "MATERIALIZE active_message_subjects" in step for step in steps), steps)
            for sql in reverse:
                steps = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + sql)]
                self.assertTrue(any("SEARCH s USING COVERING INDEX message_data_subject_ref" in step for step in steps),
                                steps)
                tables = {"s", "m", "tag", "seed", "g", "d", "f", "t", "w"}
                self.assertFalse(any(step.startswith("SCAN ") and step.split()[1] in tables
                                     for step in steps), steps)
                if sql.lstrip().startswith("WITH RECURSIVE members"):
                    self.assertTrue(any("SEARCH m USING INDEX stack_replies" in step
                                        or "SEARCH m USING INDEX message_reply_links" in step for step in steps), steps)
                    self.assertTrue(any("SEARCH a USING INDEX stack_joins" in step for step in steps), steps)
                    self.assertFalse(any(step.startswith("SCAN ") and step.split()[1] not in {"p", "member"}
                                         for step in steps), steps)
        finally:
            db.close()
