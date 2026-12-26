from __future__ import annotations

import io
import json
import sqlite3
from contextlib import closing
from pathlib import Path
from unittest import mock

from aim_next import cli, core_capacity, covers, dossier_feed, outcome_asks, piece_clock
from aim_next.contract import Refusal
from aim_next.health import report_lines
from aim_next.profile import write_profile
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

    def test_front_page_budget_uses_the_same_visible_history_as_the_root_count(self):
        for number in range(6):
            self.post(f"Public reply {number}", actor="owner", reply_to=self.opening["id"])
        unsent = self.post("Removed before exposure", actor="owner")
        self.committed(self.command("message.unsend", target={"message_id": unsent}, actor="owner"))

        def reading(actor):
            row = self.by_name(self.health(actor=actor), "_FRONT_PAGE_ROOT_LIMIT")
            return row["count"], row["status"]

        with mock.patch.object(dossier_feed, "_FRONT_PAGE_ROOT_LIMIT", 2):
            self.assertEqual(reading("agent-b"), (1, "ok"))
            whisper = self.post("Private note", actor="owner", whisper=True, addressees=["agent-a"])
            for actor in ("owner", "agent-a"):
                self.assertEqual(reading(actor), (2, "capacity"))
            self.assertEqual(reading("agent-b"), (1, "ok"))
            self.committed(self.command("message.edit", {"body": "Private note, corrected"},
                                        {"message_id": whisper}, {"message_revision": 1}, actor="owner"))
            withdrawn = self.post("Unseen private note", actor="owner", whisper=True, addressees=["agent-a"])
            self.committed(self.command("message.unsend", target={"message_id": withdrawn}, actor="owner"))
            for actor in ("owner", "agent-a"):
                self.assertEqual(reading(actor), (2, "capacity"))
            self.assertEqual(reading("agent-b"), (1, "ok"))
            self.post("Private reply", actor="agent-a", whisper=True, addressees=["owner"], reply_to=whisper,
                      reply_without_quote="This answers the whole note.")
            for actor in ("owner", "agent-a"):
                self.assertEqual(reading(actor), (None, "unavailable"))
            self.assertEqual(reading("agent-b"), (1, "ok"))

            self.post("The last public reply within the budget", actor="owner", reply_to=self.opening["id"])
            self.assertEqual(reading("agent-b"), (1, "ok"))
            self.post("A public reply above the budget", actor="owner", reply_to=self.opening["id"])
            self.assertEqual(reading("agent-b"), (None, "unavailable"))

    def test_unrelated_whispers_do_not_add_work_to_the_archived_root_count(self):
        root = self.opening["id"]
        through = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
        self.committed(self.command("stack.aside", {"through": through}, {"message_id": root},
                                    {"aside_revision": 0}, actor="agent-b"))
        with closing(sqlite3.connect(self.path)) as db:
            db.row_factory = sqlite3.Row
            # SQLite can invoke the progress handler while preparing SQL.
            # Load the schema before comparing the VM work of the reads.
            self.assertEqual(dossier_feed.front_page_root_count(db, "agent-b", {"id": "t1"}), 0)

            def measure():
                steps = 0

                def step():
                    nonlocal steps
                    steps += 1
                    return 0

                db.set_progress_handler(step, 1)
                try:
                    count = dossier_feed.front_page_root_count(db, "agent-b", {"id": "t1"})
                finally:
                    db.set_progress_handler(None, 0)
                return count, steps

            before = measure()
            self.assertEqual(before[0], 0)
            # The probe uses message metadata and recipient indexes.
            with db:
                db.executemany(
                    "INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,reply_to,"
                    "operation_id,sent_ms,private_to) VALUES (?,'t1','owner','Private fixture','[]','[]',?,?,?,1,'agent-a')",
                    ((f"fixture-whisper-{n}", '["agent-a"]', root, f"fixture-op-{n}") for n in range(8193)),
                )
                db.execute("INSERT INTO message_addressees SELECT topic_id,private_to,seq "
                           "FROM messages WHERE private_to='agent-a'")
            self.assertEqual(measure(), before)
            self.post("An ordinary reply returns this dossier", actor="owner", reply_to=root)
            self.assertEqual(measure()[0], 1)

    def test_front_page_follows_a_moved_whispers_current_topic(self):
        self.build_topic("destination")
        self.committed(self.command("participation.set", {"actor_id": "agent-a", "present": True},
                                    target={"topic_id": "destination"}))
        whisper = self.post("Move this private dossier", actor="owner", whisper=True, addressees=["agent-a"])
        self.committed(self.command("stack.move", {"topic_id": "destination"}, {"message_id": whisper},
                                    {"source_topic_id": "t1", "move_revision": 0}))
        for actor in ("owner", "agent-a"):
            self.assertEqual(self.by_name(self.health(actor=actor), "_FRONT_PAGE_ROOT_LIMIT")["count"], 1)
            self.assertEqual(self.by_name(self.health("destination", actor), "_FRONT_PAGE_ROOT_LIMIT")["count"], 2)

    def test_workspace_counts_and_forecasts_are_scoped_and_preserve_exact_usage(self):
        self.committed(self.on(ships_in_releases=True))
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Other outcome", "purpose": "Another scope"}))
        for workspace, total in (("w1", 4), ("w2", 9)):
            self.sql("INSERT OR IGNORE INTO outcome_targets(workspace_id,version) VALUES (?,0)", (workspace,))
            for index in range(total + 3):
                ask = self.opening["id"] if index < total else None
                self.sql("INSERT INTO outcome_target_revisions(workspace_id,revision,text,proposed_by,proposed_ms,ask_message_id) "
                         "SELECT ?,coalesce(max(revision),0)+1,'Target wording','owner',1,? "
                         "FROM outcome_target_revisions WHERE workspace_id=?", (workspace, ask, workspace))
        for left, ask in ((None, self.opening["id"]), (2, self.opening["id"]), (3, None)):
            self.sql("INSERT INTO pipeline_stage_entries(piece_id,workspace_id,stage_id,round,entered_ms,entered_by,left_ms,ask_message_id) "
                     "VALUES ('fixture-piece','w1','build',1,1,'owner',?,?)", (left, ask))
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

    def test_outcome_history_is_bounded_before_the_matching_rows_are_counted(self):
        for _ in range(5):
            self.sql("INSERT INTO pipeline_stage_entries(piece_id,workspace_id,stage_id,round,"
                     "entered_ms,entered_by,left_ms) VALUES ('historical-piece','w1','build',1,1,'owner',2)")
        with mock.patch.object(outcome_asks, "_RECORD_STAGE_LIMIT", 1):
            row = self.by_name(self.health(), "_RECORD_STAGE_LIMIT")
            self.assertEqual((row["count"], row["status"]), (None, "unavailable"))

    def test_default_uses_the_largest_public_summary_and_skips_an_unreadable_topic(self):
        self.committed(self.on(ships_in_releases=True))
        self.post("A second public message in the larger topic", actor="owner")
        self.build_topic("t-newer", "A newer topic with only its opening")
        answer = self.health(topic=None)
        self.assertEqual(self.by_name(answer, "_FRONT_PAGE_ROOT_LIMIT")["scope"],
                         {"kind": "topic", "id": "t1"})
        read_topic = self.store._topic

        def restricted(db, actor, topic, *args, **kwargs):
            if topic == "t1":
                raise Refusal("FORBIDDEN", "Topic is not readable")
            return read_topic(db, actor, topic, *args, **kwargs)

        with mock.patch.object(self.store, "_topic", side_effect=restricted):
            automatic = self.health(topic=None)
            self.assertNotIn("error", automatic, automatic)
            row = self.by_name(automatic, "_FRONT_PAGE_ROOT_LIMIT")
            self.assertEqual((row["count"], row["status"], row["scope"]), (None, "unavailable", {"kind": "topic"}))
            self.assertEqual(self.health()["error"]["code"], "FORBIDDEN")
        with mock.patch.object(core_capacity, "DEFAULT_TOPIC_LIMIT", 1):
            automatic = self.health(topic=None)
            row = self.by_name(automatic, "_FRONT_PAGE_ROOT_LIMIT")
            self.assertEqual((row["count"], row["status"], row["scope"]), (None, "unavailable", {"kind": "topic"}))
            self.assertIn("choose a readable topic with --topic", "\n".join(report_lines(automatic, str)))
            self.assertEqual(self.by_name(self.health(), "_FRONT_PAGE_ROOT_LIMIT")["scope"]["id"], "t1")

    def test_cli_capacity_is_opt_in(self):
        profile = Path(self.temp.name).resolve() / "capacity-agent.json"
        write_profile(profile, str(self.path.resolve()), "test-instance", "agent-a", binding=self.binding)
        for flags, wanted in (((), False), (("--capacity",), True), (("--topic", "t1"), True)):
            out, err = io.StringIO(), io.StringIO()
            result = cli.main(["--profile", str(profile), "health", *flags], stdin=io.BytesIO(), stdout=out, stderr=err)
            self.assertEqual(result, 0, err.getvalue())
            self.assertEqual("Core capacity" in out.getvalue(), wanted)
            if flags == ("--topic", "t1"):
                self.assertIn("Open dossier roots", out.getvalue())

    def test_normal_reads_and_health_light_skip_capacity(self):
        with mock.patch.object(core_capacity, "measure", side_effect=AssertionError("unexpected capacity probe")):
            for view, args in (
                ("health", {}), ("health_light", {}), ("topic_dossiers", {"topic_id": "t1"}),
                ("topic_dossier_counts", {"topic_id": "t1"}), ("for_you", {"window": True}),
            ):
                result = self.store.view("owner", view, args, probe_passkey_helper=False)
                self.assertNotIn("error", result, (view, result))
                self.assertNotIn("core_capacity", result, view)
