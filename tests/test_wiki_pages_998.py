from __future__ import annotations

import json
import shlex
import sqlite3
from unittest.mock import patch

from aim_next import knowledge_pages
from aim_next.invite import name_key
from aim_next.knowledge_pages import DUPLICATE_FACTS, PAGE_VALUES
from reader_fixture import ReaderCase
from test_agent_verbs import AgentVerbCase
import test_media


class WikiPageCase(ReaderCase):
    begin = test_media.MediaCase.begin
    publish = test_media.MediaCase.publish
    ready = test_media.MediaCase.ready

    def page(self, name="Sam Rivera", kind="Person", topic="t1", actor="owner", op=None):
        return self.command("knowledge.page_create", {"name": name, "kind": kind},
                            {"topic_id": topic}, actor=actor, op=op)

    def fact(self, words, topic="t1", sources=()):
        receipt = self.command("knowledge.add", {"subject": "Observation", "words": words, "sources": list(sources)},
                               {"topic_id": topic})
        return self.committed(receipt)["fact_id"]

    def place(self, fact, page, revision=1, *, actor="owner", op=None, **overrides):
        args = {"page_id": page, "field": "Allergies", "section": "Health", **overrides}
        return self.command("knowledge.place", args, {"fact_id": fact}, {"fact_revision": revision},
                            actor=actor, op=op)

    def topic(self, workspace_id, topic_id):
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES (?,?,?,'owner',1)",
                       (topic_id, workspace_id, topic_id))

    def show(self, page, **args):
        return self.store.view("owner", "knowledge_page", {"page_id": page, **args})

    def facts_by_source(self, page, source, actor="agent-b", **args):
        return self.store.view(actor, "knowledge_page_source_facts", {"page_id": page, **source, **args})

    def test_place_and_move_keeps_fact_identity_and_many_values(self):
        first = self.committed(self.page())["page_id"]
        second = self.committed(self.page("Alex Rivera"))["page_id"]
        tree, pollen = self.fact("Sam is allergic to walnuts."), self.fact("Sam is allergic to pollen.")
        placed = self.place(tree, first, value="Walnuts", op="place-tree")
        self.assertEqual(placed, self.place(tree, first, value="Walnuts", op="place-tree"))
        self.assertEqual(self.committed(placed)["fact_revision"], 2)
        self.committed(self.place(pollen, first, field="allergies", value="Pollen"))
        values = self.show(first)
        self.assertEqual(values["page"]["name"], "Sam Rivera")
        self.assertCountEqual([(row["fact_id"], row["field"], row["value"]) for row in values["items"]],
                              [(tree, "Allergies", "Walnuts"), (pollen, "Allergies", "Pollen")])
        one = self.show(first, limit=1)
        two = self.show(first, limit=1, cursor=one["next_cursor"])
        self.assertCountEqual([one["items"][0]["fact_id"], two["items"][0]["fact_id"]], [tree, pollen])
        self.assertIsNone(two["next_cursor"])
        self.rejected(self.place(tree, second, 1), "REVISION_CONFLICT")
        moved = self.committed(self.place(tree, second, 2, section="Food", op="move-tree"))
        self.assertEqual((moved["fact_id"], moved["fact_revision"]), (tree, 3))
        self.assertFalse(self.committed(self.place(tree, second, 3, section="Food"))["changed"])
        self.assertEqual([row["fact_id"] for row in self.show(first)["items"]], [pollen])
        self.assertEqual(self.show(second)["items"][0]["value"], "Walnuts")
        self.assertEqual(self.sql("SELECT ref FROM search_documents WHERE source='knowledge' AND source_id=?", (tree,)),
                         [(second,)])
        detail = self.sql("SELECT detail FROM knowledge_history WHERE operation_id='move-tree'")[0][0]
        self.assertEqual(json.loads(detail)["before"]["page_id"], first)

    def test_sources_are_opt_in_and_only_readable_current_uses_are_counted(self):
        page = self.committed(self.page())["page_id"]
        whisper = self.committed(self.command("message.post", {
            "body": "Private material.", "addressees": ["agent-a"], "whisper": True,
        }, {"topic_id": "t1"}))["message_id"]
        private = {"kind": "message", "ref": whisper, "label": "Private label"}
        public = {"kind": "url", "ref": "https://example.test/public"}
        other = {"kind": "url", "ref": "https://example.test/zoology"}
        first = self.fact("First observation", sources=[private, public])
        self.committed(self.place(first, page))
        named_public = dict(public, label="Field guide")
        self.committed(self.place(self.fact("Second observation", sources=[named_public, other]), page))
        hidden = self.fact("Only private evidence", sources=[private])
        self.committed(self.place(hidden, page))
        retired = self.fact("Former observation", sources=[public])
        self.committed(self.place(retired, page))
        self.committed(self.command("knowledge.retire", target={"fact_id": retired},
                                    expected={"fact_revision": 2}))
        self.assertTrue(all("source" not in row for row in self.show(page)["items"]))
        evidence = self.store.view("agent-b", "knowledge_page", {"page_id": page, "sources": True})
        by_fact = {row["fact_id"]: row["source"] for row in evidence["items"]}
        self.assertEqual(by_fact[first]["ref"], public["ref"])
        self.assertIsNone(by_fact[hidden])
        owner_sources = {row["fact_id"]: row["source"] for row in self.show(page, sources=True)["items"]}
        self.assertEqual(owner_sources[first]["ref"], whisper)

        def sources(actor, **args):
            answer = self.store.view(actor, "knowledge_page_sources", {"page_id": page, **args})
            self.assertNotIn("error", answer, answer)
            return answer

        first_page = sources("agent-b", limit=1)
        cited, = first_page["items"]
        self.assertEqual((cited["ref"], cited["label"], cited["count"]), (public["ref"], "Field guide", 2))
        second_page = sources("agent-b", limit=1, cursor=first_page["next_cursor"])
        self.assertEqual([(row["ref"], row["count"]) for row in second_page["items"]], [(other["ref"], 1)])
        self.assertIsNone(second_page["next_cursor"])
        self.assertEqual([(row["ref"], row["count"]) for row in sources("owner")["items"]],
                         [(whisper, 2), (public["ref"], 2), (other["ref"], 1)])
        self.rejected(self.store.view("outsider", "knowledge_page_sources", {"page_id": page}), "FORBIDDEN")
        self.rejected(self.show(page, sources=1), "INVALID_ARGUMENT")

    def test_cited_documents_group_readable_attachments_and_allow_scoped_fact_paging(self):
        page = self.committed(self.page())["page_id"]
        other_page = self.committed(self.page("Other page"))["page_id"]
        for media_id, data in (("first-file", b"first"), ("second-file", b"second"),
                               ("removed-file", b"removed"), ("private-file", b"private")):
            self.ready(media_id, data)
        message_id = self.send("Two reports and a former report", attachments=[
            {"id": "first-file"}, {"id": "second-file"}, {"id": "removed-file"},
        ])["id"]
        whisper_id = self.committed(self.command("message.post", {
            "body": "Private source", "whisper": True, "addressees": ["agent-a"],
            "attachments": [{"id": "private-file"}],
        }, {"topic_id": "t1"}))["message_id"]
        message = {"kind": "message", "ref": message_id}
        file = {"kind": "file", "ref": "first-file"}
        removed_file = {"kind": "file", "ref": "removed-file"}
        private_message = {"kind": "message", "ref": whisper_id}
        private_file = {"kind": "file", "ref": "private-file"}
        first = self.fact("First report", sources=[message, file, removed_file])
        second = self.fact("Second report", sources=[message, private_message, private_file])
        self.committed(self.place(first, page))
        self.committed(self.place(second, page))
        self.committed(self.place(self.fact("On another Wiki page", sources=[message]), other_page))
        self.sql("INSERT INTO attachment_removals VALUES (?,'owner',1,'remove-fixture-report')", ("removed-file",))

        listed = self.store.view("agent-b", "knowledge_page_sources", {"page_id": page})
        direct, group = listed["items"]
        self.assertEqual((direct["kind"], direct["ref"], direct["count"]), ("file", "first-file", 1))
        self.assertEqual((direct["name"], direct["content_type"], direct["size_bytes"]), ("fixture.txt", "text/plain", 5))
        self.assertEqual((group["kind"], group["ref"], group["count"], group["attachment_count"]),
                         ("message", message_id, 2, 2))
        self.assertEqual(group["attachments"], [
            dict(media_id="first-file", name="fixture.txt", content_type="text/plain", size_bytes=5),
            dict(media_id="second-file", name="fixture.txt", content_type="text/plain", size_bytes=6),
        ])
        owned = self.store.view("owner", "knowledge_page_sources", {"page_id": page})
        by_ref = {item["ref"]: item for item in owned["items"]}
        self.assertEqual(by_ref[whisper_id]["attachment_count"], 1)
        self.assertNotIn("removed-file", by_ref)

        for _ in range(2):
            a = self.facts_by_source(page, message, limit=1, cursor=None)
            self.assertEqual(a, self.facts_by_source(page, message, limit=1))
            b = self.facts_by_source(page, message, limit=1, cursor=a["next_cursor"])
            self.assertCountEqual([a["items"][0]["fact_id"], b["items"][0]["fact_id"]], [first, second])
            self.assertIsNone(b["next_cursor"])
        attached = self.facts_by_source(page, file)
        self.assertEqual([row["fact_id"] for row in attached["items"]], [first])
        for unreadable in (private_message, private_file, removed_file):
            self.assertEqual(self.facts_by_source(page, unreadable),
                             dict(instance_id="test-instance", page_id=page, items=[], next_cursor=None))
        self.rejected(self.facts_by_source(page, message, actor="outsider"), "FORBIDDEN")

    def test_documents_are_ranked_by_readable_fact_count_and_name(self):
        page = self.committed(self.page())["page_id"]
        for media_id in ("permit-file", "attachment-one", "attachment-two", "private-document"):
            self.ready(media_id, b"file")
        self.send("Permit", attachments=[{"id": "permit-file"}])
        bundle = self.send("Reports", attachments=[{"id": "attachment-one"}, {"id": "attachment-two"}])["id"]
        private = self.committed(self.command("message.post", {
            "body": "Private document", "whisper": True, "addressees": ["agent-a"],
            "attachments": [{"id": "private-document"}],
        }, {"topic_id": "t1"}))["message_id"]
        note = self.committed(self.memory("alpha-doc-notebook", title="Alpha notes"))["item_id"]
        report = {"kind": "message", "ref": bundle, "label": "Two reports"}
        permit = {"kind": "file", "ref": "permit-file", "label": "City permit"}
        refs = [report, permit, {"kind": "page", "ref": note}, {"kind": "message", "ref": private},
                {"kind": "url", "ref": "https://example.test"}]
        self.committed(self.place(self.fact("First observation", sources=refs), page))
        self.committed(self.place(self.fact("Second observation", sources=[report]), page))

        def documents(**arguments):
            answer = self.store.view("agent-b", "knowledge_page_sources", {
                "page_id": page, "documents": True, **arguments,
            })
            self.assertNotIn("error", answer, answer)
            return answer

        first = documents(limit=1)
        self.assertEqual(first["document_count"], 3)
        group, = first["items"]
        self.assertEqual((group["document_name"], group["count"], group["attachment_count"], group["topic_id"]),
                         ("Two reports", 2, 2, "t1"))
        self.assertEqual(group["source_ref"], {"kind": "message", "id": bundle})
        rest = documents(limit=2, cursor=first["next_cursor"])
        self.assertEqual([item["document_name"] for item in rest["items"]], ["Alpha notes", "City permit"])
        self.assertIsNone(rest["next_cursor"])
        permit_doc = rest["items"][1]
        self.assertEqual(permit_doc["source_ref"]["kind"], "message")
        self.assertEqual(permit_doc["topic_id"], "t1")

        self.sql("UPDATE knowledge_sources SET label=? WHERE ref=?", ("ß" * 500, bundle))
        first = documents(limit=1)
        self.assertEqual(first["next_cursor"][1], "ß" * 500)
        self.assertEqual(len(documents(limit=2, cursor=first["next_cursor"])["items"]), 2)

        self.sql("INSERT INTO attachment_removals VALUES (?,'owner',1,'remove-one')", ("attachment-one",))
        group, = documents(limit=1)["items"]
        self.assertEqual(group["attachment_count"], 1)
        self.sql("INSERT INTO attachment_removals VALUES (?,'owner',2,'remove-two')", ("attachment-two",))
        without_group = documents()
        self.assertEqual(without_group["document_count"], 2)
        self.assertEqual([item["document_name"] for item in without_group["items"]], ["Alpha notes", "City permit"])

    def test_facts_by_source_can_continue_after_an_empty_index_window(self):
        page = self.committed(self.page())["page_id"]
        source = {"kind": "url", "ref": "https://example.test/report"}
        for name in ("A", "B", "C"):
            self.committed(self.place(self.fact("Earlier section"), page, section=name))
        match = self.fact("Matching report", sources=[source])
        self.committed(self.place(match, page, section="D"))
        with patch.object(knowledge_pages, "SOURCE_FACT_WINDOW_MIN", 2):
            first = self.facts_by_source(page, source, limit=1)
            self.assertEqual(first["items"], [])
            self.assertIsNotNone(first["next_cursor"])
            second = self.facts_by_source(page, source, limit=1, cursor=first["next_cursor"])
        self.assertEqual([row["fact_id"] for row in second["items"]], [match])
        self.assertIsNone(second["next_cursor"])
        self.rejected(self.facts_by_source(page, source, cursor=[1, 2]), "INVALID_ARGUMENT")

    def test_a_draft_source_revision_does_not_increase_the_readable_usage(self):
        page = self.committed(self.page())["page_id"]
        note = "evidence-notebook"
        self.committed(self.memory(note, actor="owner", draft=True))
        self.committed(self.memory(note, actor="owner", revision=1, draft=False))
        self.committed(self.memory(note, actor="owner", revision=2, draft=False))
        cited_facts = []
        for revision, label in [(1, "Draft label"), (2, "Field notebook"), (3, "")]:
            source = {"kind": "page", "ref": note, "label": label}
            fact = self.fact("From Notebook revision %d" % revision, sources=[source])
            cited_facts.append(fact)
            self.committed(self.place(fact, page))
            # Existing Notes citations can pin an exact revision of a Notebook.
            with sqlite3.connect(self.path) as db:
                db.execute("UPDATE knowledge_sources SET revision=? WHERE fact_id=?", (revision, fact))
        result = self.store.view("agent-b", "knowledge_page_sources", {"page_id": page})
        item, = result["items"]
        self.assertEqual((item["ref"], item["revision"], item["count"], item["label"]),
                         (note, 3, 2, "Field notebook"))
        result = self.store.view("owner", "knowledge_page_sources", {"page_id": page})
        item, = result["items"]
        self.assertEqual((item["ref"], item["count"], item["label"]), (note, 3, "Field notebook"))
        visible = self.facts_by_source(page, {"kind": "page", "ref": note})
        self.assertCountEqual([row["fact_id"] for row in visible["items"]], cited_facts[1:])

    def test_one_value_replacement_survives_page_retirement(self):
        page = self.committed(self.page())["page_id"]
        old, new = self.fact("Old address in Auburn."), self.fact("New address in Bend.")
        self.committed(self.place(old, page, field="Address", cardinality="one"))
        self.committed(self.place(new, page, field="ADDRESS", section="About", op="replace-value"))
        self.assertEqual([row["fact_id"] for row in self.show(page)["items"]], [new])
        page_target = {"page_id": page}
        self.committed(self.command("knowledge.page_retire", {}, page_target))
        self.assertFalse(self.committed(self.command("knowledge.page_retire", {}, page_target))["changed"])
        self.assertEqual(self.show(page)["page"]["state"], "retired")
        self.assertEqual({row["fact_id"]: row["state"] for row in self.show(page, history=True)["items"]},
                         {old: "superseded", new: "current"})
        self.assertEqual(self.sql("SELECT act,target_revision FROM knowledge_history "
                                  "WHERE target_id=? AND operation_id='replace-value'", (old,)),
                         [("superseded", 3)])
        self.assertEqual(self.store.view("owner", "knowledge_fact", {"fact_id": old})["fact"]["replaced_by"]["fact_id"],
                         new)
        self.assertEqual(self.sql("SELECT source_id FROM search_documents WHERE source='knowledge_page'"), [])
        self.rejected(self.place(new, page, 2, field="Other"), "PAGE_STATE")

    def test_correcting_a_placed_fact_keeps_its_field_and_history(self):
        page = self.committed(self.page())["page_id"]
        old = self.fact("Old address in Auburn.")
        self.committed(self.place(old, page, field="Address", cardinality="one", value="Auburn"))
        args = {"subject": "Address", "words": "The current address is in Bend.", "sources": []}
        target, expected = {"fact_id": old}, {"fact_revision": 2}
        corrected = self.command("knowledge.supersede", args, target, expected, op="correct-address")
        new = self.committed(corrected)["fact_id"]
        self.assertEqual(self.command("knowledge.supersede", args, target, expected, op="correct-address"), corrected)
        self.assertEqual([(row["fact_id"], row["field"], row["section"], row["words"], row["value"])
                          for row in self.show(page)["items"]],
                         [(new, "Address", "Health", "The current address is in Bend.", None)])
        history = {row["fact_id"]: row for row in self.show(page, history=True)["items"]}
        self.assertEqual((history[old]["state"], history[old]["value"], history[old]["superseded_by"]),
                         ("superseded", "Auburn", new))
        self.assertEqual(self.sql("SELECT source_id,ref FROM search_documents WHERE source='knowledge'"), [(new, page)])
        self.assertEqual(self.store.view("owner", "knowledge_fact", {"fact_id": new})["fact"]["supersedes"]["fact_id"],
                         old)

    def test_correcting_a_disputed_fact_cannot_displace_a_newer_one_value_fact(self):
        page = self.committed(self.page())["page_id"]
        disputed = self.fact("An earlier address in Auburn.")
        self.committed(self.place(disputed, page, field="Address", cardinality="one"))
        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": disputed}, {"fact_revision": 2}))
        current = self.fact("The house is in Bend.")
        self.committed(self.place(current, page, field="Address"))
        correction = {"subject": "Address", "words": "The corrected address is Eugene.", "sources": []}
        self.rejected(self.command("knowledge.supersede", correction, {"fact_id": disputed}, {"fact_revision": 3}),
                      "FIELD_OCCUPIED")
        self.assertEqual([(row["fact_id"], row["fact_revision"]) for row in self.show(page)["items"]], [(current, 2)])
        self.assertEqual(self.sql("SELECT state,revision FROM knowledge_facts WHERE id=?", (disputed,)), [("wrong", 3)])

    def test_page_fact_dates_and_validation_across_the_disputed_cursor(self):
        page = self.committed(self.page())["page_id"]
        unchecked = self.fact("Unconfirmed reading")
        checked = self.fact("Confirmed reading")
        disputed = self.fact("Later disputed reading")
        retired = self.fact("Retired reading")
        self.committed(self.place(unchecked, page, section="About"))
        self.committed(self.place(checked, page, date_ms=0))
        self.committed(self.place(disputed, page, date_ms=1234))
        self.committed(self.place(retired, page))
        for fact in (checked, disputed):
            self.committed(self.command("knowledge.confirm", {}, {"fact_id": fact}, {"fact_revision": 2}))
        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": disputed}, {"fact_revision": 3}))
        self.committed(self.command("knowledge.retire", {}, {"fact_id": retired}, {"fact_revision": 2}))

        default = self.show(page)
        self.assertEqual([(row["fact_id"], row["date_ms"], row["validation_status"]) for row in default["items"]],
                         [(unchecked, None, "unchecked"), (checked, 0, "validated")])
        self.assertEqual(self.show(page, disputed=False), default)
        self.rejected(self.show(page, disputed="true"), "INVALID_ARGUMENT")
        first = self.show(page, disputed=True, limit=2)
        self.assertIsNotNone(first["next_cursor"], "The disputed fact continues the page")
        second = self.show(page, disputed=True, cursor=first["next_cursor"], limit=2)
        self.assertEqual([(row["fact_id"], row["date_ms"], row["validation_status"], row["state"])
                          for row in first["items"] + second["items"]],
                         [(unchecked, None, "unchecked", "current"), (checked, 0, "validated", "current"),
                          (disputed, 1234, "disputed", "wrong")])
        self.assertIsNone(second["next_cursor"])
        self.assertEqual(self.show(page, section="Health", fact_id=disputed, disputed=True)["items"], second["items"])
        self.assertEqual(self.show(page, section="Health", fact_id=disputed)["items"], [])
        self.assertEqual({row["fact_id"] for row in self.show(page, history=True)["items"]},
                         {unchecked, checked, disputed, retired})

    def test_page_total_counts_only_matching_facts_across_history_and_sections(self):
        page = self.committed(self.page())["page_id"]
        self.assertEqual(self.show(page)["total_count"], 0)
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Private", "team": []}))
        self.topic("w2", "t2")
        with sqlite3.connect(self.path) as db:
            db.executemany(
                "INSERT INTO knowledge_facts(id,workspace_id,topic_id,subject,words,author_id,created_ms,about,state,section) "
                "VALUES (?,?,?,'Observation','Reading','owner',1,?,?,?)",
                [(fact, "w1", "t1", page, state, section) for fact, state, section in (
                    ("f1", "current", None), ("f2", "current", "About"), ("f3", "current", "Trips"),
                    ("f4", "retired", "About"), ("f5", "wrong", "About"), ("f6", "wrong", "About"),
                )] + [("private", "w2", "t2", page, "current", "About")],
            )
        self.assertEqual(self.show(page, limit=1)["total_count"], 3)
        self.assertEqual(self.show(page, limit=1, section="About")["total_count"], 2)
        ids, args = [], {"limit": 1, "history": True, "section": "About"}
        for _ in range(5):
            result = self.show(page, **args)
            self.assertNotIn("error", result, result)
            self.assertEqual(result["total_count"], 5)
            ids.append(result["items"][0]["fact_id"])
            args["cursor"] = result["next_cursor"]
        self.assertEqual(ids, ["f1", "f2", "f4", "f5", "f6"])
        self.assertIsNone(args["cursor"])

    def test_page_total_uses_covering_indexes_only_when_paging(self):
        page = self.committed(self.page())["page_id"]
        for words in ("A first reading", "Another reading"):
            self.committed(self.place(self.fact(words), page))
        with sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row

            def read(**args):
                statements = []
                db.set_trace_callback(statements.append)
                result = self.store._view_knowledge_page(db, "owner", {"page_id": page, "section": "Health", **args})
                db.set_trace_callback(None)
                self.assertEqual(result["total_count"], 2)
                return result["next_cursor"], [s for s in statements if "count(*)" in s.lower()]

            self.assertEqual(read(limit=2), (None, []))
            cursor, first = read(limit=1)
            self.assertIsNotNone(cursor)
            end, last = read(limit=1, cursor=cursor)
            self.assertIsNone(end)
            self.assertEqual(first, last)
            query, = first
            plan = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + query)]
            self.assertTrue(any("COVERING INDEX knowledge_page_facts (about=? AND state=? AND section=?)" in line
                                for line in plan), plan)
            self.assertTrue(any("knowledge_workspace_recent (workspace_id=? AND state=? AND created_ms=? AND id=?)"
                                in line for line in plan), plan)
            self.assertTrue(all("SEARCH" in line and "COVERING INDEX" in line for line in plan), plan)

    def test_disputed_continuation_skips_the_current_fact_range(self):
        page = self.committed(self.page())["page_id"]
        for words in ("Earlier disputed reading", "Later disputed reading"):
            fact = self.fact(words)
            self.committed(self.place(fact, page))
            self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": fact}, {"fact_revision": 2}))
        first = self.show(page, disputed=True, limit=1)
        cursor = first["next_cursor"]
        self.assertEqual(cursor[0], "wrong")

        with sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row

            def read_continuation():
                steps = 0

                def step():
                    nonlocal steps
                    steps += 1
                    return 0

                db.set_progress_handler(step, 1)
                try:
                    answer = self.store._view_knowledge_page(
                        db, "owner", {"page_id": page, "cursor": cursor, "disputed": True},
                    )
                finally:
                    db.set_progress_handler(None, 0)
                return answer["items"], steps

            # Warm the fresh connection so schema initialization is outside the comparison.
            read_continuation()
            statements = []
            db.set_trace_callback(statements.append)
            before = read_continuation()
            db.set_trace_callback(None)
            self.assertEqual(len(before[0]), 1)
            query, = [statement for statement in statements if "ORDER BY f.state" in statement]
            plan = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + query)]
            self.assertTrue(any("knowledge_page_facts (about=? AND state=?)" in row for row in plan), plan)
            self.assertFalse(any("TEMP B-TREE" in row for row in plan), plan)
            db.executemany(
                "INSERT INTO knowledge_facts(id,workspace_id,topic_id,kind,subject,words,author_id,created_ms,about) "
                "VALUES (?,'w1','t1','fact','Observation','Current reading','owner',?,?)",
                [(f"fact-current-{at}", at, page) for at in range(1000)],
            )
            self.assertEqual(read_continuation(), before)

    def test_fields_sort_before_pagination_and_keep_a_stable_tie(self):
        page = self.committed(self.page())["page_id"]
        when = 1_800_000_000_000

        def add(field, value, source):
            fact = self.fact("A recorded value", sources=[{
                "kind": "url", "ref": "https://example.test/" + source,
                "label": "\t" + source if source == "Zebra" else source,
            }])
            with patch("aim_next.knowledge_pages._now_ms", return_value=when):
                self.committed(self.place(fact, page, field=field, value=value))
            return fact

        passports = sorted((add("Passport", "Alpha", "Binder"), add("passport", "ALPHA", "Binder")))
        address = add("Address", "Bend", "Zebra")
        medicine = add("Medicine", "Example", "Atlas")
        with patch("aim_next.knowledge._now_ms", return_value=when + 2000):
            self.committed(self.command("knowledge.confirm", {}, {"fact_id": address}, {"fact_revision": 2}))
        with patch("aim_next.knowledge._now_ms", return_value=when + 1000):
            self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": medicine}, {"fact_revision": 2}))

        expected_orders = {
            "field": [address, medicine, *passports],
            "source": [medicine, *passports, address],
            "status": [*passports, address, medicine],
            "updated": [*passports, medicine, address],
        }
        for sort, ascending in expected_orders.items():
            for direction, expected in (("asc", ascending), ("desc", ascending[::-1])):
                with self.subTest(sort=sort, direction=direction):
                    fields = {"sort": sort, "direction": direction}
                    answer = self.show(page, fields=fields, disputed=True, sources=True, limit=1)
                    found = []
                    for index in range(4):
                        self.assertEqual((answer["fact_count"], answer["field_count"]), (4, 3))
                        row, = answer["items"]
                        found.append(row["fact_id"])
                        if index < 3:
                            answer = self.show(page, fields=fields, disputed=True, sources=True,
                                               cursor=answer["next_cursor"], limit=1)
                    self.assertEqual(found, expected)
                    self.assertIsNone(answer["next_cursor"])

        descending = self.show(page, fields={"sort": "updated", "direction": "desc"}, disputed=True)
        self.assertEqual([(row["validation_status"], row["updated_ms"]) for row in descending["items"]],
                         [("validated", when + 2000), ("disputed", when + 1000),
                          ("unchecked", when), ("unchecked", when)])
        first = self.show(page, fields={}, disputed=True, limit=1)
        for fields in ({"sort": "source"}, {"direction": "desc"}, {"filter": "pass"}):
            self.rejected(self.show(page, fields=fields, disputed=True, cursor=first["next_cursor"]),
                          "INVALID_ARGUMENT")

    def test_fields_sort_unknown_values_under_their_displayed_words(self):
        page = self.committed(self.page())["page_id"]
        unknown = self.committed(self.command("knowledge.add", {
            "kind": "unknown", "subject": "Ships", "words": "Anything arrived yet?", "sources": [],
        }, {"topic_id": "t1"}))["fact_id"]
        known = self.fact("Mooring is available")
        self.committed(self.place(unknown, page, field="Arrivals"))
        self.committed(self.place(known, page, field="Arrivals"))
        for direction, expected in (("asc", [known, unknown]), ("desc", [unknown, known])):
            with self.subTest(direction=direction):
                rows = self.show(page, fields={"direction": direction})["items"]
                self.assertEqual([row["fact_id"] for row in rows], expected)
                self.assertTrue(next(row for row in rows if row["fact_id"] == unknown)["field_unknown"])

    def test_fields_filter_counts_and_sort_use_only_readable_citations(self):
        page = self.committed(self.page())["page_id"]
        other = self.committed(self.page("Other page"))["page_id"]
        whisper = self.committed(self.command("message.post", {
            "body": "A private citation.", "addressees": ["agent-a"], "whisper": True,
        }, {"topic_id": "t1"}))["message_id"]
        secret = {"kind": "message", "ref": whisper, "label": "Secret list"}
        binder = {"kind": "url", "ref": "https://example.test/first", "label": "Travel binder"}
        supplement = {"kind": "url", "ref": "https://example.test/second", "label": "Pass supplement"}

        passport, address, list_entry = (
            self.fact("Recorded value", sources=sources)
            for sources in ([secret, binder, supplement], [binder], [])
        )
        self.committed(self.place(passport, page, field="Passport", value="AB123"))
        self.committed(self.place(address, page, field="Address", value="Straße"))
        self.committed(self.place(list_entry, page, field="Address", value="Passport office"))
        self.committed(self.place(self.fact("Elsewhere", sources=[binder]), other, field="Passport"))

        def filtered(words, actor="agent-b", **args):
            return self.store.view(actor, "knowledge_page", {
                "page_id": page, "fields": {"filter": words, "sort": "source"},
                "sources": True, **args,
            })

        first = filtered(" PASS ", limit=1)
        self.assertEqual((first["fact_count"], first["field_count"]), (2, 2))
        self.assertEqual(first["total_fact_count"], 3)
        self.assertEqual(first["items"][0]["fact_id"], list_entry)
        second = filtered("pass", cursor=first["next_cursor"], limit=1)
        found, = second["items"]
        self.assertEqual((found["fact_id"], found["source"]["ref"]), (passport, binder["ref"]))
        self.assertIsNone(second["next_cursor"])
        match, = filtered("supplement")["items"]
        self.assertEqual((match["fact_id"], match["matching_source"]["ref"]), (passport, supplement["ref"]))
        match, = filtered("STRASSE")["items"]
        self.assertEqual((match["fact_id"], match["field_match"]["value"]), (address, True))
        self.assertEqual([row["fact_id"] for row in filtered("secret", "owner")["items"]], [passport])
        hidden = filtered("secret")
        self.assertEqual((hidden["fact_count"], hidden["field_count"], hidden["items"]), (0, 0, []))
        self.assertEqual(hidden["total_fact_count"], 3)
        self.assertEqual([row["fact_id"] for row in filtered("")["items"]], [list_entry, address, passport])
        self.assertEqual([row["fact_id"] for row in filtered("", "owner")["items"]], [list_entry, passport, address])
        self.assertEqual(filtered("AB%")["items"], [])
        self.rejected(filtered("pass", "outsider"), "FORBIDDEN")

    def test_fields_read_seeks_only_the_requested_page_and_its_citations(self):
        page = self.committed(self.page())["page_id"]
        other = self.committed(self.page("Large unrelated page"))["page_id"]
        fact = self.fact("About the packet", sources=[{
            "kind": "url", "ref": "https://example.test/travel", "label": "Pass packet",
        }])
        self.committed(self.place(fact, page, field="Travel"))
        with sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row
            db.create_function("actor_name_key", 1, name_key, deterministic=True)

            def field_read():
                traces = []
                db.set_trace_callback(traces.append)
                try:
                    with patch("aim_next.wiki_fields._now_ms", return_value=1000):
                        result = self.store._view_knowledge_page(db, "owner", {
                            "page_id": page, "fields": {"sort": "source", "filter": "pass"}, "limit": 1,
                        })
                finally:
                    db.set_trace_callback(None)
                query, = [sql for sql in traces if "WITH matched AS MATERIALIZED" in sql]
                return result, traces, [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + query)]

            before, before_traces, plan = field_read()
            self.assertEqual(before["fact_count"], 1)
            self.assertEqual([row["fact_id"] for row in before["items"]], [fact])
            self.assertTrue(any("SEARCH f USING INDEX knowledge_page_facts (about=? AND state=?)" in row
                                for row in plan), plan)
            self.assertTrue(any("SEARCH s USING INDEX" in row and "fact_id=?" in row for row in plan), plan)
            self.assertFalse(any(row.startswith("SCAN f") or row.startswith("SCAN s") for row in plan), plan)
            db.executemany(
                "INSERT INTO knowledge_facts(id,workspace_id,topic_id,kind,subject,words,author_id,created_ms,about) "
                "VALUES (?,'w1','t1','fact','Passport','Unrelated reading','owner',?,?)",
                [(f"unrelated-{at}", at, other) for at in range(1000)],
            )
            after, after_traces, after_plan = field_read()
            self.assertEqual((after, after_traces, after_plan), (before, before_traces, plan))

    def test_one_value_field_is_shared_across_source_topics(self):
        self.topic("w1", "t3")
        page = self.committed(self.page(topic="t3"))["page_id"]
        old = self.fact("This was the old value.", "t1")
        new = self.fact("This is the current value.", "t3")
        self.committed(self.place(old, page, cardinality="one"))
        self.rejected(self.place(new, page, cardinality="many"), "FIELD_CARDINALITY")
        self.committed(self.place(new, page, field="ALLERGIES"))
        self.assertEqual(self.sql("SELECT id,topic_id,revision,state FROM knowledge_facts ORDER BY topic_id"),
                         [(old, "t1", 3, "superseded"), (new, "t3", 2, "current")])
        earlier = self.store.view("agent-a", "knowledge_fact", {"fact_id": old})["fact"]
        self.assertEqual(earlier["replaced_by"]["fact_id"], new)

    def test_page_values_and_duplicate_facts_use_their_indexes(self):
        page = self.committed(self.page())["page_id"]
        self.committed(self.place(self.fact("Sam Rivera is here."), page))
        plan = self.sql("EXPLAIN QUERY PLAN " + PAGE_VALUES +
                        " AND f.state IN ('current','wrong') ORDER BY f.state,f.section,f.created_ms DESC,f.id LIMIT :limit",
                        {"topic": "t1", "page": page, "limit": 11})
        self.assertIn("knowledge_page_facts", str(plan))
        self.assertIn("sqlite_autoindex_knowledge_fields", str(plan))
        self.assertNotIn("TEMP B-TREE", str(plan))
        pinned = self.sql("EXPLAIN QUERY PLAN " + PAGE_VALUES +
                          " AND f.state='current' AND f.workspace_id=:workspace AND f.section=:section"
                          " ORDER BY f.state,f.section,f.created_ms DESC,f.id LIMIT :limit",
                          {"topic": "t1", "page": page, "workspace": "w1", "section": "Health", "limit": 101})
        self.assertIn("knowledge_page_facts", str(pinned))
        self.assertNotIn("TEMP B-TREE", str(pinned))
        matches = self.sql("EXPLAIN QUERY PLAN " + DUPLICATE_FACTS, ('"Sam Rivera"', "w1", 11))
        self.assertIn("search_fts VIRTUAL TABLE INDEX", str(matches))
        self.assertIn("sqlite_autoindex_knowledge_facts", str(matches))

    def test_source_facts_and_file_metadata_seek_the_existing_indexes(self):
        page = self.committed(self.page())["page_id"]
        source = {"kind": "message", "ref": self.opening["id"]}
        fact = self.fact("An indexed source", sources=[source])
        self.committed(self.place(fact, page))
        params = dict(page=page, workspace="w1", **source, limit=3)
        suffix = " ORDER BY f.section,f.created_ms DESC,f.id LIMIT :limit"
        for after in ("", knowledge_pages.AFTER_VALUE):
            plan = str(self.sql("EXPLAIN QUERY PLAN " + knowledge_pages.PAGE_SOURCE_FACTS + after + suffix,
                                dict(params, state="current", section="Health", created=0, id=fact)))
            self.assertIn("SEARCH f USING INDEX knowledge_page_facts", plan)
            self.assertIn("SEARCH s USING INDEX", plan)
            self.assertNotIn("TEMP B-TREE", plan)
        documents_plan = str(self.sql("EXPLAIN QUERY PLAN " + knowledge_pages.PAGE_SOURCES, params))
        self.assertIn("SEARCH f USING INDEX knowledge_page_facts", documents_plan)
        self.assertIn("SEARCH s USING INDEX", documents_plan)
        media_plan = str(self.sql("EXPLAIN QUERY PLAN " + knowledge_pages.MESSAGE_SOURCE_FILES, (source["ref"],)))
        self.assertIn("SEARCH m USING INDEX", media_plan)
        self.assertIn("SEARCH i USING INDEX", media_plan)

    def test_lookup_allows_duplicate_names_and_scopes_fact_matches_to_outcome(self):
        first = self.committed(self.page("Sam Rivera"))["page_id"]
        second = self.committed(self.page("SAM RIVERA", "Project"))["page_id"]
        other = self.fact("Call Sam Rivera tomorrow.")
        word_parts = self.fact("Sam called Jamie Rivera.")
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Private", "team": []}))
        self.topic("w2", "t2")
        self.fact("Sam Rivera in another outcome.", "t2")
        lookup = self.store.view("agent-a", "knowledge_page_duplicates",
                                 {"workspace_id": "w1", "name": "Sam Rivera"})
        self.assertCountEqual([row["id"] for row in lookup["pages"]], [first, second])
        self.assertEqual([row["fact_id"] for row in lookup["facts"]], [other])
        self.assertNotIn(word_parts, [row["fact_id"] for row in lookup["facts"]])
        self.assertFalse(lookup["partial"])
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_uses"), [(0,)])
        kinds = self.store.view("agent-a", "knowledge_page_kinds", {"workspace_id": "w1"})
        self.assertEqual(kinds["items"], ["Person", "Project"])
        self.committed(self.command("knowledge.page_rename", {"name": "Samuel Rivera"}, {"page_id": first}))
        self.assertEqual(self.show(first)["page"]["name"], "Samuel Rivera")
        kinds = self.store.view("agent-a", "knowledge_page_kinds", {"workspace_id": "w1", "limit": 1})
        self.assertEqual((kinds["items"], kinds["next_cursor"]), (["Person"], "Person"))

    def test_outcome_membership_and_destination_are_checked(self):
        self.participation("outsider", True)
        page = self.committed(self.page())["page_id"]
        fact = self.fact("Recorded observation.")
        self.rejected(self.page(actor="outsider"), "FORBIDDEN")
        self.rejected(self.store.view("outsider", "knowledge_page", {"page_id": page}), "FORBIDDEN")
        self.rejected(self.store.view("outsider", "knowledge_page_duplicates",
                                      {"workspace_id": "w1", "name": "Sam Rivera"}), "FORBIDDEN")
        self.rejected(self.place(fact, page, actor="outsider"), "FORBIDDEN")
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Other", "team": ["agent-a"]}))
        self.topic("w2", "t2")
        other = self.committed(self.page(topic="t2"))["page_id"]
        self.rejected(self.place(fact, other, actor="agent-a"), "INVALID_ARGUMENT")
        self.assertEqual(self.sql("SELECT revision,about FROM knowledge_facts WHERE id=?", (fact,)), [(1, None)])


class WikiPageCLICase(AgentVerbCase):
    def rows(self, *args):
        code, output, error = self.run_cli("--json", *args, actor="agent-a")
        self.assertEqual(code, 0, (output, error))
        return [json.loads(line) for line in output.splitlines()]

    def test_page_total_and_shell_cursor_follow_all_facts(self):
        page = self.committed(self.rows("page", "new", "t1", "--name", "Walks", "--kind", "Log")[0])["page_id"]
        with sqlite3.connect(self.path) as db:
            db.executemany(
                "INSERT INTO knowledge_facts(id,workspace_id,topic_id,subject,words,author_id,created_ms,about,state,section) "
                "VALUES (?,'w1','t1','Route','Walk','owner',?,?,?,?)",
                [(f"walk-{i}", i, page, "current" if i < 43 else "retired", "Day's walks $HOME") for i in range(44)],
            )
        show = ("page", "show", page)
        cursor, seen = [], []
        for index, size in enumerate((20, 20, 3)):
            code, text, error = self.run_cli(*show, *cursor)
            self.assertEqual(code, 0, error)
            result, = self.rows(*show, *cursor)
            self.assertEqual(len(result["items"]), size)
            self.assertEqual([line.split(" · ")[0] for line in text.splitlines() if line.startswith("walk-")],
                             [row["fact_id"] for row in result["items"]])
            seen.extend(row["fact_id"] for row in result["items"])
            if index < 2:
                notice = text.splitlines()[-1]
                self.assertIn("20 more of 43" if index else "20 of 43", notice)
                cursor = shlex.split(notice[notice.index("--cursor "):])
                self.assertEqual(len(cursor), 2)
                self.assertEqual(json.loads(cursor[1]), result["next_cursor"])
            else:
                self.assertIsNone(result["next_cursor"])
                self.assertNotIn("--cursor", text)
            self.assertEqual(result["total_count"], 43)
        self.assertEqual(seen, [f"walk-{i}" for i in reversed(range(43))])
        code, text, error = self.run_cli(*show, "--limit", "7", "--history")
        self.assertEqual(code, 0, error)
        self.assertIn("7 of 44", text)
        code, text, error = self.run_cli(*show, "--limit", "43")
        self.assertEqual(code, 0, error)
        self.assertNotIn("--cursor", text)
        self.assertNotIn("Showing", text)

    def test_cli_creates_places_shows_and_retires(self):
        page = self.committed(self.rows("page", "new", "t1", "--name", "Rivera", "--kind", "Person")[0])["page_id"]
        fact = self.committed(self.rows("know", "add", "t1", "--subject", "Name", "Rivera household")[0])["fact_id"]
        placed = self.rows("fact", "place", fact, "--page", page, "--field", "Name", "--section", "About",
                           "--expected", "1")
        self.assertEqual(self.committed(placed[0])["fact_id"], fact)
        self.assertEqual(self.rows("page", "show", page)[0]["items"][0]["fact_id"], fact)
        self.assertEqual(self.rows("page", "kinds", "w1")[0]["items"], ["Person"])
        self.assertEqual(self.rows("page", "duplicates", "w1", "Rivera")[0]["pages"][0]["id"], page)
        self.committed(self.rows("page", "rename", page, "--name", "Rivera family")[0])
        self.assertEqual(self.rows("page", "show", page)[0]["page"]["name"], "Rivera family")
        self.committed(self.rows("page", "done", page)[0])
        self.assertIsNotNone(self.rows("page", "show", page)[0]["page"]["done_ms"])
        self.committed(self.rows("page", "done", page, "--clear")[0])
        self.assertIsNone(self.rows("page", "show", page)[0]["page"]["done_ms"])
        self.committed(self.rows("page", "retire", page)[0])
        self.assertEqual(self.rows("page", "show", page, "--history")[0]["page"]["state"], "retired")
