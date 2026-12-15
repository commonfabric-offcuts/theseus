from unittest.mock import patch

import test_wiki_views_1004 as tables
from reader_fixture import ReaderCase


class WikiListCase(ReaderCase):
    make_page = tables.WikiViewsCase.make_page
    include = tables.WikiViewsCase.include
    setting = tables.WikiViewsCase.setting
    read_view = tables.WikiViewsCase.read_view
    fact = tables.WikiViewsCase.fact

    def setUp(self):
        super().setUp()
        self.page = self.make_page("Field log")
        self.wiki = self.committed(self.command("wiki.create", {"name": "Field notes", "purpose": "keeps"},
                                               {"topic_id": "t1"}))["wiki_id"]
        self.include(self.page, 1)

    def record(self, subject, field, value, section="Sites"):
        return self.fact(self.page, subject, section, field, value=value)

    def wrong(self, fact):
        revision = self.sql("SELECT revision FROM knowledge_facts WHERE id=?", (fact,))[0][0]
        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": fact}, {"fact_revision": revision}))

    def save_view(self, expected=0, **options):
        columns = options.pop("columns", ["Status", "Opens"])
        return self.setting("table", "Sites", expected=expected, rows="records", columns=columns, **options)

    def read(self, **options):
        answer = self.read_view("Sites", wiki_id=self.wiki, **options)
        self.assertNotIn("error", answer, answer)
        return answer

    def test_list_can_be_saved_alone_and_old_table_shape_is_unchanged(self):
        self.record("Old pier", "Status", "Open")
        self.committed(self.save_view())
        before = self.read()
        self.assertNotIn("layout", before["view"])
        self.assertNotIn("disputed", before["items"][0])
        self.assertNotIn("page_id", before["items"][0])

        saved = self.committed(self.save_view(expected=1, layout="list"))
        self.assertTrue(saved["changed"])
        self.assertEqual(self.read()["view"]["layout"], "list")
        self.assertFalse(self.committed(self.save_view(expected=2, layout="list"))["changed"])
        self.assertEqual(self.committed(self.save_view(expected=2, order="name"))["view"]["layout"], "list")

        back = self.committed(self.save_view(expected=3, layout="table", order="position"))
        self.assertTrue(back["changed"])
        self.assertEqual(self.read()["items"], before["items"])

    def test_preference_reads_status_rows_as_list_without_saving_it(self):
        self.record("Old pier", "Status", "Open")
        self.committed(self.save_view())
        preferred = self.read(prefer_list=True)
        self.assertEqual(preferred["view"]["layout"], "list")
        self.assertEqual(preferred["items"][0]["disputed"], [])
        self.assertNotIn("layout", self.read()["view"])
        self.committed(self.save_view(expected=1, columns=["Opens"]))
        self.assertNotIn("layout", self.read(prefer_list=True)["view"])

    def test_unknown_and_non_table_layouts_are_refused(self):
        for layout in ("grid", None):
            with self.subTest(layout=layout):
                self.rejected(self.save_view(layout=layout), "INVALID_ARGUMENT")
        self.rejected(self.setting("timeline", "Sites", layout="list"), "INVALID_ARGUMENT")

    def test_two_newest_disputes_are_projected_only_for_the_paged_record(self):
        for offset, value in enumerate(("2024", "2025", "2026")):
            with patch("aim_next.knowledge._now_ms", return_value=1_797_000_000_000 + offset):
                self.wrong(self.record("Old pier", "Opens", value))
        self.record("Old pier", "Opens", "2027")
        self.record("Ferry", "Status", "Planned")
        self.wrong(self.record("Closed yard", "Status", "Open"))
        self.wrong(self.record("Old pier", "Opens", "Unrelated", section="Other"))
        self.committed(self.save_view(layout="list", order="name"))

        first = self.read(limit=1)
        ferry, = first["items"]
        self.assertEqual((ferry["name"], ferry["disputed"]), ("Ferry", []))
        last = self.read(limit=1, cursor=first["next_cursor"])
        self.assertIsNone(last["next_cursor"])
        pier, = last["items"]
        self.assertEqual(pier["name"], "Old pier")
        self.assertEqual([fact["value"] for fact in pier["disputed"]], ["2026", "2025"])
        self.assertEqual([fact["words"] for fact in pier["disputed"]], ["Old pier", "Old pier"])
        self.assertEqual([fact["value"] for fact in pier["cells"][1]["values"]], ["2027"])

    def test_record_names_a_current_page_only_in_this_wiki(self):
        inside = self.make_page("Old Pier", "Place")
        self.make_page("Ferry", "Place")
        self.include(inside, 2)
        for subject in ("old  pier", "Ferry", "Yard"):
            self.record(subject, "Status", "Open")
        self.committed(self.save_view(layout="list"))
        targets = {item["subject_key"]: item["page_id"] for item in self.read()["items"]}
        self.assertEqual(targets, {"old pier": inside, "ferry": None, "yard": None})

    def test_page_rows_project_only_disputes_on_the_page_subject(self):
        self.fact(self.page, "Field log", "About", "Status", value="Open")
        own = self.fact(self.page, "Field log", "About", "Opens", value="2026")
        self.wrong(own)
        another = self.fact(self.page, "Ferry", "About", "Opens", value="Elsewhere")
        self.wrong(another)
        self.committed(self.setting("table", "Pages", columns=["Status"], layout="list"))
        rows = self.read_view("Pages", wiki_id=self.wiki)["items"]
        self.assertEqual([fact["fact_id"] for fact in rows[0]["disputed"]], [own])

    def test_shared_record_destination_requires_origin_access_and_a_unique_match(self):
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Independent field team",
                                                        "team": ["agent-a"]}, actor="other-reader"))
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                 "VALUES ('t2','w2','Shared field records','other-reader',1)")
        shared = self.make_page("Old pier", topic="t2", actor="other-reader")
        self.include(shared, 2)
        self.record("Old pier", "Status", "Open")
        self.committed(self.save_view(layout="list"))
        self.assertIsNone(self.read()["items"][0]["page_id"])
        accessible = self.read_view("Sites", wiki_id=self.wiki, actor="agent-a")
        self.assertEqual(accessible["items"][0]["page_id"], shared)
        local = self.make_page("Old pier", "Place")
        self.include(local, 3)
        self.assertEqual(self.read()["items"][0]["page_id"], local)
        ambiguous = self.read_view("Sites", wiki_id=self.wiki, actor="agent-a")
        self.assertIsNone(ambiguous["items"][0]["page_id"])
