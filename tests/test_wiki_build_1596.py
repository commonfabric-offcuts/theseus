from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

from aim_next.contract import Refusal, _json
from test_agent_verbs import AgentVerbCase


def trip():
    return {"source": "m-packet", "pages": [
        {"name": "Travel", "kind": "Guide", "description": "Trip details", "notes": "# Tickets\n",
         "sections": [
             {"name": "Trains", "view": {"kind": "table", "rows": "records", "columns": ["Platform"]},
              "facts": [{"subject": name, "words": "Platform " + number, "value": number,
                         "field": "Platform", "one": True} for name, number in (("East", "3"), ("West", "4"))]},
             {"name": "Questions", "facts": [{"subject": "Lunch", "words": "Where?", "kind": "question",
                                               "unchecked": "Ask the host", "source": "m-host"}]}]},
        {"name": "Packing", "notes": "Carry-on", "sections": [
            {"name": "To do", "view": {"kind": "checklist"},
             "tasks": [{"subject": "Pass", "words": "Print it", "owner": "agent-a",
                        "from": "Host", "date_ms": 60000, "source": "m-task"}]}]},
    ]}


class WikiBuildCase(AgentVerbCase):
    def setUp(self):
        super().setUp()
        self.target = {"wiki_id": self.make_wiki("Weekend")}

    def make_wiki(self, name, **args):
        return self.committed(self.command("wiki.create", dict(name=name, purpose="keeps", **args),
                                           {"topic_id": "t1"}))["wiki_id"]

    def build(self, spec, **kwargs):
        return self.command("wiki.build", spec, self.target, actor="agent-a", **kwargs)

    def totals(self, actor="agent-a"):
        return self.store.view(actor, "wiki_totals", self.target)

    def snapshot(self):
        return [self.sql("SELECT count(*) FROM " + table) for table in (
            "knowledge_pages", "knowledge_wiki_pages", "knowledge_facts", "knowledge_page_views",
            "knowledge_sources", "knowledge_history", "knowledge_fields", "knowledge_links",
            "memory_items", "memory_revisions", "changes")]

    def test_views_precede_placements_and_reruns_do_not_write(self):
        spec = trip()
        first = self.build(spec, op="trip")
        result = self.committed(first)
        travel, packing = result["pages"]
        self.assertEqual(travel, dict(page_id=travel["page_id"], name="Travel", created=True, views_set=1,
                                      facts_added=3, facts_kept=0, tasks_added=0, tasks_kept=0, notes_changed=True))
        self.assertEqual(packing["tasks_added"], 1)
        self.assertEqual(result["totals"], dict(pages=2, facts=3, tasks=1, proposed=0))
        self.assertEqual(self.totals(), dict(result["totals"], instance_id="test-instance"))
        self.assertEqual(self.sql("SELECT subject,value,state FROM knowledge_facts WHERE field='platform' "
                                  "ORDER BY subject"), [("East", "3", "current"), ("West", "4", "current")])
        self.assertEqual(self.sql("SELECT kind,unchecked FROM knowledge_facts WHERE subject='Lunch'"),
                         [("question", "Ask the host")])
        self.assertEqual(self.sql("SELECT f.subject,s.ref FROM knowledge_facts f JOIN knowledge_sources s "
                                  "ON s.fact_id=f.id WHERE f.subject IN ('Lunch','Pass','West') ORDER BY f.subject"),
                         [("Lunch", "m-host"), ("Pass", "m-task"), ("West", "m-packet")])
        self.assertEqual(self.sql("SELECT rel,target_id FROM knowledge_links WHERE rel LIKE 'task_%' ORDER BY rel"),
                         [("task_from", "Host"), ("task_owner", "agent-a")])
        before = self.snapshot()
        self.assertEqual(self.build(spec, op="trip"), first)
        again = self.committed(self.build(spec))
        self.assertEqual(before, self.snapshot())
        self.assertEqual(again["totals"], result["totals"])
        for row, old in zip(again["pages"], result["pages"]):
            self.assertEqual(row, dict(old, created=False, views_set=0, facts_added=0, tasks_added=0,
                                       facts_kept=old["facts_added"], tasks_kept=old["tasks_added"],
                                       notes_changed=False))

    def test_record_description_is_counted_and_survives_subtitle_changes_and_reruns(self):
        page = {"name": "Travel", "description": "", "sections": [{
            "name": "About", "view": {"kind": "table", "rows": "records", "columns": ["Description"]},
            "facts": [{"subject": "East", "words": "Local train", "field": "Description", "one": True}]}]}
        spec = {"source": "m-packet", "pages": [page]}
        initial = self.committed(self.build(spec))
        target = dict(self.target, page_id=initial["pages"][0]["page_id"])
        record = "SELECT id,state FROM knowledge_facts WHERE subject='East'"
        original = self.sql(record)
        self.assertEqual(len(original), 1)
        self.assertEqual(initial["pages"][0]["facts_added"], 1)
        self.assertEqual(initial["totals"]["facts"], 1)
        for subtitle in ("", "City transport", "Rail lines", ""):
            page["description"] = subtitle
            self.committed(self.build(spec))
            before = self.snapshot()
            again = self.committed(self.build(spec))
            self.assertEqual(before, self.snapshot())
            self.assertEqual(self.sql(record), original)
            self.assertEqual(again["pages"][0]["facts_kept"], 1)
            self.assertEqual(again["pages"][0]["facts_added"], 0)
            self.assertEqual(again["totals"]["facts"], 1)
            self.assertEqual(self.totals()["facts"], 1)
            header = self.store.view("agent-a", "knowledge_wiki_sections", target)["page"]["description"]
            self.assertEqual(header and header["words"], subtitle or None)

    def test_page_level_description_as_a_section_fact_refuses_atomically(self):
        spec = trip()
        page = spec["pages"][1]
        page["description"] = ""
        section = {"name": "About", "facts": [
            {"subject": "East", "words": "Local train", "field": "Description", "one": True}]}
        page["sections"].append(section)
        before = self.snapshot()
        self.rejected(self.build(spec), "INVALID_ARGUMENT")
        self.assertEqual(self.snapshot(), before)
        section["view"] = {"kind": "table", "rows": "records", "columns": ["Description"]}
        section["facts"][0]["subject"] = " PACKING "
        self.rejected(self.build(spec), "INVALID_ARGUMENT")
        self.assertEqual(self.snapshot(), before)

    def test_new_and_revised_notes_keep_the_recorded_edit_time(self):
        # Reuse one page without Notes. Creating the other page also
        # initializes empty Notes, through a different handler.
        existing = self.committed(self.command("knowledge.page_create", dict(name="Travel", kind="Guide"),
                                               {"topic_id": "t1"}))["page_id"]
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,0)",
                 (self.target["wiki_id"], existing))
        spec = trip()
        for operation, revision in (("first-build", 2), ("second-build", 3)):
            result = self.committed(self.build(spec, op=operation))
            self.assertEqual(result["pages"][0]["page_id"], existing)
            recorded = self.sql("SELECT recorded_ms FROM operations WHERE actor_id='agent-a' AND id=?",
                                (operation,))[0][0]
            self.assertIsInstance(recorded, int)
            for page in result["pages"]:
                args = dict(page_id=page["page_id"], include_source=True)
                note = self.store.view("agent-a", "knowledge_page_note_facts", args)
                self.assertEqual(note["note_revision"], revision)
                self.assertEqual(note["note_edited_ms"], recorded)
            self.assertEqual(self.sql("SELECT operation_id FROM memory_revisions WHERE revision=?",
                                      (revision,)), [(operation,), (operation,)])
            self.assertEqual(self.build(spec, op=operation)["result"], result)
            self.assertEqual(self.build(spec)["affected"], [])
            for page in spec["pages"]:
                page["notes"] += " Updated"

    def test_cli_stdin_file_and_dates(self):
        spec = trip()
        spec["pages"][0]["sections"][0]["facts"][0]["date"] = "2027-06-11T08:10"
        task = spec["pages"][1]["sections"][0]["tasks"][0]
        del task["date_ms"]
        task["date"] = "2027-06-11"
        data = json.dumps(spec).encode()
        wiki = self.target["wiki_id"]
        code, output, error = self.run_cli("wiki", "build", wiki, "-", stdin=data)
        self.assertEqual(code, 0, (output, error))
        self.assertEqual(len(output.splitlines()), 3)
        self.assertIn("2 pages", output)
        self.assertIn("3 facts", output)
        self.assertEqual(self.sql("SELECT date_ms FROM knowledge_facts WHERE subject IN ('East','Pass') "
                                  "ORDER BY subject"), [(1812701400000,), (1812672000000,)])
        path = Path(self.temp.name) / "trip.json"
        path.write_bytes(data)
        code, output, error = self.run_cli("--json", "wiki", "build", wiki, str(path))
        self.assertEqual(code, 0, (output, error))
        self.assertEqual(self.committed(json.loads(output))["pages"][0]["facts_kept"], 3)
        self.assertEqual(self.sql("SELECT cardinality FROM knowledge_fields WHERE name_key='platform'"), [("one",)])
        for bad, reason in ((data.replace(b"08:10", b"08:10Z"), "YYYY-MM-DD"),
                            (data.replace(b'"field"', b'"feild"'), "pages[0].sections[0].facts[0].feild"),
                            (b" " * 262145, "TOO_LARGE"), (b"{", "INVALID_ARGUMENT")):
            code, output, error = self.run_cli("--json", "wiki", "build", wiki, "-", stdin=bad)
            self.assertNotEqual(code, 0)
            self.assertIn(reason, output + error)

    def test_approval_and_scope_before_any_page_write(self):
        self.assertEqual(self.totals("outsider")["error"]["code"], "FORBIDDEN")
        self.rejected(self.command("wiki.build", trip(), self.target, actor="outsider"), "FORBIDDEN")
        self.target = {"wiki_id": self.make_wiki("Approval", approve_first=True)}
        before = self.snapshot()
        with patch.object(self.store, "_command_knowledge_wiki_page_create", side_effect=AssertionError):
            refused = self.build(trip())
        self.rejected(refused, "FORBIDDEN")
        self.assertIn("asks before recording", refused["error"]["message"])
        self.assertEqual(before, self.snapshot())
        self.committed(self.command("wiki.build", trip(), self.target))

    def test_late_refusal_rolls_back_pages_history_and_notes(self):
        before = self.snapshot()
        original = self.store._command_memory_revise
        seen = []

        def refuse_second(db, actor, envelope):
            seen.append(original(db, actor, envelope))
            if len(seen) == 2:
                raise Refusal("REVISION_CONFLICT", "Interrupted after both Notes writes")
            return seen[-1]

        with patch.object(self.store, "_command_memory_revise", side_effect=refuse_second):
            self.rejected(self.build(trip()), "REVISION_CONFLICT")
        self.assertEqual(len(seen), 2)
        self.assertEqual(before, self.snapshot())

    def test_strict_paths_and_limits(self):
        before = self.snapshot()
        for path in ("typo", "pages[0].typo", "pages[0].sections[0].typo",
                     "pages[0].sections[0].view.typo", "pages[0].sections[0].view.filter.typo",
                     "pages[0].sections[0].facts[1].typo", "pages[1].sections[0].tasks[0].typo"):
            with self.subTest(path=path):
                spec = trip()
                node = spec
                for part in path.split(".")[:-1]:
                    key, _, index = part.partition("[")
                    node = node.setdefault(key, {})
                    if index:
                        node = node[int(index[:-1])]
                node["typo"] = "missed"
                receipt = self.build(spec)
                self.rejected(receipt, "INVALID_ARGUMENT")
                self.assertIn(path, receipt["error"]["message"])
        pages = trip()
        pages["pages"] += [{"name": str(i)} for i in range(11)]
        entries = trip()
        entries["pages"][1]["sections"][0]["tasks"] *= 298
        large = trip()
        large["pages"][0]["notes"] = "é" * 131073
        for spec in (pages, entries, large):
            receipt = self.build(spec)
            self.rejected(receipt, "TOO_LARGE")
            self.assertIn("split", receipt["error"]["message"].lower())
        self.assertEqual(before, self.snapshot())

    def test_exact_combined_entry_page_and_utf8_byte_limits(self):
        pages = [{"name": f"Page {i}"} for i in range(12)]
        spec = dict(source="m-source", pages=pages)
        entries = [dict(subject=f"Row {i}", words="w" * 500, unchecked="") for i in range(299)]
        pages[0]["sections"] = [dict(name="List", facts=entries, tasks=[dict(subject="Due", words="Check")])]
        room = 256 * 1024 - len(_json(spec).encode())
        for entry in entries:
            entry["unchecked"] = "é" * min(250, room // 2)
            room -= len(entry["unchecked"].encode())
            if room <= 1:
                entry["unchecked"] += "x" * room
                break
        self.assertEqual(len(_json(spec).encode()), 256 * 1024)
        self.rejected(self.build(dict(spec, source="m-source2")), "TOO_LARGE")
        self.assertEqual(self.committed(self.build(spec))["totals"], dict(pages=12, facts=299, tasks=1, proposed=0))

    def test_totals_scope_including_open_proposals_and_retired_pages(self):
        result = self.committed(self.build(trip()))
        other = self.make_wiki("Other")
        args = dict(subject="Dinner", words="Meet at 6", why="Plan",
                    source={"kind": "message", "ref": self.opening["id"]})
        for wiki, offer in ((other, args), (self.target["wiki_id"], args),
                            (self.target["wiki_id"], dict(args, aside="Later"))):
            self.committed(self.command("knowledge.propose", offer, {"wiki_id": wiki, "topic_id": "t1"},
                                        actor="agent-a"))
        self.assertEqual(self.totals()["proposed"], 1)
        self.committed(self.command("knowledge.page_retire", {}, {"page_id": result["pages"][0]["page_id"]}))
        self.assertEqual(self.totals(), dict(instance_id="test-instance", pages=1, facts=0, tasks=1, proposed=1))
        partial = dict(source="m-packet", pages=[dict(name="New")])
        self.assertEqual(self.committed(self.build(partial))["totals"], dict(pages=2, facts=0, tasks=1, proposed=1))

    def test_linked_page_requires_origin_access_and_shared_approval(self):
        info = self.committed(self.build(trip()))["pages"][0]
        other = self.make_wiki("Shared", approve_first=True)
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,0)", (other, info["page_id"]))
        before = self.snapshot()
        self.rejected(self.build(dict(source="m-source", pages=[dict(name="Travel", notes="Edited")])), "FORBIDDEN")
        self.assertEqual(self.snapshot(), before)
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Other", "team": ["agent-b"]},
                                    actor="other-reader"))
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                 "VALUES ('t2','w2','Shared records','other-reader',1)")
        shared = self.committed(self.command("knowledge.page_create", dict(name="Shared", kind="Guide"),
                                             {"topic_id": "t2"}, actor="other-reader"))["page_id"]
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,2)",
                 (self.target["wiki_id"], shared))
        self.committed(self.command("knowledge.task_add", dict(subject="Host", words="Call", sources=[], section="Tasks"),
                                    {"page_id": shared}, actor="other-reader"))
        self.assertEqual((self.totals()["pages"], self.totals()["tasks"]), (2, 1))
        self.assertEqual((self.totals("agent-b")["pages"], self.totals("agent-b")["tasks"]), (3, 2))

    def test_reuse_by_name_preserves_note_metadata_and_keeps_task_by_subject(self):
        spec = trip()
        original = self.committed(self.build(spec))["pages"]
        pid = original[0]["page_id"]
        note = self.sql("SELECT notes_page_id FROM knowledge_pages WHERE id=?", (pid,))[0][0]
        refs = [{"kind": "message", "id": self.opening["id"]}]
        args = dict(title="Custom title", body="Prior", attachments=[], references=refs)
        self.committed(self.command("memory.revise", args, {"item_id": note}, {"item_revision": 2}))
        spec["pages"][0].update(name="  TRAVEL ", notes="Revised", description="New trip details")
        spec["pages"][1]["sections"][0]["tasks"][0]["words"] = "Different words"
        result = self.committed(self.build(spec))
        self.assertEqual([row["page_id"] for row in result["pages"]], [row["page_id"] for row in original])
        self.assertEqual(result["pages"][1]["tasks_kept"], 1)
        self.assertEqual(self.sql("SELECT words FROM knowledge_facts WHERE kind='task'"), [("Print it",)])
        self.assertEqual(self.sql("SELECT title,body,refs FROM memory_revisions WHERE item_id=? AND revision=4",
                                  (note,)), [("Custom title", "Revised", _json(refs))])
        self.assertEqual(self.sql("SELECT words FROM knowledge_facts WHERE field='description' AND state='current'"),
                         [("New trip details",)])
        repeat = self.build(spec)
        self.committed(repeat)
        self.assertEqual(repeat["affected"], [])
        self.assertEqual(self.sql("SELECT s.ref FROM knowledge_sources s JOIN knowledge_facts f ON f.id=s.fact_id "
                                  "WHERE f.state='current' AND field='description'"), [("m-packet",)])

    def test_invalid_write_and_one_value_collision_cannot_lose_rows(self):
        before = self.snapshot()
        spec = trip()
        del spec["pages"][0]["sections"][0]["view"]
        self.rejected(self.build(spec), "FIELD_OCCUPIED")
        self.assertEqual(before, self.snapshot())
        spec = trip()
        spec["pages"][1]["sections"][0]["tasks"][0]["owner"] = "outsider"
        self.rejected(self.build(spec), "FORBIDDEN")
        self.assertEqual(before, self.snapshot())

    def test_invalid_shapes_missing_words_and_conflicting_keys_never_commit(self):
        before = self.snapshot()
        for change in (dict(subject=42), dict(words=""), dict(one=1), dict(one=True, cardinality="one"),
                       dict(date_ms=True), dict(kind="task"), dict(source=None), dict(value=[])):
            spec = trip()
            spec["pages"][0]["sections"][0]["facts"][0].update(change)
            self.rejected(self.build(spec), "INVALID_ARGUMENT")
        for bad in ([], [None], [{"name": "Bad", "sections": {}}], [{"name": "Same"}, {"name": "same"}],
                    [{"name": "Bad", "sections": [{"name": "List", "tasks": None}]}]):
            self.rejected(self.build(dict(source="m-source", pages=bad)), "INVALID_ARGUMENT")
        self.assertEqual(before, self.snapshot())
