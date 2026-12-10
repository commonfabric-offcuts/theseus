import hashlib
import io
import sqlite3
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from fixtures.scale_1250 import construction_batch
from aim_next.contract import LIMITS, Refusal, _json
from aim_next.operation_records import record_operation
from aim_next.piece_clock import PREFIX as CLOCK_PREFIX
from aim_next.team_outputs import PAYLOAD_CANDIDATES, RECENT_MS, RELEASE_OUTPUTS, TIMED_HISTORY_START_MS, TIMED_OUTPUTS
import test_pipeline_steering as pipeline_fixture
import test_store as store_fixture


NOW = int(datetime(2026, 12, 7, 12, tzinfo=timezone.utc).timestamp() * 1000)
PREVIEW = "workspace_team_card_outputs"
HISTORY = "workspace_team_card_output_history"


def legacy_operation(db, actor, operation, fingerprint, kind, receipt, ms, *, writer=None):
    record_operation(db, actor, operation, fingerprint, kind, receipt, None, writer=writer)


class TeamOutputCase(unittest.TestCase):
    setUp = store_fixture.StoreCase.setUp
    command = store_fixture.StoreCase.command
    sql = store_fixture.StoreCase.sql
    workspace = store_fixture.StoreCase.workspace
    create_topic = store_fixture.StoreCase.create_topic
    save_draft = store_fixture.StoreCase.save_draft
    prepare = store_fixture.StoreCase.prepare
    on = pipeline_fixture.PipelineCase.on
    stages = pipeline_fixture.PipelineCase.stages
    add = pipeline_fixture.PipelineCase.add
    build_topic = pipeline_fixture.PipelineCase.build_topic

    def write(self, kind, args, target, expected=None, *, actor="agent-a", at=NOW - 10):
        with patch("aim_next.delivery._now_ms", return_value=at):
            return self.committed(self.command(kind, args, target, expected, actor=actor))

    def committed(self, reply):
        self.assertEqual(reply["status"], "committed", reply)
        return reply["result"]

    def page(self, item, title, at=NOW - 10, revision=1, scope=("workspace", "w1")):
        target = {"item_id": item}
        if revision == 1:
            target["owner_scope"] = {"kind": scope[0], "id": scope[1]}
        return self.write("memory.create" if revision == 1 else "memory.revise",
                          {"title": title, "body": "Notebook text", "attachments": [], "references": []},
                          target, {"item_revision": revision - 1}, at=at)

    def preview(self, actors=("agent-a",), actor="owner"):
        with patch("aim_next.team_outputs._now_ms", return_value=NOW):
            return self.store.view(actor, PREVIEW, {"workspace_id": "w1", "actor_ids": list(actors), "time_zone": "UTC"})

    def history(self, **args):
        with patch("aim_next.team_outputs._now_ms", return_value=NOW):
            return self.store.view("owner", HISTORY, {"workspace_id": "w1", "actor_id": "agent-a", **args})

    def calendar(self, actors=("agent-a",), start="2026-11-28", reader="owner"):
        with patch("aim_next.team_calendar._now_ms", return_value=NOW):
            result = self.store.view(reader, "workspace_team_card_calendar", {
                "workspace_id": "w1", "actor_ids": list(actors), "start_date": start, "time_zone": "UTC",
            })
        return {card["actor_id"]: {day["date"]: day for day in card["days"]} for card in result["items"]}

    def test_calendar_output_counts_match_readable_day_details(self):
        self.create_topic()
        prior_day = NOW - 24 * 60 * 60 * 1000
        self.page("dated", "First revision", at=prior_day)
        self.page("dated", "Second revision on the same day", at=prior_day + 1, revision=2)
        self.page("dated", "Today's revision", revision=3)
        hidden = self.write("workspace.create", {"id": "private", "title": "Private"}, {})["conversation_id"]
        self.page("private-page", "Private Notebook", scope=("workspace", "private"))
        with patch("aim_next.store.record_operation", side_effect=legacy_operation):
            self.page("undated", "Undated Notebook")
        media_id, _ = self.publish_file()
        self.write("message.post", {"body": "Hidden file", "attachments": [{"id": media_id}]}, {"topic_id": hidden})
        mid = self.write("message.post", {"body": "A file and cover", "attachments": [{"id": media_id}]},
                         {"topic_id": "t1"})["message_id"]
        revision = self.store.view("agent-a", "dossier_cover", {"message_id": mid})["cover_revision"]
        cover = self.write("stack.cover",
                           {"nature": "Build", "payload": {"text": "A result", "message_id": mid, "kind": "answer"}},
                           {"message_id": mid}, {"cover_revision": revision}, actor="owner")
        result = self.calendar(("agent-a", "agent-b"))
        for day, expected in (("2026-12-05", 0), ("2026-12-06", 1), ("2026-12-07", 3), ("2026-12-08", 0)):
            self.assertEqual(result["agent-a"][day]["output_count"], expected, day)
            self.assertEqual(result["agent-b"][day]["output_count"], 0, day)
            with (patch("aim_next.team_calendar._now_ms", return_value=NOW),
                  patch("aim_next.team_outputs._now_ms", return_value=NOW)):
                detail = self.store.view("owner", "workspace_team_card_day", {
                    "workspace_id": "w1", "actor_id": "agent-a", "date": day, "time_zone": "UTC",
                })
            self.assertEqual(len(detail["outputs"]), expected, day)
        self.assertEqual(result["agent-a"]["2026-12-06"]["post_count"], 0)
        with patch("aim_next.message_edit.held_ids", return_value={mid}):
            held = self.calendar(reader="agent-b")
        self.assertEqual(held["agent-a"]["2026-12-07"]["output_count"], 1)
        self.sql("DELETE FROM message_file_carriers WHERE message_id=? AND media_id=?", (mid, media_id))
        self.assertEqual(self.calendar()["agent-a"]["2026-12-07"]["output_count"], 2)
        self.write("stack.cover", {"payload": None}, {"message_id": mid}, {"cover_revision": cover["cover_revision"]})
        self.assertEqual(self.calendar()["agent-a"]["2026-12-07"]["output_count"], 1)

    def test_preview_caps_at_six_and_pages_the_same_order_across_equal_times(self):
        self.workspace()
        for index in range(9):
            self.page(f"p-{index}", f"Page {index}")
        card, = self.preview()["items"]
        self.assertEqual([row["title"] for row in card["outputs"]], [f"Page {i}" for i in range(8, 2, -1)])
        self.page("new", "Added after the preview")
        page = self.history(limit=2, cursor=card["next_cursor"])
        self.assertEqual([row["title"] for row in page["outputs"]], ["Page 2", "Page 1"])
        last = self.history(limit=2, cursor=page["next_cursor"])
        self.assertEqual([row["title"] for row in last["outputs"]], ["Page 0"])
        self.assertIsNone(last["next_cursor"])

    def test_older_visible_pages_follow_the_preview_and_untimed_pages_come_last(self):
        self.workspace()
        with patch("aim_next.store.record_operation", side_effect=legacy_operation):
            self.page("unique", "Original")
            self.page("undated", "Undated")
        self.page("unique", "Revised", revision=2)
        self.page("old", "Older page", at=NOW - RECENT_MS - 1)
        card, = self.preview()["items"]
        self.assertEqual([row["title"] for row in card["outputs"]], ["Revised"])
        self.assertEqual(card["outputs"][0]["opening"], "Notebook text")
        rows = self.history()["outputs"]
        self.assertEqual([row["title"] for row in rows], ["Revised", "Older page", "Undated"])
        self.assertIsNone(rows[-1]["recorded_ms"])

    def test_visibility_applies_before_selection_and_to_other_team_memberships(self):
        self.workspace()
        self.write("workspace.create", {"id": "private", "title": "Private"}, {}, actor="agent-a")
        self.page("hidden", "Private work", scope=("workspace", "private"))
        self.page("visible", "Visible")
        result = self.preview(("agent-a", "agent-b"))
        self.assertEqual([[row["title"] for row in card["outputs"]] for card in result["items"]], [["Visible"], []])
        self.assertEqual(self.preview(("owner",))["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.preview(("agent-a", "agent-a"))["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.history(cursor={"before": False})["error"]["code"], "INVALID_ARGUMENT")

    def test_moving_an_authored_page_keeps_its_output_and_updates_its_location(self):
        self.create_topic()
        self.page("authored", "Original page", at=NOW - 20)
        self.write("memory.move", {"owner_scope": {"kind": "topic", "id": "t1"}},
                   {"item_id": "authored"}, {"item_revision": 1})
        row, = self.history()["outputs"]
        self.assertEqual(row["title"], "Original page")
        self.assertEqual(row["recorded_ms"], NOW - 20)
        self.assertEqual(row["owner_scope"], {"kind": "topic", "id": "t1"})
        self.assertEqual(row["source_ref"], {"kind": "memory", "id": "authored", "revision": 1})

    def publish_file(self):
        data = b"attachment"
        media_id, publish_id = "media-file-488", "publish-file"
        self.write("media.begin", {"name": "report.txt", "content_type": "text/plain", "size_bytes": len(data),
                                  "sha256": hashlib.sha256(data).hexdigest(), "publish_operation_id": publish_id},
                   {"media_id": media_id}, {"media_revision": 0})
        self.committed(self.store.publish_media("agent-a", {
            "v": 1, "instance_id": "test-instance", "operation_id": publish_id, "kind": "media.publish",
            "target": {"media_id": media_id}, "args": {}, "expected": {"authority": self.pin, "media_revision": 1},
        }, io.BytesIO(data)))
        return media_id, hashlib.sha256(data).hexdigest()

    def test_dated_legacy_file_is_in_recent_history_and_its_half_open_day(self):
        self.create_topic()
        media_id, _ = self.publish_file()
        recorded = TIMED_HISTORY_START_MS - 1
        with patch("aim_next.store.record_operation", side_effect=legacy_operation), \
                patch("aim_next.conversation._now_ms", return_value=recorded):
            message = self.write("message.post", {"body": "Nov 30 file", "attachments": [{"id": media_id}]},
                                 {"topic_id": "t1"})["message_id"]
        card, = self.preview()["items"]
        output, = card["outputs"]
        self.assertEqual((output["kind"], output["recorded_ms"], output["source_ref"]["id"]),
                         ("file", recorded, message))
        self.assertEqual(self.history()["outputs"], [output])
        self.assertEqual(self.history(cursor=card["next_cursor"])["outputs"], [])
        self.assertEqual(self.calendar()["agent-a"]["2026-12-01"]["output_count"], 1)
        with sqlite3.connect(str(self.path)) as db, patch("aim_next.team_outputs._now_ms", return_value=NOW):
            db.row_factory = sqlite3.Row
            outputs = self.store._team_card_day_outputs
            self.assertEqual(outputs(db, "owner", "agent-a", recorded - 1, recorded)["outputs"], [])
            self.assertEqual(outputs(db, "owner", "agent-a", recorded, recorded + 1)["outputs"], [output])
            self.assertEqual(outputs(db, "owner", "agent-a", recorded + 1, recorded + 2)["outputs"], [])

    def test_file_and_current_payload_on_one_post_survive_paging_and_keep_viewer_fields(self):
        self.create_topic()
        media_id, sha256 = self.publish_file()
        mid = self.write("message.post", {"body": "File", "attachments": [{"id": media_id}]}, {"topic_id": "t1"})["message_id"]
        cover = self.store.view("agent-a", "dossier_cover", {"message_id": mid})
        result = self.write("stack.cover", {"nature": "Build", "payload": {"text": "A result", "message_id": mid, "kind": "answer"}},
                            {"message_id": mid}, {"cover_revision": cover["cover_revision"]}, actor="owner")
        first = self.history(limit=1)
        row, = first["outputs"]
        self.assertEqual(row["kind"], "file")
        self.assertEqual(row["source_ref"], {"kind": "message", "id": mid})
        self.assertEqual(row["attachment"]["sha256"], sha256)
        self.assertTrue(all(isinstance(v, (str, int)) for v in first["next_cursor"]["before"]))
        self.sql("DELETE FROM message_file_carriers WHERE message_id=? AND media_id=?", (mid, media_id))
        second = self.history(limit=1, cursor=first["next_cursor"])
        row, = second["outputs"]
        self.assertEqual((row["kind"], row["payload_kind"], row["link"]), ("payload", "answer", None))
        self.assertEqual(row["cover_root_id"], mid)
        self.assertIsNone(second["next_cursor"])
        self.write("stack.cover", {"payload": None}, {"message_id": mid}, {"cover_revision": result["cover_revision"]})
        self.assertEqual(self.history()["outputs"], [])

    def test_output_bound_keeps_existing_rows_when_cover_focus_ids_fill_the_packet(self):
        output = {"kind": "payload", "title": "Same payload", "source_ref": {"kind": "message", "id": "source"}}
        for container in (lambda row: {"outputs": [row]}, lambda row: {"items": [{"outputs": [row]}]}):
            original = container(dict(output))
            enlarged = container(dict(output, cover_root_id="cover-root"))
            original_size = len(_json(original).encode("utf-8"))
            with patch.dict(LIMITS, summary_utf8_bytes=original_size):
                self.assertEqual(self.store._team_output_bound(enlarged), original)
            with patch.dict(LIMITS, summary_utf8_bytes=original_size - 1):
                with self.assertRaises(Refusal) as refused:
                    self.store._team_output_bound(original)
                self.assertEqual(refused.exception.code, "VIEW_TOO_LARGE")

    def test_release_rows_attribute_only_the_agents_own_piece_and_respect_day_bounds(self):
        self.workspace()
        self.committed(self.on(ships_in_releases=True))
        self.stages({"stage_id": "build", "name": "Build"},
                    {"stage_id": "combine", "name": "Combine", "scope": "release"})
        number = self.add("Agent output", section="now", size="small")
        self.build_topic("abandoned-output")
        self.build_topic("abandoned-carry")
        with patch("aim_next.pipeline._now_ms", return_value=NOW - 30):
            earlier = self.write("pipeline.piece_start", {"numbers": [number], "topic_id": "abandoned-output", "stage_id": "build"},
                                 {"workspace_id": "w1"}, actor="agent-b")["piece_id"]
            self.write("pipeline.combine", {"piece_ids": [earlier], "topic_id": "abandoned-carry", "commit_sha": "b" * 40},
                       {"workspace_id": "w1"}, actor="owner")
            for section in ("dropped", "now"):
                version = self.store.view("owner", "pipeline_item", {"workspace_id": "w1", "number": number})["item"]["version"]
                fields = {"section": section}
                if section == "dropped":
                    fields["underway_confirmed"] = True
                self.write("pipeline.item_move", fields, {"workspace_id": "w1", "number": number},
                           {"item_revision": version}, actor="owner")
        self.build_topic("agent-output")
        with patch("aim_next.pipeline._now_ms", return_value=NOW - 30):
            piece = self.write("pipeline.piece_start", {"numbers": [number], "topic_id": "agent-output", "stage_id": "build"},
                               {"workspace_id": "w1"})["piece_id"]
        self.build_topic("combined-output")
        with patch("aim_next.pipeline._now_ms", return_value=NOW - 30):
            combined = self.write("pipeline.combine", {"piece_ids": [piece], "topic_id": "combined-output", "commit_sha": "a" * 40},
                                  {"workspace_id": "w1"}, actor="owner")
        deployed = datetime.fromtimestamp((NOW - 20) / 1000, timezone.utc).isoformat(timespec="milliseconds")
        with patch("aim_next.store._now_ms", return_value=NOW - 10):
            result = self.store.record_release({"release": combined["release_number"], "commit": "a" * 40,
                                                "deployed_at": deployed, "items": [number], "source": "deploy"})
        self.assertTrue(result["recorded"], result)
        cards = self.preview(("agent-a", "agent-b"))["items"]
        release, = cards[0]["releases"]
        self.assertEqual((release["release"], release["item_numbers"]), (combined["release_number"], [number]))
        self.assertEqual(cards[0]["outputs"], [release])
        self.assertEqual(cards[1]["releases"], [])
        counted = self.calendar(("agent-a", "agent-b"))
        self.assertEqual(counted["agent-a"]["2026-12-07"]["output_count"], 1)
        self.assertEqual(counted["agent-b"]["2026-12-07"]["output_count"], 0)
        self.assertEqual(self.history(limit=1)["outputs"], [release])
        self.assertEqual(self.history(cursor=cards[0]["next_cursor"])["outputs"], [])
        self.sql("DELETE FROM metadata WHERE key=?", (CLOCK_PREFIX + "live:" + str(number),))
        self.assertEqual(self.preview(("agent-a", "agent-b"))["items"], cards)
        with sqlite3.connect(str(self.path)) as db, patch("aim_next.team_outputs._now_ms", return_value=NOW):
            db.row_factory = sqlite3.Row
            self.assertEqual(self.store._team_card_day_outputs(db, "owner", "agent-a", NOW - 100, NOW - 20)["releases"], [])
            self.assertEqual(self.store._team_card_day_outputs(db, "owner", "agent-a", NOW - 20, NOW)["releases"], [release])

    def test_the_output_walk_probes_messages_payloads_and_revisions_by_key(self):
        self.workspace()
        plan = self.sql("EXPLAIN QUERY PLAN " + TIMED_OUTPUTS, {
            "member": "agent-a", "actor": "owner", "since": 0, "until": NOW,
            "before_ms": NOW, "before_op": 9223372036854775807, "exact_operations": "[]",
            "expand_files": True, "expand_pages": True,
        })
        details = "\n".join(row[-1] for row in plan)
        for expected in ("SEARCH o USING INDEX sqlite_autoindex_operations_1", "SEARCH m USING INDEX",
                         "SEARCH i USING COVERING INDEX owned_media", "SEARCH f USING PRIMARY KEY",
                         "SEARCH a USING INDEX cover_payloads", "SEARCH rev USING INDEX"):
            self.assertIn(expected, details)
        self.assertNotIn("SCAN m ", details)
        self.assertNotIn("operations_actor_recorded", details)
        self.assertIn("SEARCH newer_op USING INDEX sqlite_autoindex_operations_1", details)
        plan = self.sql("EXPLAIN QUERY PLAN " + PAYLOAD_CANDIDATES, {
            "members": '["agent-a","agent-b"]', "actor": "owner", "since": 0,
            "until": NOW, "legacy_until": TIMED_HISTORY_START_MS, "before_ms": NOW,
        })
        payload_plan = "\n".join(row[-1] for row in plan)
        self.assertIn("SEARCH a USING INDEX cover_payloads", payload_plan)
        self.assertIn("SEARCH m USING INDEX", payload_plan)
        self.assertIn("SEARCH o USING INDEX sqlite_autoindex_operations_1", payload_plan)

    def test_visible_results_continue_past_small_file_and_payload_lookups(self):
        self.create_topic()
        private_topic = self.write("workspace.create", {"id": "private", "title": "Private", "team": ["agent-b"]},
                                   {})["conversation_id"]
        self.page("first", "Earlier page", at=NOW - 1000)
        media_id, _ = self.publish_file()

        def post_output(topic, count):
            mid = self.write("message.post", {"body": f"File {count}", "attachments": [{"id": media_id}]},
                             {"topic_id": topic}, at=NOW - 1)["message_id"]
            current = self.store.view("agent-a", "dossier_cover", {"message_id": mid})
            self.write("stack.cover", {"nature": "Build",
                                      "payload": {"text": f"Payload {count}", "message_id": mid, "kind": "answer"}},
                       {"message_id": mid}, {"cover_revision": current["cover_revision"]}, actor="agent-b")
            return mid

        with construction_batch(self.path):
            first = post_output("t1", 1)
        preview, = self.preview()["items"]
        self.assertEqual([row["kind"] for row in preview["outputs"]], ["file", "payload", "page"])

        with construction_batch(self.path):
            mids = [first, *(post_output("t1", index) for index in range(2, 258))]
            hidden = post_output(private_topic, 258)
        preview, = self.preview()["items"]
        self.assertEqual(len(preview["outputs"]), 6)
        payload_reads = []
        with sqlite3.connect(str(self.path)) as db, patch("aim_next.team_outputs._now_ms", return_value=NOW):
            db.row_factory = sqlite3.Row
            db.set_trace_callback(lambda sql: payload_reads.append(sql) if "ORDER BY m.author_id,output_ms" in sql else None)
            team = self.store._view_workspace_team_card_outputs(
                db, "owner", {"workspace_id": "w1", "actor_ids": ["agent-a", "agent-b"], "time_zone": "UTC"})
        self.assertEqual(len(payload_reads), 1)
        self.assertEqual(team["items"][0], preview)
        self.assertEqual(team["items"][1]["outputs"], [])
        rows = preview["outputs"]
        cursor = preview["next_cursor"]
        for _ in range(22):
            if cursor is None:
                break
            page = self.history(limit=25, cursor=cursor)
            rows.extend(page["outputs"])
            cursor = page["next_cursor"]
        self.assertIsNone(cursor)
        self.assertNotIn(hidden, [row["source_ref"]["id"] for row in rows])
        self.assertEqual([(row["source_ref"]["id"], row["kind"]) for row in rows[:-1]],
                         [(mid, kind) for mid in reversed(mids) for kind in ("file", "payload")])
        self.assertEqual(rows[-1]["title"], "Earlier page")
        self.assertEqual(self.calendar()["agent-a"]["2026-12-07"]["output_count"], len(rows))

    def test_authored_pages_continue_past_the_small_lookup(self):
        self.workspace()
        self.page("page-0", "Page 0")
        preview, = self.preview()["items"]
        self.assertEqual([row["title"] for row in preview["outputs"]], ["Page 0"])
        with construction_batch(self.path):
            for index in range(1, 257):
                self.page(f"page-{index}", f"Page {index}")
        preview, = self.preview()["items"]
        rows = preview["outputs"]
        cursor = preview["next_cursor"]
        for _ in range(11):
            if cursor is None:
                break
            page = self.history(limit=25, cursor=cursor)
            rows.extend(page["outputs"])
            cursor = page["next_cursor"]
        self.assertIsNone(cursor)
        self.assertEqual([row["title"] for row in rows], [f"Page {index}" for index in range(256, -1, -1)])

    def test_release_lookup_seeks_owned_builds_item_keys_and_release_numbers(self):
        self.workspace()
        plan = self.sql("EXPLAIN QUERY PLAN " + RELEASE_OUTPUTS, {
            "release_workspace": "w1", "actor": "owner", "members": '["agent-a"]',
            "clock_prefix": CLOCK_PREFIX, "live_prefix": CLOCK_PREFIX + "live:",
            "since": 0, "until": NOW, "as_of_ms": NOW, "before_ms": NOW, "before_release": None, "limit": 6,
        })
        details = "\n".join(row[-1] for row in plan)
        self.assertIn("SEARCH e USING INDEX stage_history (workspace_id=? AND stage_id=?)", details)
        self.assertIn("SEARCH live USING INDEX sqlite_autoindex_metadata_1 (key=?)", details)
        self.assertIn("SEARCH r USING INTEGER PRIMARY KEY (rowid=?)", details)
        self.assertIn("SEARCH old USING INDEX item_pieces (workspace_id=? AND number=?)", details)
        self.assertNotIn("SCAN r", details)
        self.assertNotIn("pipeline_fact", details)
