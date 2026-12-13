from __future__ import annotations

from unittest.mock import patch

from reader_fixture import ReaderCase


class WikiViewsCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.page = self.make_page("Field log")
        self.wiki = self.committed(self.command("wiki.create", {"name": "Field notes", "purpose": "keeps"},
                                                {"topic_id": "t1"}))["wiki_id"]
        self.include(self.page, 1)

    def make_page(self, title, kind="Project", *, topic="t1", actor="owner"):
        return self.committed(self.command("knowledge.page_create", {"name": title, "kind": kind},
                                            {"topic_id": topic}, actor=actor))["page_id"]

    def include(self, page, position):
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                 (self.wiki, page, position))

    def setting(self, kind, section, *, expected=0, actor="owner", **options):
        return self.command("knowledge.page_view_set", dict(options, kind=kind, section=section),
                            {"page_id": self.page}, {"view_revision": expected}, actor=actor)

    def read_view(self, section, *, actor="owner", **options):
        return self.store.view(actor, "knowledge_page_view", dict(options, page_id=self.page, section=section))

    def task(self, subject, date=None, owner="agent-a"):
        return self.committed(self.command("knowledge.task_add", {
            "subject": subject, "words": subject, "sources": [], "section": "Tasks",
            "date_ms": date, "owner_id": owner,
        }, {"page_id": self.page}))["fact_id"]

    def complete(self, task, done, revision, actor="owner", op=None):
        return self.command("knowledge.task_done_set", {"done": done}, {"fact_id": task},
                            {"fact_revision": revision}, actor=actor, op=op)

    def fact(self, page, subject, section, field, *, date=None, value=None, topic="t1", actor="owner"):
        fact = self.committed(self.command("knowledge.add", {"subject": subject, "words": subject, "sources": []},
                                            {"topic_id": topic}, actor=actor))["fact_id"]
        self.committed(self.command("knowledge.place", {"page_id": page, "field": field, "section": section,
                                                        "date_ms": date, "value": value},
                                    {"fact_id": fact}, {"fact_revision": 1}, actor=actor))
        return fact

    def test_ticking_and_unticking_record_two_changes_of_the_same_fact(self):
        task = self.task("Read the survey", 500)
        self.committed(self.setting("checklist", "Tasks", actor="agent-a"))
        self.assertEqual(self.read_view("Tasks")["items"][0]["owner_id"], "agent-a")
        with patch("aim_next.wiki_views._now_ms", return_value=1000):
            receipt = self.complete(task, True, 1, actor="agent-b", op="tick")
            ticked = self.committed(receipt)
            self.assertEqual(ticked["done_by"], "agent-b")
            self.assertEqual(ticked["done_ms"], 1000)
            self.assertEqual(self.complete(task, True, 1, actor="agent-b", op="tick"), receipt)
            self.assertFalse(self.committed(self.complete(task, True, 2))["changed"])
            self.rejected(self.complete(task, False, 1), "REVISION_CONFLICT")
            self.committed(self.complete(task, False, 2))
        self.assertEqual(self.sql("SELECT id,kind,state,revision,done_by,done_ms FROM knowledge_facts"),
                         [(task, "task", "current", 3, None, None)])
        history = {"fact_id": task, "limit": 1}
        first = self.store.view("owner", "knowledge_task_history", history)
        second = self.store.view("owner", "knowledge_task_history", dict(history, cursor=first["next_cursor"]))
        self.assertEqual([(x["act"], x["actor_id"]) for x in first["items"] + second["items"]],
                         [("task_unchecked", "owner"), ("task_checked", "agent-b")])
        self.assertEqual(first["items"][0]["detail"]["before"], {"done_ms": 1000, "done_by": "agent-b"})
        self.assertEqual(second["next_cursor"], None)
        self.rejected(self.store.view("outsider", "knowledge_task_history", history), "FORBIDDEN")
        self.rejected(self.complete(task, True, 3, actor="outsider"), "FORBIDDEN")

    def test_timeline_includes_dated_facts_and_tasks_in_keyset_order(self):
        task = self.task("Check the reading", 300)
        early = self.fact(self.page, "First record", "Tasks", "Reading", date=100)
        late = self.fact(self.page, "Second record", "Tasks", "Reading", date=500)
        self.fact(self.page, "No date", "Tasks", "Notes")
        self.fact(self.page, "Outside section", "Health", "Reading", date=200)
        self.committed(self.setting("timeline", "Tasks"))
        one = self.read_view("Tasks", limit=1)
        self.assertEqual([x["fact_id"] for x in one["items"]], [early])
        two = self.read_view("Tasks", cursor=one["next_cursor"])
        self.assertEqual([x["fact_id"] for x in two["items"]], [task, late])
        self.committed(self.setting("timeline", "Tasks", expected=1, order="reverse_date",
                                    filter={"field": "READING", "from_ms": 101}))
        self.assertEqual([x["fact_id"] for x in self.read_view("Tasks")["items"]], [late])
        self.rejected(self.read_view("Tasks", cursor=one["next_cursor"]), "REVISION_CONFLICT")

    def test_table_keeps_configured_columns_after_rename_and_reads_ordered_wiki_rows(self):
        first = self.make_page("First vendor", "Vendor")
        second = self.make_page("Second vendor", "Vendor")
        excluded = self.make_page("Outside the Wiki", "Vendor")
        self.include(first, 4)
        self.include(second, 3)
        alpha = self.fact(first, "pending", "About", "Status", value="Pending")
        self.fact(first, "one hundred", "Pricing", "Price", value="$100")
        self.fact(excluded, "private row", "About", "Status", value="No match")
        view = self.committed(self.setting("table", "Quotes", columns=["Price", "Status"],
                                           filter={"page_kind": "vendor"}))
        self.assertEqual(view["view"]["view_revision"], 1)
        self.committed(self.command("knowledge.page_rename", {"name": "Renamed field log"}, {"page_id": self.page}))
        front = self.read_view("Quotes", wiki_id=self.wiki, limit=1)
        rest = self.read_view("Quotes", wiki_id=self.wiki, cursor=front["next_cursor"])
        self.assertEqual([x["page_id"] for x in front["items"] + rest["items"]], [second, first])
        self.assertEqual(rest["view"]["columns"], ["Price", "Status"])
        self.assertEqual(rest["items"][0]["cells"][0]["values"][0]["value"], "$100")
        self.assertEqual(rest["items"][0]["cells"][1]["values"], [{"fact_id": alpha, "value": "Pending"}])
        self.assertFalse(rest["items"][0]["cells"][1]["more"])

    def test_table_name_order_can_page_past_a_casefold_expansion(self):
        expanded = self.make_page("ﬃ" * 300)
        later = self.make_page("Later")
        self.include(expanded, 2)
        self.include(later, 3)
        self.committed(self.setting("table", "Quotes", order="name"))
        page = self.read_view("Quotes", wiki_id=self.wiki, limit=1)
        self.assertEqual(page["items"][0]["page_id"], expanded)
        next_page = self.read_view("Quotes", wiki_id=self.wiki, cursor=page["next_cursor"])
        self.assertEqual([item["page_id"] for item in next_page["items"]], [self.page, later])

    def test_table_reads_a_shared_page_and_its_origin_fields_until_origin_access_is_revoked(self):
        origin = {"workspace_id": "w2"}
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Independent field team",
                                                        "team": ["agent-a"]}, actor="other-reader"))
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                 "VALUES ('t2','w2','Shared field records','other-reader',1)")
        shared = self.make_page("Shared observation", topic="t2", actor="other-reader")
        last = self.make_page("Next local record")
        self.include(shared, 2)
        self.include(last, 3)
        observation = self.fact(shared, "Observation", "About", "Status", value="Recorded at the source",
                                topic="t2", actor="other-reader")
        self.committed(self.setting("table", "About", columns=["Status"]))
        request = {"wiki_id": self.wiki, "limit": 1}
        front = self.read_view("About", actor="agent-a", **request)
        self.assertEqual(front["items"][0]["page_id"], self.page)
        second = self.read_view("About", actor="agent-a", cursor=front["next_cursor"], **request)
        self.assertEqual(second["items"][0]["page_id"], shared)
        self.assertEqual(second["items"][0]["cells"][0]["values"],
                         [{"fact_id": observation, "value": "Recorded at the source"}])

        direct = {"page_id": shared, "section": "About", "wiki_id": self.wiki}
        self.committed(self.command("knowledge.page_view_set", {"kind": "table", "section": "About"},
                                    {"page_id": shared}, {"view_revision": 0}, actor="other-reader"))
        shared_view = self.store.view("agent-a", "knowledge_page_view", direct)
        self.assertEqual([row["page_id"] for row in shared_view["items"]], [self.page, shared, last])
        self.rejected(self.store.view("other-reader", "knowledge_page_view", direct), "FORBIDDEN")

        version = self.store.view("other-reader", "workspace", origin)["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "agent-a", "present": False},
                                    origin, {"workspace_revision": version}, actor="other-reader"))
        rest = self.read_view("About", actor="agent-a", cursor=front["next_cursor"], **request)
        self.assertEqual([row["page_id"] for row in rest["items"]], [last])
        self.assertIsNone(rest["next_cursor"])
        self.assertNotIn("Recorded at the source", str(rest))
        self.rejected(self.store.view("agent-a", "knowledge_page_view", direct), "FORBIDDEN")

    def test_view_filters_preserve_a_long_label_when_casefold_expands_it(self):
        label = "ﬃ" * 300
        fact = self.fact(self.page, "Filter match", "Tasks", label, date=100)
        self.committed(self.setting("timeline", "Tasks", filter={"field": label}))
        result = self.read_view("Tasks")
        self.assertEqual(result["view"]["filter"], {"field": label})
        self.assertEqual([item["fact_id"] for item in result["items"]], [fact])
        self.committed(self.setting("timeline", "Tasks", expected=1))

    def test_invalid_config_and_unreadable_page_refuse_before_writing(self):
        self.rejected(self.setting("checklist", "Tasks", filter={"done": 1}), "INVALID_ARGUMENT")
        self.rejected(self.setting("table", "Tasks", columns=["Price", "price"]), "INVALID_ARGUMENT")
        self.rejected(self.setting("timeline", "Tasks", actor="outsider"), "FORBIDDEN")
        self.rejected(self.read_view("Tasks", actor="outsider"), "FORBIDDEN")
        self.assertIsNone(self.read_view("Tasks")["view"])
        self.committed(self.setting("checklist", "Tasks"))
        self.rejected(self.setting("timeline", "Tasks"), "REVISION_CONFLICT")
        self.assertEqual(self.read_view("Tasks")["view"]["kind"], "checklist")

    def test_checklist_filters_and_keeps_undated_open_tasks_ahead_of_done_tasks(self):
        future = self.task("Dated", 400)
        undated = self.task("Undated")
        done = self.task("Completed", 100)
        self.committed(self.complete(done, True, 1))
        self.committed(self.setting("checklist", "Tasks"))
        self.assertEqual([x["fact_id"] for x in self.read_view("Tasks")["items"]], [future, undated, done])
        self.committed(self.setting("checklist", "Tasks", expected=1, filter={"done": False, "owner_id": "agent-a"}))
        self.assertEqual([x["fact_id"] for x in self.read_view("Tasks")["items"]], [future, undated])

    def test_recording_a_task_proposal_preserves_date_and_owner(self):
        proposal = self.committed(self.command("knowledge.propose", {
            "subject": "Send report", "words": "Send the weekend report.",
            "why": "Follow-up from these notes",
            "source": {"kind": "message", "ref": self.opening["id"]},
            "placement": {"page_id": self.page, "field": "Tasks", "section": "Tasks"},
            "task": {"date_ms": 500, "owner_id": "agent-a"},
        }, {"wiki_id": self.wiki, "topic_id": "t1"}, actor="agent-a"))
        self.committed(self.setting("checklist", "Tasks"))
        self.assertEqual(self.read_view("Tasks")["items"], [])
        queue = {"wiki_id": self.wiki}
        self.assertEqual(self.store.view("owner", "knowledge_proposed", queue)["groups"][0]["facts"][0]["task"],
                         {"date_ms": 500, "owner_id": "agent-a"})
        self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": proposal["fact_id"], "fact_revision": 1}],
        }, {"wiki_id": self.wiki}, op="record-task"))
        item = self.read_view("Tasks")["items"][0]
        self.assertEqual({key: item[key] for key in ("fact_id", "date_ms", "owner_id")},
                         {"fact_id": proposal["fact_id"], "date_ms": 500, "owner_id": "agent-a"})
        self.committed(self.command("knowledge.record_undo", {}, {"wiki_id": self.wiki, "operation_id": "record-task"}))
        self.assertEqual(self.read_view("Tasks")["items"], [])
        restored = self.store.view("owner", "knowledge_proposed", queue)["groups"][0]["facts"][0]
        self.assertEqual(restored["fact_id"], proposal["fact_id"])
        self.assertEqual(restored["task"], {"date_ms": 500, "owner_id": "agent-a"})

    def test_correcting_a_task_keeps_its_date_owner_and_link_to_completion_history(self):
        original = self.task("Finish notes", 300)
        self.committed(self.complete(original, True, 1))
        corrected = self.committed(self.command("knowledge.supersede", {
            "subject": "Finish the final notes", "words": "Finish the final notes.", "sources": [],
        }, {"fact_id": original}, {"fact_revision": 2}))["fact_id"]
        self.committed(self.setting("checklist", "Tasks"))
        item = self.read_view("Tasks")["items"][0]
        self.assertEqual((item["fact_id"], item["date_ms"], item["owner_id"], item["done_by"]),
                         (corrected, 300, "agent-a", "owner"))
        history = self.store.view("owner", "knowledge_task_history", {"fact_id": corrected})
        self.assertEqual(history["supersedes_fact_id"], original)
        old = self.store.view("owner", "knowledge_task_history", {"fact_id": original})
        self.assertEqual([event["act"] for event in old["items"]], ["task_checked"])
