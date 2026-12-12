import json
import sqlite3
import unittest
from unittest.mock import patch

from aim_next import Store
from aim_next.contract import LIMITS, _json
from aim_next.message_edit import plain
from aim_next.operation_records import record_operation
from aim_next.team import CARD_TOPIC_ROWS, CARD_WINDOW_MS
import test_store as store_fixture
import test_tool_core as tool_fixture
import test_workspace_team_278 as team_fixture


NOW = 1_800_000_000_000


class CardReadCase(unittest.TestCase):
    setUp = store_fixture.StoreCase.setUp
    sql = store_fixture.StoreCase.sql
    command = store_fixture.StoreCase.command
    workspace = store_fixture.StoreCase.workspace
    create_topic = store_fixture.StoreCase.create_topic
    save_draft = store_fixture.StoreCase.save_draft
    prepare = store_fixture.StoreCase.prepare
    set_pin = team_fixture.TeamCase.set_pin
    hand = team_fixture.TeamCase.hand
    private_workspace = team_fixture.TeamCase.private_workspace
    timed_command = team_fixture.TeamCase.timed_command
    committed = team_fixture.TeamCase.committed

    def topic(self, topic_id):
        source = {"kind": "new_topic", "id": topic_id, "workspace_id": "w1"}
        draft = "draft-" + topic_id
        opening = {"workspace_id": "w1", "title": topic_id, "participants": ["agent-a", "agent-b"]}
        self.committed(self.save_draft(draft, source, topic_id, "Root", opening=opening))
        send = "send-" + topic_id
        self.committed(self.prepare(draft, topic_id, submission=topic_id, send_op=send))
        self.committed(self.command("topic.create_and_send", {"submission_id": topic_id}, {"topic_id": topic_id}, op=send))

    def view(self, name, args, now=NOW):
        with patch("aim_next.team._now_ms", return_value=now):
            return self.store.view("owner", name, {"workspace_id": "w1", **args})

    def post(self, topic, ms, body="Work", actor="agent-a"):
        return self.committed(self.timed_command(ms, "message.post", {"body": body}, topic, actor))

    def test_agent_topic_participation_pages_by_activity_and_reader_permission(self):
        self.create_topic()
        for topic in ("t2", "t3", "archived", "inactive", "hidden"):
            self.topic(topic)

        # Give the first page equal timestamps in the open and Done ranges.
        # Agent B loses workspace-wide access but remains on visible topics.
        self.sql("UPDATE topics SET activity_ms=20 WHERE id IN ('t2','t3')")
        self.sql("UPDATE topics SET state='done' WHERE id='t3'")
        self.sql("UPDATE topics SET activity_ms=10,creator_id='agent-b' WHERE id='t1'")
        self.sql("UPDATE topics SET activity_ms=30,archived=1 WHERE id='archived'")
        self.sql("UPDATE topics SET activity_ms=30 WHERE id IN ('inactive','hidden') OR kind='conversation'")
        self.sql("UPDATE topic_participants SET active=0 WHERE topic_id='inactive' AND actor_id='agent-a'")
        self.sql("UPDATE topic_participants SET active=0 WHERE topic_id='hidden' AND actor_id='agent-b'")
        self.sql("DELETE FROM workspace_members WHERE workspace_id='w1' AND actor_id='agent-b'")
        self.sql("UPDATE topics SET title=? WHERE id='t3'", ("é" * 513,))

        request = {"workspace_id": "w1", "actor_id": "agent-a", "limit": 2}
        def read(viewer, **options):
            return self.store.view(viewer, "workspace_team_agent_topics", {**request, **options})

        first = read("agent-b")
        self.assertEqual([item["topic_id"] for item in first["items"]], ["t3", "t2"])
        self.assertEqual(first["next_cursor"], [20, "t2"])
        self.assertEqual(first["items"][0]["title"], "é" * 512)
        self.assertTrue(first["items"][0]["title_truncated"])
        self.assertFalse(any(item["may_remove"] for item in first["items"]))

        last = read("agent-b", cursor=first["next_cursor"])
        self.assertEqual([item["topic_id"] for item in last["items"]], ["t1"])
        self.assertTrue(last["items"][0]["may_remove"])
        self.assertIsNone(last["next_cursor"])
        self.assertEqual(last["items"][0]["topic_revision"],
                         self.store.view("agent-b", "topic", {"topic_id": "t1"})["topic"]["version"])

        for manager in ("owner", "agent-a"):
            with self.subTest(manager=manager):
                rows = read(manager, limit=10)["items"]
                self.assertEqual([item["topic_id"] for item in rows], ["hidden", "t3", "t2", "t1"])
                self.assertTrue(all(item["may_remove"] for item in rows))
        self.assertEqual(read("agent-b", cursor=[True, "t2"])["error"]["code"], "INVALID_ARGUMENT")

    def test_batches_recent_topics_with_latest_public_post_and_pages_back_without_duplicates(self):
        self.create_topic()
        for topic in ["t2", "t3", "t4", "boundary", "old"]:
            self.topic(topic)
        self.post("old", NOW - CARD_WINDOW_MS - 1)
        self.post("boundary", NOW - CARD_WINDOW_MS)
        self.post("t2", NOW - 4)
        self.post("t3", NOW - 3)
        self.post("t4", NOW - 2, actor="agent-b")
        latest = self.post("t1", NOW - 1, "> Quoted source\n\n@owner Visible first line\nSecond line")
        asked = self.committed(self.timed_command(NOW, "message.post", {
            "body": "An invisible whisper", "whisper": True, "addressees": ["agent-a"],
        }, "t1", "owner"))
        self.committed(self.timed_command(NOW, "message.post", {
            "body": "A private answer", "whisper": True, "addressees": ["owner"], "reply_to": asked["message_id"],
            "reply_without_quote": "This synthetic answer stays private.",
        }, "t1"))
        hidden = self.private_workspace()
        self.post(hidden, NOW - 1, "Hidden post")
        cards = self.view("workspace_team_cards", {"actor_ids": ["agent-b", "agent-a"]})["items"]
        self.assertEqual([item["actor_id"] for item in cards], ["agent-b", "agent-a"])
        self.assertEqual(len(cards[0]["topics"]), 1)
        recent = cards[1]["topics"]
        self.assertEqual([item["topic_id"] for item in recent], ["t1", "t3", "t2"])
        self.assertEqual(recent[0]["post"]["opening"], "Visible first line")
        self.assertEqual(recent[0]["post"]["id"], latest["message_id"])
        self.assertEqual(recent[0]["work"], self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["work"])
        all_topics = []
        args = {"actor_id": "agent-a", "limit": 2}
        while True:
            page = self.view("workspace_team_card_topics", args)
            self.assertNotIn("topic_count", page)
            all_topics.extend(item["topic_id"] for item in page["items"])
            if page["next_cursor"] is None:
                break
            if "cursor" not in args:
                self.post("old", NOW, "Post added after the history opened")
                self.post("old", NOW - 8, "Backdated post added after the history opened")
            args["cursor"] = page["next_cursor"]
        self.assertEqual(all_topics, ["t1", "t3", "t2", "boundary", "old"])

    def test_roster_scope_and_current_thread_visibility(self):
        self.create_topic()
        self.topic("t2")
        self.set_pin("agent-a")
        self.hand("open", ["t2", "t1"])
        response = self.view("workspace_team_cards", {"actor_ids": ["agent-a"]}, now=60)
        where = response["items"][0]["working_in"]
        self.assertEqual((where["topic_id"], where["more"]), ("t1", 1))
        self.assertNotIn(team_fixture.THREAD, json.dumps(response))
        private = self.private_workspace()
        self.hand("unreadable-steer", [private], steered="open")
        response = self.view("workspace_team_cards", {"actor_ids": ["agent-a"]}, now=60)
        self.assertIsNone(response["items"][0]["working_in"])
        self.hand("finished-visible", ["t2"], finished=59)
        state = self.view("workspace_team", {"card_locations": True}, now=60)
        agent = next(member for member in state["items"] if member["actor_id"] == "agent-a")
        self.assertEqual(agent["now"]["where"]["topic_id"], "t2")
        for subject in ("owner", "missing"):
            self.assertEqual(self.view("workspace_team_cards", {"actor_ids": [subject]})["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.view("workspace_team_cards", {"actor_ids": ["agent-a", "agent-a"]})["error"]["code"],
                         "INVALID_ARGUMENT")
        self.assertEqual(self.view("workspace_team_card_topics", {"actor_id": "owner"})["error"]["code"], "FORBIDDEN")
        denied = self.store.view("owner", "workspace_team_cards", {"workspace_id": "hidden-outcome", "actor_ids": ["agent-a"]})
        self.assertEqual(denied["error"]["code"], "FORBIDDEN")

    def test_topic_pages_probe_public_author_posts_by_readable_topic(self):
        scope = {"actor": "owner", "member": "agent-a", "since": 0, "now": NOW, "count": 4, "excluded": "[]",
                 "through": 1000, "before_timed": True, "before_ms": NOW - 1, "before_order": 900}
        plan = self.sql("EXPLAIN QUERY PLAN " + CARD_TOPIC_ROWS, scope)
        details = "\n".join(row[-1] for row in plan)
        self.assertIn("USING COVERING INDEX actor_workspaces (actor_id=?)", details)
        self.assertIn("USING COVERING INDEX participant_topics (actor_id=?)", details)
        self.assertIn("USING INDEX public_actor_writing (topic_id=? AND author_id=?)", details)
        self.assertIn("USING INDEX sqlite_autoindex_operations_1 (actor_id=? AND id=?)", details)
        self.assertNotIn("SCAN m", details)
        self.assertNotIn("SCAN o", details)

    def test_preview_counts_topics_instead_of_actions(self):
        self.create_topic()
        self.topic("second")
        self.topic("third")
        third = self.post("third", NOW - 1)
        second = self.post("second", NOW - 1)
        with sqlite3.connect(str(self.path)) as db:
            for n in range(300):
                record_operation(db, "agent-a", f"fixture-activity-{n}", "fixture",
                                 "topic.read_through", {}, NOW - 1)
        latest = self.post("t1", NOW)
        cards = self.view("workspace_team_cards", {"actor_ids": ["agent-a"]})["items"]
        self.assertEqual([row["post"]["id"] for row in cards[0]["topics"]],
                         [latest["message_id"], second["message_id"], third["message_id"]])

        request = {"actor_id": "agent-a", "limit": 2}
        first = self.view("workspace_team_card_topics", request)
        self.assertEqual([row["topic_id"] for row in first["items"]], ["t1", "second"])
        rest = self.view("workspace_team_card_topics", dict(request, cursor=first["next_cursor"]))
        self.assertEqual([row["topic_id"] for row in rest["items"]], ["third"])
        self.assertIsNone(rest["next_cursor"])

    def test_private_activity_does_not_displace_readable_topics(self):
        self.create_topic()
        self.topic("older")
        self.store.register_actor("limited", "human", "Limited reader")
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "limited", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        older = self.post("older", NOW - 500)
        shared = self.post("t1", NOW - 400, "Shared post")
        hidden = self.private_workspace()
        for i in range(300):
            self.post(hidden, NOW - 300 + i, "A private outcome's post")

        def read(name, **args):
            with patch("aim_next.team._now_ms", return_value=NOW):
                return self.store.view("limited", name, {"workspace_id": "w1", **args})

        card = read("workspace_team_cards", actor_ids=["agent-a"])["items"][0]
        self.assertEqual([item["post"]["id"] for item in card["topics"]],
                         [shared["message_id"], older["message_id"]])
        first = read("workspace_team_card_topics", actor_id="agent-a", limit=1)
        self.assertEqual([item["topic_id"] for item in first["items"]], ["t1"])
        self.assertIsNotNone(first["next_cursor"])
        second = read("workspace_team_card_topics", actor_id="agent-a", limit=1, cursor=first["next_cursor"])
        self.assertEqual([item["topic_id"] for item in second["items"]], ["older"])
        self.assertIsNone(second["next_cursor"])
        self.assertNotIn(hidden, json.dumps([card, first, second]))

    def test_tool_record_publication_is_a_card_topic(self):
        self.workspace()
        tools = tool_fixture.write_tools(self.path.parent / "tools-fixture")
        self.store = Store(self.path, "test-instance", expected_binding=self.binding, tools=tools)
        with patch("aim_next.delivery._now_ms", return_value=NOW - 1):
            recorded = self.committed(self.command("tool.record", {"run": tool_fixture.run(**tool_fixture.BACK)},
                                                   {"workspace_id": "w1"}, actor="agent-a"))
        topics = self.view("workspace_team_cards", {"actor_ids": ["agent-a"]})["items"][0]["topics"]
        self.assertEqual([item["topic_id"] for item in topics], [recorded["run"]["topic"]["topic_id"]])

    def test_agent_creator_can_still_read_its_former_outcome_conversation(self):
        self.workspace()
        workspace_id = "started-by-reader"
        created = self.committed(self.command("workspace.create", {
            "id": workspace_id, "title": "Created by the reader", "team": ["agent-a", "owner"],
        }, actor="agent-b"))
        topic = created["conversation_id"]
        posted = self.post(topic, NOW - 1)
        target = {"workspace_id": workspace_id}
        version = self.store.view("agent-b", "workspace", target)["workspace"]["version"]
        handed = self.committed(self.command("workspace.owner_set", {"owner_id": "owner"}, target,
                                             {"workspace_revision": version}, actor="agent-b"))
        self.committed(self.command("workspace.member_set", {"actor_id": "agent-b", "present": False}, target,
                                    {"workspace_revision": handed["version"]}))
        self.assertEqual(self.sql("SELECT active FROM topic_participants WHERE topic_id=? AND actor_id='agent-b'",
                                  (topic,)), [])
        self.assertEqual(self.store.view("agent-b", "topic", {"topic_id": topic})["topic"]["id"], topic)

        with patch("aim_next.team._now_ms", return_value=NOW):
            card = self.store.view("agent-b", "workspace_team_cards", {"workspace_id": "w1", "actor_ids": ["agent-a"]})
        self.assertEqual([item["post"]["id"] for item in card["items"][0]["topics"]], [posted["message_id"]])

    def test_history_byte_limit_includes_opaque_cursor(self):
        self.create_topic()
        self.topic("older")
        self.post("older", NOW - 2)
        self.post("t1", NOW - 1)
        args = {"actor_id": "agent-a", "limit": 1}
        view = "workspace_team_card_topics"
        page = self.view(view, args)
        self.assertIsNotNone(page["next_cursor"])
        size = len(_json(plain(page)).encode("utf-8"))
        with patch.dict(LIMITS, summary_utf8_bytes=size - 1):
            self.assertEqual(self.view(view, args)["error"]["code"], "VIEW_TOO_LARGE")

    def test_history_and_preview_agree_when_the_recorded_clock_moves_back(self):
        self.create_topic()
        self.topic("t2")
        first = self.post("t1", NOW - 1, "Newest recorded time")
        self.post("t2", NOW - 2)
        self.post("t1", NOW - 3, "Posted after the clock moved back")
        preview = self.view("workspace_team_cards", {"actor_ids": ["agent-a"]})["items"][0]["topics"]
        history = self.view("workspace_team_card_topics", {"actor_id": "agent-a", "limit": 1})
        self.assertEqual(preview[0]["post"]["id"], first["message_id"])
        self.assertEqual(history["items"][0]["post"]["id"], first["message_id"])
        page = self.view("workspace_team_card_topics", {"actor_id": "agent-a", "cursor": history["next_cursor"]})
        self.assertEqual([item["topic_id"] for item in page["items"]], ["t2"])

    def test_history_bookmark_cannot_be_reused_by_another_reader(self):
        self.create_topic()
        self.topic("older")
        self.post("older", NOW - 4)
        self.post("t1", NOW - 3)
        name = "workspace_team_card_topics"
        scope = {"workspace_id": "w1", "actor_id": "agent-a", "limit": 1}
        first = self.view(name, scope)
        self.assertEqual([row["topic_id"] for row in first["items"]], ["t1"])
        continuation = dict(scope, cursor=first["next_cursor"])
        refused = self.store.view("agent-b", name, continuation)
        self.assertEqual(refused["error"]["code"], "RESYNC_REQUIRED")

    def test_history_rechecks_readability_after_access_changes(self):
        self.create_topic()
        self.topic("older")
        hidden = self.private_workspace(team=["owner"])
        self.post("older", NOW - 3)
        self.post(hidden, NOW - 2, "Shared until access changes")
        self.post("t1", NOW - 1)
        version = self.store.view("agent-a", "workspace", {"workspace_id": "hidden-outcome"})["workspace"]["version"]
        view = "workspace_team_card_topics"
        scope = {"actor_id": "agent-a", "limit": 1}
        first = self.view(view, scope)
        self.assertEqual([row["topic_id"] for row in first["items"]], ["t1"])

        self.committed(self.command("workspace.member_set", {"actor_id": "owner", "present": False},
                                    {"workspace_id": "hidden-outcome"}, {"workspace_revision": version}, actor="agent-a"))
        second = self.view(view, dict(scope, cursor=first["next_cursor"]))
        self.assertEqual([row["topic_id"] for row in second["items"]], ["older"])
        self.assertIsNone(second["next_cursor"])
        self.assertNotIn(hidden, json.dumps(second))

    def test_history_resumes_in_the_same_millisecond_and_finishes_untimed_posts(self):
        self.create_topic()
        self.topic("second")
        self.topic("legacy")

        def untimed(db, actor, operation, fingerprint, kind, receipt, _, *, writer=None):
            record_operation(db, actor, operation, fingerprint, kind, receipt, None, writer=writer)

        with patch("aim_next.store.record_operation", untimed):
            legacy = self.post("legacy", NOW - 10)
        self.post("second", NOW - 1, "Second topic")
        newest = self.post("t1", NOW - 1, "Latest operation at the same time")
        self.post("t1", NOW - 2, "An older duplicate")
        scope = {"actor_id": "agent-a", "limit": 1}
        items, pages = [], []
        for _ in range(3):
            page = self.view("workspace_team_card_topics", scope)
            items.extend(row["post"]["id"] for row in page["items"])
            pages.append(page)
            if page["next_cursor"] is None:
                break
            scope["cursor"] = page["next_cursor"]
        self.assertEqual(len(items), 3)
        self.assertEqual([items[0], items[-1]], [newest["message_id"], legacy["message_id"]])
        self.assertIsNone(pages[-1]["next_cursor"])

    def test_history_retry_returns_the_same_rows_and_bookmarks_can_expire(self):
        self.create_topic()
        self.topic("two")
        self.topic("three")
        self.post("three", NOW - 3)
        self.post("two", NOW - 2)
        self.post("t1", NOW - 1)
        scope = {"actor_id": "agent-a", "limit": 1}
        name = "workspace_team_card_topics"
        first = self.view(name, scope)
        self.assertEqual(set(first["next_cursor"]), {"token"})
        continuation = dict(scope, cursor=first["next_cursor"])
        second = self.view(name, continuation)
        retry = self.view(name, continuation)
        self.assertEqual(second["items"], retry["items"])
        with patch("aim_next.team.CARD_HISTORY_CURSOR_LIMIT", 1):
            expired = self.view(name, scope)["next_cursor"]
            self.view(name, scope)
            refused = self.view(name, dict(scope, cursor=expired))
            self.assertEqual(refused["error"]["code"], "RESYNC_REQUIRED")

    def test_history_finishes_with_one_topic_and_multiple_posts(self):
        self.create_topic()
        self.topic("unrelated")
        for offset in range(4):
            self.post("t1", NOW - offset)
        page = self.view("workspace_team_card_topics", {"actor_id": "agent-a"})
        self.assertEqual([row["topic_id"] for row in page["items"]], ["t1"])
        self.assertIsNone(page["next_cursor"])

    def test_card_team_only_shows_an_opening_for_one_visible_waiting_ask(self):
        self.create_topic()
        def holds(card_locations):
            answer = self.view("workspace_team", {"card_locations": card_locations})
            return next(item for item in answer["items"] if item["actor_id"] == "agent-a")["holds"]["asks"]

        self.assertNotIn("opening", holds(True))
        ask = self.committed(self.command("message.post", {
            "body": "> The earlier request has been superseded.\n\n@agent-a Check the receipt. The longer background follows.",
            "intent": "ask", "addressees": ["agent-a"],
        }, {"topic_id": "t1"}))["message_id"]
        self.assertNotIn("opening", holds(False))
        self.assertEqual(holds(True)["opening"], "Check the receipt.")
        self.store.register_actor("teammate", "human", "Teammate")
        current = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "teammate", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": current}))
        self.assertEqual(self.sql("SELECT by FROM message_first_exposures WHERE message_id=?", (ask,)), [])
        viewed = self.store.view("teammate", "workspace_team", {"workspace_id": "w1", "card_locations": True})
        teammate_holds = next(item["holds"] for item in viewed["items"] if item["actor_id"] == "agent-a")
        self.assertEqual(teammate_holds["asks"]["source_ref"], {"kind": "message", "id": ask})
        self.assertEqual(self.sql("SELECT by FROM message_first_exposures WHERE message_id=?", (ask,)), [("teammate",)])
        private = self.private_workspace(["agent-b"])
        self.committed(self.command("message.post", {
            "body": "A separate hidden Ask.", "intent": "ask", "addressees": ["agent-a"],
        }, {"topic_id": private}, actor="agent-b"))
        self.assertEqual(holds(True)["count"], 1)
        self.assertEqual(holds(True)["opening"], "Check the receipt.")
        self.committed(self.command("message.post", {
            "body": "A second shared Ask.", "intent": "ask", "addressees": ["agent-a"],
        }, {"topic_id": "t1"}))
        self.assertEqual(holds(True)["count"], 2)
        self.assertNotIn("opening", holds(True))

    def test_single_ask_opening_after_a_long_cited_passage(self):
        self.create_topic()
        self.committed(self.command("participation.set", {"actor_id": "agent-b", "present": True},
                                    {"topic_id": "t1"}))
        cited = ("The earlier receipt records the original check. " * 45).strip()
        parent = self.post("t1", NOW, cited, actor="owner")["message_id"]
        ask = self.committed(self.command("message.post", {
            "body": "@agent-b Check the corrected receipt. Here is the background.",
            "intent": "ask", "addressees": ["agent-b"], "reply_to": parent,
            "reply_passage": {"source": {"kind": "message", "id": parent, "revision": 1},
                              "start": 0, "end": len(cited)},
        }, {"topic_id": "t1"}, actor="agent-a"))["message_id"]
        answer = self.view("workspace_team", {"card_locations": True})
        waiting = next(item for item in answer["items"] if item["actor_id"] == "agent-b")["holds"]["asks"]
        self.assertEqual(waiting["count"], 1)
        self.assertEqual(waiting.get("opening"), "Check the corrected receipt.")
        self.assertEqual(waiting.get("source_ref"), {"kind": "message", "id": ask})
