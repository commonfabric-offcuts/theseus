from __future__ import annotations

"""The closed target line and old archives must stay cheap on small opening pages."""

from contextlib import closing
import sqlite3
from unittest.mock import patch

from aim_next import dossier_feed, outcome_rules, stacks as positions
from aim_next.store import _connect
from test_posting_fixtures import choices
import test_stacks as stacks
import test_targets as targets


class OpeningChecks(targets.TargetCase):
    def assert_line(self):
        full = self.checks_view()
        statuses = [check["status"] for group in full["groups"] for check in group["checks"]]
        expected = {status: statuses.count(status) for status in outcome_rules.STATUSES}
        expected["total"] = len(statuses)
        with patch.object(self.store, "_checks_context", wraps=self.store._checks_context) as detailed:
            opening = self.store.view("owner", "topic_opening", {"topic_id": "t1"})
            self.assertNotIn("error", opening, opening)
            line = opening["header"]["outcome_target"]
            self.assertEqual((line["counts"], line["word"]), (expected, full["word"]))
            self.assertEqual(line, self.store.view("owner", "topic", {"topic_id": "t1"})["outcome_target"])
            self.assertEqual(detailed.call_count, 0, "A closed header should not reconstruct the checks chart")
        return expected

    def test_summary_matches_candidates_repeat_releases_reports_and_waits(self):
        for check in (targets.UNITS, targets.DURATION, targets.WAKE):
            self.committed(self.define(check))
        self.committed(self.command("pipeline.configure", {"enabled": True, "ships_in_releases": True},
                                    {"workspace_id": "w1"}, {"pipeline_revision": 0}))
        self.release(19, targets.SHA_19, "2026-11-01T05:00:00-08:00")
        for hour in (6, 7):
            self.record_run(targets.SHA_19, f"2026-11-01T0{hour}:00:00-08:00",
                            [targets.passed(), targets.measured("duration", 17)])
        self.assertEqual(self.assert_line()["holding"], 0)
        self.record_run(targets.SHA_20, "2026-11-02T05:00:00-08:00", [targets.measured("duration", 18)])
        self.assertEqual(self.assert_line()["holding"], 0)
        self.release(20, targets.SHA_20, "2026-11-02T06:00:00-08:00")
        self.assertEqual(self.assert_line()["holding"], 1)
        self.record_run(targets.SHA_NEW, "2026-11-03T05:00:00-08:00", [targets.measured("duration", 24)])
        self.assertEqual(self.assert_line()["failing"], 1)
        for day in (1, 2):
            at = f"2026-11-0{day}T08:00:00-08:00"
            self.committed(self.command("check.report", {"run": {"started_at": at, "finished_at": at, "tools": {}},
                                        "readings": [targets.measured("wake", 8)]}, {"workspace_id": "w1"}, actor="agent-b"))
        self.assertEqual(self.assert_line()["holding"], 1)
        self.post("Good enough?", addressees=["owner"], intent="ask", ask_wait=choices("Good enough?"),
                  subjects=[{"kind": "check", "ref": "wake"}])
        self.assertEqual(self.assert_line()["waiting"], 1)

    def test_problem_counts_use_the_same_release_window_and_current_definition_as_the_chart(self):
        check = dict(targets.WAKE, source="found-problems", check_id="problems", name="Problems", target_value=0)
        self.committed(self.define(check))
        self.assertEqual(self.assert_line()["not_run"], 1)
        for day in range(1, 7):
            self.release(day, str(day) * 40, f"2026-11-0{day}T05:00:00-08:00")
        self.assertEqual(self.assert_line()["holding"], 1)
        self.committed(self.command("problem.file", {"what": "The header changed", "kind": "defect",
                                                       "note": "Found while opening a discussion"},
                                    {"workspace_id": "w1"}, actor="agent-a"))
        self.assertEqual(self.assert_line()["failing"], 1)

    def test_sparse_history_respects_the_original_run_cutoff_before_filtering(self):
        for check in (targets.UNITS, targets.DURATION):
            self.committed(self.define(check))
        with sqlite3.connect(str(self.path)) as db:
            db.executemany("INSERT INTO check_runs(id,workspace_id,source,started_ms,finished_ms,tools,recorded_by,"
                           "base_for_commit,trial_of,without) VALUES(?,'w1',?,?,?,'{}','owner',?,?,?)",
                           [(str(i), "skill-check" if i == 401 else "reported", i, i,
                             "base" if i == 399 else None, "trial" if i == 400 else None,
                             "[]" if i == 400 else None) for i in range(402)])
            db.executemany("INSERT INTO check_readings(run_id,workspace_id,check_id,result,value,words)"
                           " VALUES(?,'w1',?,?,?,'sample')", [
                               ("0", "units", "passed", 1), ("1", "duration", "measured", 9),
                               ("2", "duration", "measured", 8), ("399", "units", "passed", 1),
                               ("400", "duration", "failed", 28), ("401", "units", "failed", 0)])
        counts = self.assert_line()
        self.assertEqual((counts["not_run"], counts["holding"]), (1, 1))


class OpeningArchives(stacks.StackCase):
    def test_recent_archive_proves_position_without_a_count_or_an_extra_walk(self):
        root = self.post("Dossier")
        reply = self.post("Second message", reply_to=root)
        through = self.sql("SELECT seq FROM messages WHERE id=?", (reply,))[0][0]
        self.committed(self.command("stack.aside", {"through": through}, {"message_id": root},
                                    {"aside_revision": 0}, actor="owner"))
        with closing(_connect(self.path)[0]) as db:
            for recent in (True, False):
                with self.subTest(recent=recent), \
                        patch.object(dossier_feed, "_dossier_totals", wraps=dossier_feed._dossier_totals) as walk, \
                        patch.object(positions, "_dossier_totals", side_effect=AssertionError("second walk")):
                    context = {} if recent else {"archive_window": None}
                    self.assertTrue(dossier_feed._archived(db, "owner", "t1", root, through, context))
                    item = {"id": reply, "topic_id": "t1"}
                    placed = positions.stack_positions(db, "owner", [item], context=context)[reply]
                    self.assertTrue(placed["below"])
                    if recent:
                        walk.assert_not_called()
                        self.assertNotIn("member_count", placed)
                    else:
                        walk.assert_called_once()
                        self.assertEqual(placed["member_count"], 2)

    def test_old_archives_use_a_shared_member_walk_with_individual_boundaries(self):
        roots = []
        for n in range(18):
            root = self.post("Dossier %s" % n)
            roots.append(root)
            through = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
            for actor in ("owner", "agent-a"):
                self.committed(self.command("stack.aside", {"through": through}, {"message_id": root},
                                            {"aside_revision": 0}, actor=actor))
            if n == 0:
                # This return predates every later root’s archive boundary.
                self.post("For this reader", reply_to=root, addressees=["owner"], intent="tell")
        self.post("A plain reply", reply_to=roots[1])
        self.post("Mine", reply_to=roots[2], actor="owner")
        self.post("Private", actor="owner", reply_to=roots[3], addressees=["agent-b"], whisper=True)
        with closing(_connect(self.path)[0]) as db:
            topic = self.store._topic(db, "owner", "t1")
            sql = []
            db.set_trace_callback(sql.append)
            with patch.object(dossier_feed, "_archive_window", return_value=None):
                rows, counts, _ = dossier_feed.page_roots(db, "owner", topic, limit=8)
            self.assertEqual(counts["archived"], 17)
            self.assertIn(roots[0], [row["id"] for row in rows])
            self.assertLessEqual(sum("WITH RECURSIVE members" in query for query in sql), 2)
            # An agent returns for any new visible reply from someone else.
            rows, counts, _ = dossier_feed.page_roots(db, "agent-a", topic, limit=8)
            self.assertEqual(counts["archived"], 17)
            self.assertIn(roots[2], [row["id"] for row in rows])
