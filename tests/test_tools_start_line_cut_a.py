from __future__ import annotations

import unittest

from start_line_case import LATE, LINE, StartLineCase, T0, rewritten, sentence


class CutCase(StartLineCase):
    # A start line is a notice with a default, not a question (warp, codex #6643): the owner's 👍 on the newest line,
    # or that line's window ending with nothing written under it, builds it as written; anything they write is a
    # correction the writer works into the line, posted again with its window restarted.

    def test_the_owners_thumbs_up_on_the_newest_line_builds_it_before_its_window_ends(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        opened = self.opened(number)
        self.ok("thumb", opened["message_id"], actor="owner")
        cut = self.cut_ok(number, T0)
        self.assertEqual((cut["answer"], cut["brief"], cut["message_id"]), ("thumbs-up", LINE, opened["message_id"]))
        self.ok("thumb", opened["message_id"], "--off", actor="owner")
        self.waiting(number, T0, "4:36")

    def test_off_for_now_is_worked_into_the_line_and_posted_again(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        opened = self.opened(number)
        said = self.reply(opened["message_id"], "Off for now")
        worked = "The string page can show each kite's string length beside its name, switched off for now."
        again = self.opened(number, line=worked, now="2026-11-16T16:24:00-08:00", expect=("Off for now", LINE))
        self.assertEqual((again["brief"], self.message(again["message_id"])[5]), (worked, said))
        self.assertEqual(self.message(again["message_id"])[2], rewritten(worked, number, "String lengths on the string page", "4:39",
                                                                      "2026-11-16T16:39-08:00"))
        self.waiting(number, "2026-11-16T16:38:00-08:00", "4:39")
        self.assertEqual(self.cut_ok(number)["brief"], worked)

    def test_whatever_the_owner_writes_is_worked_in_and_posted_again_never_built_or_lost(self):
        # The reviewer's replies of rounds one and two (B6, B7): worded assents, small-word corrections, a typed 👍, a
        # no, and a reply of more than one line. Each is a correction: no build until a line works it in.
        for n, words in enumerate(("Yes, go ahead.", "Yes, that's what I want", "Great work, ship it", "Makes sense", "Awesome",
                                   "Fine by me", "No problem, go ahead", "Sure thing", "Just for me", "Off for now", "On for all",
                                   "\U0001f44d", "No, not yet.", "Hmm, two things.\nFirst the reel page, then the shelf.")):
            with self.subTest(words=words):
                number = self.add("Kite page %d" % n, "Show kite page %d." % n, actor="owner")
                opened = self.opened(number)
                said = self.reply(opened["message_id"], words)
                self.unworked(number, said, LATE)
                before = self.count()
                worked = "Kite page %d, as worked by the writer." % n
                again = self.opened(number, line=worked, now="2026-11-16T16:22:00-08:00", expect=(words.strip(),))
                self.assertEqual(([rewrite["reply"] for rewrite in again["rewrites"]], self.count(), self.message(again["message_id"])[5]),
                                 ([said], before + 1, said))
                cut = self.cut_ok(number)
                self.assertEqual((cut["answer"], cut["brief"], cut["message_id"]), ("window-ended", worked, again["message_id"]))

    def test_a_retry_posts_each_line_once_and_never_runs_the_writer_again(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        opened = self.opened(number)
        said = self.reply(opened["message_id"], "Lengths in metres.")
        again = self.opened(number, line="The string page shows each kite's string length in metres.", now="2026-11-16T16:25:00-08:00")
        before, runs = self.count(), self.runs()
        retry = self.opened(number, line="A line the writer would write the second time.", now="2026-11-16T16:28:00-08:00")
        self.assertEqual((retry["message_id"], retry["operation_id"], retry["brief"], retry["rewrites"], self.count(), self.runs()),
                         (again["message_id"], again["operation_id"], again["brief"], [], before, runs))
        self.assertEqual(again["operation_id"], "start-line-w1-%d-%s-re-%s" % (number, again["revision"], said))
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE reply_to=?", (said,)), [(1,)])

    def test_the_cut_refuses_when_the_items_current_words_have_no_start_line(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        code, result, err = self.cut(number)
        self.assertEqual((code, result), (1, None))
        self.assertIn("refused: no start line for %d at its current words" % number, err)
        opened = self.opened(number)
        self.reply(opened["message_id"], "Lengths in metres.")
        self.edit(number, title="String lengths and knots on the string page")
        code, result, err = self.cut(number)
        self.assertEqual((code, result), (1, None), "a correction to older words is not read as one to these")
        self.assertIn("no start line for %d at its current words" % number, err)

    def test_the_window_is_a_parameter_and_the_time_names_its_offset(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        opened = self.opened(number, "--window", "30")
        self.assertEqual(opened["window_ends"], "2026-11-16T16:51-08:00")
        self.assertIn(sentence("4:51"), self.message(opened["message_id"])[2])
        for now, said in (("2026-11-16T16:20:30", "--now names its offset"), ("tomorrow", "--now is an ISO 8601 time")):
            code, result, err = self.cut(number, now)
            self.assertEqual((code, result), (1, None))
            self.assertIn("refused: " + said, err)
        code, result, err = self.open_line(number + 1, "--window", "0")
        self.assertIn("refused: --window is a whole number of minutes, at least 1", err)
        # Times are Pacific, daylight time included: 9:50:10 UTC in July is 2:50:10 Pacific, and 15 minutes on, rounded
        # up to the minute, is 3:06.
        summer = self.add("Kite colours on the shelf page", "Show each kite's colour.", actor="owner")
        line = self.opened(summer, now="2026-07-04T09:50:10+00:00")
        self.assertEqual(line["window_ends"], "2026-07-04T03:06-07:00")
        self.assertIn(sentence("3:06"), self.message(line["message_id"])[2])


if __name__ == "__main__":
    unittest.main()
