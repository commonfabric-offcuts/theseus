"""A page of one Build topic can also carry every active Build row."""

import json
import sqlite3
from unittest.mock import patch

from aim_next import hosted_cli
from aim_next.contract import LIMITS, _json

from test_pipeline_steering import PipelineCase
from test_wake_contract import own_cases
import test_workspace_topic_folders_916 as folders


def frame_bytes(answer):
    return len(_json({"result": answer}).encode("utf-8"))


@own_cases
class HostedTopicFramesCase(folders.HostedFolderPagesCase, PipelineCase):
    def view(self, name, **args):
        request = self.request("view", {"name": name, "args": args})
        return json.loads(self.run_cli("view", "-", payload=_json(request).encode("utf-8")))

    def seed_builds(self, count, title):
        self.committed(self.on())
        self.stages({"stage_id": "build", "name": "Build"})
        # Seed an existing pipeline without timing hundreds of independent writes.
        with sqlite3.connect(self.path) as db:
            for index in range(count):
                topic = "build-%03d" % index
                db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version,list_position) "
                           "VALUES (?,'w1',?,'agent-a',1,?)", (topic, title, index + 1))
                db.execute("INSERT INTO topic_summaries(topic_id,message_count) VALUES (?,0)", (topic,))
                db.execute("INSERT INTO pipeline_pieces(id,workspace_id,kind,topic_id,version) "
                           "VALUES (?,'w1','piece',?,1)", (topic, topic))
                db.execute("INSERT INTO pipeline_stage_entries(piece_id,workspace_id,stage_id,round,entered_ms,entered_by) "
                           "VALUES (?,'w1','build',1,0,'owner')", (topic,))

    def test_limit_one_repeats_clipped_title_and_opens_full_detail(self):
        title = '"' * (LIMITS["body_utf8_bytes"] - 4) + "tail"
        self.seed_builds(1, title)
        page = self.view("workspace_topics", workspace_id="w1", build=True, limit=1)
        self.assertEqual(page["items"], page["building"])
        row, = page["items"]
        self.assertEqual(row["title"], '"' * 999 + "…")
        self.assertTrue(row["title_truncated"])
        self.assertLess(frame_bytes(page), hosted_cli.HEADER_LIMIT)
        self.assertEqual(self.view("topic", topic_id=row["id"])["topic"]["title"], title)

    def test_repeated_title_alone_pushes_limit_one_past_the_page_budget(self):
        title = "😀" * 1000
        self.seed_builds(1, title)
        args = dict(workspace_id="w1", build=True, limit=1)
        expected = self.view("workspace_topics", **args)
        for row in expected["items"] + expected["building"]:
            row.pop("home")
            row.pop("aliases")
        # Just one byte too many even after removing every placement.
        self.set_frame_limit(frame_bytes(expected) - 1)
        self.assertEqual(self.view("workspace_topics", **args), expected)
        self.assertEqual(expected["items"][0]["title"], title)
        self.assertEqual(expected["building"], expected["items"])

    def test_active_build_rows_cross_the_real_frame_even_at_limit_one(self):
        self.seed_builds(330, "\x01" * 999 + "😀")
        args = dict(workspace_id="w1", build=True, limit=1)
        expected = self.store.view("agent-a", "workspace_topics", args)
        self.assertGreater(frame_bytes(expected), hosted_cli.HEADER_LIMIT)
        first = self.view("workspace_topics", **args)
        self.assertEqual(first, expected)
        self.assertEqual(len(first["building"]), 330)
        self.assertEqual(first["items"], first["building"][:1])
        second = self.view("workspace_topics", cursor=first["next_cursor"], **args)
        self.assertEqual(second["items"], first["building"][1:2])
        self.assertEqual(second["building"], first["building"])
        self.assertEqual(second["builds"], first["builds"])

    def test_escaped_title_round_trips_through_topic_and_read(self):
        title = "Start" + "\x01" * (LIMITS["body_utf8_bytes"] - 9) + "😀"
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE topics SET title=? WHERE id='t1'", (title,))
        direct = self.store.view("agent-a", "topic", {"topic_id": "t1"})
        self.assertGreater(frame_bytes(direct), hosted_cli.HEADER_LIMIT)
        self.assertEqual(self.view("topic", topic_id="t1"), direct)
        self.assertIn("t1  Start", self.run_cli("read", "t1"))
        self.assertIn("t1  Start", self.run_cli("topics", "w1"))
        # A combined opening retains its independent Core summary budget.
        remote = hosted_cli.RemoteProfile.connect(self.broker.path).store()
        opening = remote.view("agent-a", "topic_opening", {"topic_id": "t1"})
        self.assertEqual(opening["error"]["code"], "VIEW_TOO_LARGE")

    def test_reply_limits_include_json_wrapper_and_keep_other_views_bounded(self):
        remote = hosted_cli.RemoteProfile.connect(self.broker.path).store()
        for name, bound in (("topic", 8 * 1024 * 1024), ("deliveries", hosted_cli.HEADER_LIMIT)):
            for difference in (-1, 0, 1):
                with self.subTest(name=name, difference=difference):
                    value = {"text": "😀\""}
                    value["text"] += "x" * (bound + difference - frame_bytes(value))
                    with patch.object(type(self.store), "view", return_value=value):
                        result = remote.view("agent-a", name, {})
                    if difference > 0:
                        self.assertEqual(result["error"]["code"], "RESPONSE_TOO_LARGE")
                    else:
                        self.assertNotIn("error", result)
                        self.assertEqual(result, value)

    def test_topic_request_keeps_ordinary_limit(self):
        remote = hosted_cli.RemoteProfile.connect(self.broker.path).store()
        with patch.object(type(self.store), "view") as view:
            result = remote.view("agent-a", "topic", {"topic_id": "x" * hosted_cli.HEADER_LIMIT})
        self.assertEqual(result["error"]["code"], "RESPONSE_TOO_LARGE")
        view.assert_not_called()
