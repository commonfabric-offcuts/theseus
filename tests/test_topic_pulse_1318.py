from __future__ import annotations

from unittest.mock import patch

import test_ask_choice
from aim_next.cover_echo import cover_next_words
from test_source_item_covers import Fixture


def steps(now="", next_step=""):
    return {"how": f"| Slot | Work |\n| --- | --- |\n| Now | {now} |\n| Next | {next_step} |"}


def waiting(text):
    return [{"text": text, "default": "Keep the plan"}]


class PulseCourseCase(Fixture):
    def read_course(self, actor="owner"):
        answer = self.store.view(actor, "topic_pulse", {"topic_id": "t1"})
        self.assertNotIn("error", answer, answer)
        return answer["course"], answer["course_missing"]

    def test_reader_and_other_waits_precede_next_and_now_in_latest_activity_order(self):
        first = self.post("Older report")
        self.cover(first, sections=steps("Review", "Publish"), waiting=waiting("Ready?"))
        self.committed(self.command("stack.name", {"name": "Named report"}, {"message_id": first},
                                    {"name_revision": 0}))
        second = self.post("Another report")
        self.cover(second, waiting=waiting("Confirm?"))
        next_root = self.post("## **New** report\nSecond line")
        self.cover(next_root, sections=steps("Check", "Send"))
        now_root = self.post("Current work")
        self.cover(now_root, sections=steps("Draft"))
        self.post("New activity", reply_to=first)
        self.cover(self.opening["id"], stands="No step here.")
        self.post("Bare root")
        expected = [
            dict(root_id=first, title="Named report", next="Ready?", source="wait", waits_on="owner"),
            dict(root_id=second, title="Another report", next="Confirm?", source="wait", waits_on="owner"),
            dict(root_id=now_root, title="Current work", next="Draft", source="now", waits_on=None),
            dict(root_id=next_root, title="New report", next="Send", source="next", waits_on=None),
        ]
        for actor in ("owner", "agent-a", "agent-b"):
            self.assertEqual(self.read_course(actor), (expected, 2))

    def add_reader(self):
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        self.participation("other-reader", True)

    def test_linked_question_keeps_its_recipient_and_priority_at_five_lines(self):
        self.add_reader()
        asked = test_ask_choice.AskChoiceCase.ask(self, people=("other-reader",))
        for reader in ("owner", "other-reader"):
            with self.subTest(reader=reader):
                line = self.read_course(reader)[0][0]
                self.assertEqual((line["source"], line["next"], line["waits_on"]),
                                 ("wait", "Which option?", "other-reader"))

        manual = [self.post(f"Report {i}") for i in range(5)]
        for root in manual:
            self.cover(root, waiting=waiting("Publish?"))
        for reader, expected in (("owner", manual[::-1]), ("other-reader", [asked, *reversed(manual[1:])])):
            with self.subTest(reader=reader, limit=5):
                lines, missing = self.read_course(reader)
                self.assertEqual([line["root_id"] for line in lines], expected)
                self.assertEqual([line["waits_on"] for line in lines], [reader] + ["owner"] * 4)
                self.assertEqual(missing, 1)

    def test_met_manual_wait_yields_the_linked_recipient_and_the_same_cli_words(self):
        self.add_reader()
        root = self.post("Choose the route")
        number = self.file("Prepare the routes", root)
        piece = self.start(number)
        self.cover(root, waiting=waiting(f"Wait for item:{number}."), sections=steps("Review", "Publish"))
        test_ask_choice.AskChoiceCase.ask(self, parent=root, people=("other-reader",))
        for recipient, words in (("owner", f"Wait for item:{number}."), ("other-reader", "Which option?")):
            if recipient == "other-reader":
                self.committed(self.command("pipeline.piece_finish", {}, {"piece_id": piece}))
            self.assertEqual(cover_next_words(self.shown(root)["cover"]), words)
            line = self.read_course()[0][0]
            self.assertEqual((line["next"], line["waits_on"]), (words, recipient))

    def test_met_item_wait_falls_through_to_next_without_a_cover_rewrite(self):
        root = self.post("The pilot")
        number = self.file("Prepare the pilot", root)
        piece = self.start(number)
        self.cover(root, sections=steps("Draft", "Publish"), waiting=waiting(f"Wait for item:{number}."))
        self.assertEqual(self.read_course()[0][0]["source"], "wait")
        self.committed(self.command("pipeline.piece_finish", {}, {"piece_id": piece}))
        self.assertEqual(self.read_course(), ([dict(root_id=root, title="The pilot", next="Publish",
                                                   source="next", waits_on=None)], 1))

    def test_scan_only_fifty_open_readable_roots_then_take_five_and_count_all_gaps(self):
        older = self.post("Just outside the window")
        self.cover(older, waiting=waiting("Older wait?"))
        roots = [self.post(f"Root {i}") for i in range(50)]
        for root in roots[:7]:
            self.cover(root, sections=steps("Check"))
        self.cover(roots[-1], stands="No step.")
        self.post("Already counted", reply_to=roots[-1])
        self.post("Hidden gap", whisper=True, addressees=["agent-a"])
        private = self.post("Hidden wait", whisper=True, addressees=["agent-a"])
        self.cover(private, waiting=waiting("Private?"))
        lines, missing = self.read_course("agent-b")
        self.assertEqual([line["root_id"] for line in lines], roots[6:1:-1])
        self.assertEqual(missing, 43)
        for actor in ("owner", "agent-a"):
            lines, missing = self.read_course(actor)
            self.assertEqual([line["root_id"] for line in lines], [private, *roots[6:2:-1]])
            self.assertEqual(missing, 44)
        self.post("Back in the window", reply_to=older)
        lines, missing = self.read_course("agent-b")
        self.assertEqual([line["root_id"] for line in lines], [older, *roots[6:2:-1]])
        self.assertEqual(missing, 43)

    def test_placement_returns_and_joined_activity_follow_visible_dossiers(self):
        archived = self.post("Later")
        self.cover(archived, sections=steps("Return"))
        through = self.sql("SELECT seq FROM messages WHERE id=?", (archived,))[0][0]
        self.committed(self.command("stack.aside", {"through": through}, {"message_id": archived},
                                    {"aside_revision": 0}))
        trash = self.post("In trash")
        self.cover(trash, waiting=waiting("Keep?"))
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": trash},
                                    {"trash_revision": 0}))
        removed = self.post("Unsent")
        self.committed(self.command("message.unsend", target={"message_id": removed}))
        self.assertEqual(self.read_course(), ([], 1))
        self.assertEqual([line["root_id"] for line in self.read_course("agent-b")[0]], [trash, archived])
        self.post("Reply to owner", actor="agent-a", reply_to=archived)
        other = self.post("Other")
        self.cover(other, sections=steps("Check"))
        nested = self.post("Joined")
        self.committed(self.command("stack.join", {"into": archived}, {"message_id": nested},
                                    {"join_revision": 0}))
        lines, missing = self.read_course()
        self.assertEqual([line["root_id"] for line in lines], [archived, other])
        self.assertEqual(missing, 1)

    def test_held_opening_and_unreturned_titles_never_reach_an_agent(self):
        roots = [self.post(f"Report {i}") for i in range(7)]
        for root in roots:
            self.cover(root, sections=steps("Check"))
        self.committed(self.command("message.edit_open", {"holder": "desk"}, {"message_id": roots[-1]}))
        lines, missing = self.read_course("agent-b")
        self.assertEqual([line["root_id"] for line in lines], roots[5:0:-1])
        self.assertEqual(missing, 1)
        exposed = self.sql("SELECT message_id FROM message_exposures WHERE actor_id='agent-b'")
        self.assertCountEqual([row[0] for row in exposed], roots[1:6])

    def test_whispered_reply_reorders_only_for_the_pair_and_does_not_replace_steps(self):
        first = self.post("One")
        self.cover(first, sections=steps("In progress", "Read"))
        second = self.post("Two")
        self.cover(second, sections=steps("Write"))
        before = self.read_course("agent-b")
        self.post("Private reply", whisper=True, addressees=["agent-a"], reply_to=first)
        self.assertEqual(self.read_course("agent-b"), before)
        for actor in ("owner", "agent-a"):
            lines, missing = self.read_course(actor)
            self.assertEqual([(line["root_id"], line["next"]) for line in lines],
                             [(first, "Read"), (second, "Write")])
            self.assertEqual(missing, 1)
        self.assertEqual([line["root_id"] for line in before[0]], [second, first])

    def test_activity_index_does_not_sort_or_restrict_course_to_chart_window(self):
        from aim_next.topic_pulse import COURSE_ACTIVITY
        plan = self.sql("EXPLAIN QUERY PLAN " + COURSE_ACTIVITY, {"actor": "owner", "topic": "t1"})
        self.assertTrue(any("SEARCH m USING INDEX topic_messages (topic_id=?)" in row[3] for row in plan), plan)
        self.assertFalse(any("TEMP B-TREE" in row[3] for row in plan), plan)
        root = self.post("Long-running work")
        self.cover(root, sections=steps("In progress"))
        with patch("aim_next.delivery._now_ms", return_value=2_200_000_000_000):
            for _ in range(2):
                answer = self.store.view("owner", "topic_pulse", {"topic_id": "t1"})
                self.assertEqual(answer["activity"]["buckets"], [0] * 24)
                self.assertEqual([line["root_id"] for line in answer["course"]], [root])
                self.assertEqual(answer["course_missing"], 1)
