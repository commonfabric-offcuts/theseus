from __future__ import annotations

import test_ask_choice
import test_source_item_covers
from test_topic_pulse_1318 import steps


class MovingSummaryCase(test_source_item_covers.Fixture):
    def front(self, **kwargs):
        args = {"topic_id": "t1", "include_notices": True, "include_moving": True, "limit": 40, **kwargs}
        return self.store.view("owner", "topic_open_dossiers", args)

    def test_oldest_unread_precedes_six_working_rows_without_reordering_the_dock(self):
        old = self.opening["id"]
        reply = self.post("Older arrival", actor="agent-a", reply_to=old, intent="tell", addressees=["owner"])
        quiet = [self.post(f"Quiet {i}") for i in range(34)]
        working = [self.post(f"Working {i}") for i in range(6)]
        for root in working:
            self.cover(root, sections=steps("In progress"))
        page = self.front()
        self.assertNotIn("error", page, page)
        self.assertEqual([r["root_id"] for r in page["items"]], (quiet + working)[::-1])
        self.assertEqual(page["items"], self.front(include_moving=False)["items"])
        moving = page["moving"]
        self.assertEqual((moving["total"], moving["more"]), (7, 34))
        self.assertEqual([r["root_id"] for r in moving["items"]], [old] + working[::-1])
        self.assertEqual(moving["items"][0]["title"], "Opening message")
        self.assertEqual([r["unread"] for r in moving["items"]], [1] + [0] * 6)
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (reply,))[0][0]
        self.committed(self.command("topic.read_through", {"seq": seq, "from_seq": seq}, {"topic_id": "t1"}))
        after = self.front()["moving"]
        self.assertEqual((after["total"], after["more"]), (6, 35))
        self.assertEqual([r["root_id"] for r in after["items"]], working[::-1])

    def test_reader_specific_grouping_and_bounded_titles(self):
        self.post("Notice one", actor="agent-a", divergence_reason="First note.")
        rows = [self.post(f"Report {i}") for i in range(42)]
        for root in rows:
            self.cover(root, sections=steps("In progress"))
        self.post("Notice two", actor="agent-a", divergence_reason="Second note.")
        page = self.front()
        self.assertNotIn("error", page, page)
        self.assertEqual(page["notice_count"], 2)
        self.assertEqual([row["root_id"] for row in page["moving"]["items"]], rows[::-1][:40])
        self.assertEqual((page["moving"]["total"], page["moving"]["more"]), (42, 1))
        self.assertNotIn("moving", self.front(include_moving=False))
        kept = rows[-1]
        through = self.sql("SELECT seq FROM messages WHERE id=?", (kept,))[0][0]
        self.committed(self.command("message.star", {"starred": True}, {"message_id": kept}, {"star_revision": 0}))
        self.committed(self.command("stack.aside", {"through": through}, {"message_id": kept}, {"aside_revision": 0}))
        self.cover(rows[-2], stands="Complete", sections={"how": None})
        self.committed(self.command("stack.place", {"key": through + 100}, {"message_id": rows[0]},
                                    {"place_revision": 0}))
        changed = self.front()["moving"]
        self.assertEqual((changed["total"], changed["more"]), (40, 2))
        self.assertEqual([r["root_id"] for r in changed["items"]], [rows[0]] + rows[-3:0:-1])
        for change in ({"include_notices": False}, {"cursor": page["next_cursor"]},
                       {"one_dossier": True}, {"include_moving": 1}):
            self.assertEqual(self.front(**change)["error"]["code"], "INVALID_ARGUMENT")

    def test_named_question_keeps_its_unnamed_root_title_and_answer_fence(self):
        root = self.post("Routes across the river")
        ask = test_ask_choice.AskChoiceCase.ask(self, parent=root)
        for i in range(41):
            self.post(f"Weather {i}")
        self.assertNotIn(root, [row["root_id"] for row in self.front()["items"]])
        args = {"topic_id": "t1", "message_ids": [ask]}
        ordinary = self.store.view("owner", "topic_messages", args)["items"]
        named = self.store.view("owner", "topic_messages", dict(args, include_dossier_title=True))
        self.assertNotIn("error", named, named)
        self.assertEqual(named["items"][0].pop("dossier_title"), "Routes across the river")
        self.assertEqual(named["items"], ordinary)
        self.assertEqual(self.store.view("owner", "topic_messages", {
            "topic_id": "t1", "include_dossier_title": True})["error"]["code"], "INVALID_ARGUMENT")
