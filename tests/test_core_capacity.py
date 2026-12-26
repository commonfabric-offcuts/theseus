from __future__ import annotations

import json
from unittest import mock

from aim_next import covers, dossier_feed, outcome_asks, piece_clock
from aim_next.health import report_lines
from test_pipeline_steering import PipelineCase


class CoreCapacityCase(PipelineCase):
    def health(self, topic="t1", actor="owner"):
        args = {"capacity": True}
        if topic is not None:
            args["topic_id"] = topic
        return self.store.view(actor, "health", args, probe_passkey_helper=False)

    def by_name(self, answer, name):
        self.assertNotIn("error", answer, answer)
        return next(row for row in answer["core_capacity"] if row["name"] == name)

    def seed_payload_revisions(self, first, stop):
        for revision in range(first, stop):
            self.sql(
                "INSERT INTO message_acts(kind,message_id,topic_id,seq,owner,actor_id,value,at_ms,revision) "
                "SELECT 'cover',id,topic_id,seq,'','owner',?,sent_ms,? FROM messages WHERE id=?",
                (json.dumps({"payload": {"message_id": self.opening["id"]}}), revision, self.opening["id"]),
            )

    def test_indexed_revisions_warn_at_80_and_reach_capacity_at_100(self):
        with mock.patch.object(covers, "_GLOBAL_PAYLOAD_LIMIT", 5):
            self.seed_payload_revisions(1, 4)
            for count, status, percent, at_least in (
                (3, "ok", 60, False), (4, "warning", 80, False), (5, "capacity", 100, False),
                (6, "capacity", 120, True), (7, "capacity", 120, True),
            ):
                if count > 3:
                    self.seed_payload_revisions(count, count + 1)
                for _ in range(2):
                    answer = self.health()
                    row = self.by_name(answer, "_GLOBAL_PAYLOAD_LIMIT")
                    self.assertEqual((row["count"], row["status"], row["percent"], row["at_least"]),
                                     (min(count, 6), status, percent, at_least))
                    line = next(line for line in report_lines(answer, str) if "_GLOBAL_PAYLOAD_LIMIT" in line)
                    self.assertIn("warning" if status == "warning" else
                                  "crossed" if at_least else "at capacity" if count == 5 else "3/5", line)

    def test_front_page_counts_the_readers_open_roots_and_bounds_long_histories(self):
        root = self.post("Archive this dossier", actor="owner")
        end = self.sql("SELECT max(seq) FROM messages WHERE topic_id='t1'")[0][0]
        self.committed(self.command("stack.aside", {"through": end}, {"message_id": root},
                                    {"aside_revision": 0}))
        self.post("A reply in an existing dossier", actor="owner", reply_to=self.opening["id"])
        for actor in ("owner", "agent-a"):
            expected = self.store.view(actor, "topic_dossier_counts", {"topic_id": "t1"})["counts"]["open"]
            row = self.by_name(self.health(actor=actor), "_FRONT_PAGE_ROOT_LIMIT")
            self.assertEqual(row["count"], expected)
            self.assertEqual(row["scope"], {"kind": "topic", "id": "t1"})
        self.assertEqual(self.health(actor="outsider")["error"]["code"], "FORBIDDEN")
        for number in range(3):
            self.post(f"An ordinary reply {number}", actor="owner", reply_to=self.opening["id"])
        with mock.patch.object(dossier_feed, "_FRONT_PAGE_ROOT_LIMIT", 1):
            with mock.patch.object(dossier_feed, "_topic_root_rows", wraps=dossier_feed._topic_root_rows) as roots:
                row = self.by_name(self.health(), "_FRONT_PAGE_ROOT_LIMIT")
                self.assertEqual((row["count"], row["status"]), (None, "unavailable"))
                roots.assert_not_called()

    def test_workspace_counts_and_forecasts_are_scoped_and_preserve_exact_usage(self):
        self.committed(self.on(ships_in_releases=True))
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Other outcome", "purpose": "Another scope"}))
        for workspace, total in (("w1", 4), ("w2", 9)):
            self.sql("INSERT OR IGNORE INTO outcome_targets(workspace_id,version) VALUES (?,0)", (workspace,))
            for _ in range(total):
                self.sql("INSERT INTO outcome_target_revisions(workspace_id,revision,text,proposed_by,proposed_ms) "
                         "SELECT ?,coalesce(max(revision),0)+1,'Target wording','owner',1 "
                         "FROM outcome_target_revisions WHERE workspace_id=?", (workspace, workspace))
        for left in (None, 2):
            self.sql("INSERT INTO pipeline_stage_entries(piece_id,workspace_id,stage_id,round,entered_ms,entered_by,left_ms) "
                     "VALUES ('fixture-piece','w1','build',1,1,'owner',?)", (left,))
        due = [{"piece_id": "p-fixture", "forecast_id": str(i), "due_ms": 1} for i in range(5)]
        self.sql("INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)", (piece_clock.DUE, json.dumps(due)))
        with mock.patch.object(outcome_asks, "_RECORD_TARGET_LIMIT", 5), mock.patch.object(piece_clock, "QUEUE_LIMIT", 4):
            answer = self.health(topic=None)
            targets = self.by_name(answer, "_RECORD_TARGET_LIMIT")
            self.assertEqual((targets["count"], targets["status"], targets["scope"]),
                             (4, "warning", {"kind": "outcome", "id": "w1"}))
            self.assertEqual(self.by_name(answer, "_RECORD_STAGE_LIMIT")["count"], 2)
            clock = self.by_name(answer, "QUEUE_LIMIT")
            self.assertEqual((clock["count"], clock["status"], clock["at_least"]), (5, "capacity", False))
            foreign = self.health(topic=None, actor="other-reader")
            self.assertNotIn("_RECORD_TARGET_LIMIT", {row["name"] for row in foreign["core_capacity"]})

    def test_normal_reads_and_health_light_skip_capacity(self):
        from aim_next import core_capacity

        with mock.patch.object(core_capacity, "measure", side_effect=AssertionError("unexpected capacity probe")):
            for view, args in (
                ("health", {}), ("health_light", {}), ("topic_dossiers", {"topic_id": "t1"}),
                ("topic_dossier_counts", {"topic_id": "t1"}), ("for_you", {"window": True}),
            ):
                result = self.store.view("owner", view, args, probe_passkey_helper=False)
                self.assertNotIn("error", result, (view, result))
                self.assertNotIn("core_capacity", result, view)
