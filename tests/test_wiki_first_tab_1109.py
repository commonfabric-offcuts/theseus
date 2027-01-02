from __future__ import annotations

import test_wiki_timeline_questions_1105 as timeline


DAY = timeline.DAY


class WikiFirstTabPreviewTests(timeline.WikiTimelineQuestionCase):
    test_questions_page_between_past_and_future_in_both_orders = None

    def words(self, answer):
        return [row["subject"] for row in answer["items"]]

    def test_latest_six_and_exact_total_in_one_read(self):
        for n in range(1, 26):
            self.fact(f"Step {n}", DAY * n)
        self.setting()
        for args in ({}, {"timeline_day_ms": DAY * 40}):
            scope = {"wiki_id": self.wiki, "page_id": self.page, "section": "Dates", "limit": 6, **args}
            plain = self.store.view("owner", "knowledge_page_view", scope)
            got = self.store.view("owner", "knowledge_page_view", dict(scope, preview=True))
            self.assertEqual(self.words(plain), [f"Step {n}" for n in range(1, 7)])
            self.assertEqual(self.words(got), [f"Step {n}" for n in range(25, 19, -1)])
            self.assertEqual((got["total"], got["next_cursor"], got["view"]), (25, None, plain["view"]))
            self.rejected(self.store.view("owner", "knowledge_page_view",
                          dict(scope, preview=True, cursor=plain["next_cursor"])), "INVALID_ARGUMENT")
        for n in range(7):
            self.question(f"Open {n}?", field=f"Q{n}")
        wrong = self.fact("Disputed step", DAY * 24 + 5)
        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": wrong["fact_id"]}, {"fact_revision": wrong["fact_revision"]}))
        day = dict(scope, timeline_day_ms=DAY * 40, preview=True)
        got = self.store.view("owner", "knowledge_page_view", day)
        self.assertEqual(self.words(got), ["Step 25", "Disputed step", "Step 24", "Step 23", "Step 22", "Step 21"])
        self.assertEqual((got["items"][1]["validation_status"], got["total"]), ("disputed", 26))
        self.assertEqual(got["questions"], 7)
        tab = self.store.view("owner", "knowledge_page_view", {k: v for k, v in day.items() if k != "preview"} | {"limit": 100})
        self.assertEqual(len(tab["items"]), got["total"] + got["questions"])

    def test_section_rows_carry_the_kind(self):
        self.fact("Step", DAY)
        self.setting()
        added = self.committed(self.command("knowledge.add", {"subject": "Pier", "words": "Pier", "sources": []}, {"topic_id": "t1"}))
        self.committed(self.command("knowledge.place", {"page_id": self.page, "field": "Note", "section": "Plain", "cardinality": "many"}, {"fact_id": added["fact_id"]}, {"fact_revision": added["fact_revision"]}))
        got = self.store.view("owner", "knowledge_wiki_sections", {"wiki_id": self.wiki, "page_id": self.page, "disputed": True, "proposed": True})
        self.assertEqual([(row["name"], row["kind"]) for row in got["items"]],
                         [("Dates", "timeline"), ("Plain", "sentences")])

    def test_counts_cover_the_views_the_client_can_draw(self):
        plain = self.committed(self.command("knowledge.add", {
            "subject": "Pier", "words": "A plain section comes first.", "sources": [],
        }, {"topic_id": "t1"}))
        self.committed(self.command("knowledge.place", {"page_id": self.page, "field": "Note", "section": "About"},
                                    {"fact_id": plain["fact_id"]}, {"fact_revision": plain["fact_revision"]}))
        self.fact("Step", DAY)
        self.question("Open question?", field="Q")
        self.setting()
        args = {"wiki_id": self.wiki, "page_id": self.page, "disputed": True}
        plain_read = self.store.view("owner", "knowledge_wiki_sections", args)
        self.assertTrue(all("row_count" not in row for row in plain_read["items"]))
        picked = self.store.view("owner", "knowledge_wiki_sections", dict(args, preview_kinds=["timeline"]))
        self.assertEqual([(row["name"], row.get("row_count"), row.get("questions")) for row in picked["items"]],
                         [("About", None, None), ("Dates", 1, 1)])
