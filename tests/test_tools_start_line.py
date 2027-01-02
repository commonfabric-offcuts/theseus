from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
import unittest

from start_line_case import CLI, ENDS, LINE, RACING_WRITER, StartLineCase, T0, TOOL, posted


class OpenCase(StartLineCase):
    def test_an_owners_item_gets_its_start_line_told_to_the_owner_in_the_pieces_topic_about_the_item(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        # The writer runs in the live checkout, asked with the item's words and where they came from: it fails otherwise.
        result = self.opened(number, expect=("String lengths on the string page", "Show how long each kite's string is.",
                                             "from the kite club's list"))
        self.assertEqual((result["owners_item"], result["to_owner"], result["posted"], result["brief"]), (True, True, True, LINE))
        topic, author, body, addressees, intent, _ = self.message(result["message_id"])
        self.assertEqual((topic, author, json.loads(addressees), intent), ("t1", "agent-a", ["owner"], "tell"))
        # The line, then the sentence under it with its window's end in Pacific time: T0 and 15 minutes, to the minute.
        self.assertEqual(body, posted(LINE, number, "String lengths on the string page", "4:36", ENDS))
        self.assertEqual(result["window_ends"], ENDS)
        self.assertEqual(self.told(result["message_id"]), ["owner"])
        self.assertEqual(self.sql("SELECT kind,ref FROM message_subjects WHERE message_id=?", (result["message_id"],)), [("item", str(number))])
        self.assertEqual(self.sql("SELECT kind FROM operations WHERE actor_id='agent-a' AND id=?", (result["operation_id"],)), [("message.post",)])
        self.assertEqual(result["operation_id"], "start-line-w1-%d-%s" % (number, result["revision"]))
        self.assertEqual(self.runs(), 1)
        # A writer that was not given what it needs (here, words the item does not have) refuses, and nothing more is posted.
        before = self.count()
        self.edit(number, description="Show how long each kite's string is, in metres.")
        code, refused, err = self.open_line(number, expect=("words this item does not have",))
        self.assertEqual((code, refused, self.count()), (1, None, before))
        self.assertIn("refused: the brief-writer exited 4: the prompt lacks", err)
        self.assertEqual(result["surface_commit"], subprocess.run(["git", "-C", str(self.surface), "rev-parse", "HEAD"],
                                                                  capture_output=True, text=True).stdout.strip())

    def test_an_item_from_the_owners_message_is_theirs_though_an_agent_raised_it(self):
        self.ok("post", "t1", "-", actor="owner", stdin=b"Could the reel page say which reel is out?")
        asked = self.sql("SELECT id FROM messages ORDER BY seq DESC LIMIT 1")[0][0]
        number = self.add("The reel page names the reel that is out", "Say which reel is out.")
        self.ok("add-source", "w1", str(number), "--from", asked)
        result = self.opened(number, expect=("Could the reel page say which reel is out?",))
        self.assertEqual((result["owners_item"], result["to_owner"]), (True, True))
        self.assertEqual(self.told(result["message_id"]), ["owner"])

    def test_an_item_from_someone_elses_message_is_not_the_owners_and_is_told_to_nobody(self):
        asked = self.post("The shelf check could count each kite once.")
        number = self.add("The shelf check counts each kite once", "Count each kite once.")
        self.ok("add-source", "w1", str(number), "--from", asked)
        result = self.opened(number, expect=("agent-b wrote", "The shelf check could count each kite once."))
        self.assertEqual((result["owners_item"], result["to_owner"]), (False, False))
        self.assertEqual(json.loads(self.message(result["message_id"])[3]), [])
        self.assertEqual(self.told(result["message_id"]), [], "a member's message does not make the item the owner's")

    def test_an_item_is_read_to_its_last_source_past_the_ones_a_page_shows(self):
        # A page of the pipeline shows an item's first 32 sources; the start line reads them all, so the owner's
        # message as the 33rd (after the note it was added with and 31 more) makes the item theirs and is in the
        # writer's prompt.
        number = self.add("Knot names on the string page", "Name each knot.")
        for n in range(31):
            self.ok("add-source", "w1", str(number), "--note", "kite club note %d" % n)
        asked = self.post("Could the string page name the knots too?", actor="owner")
        self.ok("add-source", "w1", str(number), "--from", asked)
        self.assertEqual(self.sql("SELECT count(*) FROM pipeline_item_sources WHERE number=?", (number,)), [(33,)])
        result = self.opened(number, expect=("kite club note 30", "Could the string page name the knots too?"))
        self.assertEqual((result["owners_item"], result["to_owner"]), (True, True))
        self.assertEqual(self.told(result["message_id"]), ["owner"])

    def test_a_new_source_is_a_new_revision_with_a_start_line_of_its_own(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        first = self.opened(number)
        self.reply(first["message_id"], "Lengths in metres.")
        self.ok("add-source", "w1", str(number), "--from", self.post("The reel page could list strings too."))
        code, result, err = self.cut(number)
        self.assertEqual((code, result), (1, None), "the line and answer of the item without this source are not this one's")
        self.assertIn("refused: no start line for %d at its current words" % number, err)
        before = self.count()
        again = self.opened(number, line="The string and reel pages list each kite's string length.",
                            expect=("The reel page could list strings too.",))
        self.assertNotEqual((again["revision"], again["message_id"]), (first["revision"], first["message_id"]))
        self.assertEqual((again["posted"], again["rewrites"], self.count(), self.runs()), (True, [], before + 1, 2))
        self.assertEqual(self.cut_ok(number)["answer"], "window-ended")

    def test_two_opens_racing_on_one_revision_record_one_line_and_the_second_answers_with_it(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        before = self.count()
        racer = self.writer.parent / "racer.py"
        racer.write_text(RACING_WRITER)
        # Both opens share the fixture clock: the cut below uses fixed LATE, never the wall clock.
        inner = [sys.executable, "-I", "-B", str(TOOL), "open", "w1", str(number), "--cli", str(CLI), "--profile", str(self.profiles["agent-a"]),
                 "--python", sys.executable, "--topic", "t1", "--surface", str(self.surface), "--now", T0, "--", sys.executable, "-I", "-c",
                 "import sys; sys.stdin.read(); sys.stdout.write('The racing line.')"]
        code, result, err = self.tool("open", "w1", str(number), "--topic", "t1", "--surface", str(self.surface), "--now", T0,
                                      "--", sys.executable, "-I", str(racer), *inner)
        self.assertEqual((code, err), (0, ""), result)
        self.assertEqual((result["brief"], result["posted"], self.count()), ("The racing line.", False, before + 1))
        self.assertEqual(result["operation_id"], "start-line-w1-%d-%s" % (number, result["revision"]))
        self.assertEqual(self.told(result["message_id"]), ["owner"], "the owner is asked once")
        self.assertEqual(self.cut_ok(number)["brief"], "The racing line.")

    def test_a_source_message_its_author_has_open_in_edit_is_not_written_from_and_nothing_is_posted(self):
        asked = self.post("Could the reel page say which reel is out?", actor="owner")
        number = self.add("The reel page names the reel that is out", "Say which reel is out.")
        self.ok("add-source", "w1", str(number), "--from", asked)
        release = self.hold(asked)
        before = self.count()
        code, result, err = self.open_line(number)
        self.assertEqual((code, result, self.count(), self.runs()), (2, None, before, 0), err)
        self.assertIn("could not read: owner has %s open in Edit" % asked, err)
        release()
        result = self.opened(number, expect=("Could the reel page say which reel is out?",))
        self.assertEqual((result["posted"], self.count(), self.runs()), (True, before + 1, 1))

    def test_a_retry_of_the_same_revision_posts_nothing_and_never_runs_the_writer_again(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        other = self.add("Kite colours on the shelf page", "Show each kite's colour.", actor="owner")
        first = self.opened(number)
        before = self.count()
        again = self.opened(number, line="A different line the writer would write the second time.")
        self.assertEqual((again["message_id"], again["operation_id"], again["posted"], again["brief"]),
                         (first["message_id"], first["operation_id"], False, LINE))
        self.assertEqual((self.count(), self.runs()), (before, 1), "a retry posts nothing and runs no writer")
        # A move is not a new revision of its words: still the line already asked.
        self.ok("move", "w1", str(number), "--below", str(other), actor="owner")
        moved = self.opened(number, line="Yet another line.")
        self.assertEqual((moved["message_id"], moved["posted"], self.count(), self.runs()), (first["message_id"], False, before, 1))
        # New words are a new revision, so a new start line, asked once.
        self.edit(number, description="Show how long each kite's string is, in metres.")
        changed = self.opened(number, line="The string page shows each string's length in metres.")
        self.assertNotEqual((changed["message_id"], changed["operation_id"]), (first["message_id"], first["operation_id"]))
        self.assertEqual((changed["posted"], changed["brief"], self.count(), self.runs()),
                         (True, "The string page shows each string's length in metres.", before + 1, 2))

    def test_an_item_nobody_asks_the_owner_about_is_kept_with_its_work_and_told_to_nobody(self):
        number = self.add("The shelf check counts kites", "A check fix.")
        result = self.opened(number)
        self.assertEqual((result["owners_item"], result["to_owner"], result["posted"]), (False, False, True))
        topic, author, body, addressees, intent, _ = self.message(result["message_id"])
        self.assertEqual((topic, json.loads(addressees), intent), ("t1", [], None))
        self.assertEqual(body, posted(LINE, number, "The shelf check counts kites", "4:36", ENDS, kept=True))
        self.assertEqual(self.told(result["message_id"]), [], "the owner is not told")
        self.assertEqual(self.sql("SELECT kind,ref FROM message_subjects WHERE message_id=?", (result["message_id"],)), [("item", str(number))])
        # Should the owner write under it all the same, the line is worked again and posted to them.
        said = self.reply(result["message_id"], "Tell me about this one.")
        again = self.opened(number, expect=("Tell me about this one.",), now="2026-11-16T16:30:00-08:00")
        self.assertEqual((again["rewrites"][0]["reply"], self.told(again["message_id"]), self.message(again["message_id"])[5]),
                         (said, ["owner"], said))

    def test_the_switch_widens_it_to_every_user_facing_feature_and_only_those(self):
        first = [(1, "Kite page ", 86)]
        both = [(3, "Kite page --user-facing", 91), (2, "Kite page --every-feature", 91), (1, "Kite page ", 80)]
        cases = [((), False, ()), (("--every-feature",), False, first), (("--user-facing",), False, first),
                 (("--every-feature", "--user-facing"), True, both), (("--owner-decides",), True, first)]
        for flags, told, duplicates in cases:
            with self.subTest(flags=flags):
                number = self.add("Kite page %s" % "".join(flags), "Agent-found words.", duplicates=duplicates)
                result = self.opened(number, *flags)
                self.assertEqual((result["owners_item"], result["to_owner"]), (False, told))
                self.assertEqual(self.told(result["message_id"]), ["owner"] if told else [])

    def test_the_writer_must_write_one_line_or_nothing_is_posted(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        before = self.count()
        for line, code, said in (("A line.", 3, "the brief-writer exited 3"), ("  \n", 0, "the brief-writer wrote nothing"),
                                 ("One line.\nAnd a second.", 0, "the brief-writer wrote 2 lines; a start line is one"),
                                 ("x" * 301, 0, "the brief-writer wrote 301 characters; a start line is at most 300")):
            with self.subTest(said=said):
                answer, result, err = self.open_line(number, line=line, code=code)
                self.assertEqual((answer, result), (1, None))
                self.assertIn("refused: " + said, err)
                self.assertEqual(self.count(), before, "nothing is posted")
        self.assertEqual(self.sql("SELECT count(*) FROM operations WHERE id LIKE 'start-line-%'"), [(0,)])
        # A line of exactly the bound is one.
        self.assertEqual(self.opened(number, line="y" * 300)["brief"], "y" * 300)

    def test_a_start_line_theseus_did_not_record_asks_nobody_and_the_next_open_posts_it_once(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        before = self.count()
        blocker = sqlite3.connect(str(self.path), isolation_level=None)
        self.addCleanup(blocker.close)
        blocker.execute("BEGIN IMMEDIATE")
        code, result, err = self.open_line(number)
        self.assertEqual((code, result), (2, None))
        self.assertIn("the start line was not recorded (DATABASE_BUSY", err)
        blocker.rollback()
        self.assertEqual(self.count(), before, "nobody was asked")
        again = self.opened(number, line="A second writing of the same start line.")
        self.assertEqual((again["posted"], again["brief"], self.count()), (True, "A second writing of the same start line.", before + 1))
        self.assertEqual(self.opened(number, line="A third.")["message_id"], again["message_id"])

    def test_a_start_line_theseus_refused_leaves_its_revision_free(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        before = self.count()
        code, result, err = self.open_line(number, topic="t-nowhere")
        self.assertEqual((code, result), (1, None))
        self.assertIn("refused: the start line was refused: ", err)
        self.assertEqual(self.count(), before)
        # The refusal asked nobody, so the piece's topic takes the line for that same revision, under its next
        # operation, once; and the cut reads it.
        line = self.opened(number)
        self.assertEqual((line["posted"], line["topic_id"], self.count()), (True, "t1", before + 1))
        self.assertEqual(line["operation_id"], "start-line-w1-%d-%s.2" % (number, line["revision"]))
        again = self.opened(number, line="Another line.")
        self.assertEqual((again["message_id"], again["posted"], self.count()), (line["message_id"], False, before + 1))
        cut = self.cut_ok(number)
        self.assertEqual((cut["message_id"], cut["operation_id"], cut["answer"]), (line["message_id"], line["operation_id"], "window-ended"))


def load_tests(loader, tests, pattern):
    # The skill and Acts select this exact filename. Wildcard discovery
    # must leave each sibling to its own whole-file shard.
    if pattern == "test_tools_start_line.py" or __name__ == "__main__":
        import test_tools_start_line_cut_a
        import test_tools_start_line_cut_b
        import test_tools_start_line_windows

        for module in (test_tools_start_line_cut_a, test_tools_start_line_cut_b, test_tools_start_line_windows):
            tests.addTests(loader.loadTestsFromModule(module))
    return tests


if __name__ == "__main__":
    unittest.main()
