from __future__ import annotations

from contextlib import closing
import sqlite3
from unittest.mock import patch

from aim_next.contract import _json
from aim_next.knowledge_wiki import WIKI_PLACEMENT_INDEX_UP
from aim_next.migrations import STEPS, migrate
from reader_fixture import ReaderCase
from tests.migration_fixtures import everything, schema


INDEX = "knowledge_history_placement_page"
BEFORE_INDEX, INDEX_VERSION = next(step[:2] for step in STEPS if step[2] is WIKI_PLACEMENT_INDEX_UP)
EARLIER_SECTIONS = """
    SELECT json_extract(h.detail,'$.after.section') AS name,min(h.at_ms)
    FROM knowledge_history h INDEXED BY knowledge_history_placement_page
    WHERE h.workspace_id=:workspace AND json_extract(h.detail,'$.after.page_id')=:page
      AND h.at_ms<:cutoff AND h.target_kind='fact' AND h.act='placed'
    GROUP BY json_extract(h.detail,'$.after.section')
    ORDER BY name
"""


class WikiPlacementIndexCase(ReaderCase):
    def page(self, name):
        return self.committed(self.command("knowledge.page_create", {"name": name, "kind": "Reference"},
                                           {"topic_id": "t1"}))["page_id"]

    def place(self, page, section, at_ms):
        fact = self.committed(self.command("knowledge.add", {
            "subject": "Observation", "words": "An isolated placement", "sources": [],
        }, {"topic_id": "t1"}))["fact_id"]
        with patch("aim_next.knowledge_pages._now_ms", return_value=at_ms):
            placed = self.committed(self.command("knowledge.place", {"page_id": page, "field": "Detail", "section": section},
                                                 {"fact_id": fact}, {"fact_revision": 1}))
        self.assertEqual(placed["fact_revision"], 2)

    def migrate_to(self, version):
        self.assertEqual(migrate(self.path, "test-instance", self.binding, version)["schema_version"], version)

    def test_migration_indexes_existing_and_new_placements_and_rolls_back_without_row_changes(self):
        page = self.page("Harbor")
        self.place(page, "Water", 100)
        self.migrate_to(BEFORE_INDEX)
        before = schema(self.path)
        records = everything(self.path)
        self.assertFalse(any(INDEX in statement for statement in before))

        self.migrate_to(INDEX_VERSION)
        new_indexes = set(schema(self.path)) - set(before)
        self.assertEqual(len(new_indexes), 1)
        self.assertIn("CREATE INDEX " + INDEX, next(iter(new_indexes)))
        self.assertEqual(everything(self.path), records)
        params = {"workspace": "w1", "page": page, "cutoff": 300}
        self.assertEqual(self.sql(EARLIER_SECTIONS, params), [("Water", 100)])
        # Store writes require the current schema. Return to the index step
        # before checking the new placement and its lossless rollback.
        migrate(self.path, "test-instance", self.binding)
        self.place(page, "Weather", 200)
        self.migrate_to(INDEX_VERSION)
        self.assertEqual(self.sql(EARLIER_SECTIONS, params), [("Water", 100), ("Weather", 200)])

        recorded = everything(self.path)
        self.migrate_to(BEFORE_INDEX)
        self.assertEqual(schema(self.path), before)
        self.assertEqual(everything(self.path), recorded)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
        self.migrate_to(INDEX_VERSION)
        self.assertEqual(self.sql(EARLIER_SECTIONS, params), [("Water", 100), ("Weather", 200)])

    def test_seek_before_time_cutoff_ignores_older_unrelated_page_placements(self):
        page, other = self.page("Harbor"), self.page("Another page")
        self.place(page, "Water", 11000)
        self.place(page, "Water", 12000)
        self.place(page, "Weather", 13000)
        params = {"workspace": "w1", "page": page, "cutoff": 13000}
        with closing(sqlite3.connect(self.path)) as db:
            plan = db.execute("EXPLAIN QUERY PLAN " + EARLIER_SECTIONS, params).fetchall()
            self.assertTrue(any(INDEX + " (workspace_id=? AND <expr>=? AND at_ms<?)" in row[3]
                                for row in plan), plan)

            def query_earlier_sections():
                steps = 0

                def step():
                    nonlocal steps
                    steps += 1
                    return 0

                db.set_progress_handler(step, 1)
                try:
                    rows = db.execute(EARLIER_SECTIONS, params).fetchall()
                finally:
                    db.set_progress_handler(None, 0)
                return rows, steps

            detail = _json({"after": {"page_id": other, "section": "Water"}})

            def insert_older_placements(start, end):
                with db:
                    db.executemany(
                        "INSERT INTO knowledge_history(id,workspace_id,target_kind,target_id,actor_id,operation_id,"
                        "act,target_revision,at_ms,detail) VALUES (?,'w1','fact','unrelated','owner',?,'placed',1,?,?)",
                        ((f"history-{at}", f"placement-{at}", at, detail) for at in range(start, end)),
                    )

            insert_older_placements(0, 10)
            query_earlier_sections()
            before = query_earlier_sections()
            insert_older_placements(10, 10010)
            query_earlier_sections()
            self.assertEqual(before[0], [("Water", 11000)])
            self.assertEqual(query_earlier_sections(), before)
