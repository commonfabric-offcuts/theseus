from __future__ import annotations

import json
import unittest

from start_line_case import BEFORE, ENDS, LATE, LINE, StartLineCase, T0, rewritten


class CutCase(StartLineCase):
    # A start line is a notice with a default, not a question (warp, codex #6643): the owner's 👍 on the newest line,
    # or that line's window ending with nothing written under it, builds it as written; anything they write is a
    # correction the writer works into the line, posted again with its window restarted.

    def test_the_window_ending_with_no_answer_builds_the_line_as_written(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        opened = self.opened(number)
        # Before the window ends, with no answer, the cut builds nothing and posts nothing.
        self.waiting(number, T0, "4:36")
        self.waiting(number, BEFORE, "4:36")
        # Someone else's 👍 or words are not the owner's: still waiting, and nothing is worked again.
        self.ok("thumb", opened["message_id"], actor="agent-b")
        self.reply(opened["message_id"], "Only the reel page instead.", actor="agent-b")
        self.waiting(number, BEFORE, "4:36")
        before = self.count()
        self.assertEqual((self.opened(number, now=BEFORE)["rewrites"], self.count(), self.runs()), ([], before, 1),
                         "a reply by someone else is worked into nothing")
        # The window ends: the line builds as written.
        cut = self.cut_ok(number, "2026-11-16T16:36:00-08:00")
        self.assertEqual((cut["answer"], cut["brief"], cut["message_id"], cut["revision"], cut["lines"], cut["window_ends"]),
                         ("window-ended", LINE, opened["message_id"], opened["revision"], 1, ENDS))

    def test_a_worded_yes_posts_the_line_again_with_a_new_window_and_builds_only_at_its_end_or_on_a_thumbs_up(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        opened = self.opened(number)
        said = self.reply(opened["message_id"], "Yes, go ahead.")
        # Words are never read as a yes: before the rewrite, the cut builds nothing, in the window or after it.
        self.unworked(number, said, BEFORE)
        self.unworked(number, said, LATE)
        # The writer gets the line and his words; here it keeps the line as it was. It is posted again under his reply,
        # to him, with the window restarted from now: 16:25:10 and 15 minutes, 4:41.
        before = self.count()
        again = self.opened(number, now="2026-11-16T16:25:10-08:00", expect=("Yes, go ahead.", "The start line now reads:\n" + LINE))
        self.assertEqual((again["posted"], [rewrite["reply"] for rewrite in again["rewrites"]], again["brief"], self.count(), self.runs()),
                         (False, [said], LINE, before + 1, 2))
        topic, author, body, addressees, intent, reply_to = self.message(again["message_id"])
        self.assertEqual((topic, author, json.loads(addressees), intent, reply_to), ("t1", "agent-a", ["owner"], "tell", said))
        self.assertEqual(body, rewritten(LINE, number, "String lengths on the string page", "4:41", "2026-11-16T16:41-08:00"))
        self.assertEqual(self.sql("SELECT kind,ref FROM message_subjects WHERE message_id=?", (again["message_id"],)), [("item", str(number))])
        # His 👍 on the older line builds nothing now; the new line waits to its own end.
        self.ok("thumb", opened["message_id"], actor="owner")
        self.waiting(number, "2026-11-16T16:30:00-08:00", "4:41")
        self.waiting(number, "2026-11-16T16:40:59-08:00", "4:41")
        cut = self.cut_ok(number, "2026-11-16T16:41:00-08:00")
        self.assertEqual((cut["answer"], cut["brief"], cut["message_id"], cut["lines"], cut["revision"]),
                         ("window-ended", LINE, again["message_id"], 2, opened["revision"]))
        # Or his 👍 on the new line, earlier than its end.
        self.ok("thumb", again["message_id"], actor="owner")
        self.assertEqual(self.cut_ok(number, "2026-11-16T16:30:00-08:00")["answer"], "thumbs-up")

    def test_the_first_lines_deadline_passing_never_starts_the_build_once_a_reply_restarted_the_window(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        opened = self.opened(number)
        self.reply(opened["message_id"], "Sure thing")
        again = self.opened(number, now="2026-11-16T16:30:30-08:00")
        self.assertEqual(again["window_ends"], "2026-11-16T16:46-08:00")
        # 4:36, the first line's end, and every minute up to the new line's end: the build does not start.
        for now in ("2026-11-16T16:36:00-08:00", "2026-11-16T16:40:00-08:00", "2026-11-16T16:45:59-08:00"):
            self.waiting(number, now, "4:46")
        # At 4:46 it starts, once: from the newest line.
        cut = self.cut_ok(number, "2026-11-16T16:46:00-08:00")
        self.assertEqual((cut["answer"], cut["message_id"], cut["lines"]), ("window-ended", again["message_id"], 2))

    def test_each_reply_gets_a_line_of_its_own_under_any_line_of_the_revision(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        opened = self.opened(number)
        first = self.reply(opened["message_id"], "Lengths in metres.")
        second = self.reply(opened["message_id"], "And on the reel page.")
        # One writer run for each reply, oldest first (runs 1 and 2, after the first line's run 0), each given the newest
        # line as it then stood and that reply.
        again = self.opened(number, line="A newer line.", now="2026-11-16T16:25:00-08:00", expect=(
            "@1:The start line now reads:\n%s\n\nowner wrote under it:\nLengths in metres.\n" % LINE,
            "@2:The start line now reads:\nA newer line.\n\nowner wrote under it:\nAnd on the reel page.\n"))
        self.assertEqual(self.runs(), 3)
        self.assertEqual([rewrite["reply"] for rewrite in again["rewrites"]], [first, second])
        lines = [rewrite["message_id"] for rewrite in again["rewrites"]]
        self.assertEqual([self.message(line)[5] for line in lines], [first, second])
        self.assertEqual(again["message_id"], lines[1])
        # A reply under an older line once a newer one stands is still his correction: worked into the newest line.
        late = self.reply(opened["message_id"], "Only lengths over ten metres.")
        self.unworked(number, late)
        newest = self.opened(number, line="The newest line.", now="2026-11-16T16:30:00-08:00",
                             expect=("Only lengths over ten metres.", "The start line now reads:\nA newer line."))
        self.assertEqual((newest["rewrites"][0]["reply"], self.message(newest["message_id"])[5]), (late, late))
        self.assertEqual((self.cut_ok(number)["brief"], self.cut_ok(number)["lines"]), ("The newest line.", 4))

    def test_a_reply_written_under_a_thumbed_up_line_is_still_a_correction(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        opened = self.opened(number)
        self.ok("thumb", opened["message_id"], actor="owner")
        self.assertEqual(self.cut_ok(number, T0)["answer"], "thumbs-up")
        said = self.reply(opened["message_id"], "Just for me")
        self.unworked(number, said, T0)
        again = self.opened(number, line="The string page shows string lengths, for the owner only.", now=BEFORE)
        self.waiting(number, BEFORE, "4:51")

    def test_a_reply_the_owner_has_open_in_edit_is_worked_in_once_they_leave_the_edit(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        opened = self.opened(number)
        corrected = self.reply(opened["message_id"], "Lengths in metres, on the reel page too.")
        release = self.hold(corrected)
        before, runs = self.count(), self.runs()
        code, result, err = self.open_line(number, now=BEFORE)
        self.assertEqual((code, result, self.count(), self.runs()), (2, None, before, runs), err)
        self.assertIn("could not read: owner has %s open in Edit; it is read once they save or leave the edit" % corrected, err)
        self.unworked(number, corrected)
        release()
        again = self.opened(number, now=BEFORE, expect=("Lengths in metres, on the reel page too.",))
        self.assertEqual((self.count(), self.message(again["message_id"])[5]), (before + 1, corrected))

    def test_the_cut_reads_the_owners_reply_past_the_first_page_of_the_topic(self):
        number = self.add("String lengths on the string page", "Show how long each kite's string is.", actor="owner")
        opened = self.opened(number)
        for n in range(105):
            self.post("Build note %d about the reel page." % n)
        corrected = self.reply(opened["message_id"], "Lengths in metres, on the reel page too.")
        start = self.sql("SELECT seq FROM messages WHERE id=?", (opened["message_id"],))[0][0]
        self.assertGreater(self.sql("SELECT count(*) FROM messages WHERE topic_id='t1' AND seq>?", (start,))[0][0], 100)
        self.unworked(number, corrected)
        again = self.opened(number, line="Lengths in metres on both pages.", now=BEFORE)
        self.assertEqual(self.message(again["message_id"])[5], corrected)
        self.assertEqual(self.cut_ok(number)["brief"], "Lengths in metres on both pages.")


if __name__ == "__main__":
    unittest.main()
