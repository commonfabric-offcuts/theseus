from __future__ import annotations

"""The pipeline's agent verbs (docs/agent-cli.md, "The pipeline"): an agent turns
the pipeline on, adds and moves items, starts work on them, says what a message
is about, and reads it all back."""

from pathlib import Path
import json
import unittest
from unittest import mock

from aim_next import Store
from aim_next.profile import write_profile
from test_posting_fixtures import create_piece_topic
from test_agent_verbs import AgentVerbCase


ASK_REMINDER = """Ask sent. Open with a short question and leave out the name.
1. The first sentence of an Ask is the question itself, ending in "?", in 120 characters or fewer.
2. Then at most three short facts, one per choice where that helps.
3. No "@name" at the start, since the card already says who's asked.
"""


class PipelineVerbCase(AgentVerbCase):
    # w1 is owner's outcome; agent-a is its coordinator and agent-b a member.
    create_topic = create_piece_topic

    def setUp(self):
        super().setUp()
        path = Path(self.temp.name).resolve() / "owner.json"
        write_profile(path, str(self.path.resolve()), "test-instance", "owner", binding=self.binding)
        self.profiles["owner"] = path

    def ok(self, *argv, actor="agent-a", stdin=b""):
        code, out, err = self.run_cli(*argv, actor=actor, stdin=stdin)
        self.assertEqual((code, err), (0, ""), out)
        return out

    def post_blocker(self, piece, words, expected_stderr):
        code, out, err = self.run_cli("post", "t1", "--divergence-reason", "Resolve a separate blocker", "--asks", "owner",
                                      "--option", "Proceed", "--option", "Wait", "--default", "Wait",
                                      "--blocks", "piece:" + piece, words)
        self.assertEqual((code, err), (0, expected_stderr), out)
        return out

    def open_topics(self, *topics):
        # More topics in w1, so each piece of work has its own (a topic holds one piece under way).
        from test_build_topics import BuildTopicsCase
        for topic in topics:
            BuildTopicsCase.topic(self, topic, "Topic " + topic)

    def test_the_coordinator_turns_it_on_adds_and_moves_and_the_listing_reads_it_back(self):
        self.assertEqual(self.ok("pipeline-on", "w1"), "pipeline w1 on\n")
        self.assertEqual(self.ok("add", "w1", "--title", "Say which release is live", "--section", "next", "--note", "the page", "--size", "small", "Words."),
                         "added 1 to w1\n")
        self.assertEqual(self.ok("add", "w1", "--title", "Second", "--section", "next", "--note", "n", "-"), "added 2 to w1\n")
        out = self.ok("move", "w1", "2", "--above", "1")
        self.assertRegex(out, r"^moved 2 to next \(event \d+\)\n$")
        self.assertEqual(self.ok("pipeline", "w1", "--section", "next"),
                         "NEXT\n2    Second  [next · next]\n     raised by agent-a\n     from n\n"
                         "1    Say which release is live  [next · next]\n     small · raised by agent-a\n     from the page\n")
        event = int(out.split("event ")[1].rstrip(")\n"))
        self.ok("move", "w1", "2", "--undo", str(event))
        self.assertEqual([line.split()[0] for line in self.ok("pipeline", "w1", "--section", "next").splitlines()[1::3]], ["1", "2"])
        record = self.ok("item", "w1", "1")
        self.assertIn("1    Say which release is live  [next · next]\n", record)
        self.assertIn("     Words.\n", record)
        self.assertRegex(record, r"event \d+: added by agent-a ")

    def test_the_coordinator_moves_an_item_the_owner_placed_only_on_the_owners_word(self):
        # Item 170. The clock is held and moved on by hand, so which message is newer than a placement is exact.
        clock = [1_800_000_000_000]
        for name in ("pipeline", "conversation"):
            patch = mock.patch("aim_next.%s._now_ms" % name, side_effect=lambda: clock[0])
            patch.start()
            self.addCleanup(patch.stop)

        def ok(*argv, actor="agent-a"):
            clock[0] += 1000
            return self.ok(*argv, actor=actor)

        def refused(*argv):
            clock[0] += 1000
            code, out, err = self.run_cli(*argv)
            self.assertEqual((code, out), (2, ""), err)
            return err

        latest = lambda: self.sql("SELECT id FROM messages ORDER BY seq DESC LIMIT 1")[0][0]
        ok("pipeline-on", "w1")
        for title in ("First", "Second"):
            ok("add", "w1", "--title", title, "--section", "next", "--note", "n", "-")
        ok("move", "w1", "2", "--above", "1", actor="owner")
        err = refused("move", "w1", "2", "--to", "later")
        self.assertIn("OWNER_PLACED", err)
        self.assertIn("Once owner says go ahead, move it with that message as because.", err)
        ok("post", "t1", "--divergence-reason", "Change the queue order", "--asks", "owner", "--go-ahead", "Shall I move 2 to Later?")
        ask = latest()
        # Its own proposal is not the owner's word.
        err = refused("move", "w1", "2", "--to", "later", "--because", ask)
        self.assertIn("OWNER_PLACED", err)
        self.assertIn("and %s is not that: it is agent-a's message. Nothing moved." % ask, err)
        ok("post", "t1", "--reply-to", ask, "Yes", actor="owner")
        yes = latest()
        # A yes to Later is not a yes to Dropped.
        err = refused("move", "w1", "2", "--to", "dropped", "--because", yes)
        self.assertIn("it does not name 2, nor reply to a message that proposes moving 2 to Dropped. Nothing moved.", err)
        self.assertEqual([line.split()[0] for line in self.ok("pipeline", "w1", "--section", "next").splitlines()[1::3]], ["2", "1"])
        self.assertRegex(ok("move", "w1", "2", "--to", "later", "--because", yes), r"^moved 2 to later \(event \d+\)\n$")
        self.assertRegex(self.ok("item", "w1", "2"), r"event \d+: moved by agent-a .* on owner's word \(%s\)\n" % yes)

    def test_move_to_now_uses_the_owners_first_placement_without_because(self):
        self.ok("pipeline-on", "w1")
        for title in ("First", "Second"):
            self.ok("add", "w1", "--title", title, "--section", "next", "--note", "n", "-", actor="owner")
        ordered = self.ok("move", "w1", "2", "--above", "1", actor="owner")
        placement = int(ordered.split("event ")[1].rstrip(")\n"))
        self.assertRegex(self.ok("move", "w1", "2", "--to", "now"), r"^moved 2 to now \(event \d+\)\n$")
        item = json.loads(self.ok("--json", "item", "w1", "2"))["item"]
        self.assertEqual(item["section"], "now")
        self.assertEqual(item["events"][-1]["payload"]["owner_placement_event"], placement)

    def test_the_coordinator_turns_it_off_and_only_the_owner_renames_it(self):
        self.ok("pipeline-on", "w1")
        code, out, err = self.run_cli("pipeline-on", "w1", "--title", "Release pipeline")
        self.assertEqual((code, out), (2, ""))
        self.assertIn("FORBIDDEN", err)
        self.assertEqual(self.ok("pipeline-on", "w1", "--title", "Release pipeline", actor="owner"), "pipeline w1 on\n")
        self.assertEqual(self.ok("pipeline-on", "w1", "--off"), "pipeline w1 off\n")
        self.assertEqual(self.sql("SELECT enabled,title FROM pipelines"), [(0, "Release pipeline")])
        code, out, err = self.run_cli("pipeline-on", "w1", actor="agent-b")
        self.assertEqual(code, 2)
        self.assertIn("FORBIDDEN", err)

    def test_a_post_names_what_it_is_about_and_an_ask_about_an_item_waits_on_the_one_asked(self):
        self.ok("pipeline-on", "w1")
        self.ok("add", "w1", "--title", "Decide me", "--section", "next", "--note", "n", "-")
        self.ok("post", "t1", "--divergence-reason", "Choose the first item", "--asks", "owner",
                "--option", "Now", "--option", "Later", "--default", "Later", "--subject", "item:1", "Which way for 1?")
        self.assertEqual(self.sql("SELECT kind,ref FROM message_subjects"), [("item", "1")])
        self.assertIn("[next · waiting on you]", self.ok("pipeline", "w1", "--section", "next", actor="owner"))
        self.assertIn("     agent-a asked you ", self.ok("pipeline", "w1", "--section", "next", actor="owner"))
        self.assertIn("[next · next]", self.ok("pipeline", "w1", "--section", "next"))
        code, out, err = self.run_cli("post", "t1", "--divergence-reason", "Check a separate item", "--subject", "item:9", "About nothing")
        self.assertEqual(code, 2)
        self.assertIn("NOT_FOUND", err)

    def test_an_ask_names_the_piece_it_holds_and_the_listing_says_it_is_held_until_it_is_answered(self):
        # Item 259.
        self.ok("pipeline-on", "w1")
        stages = Path(self.temp.name) / "stages.json"
        stages.write_text(json.dumps([{"stage_id": "build", "name": "Build"}]))
        self.ok("stages", "w1", "--set", str(stages))
        self.ok("add", "w1", "--title", "Build me", "--section", "now", "--size", "medium", "--note", "n", "-")
        piece = self.ok("piece", "w1", "1", "--topic", "t1", "--stage", "build").split()[2]
        before = self.sql("SELECT count(*) FROM messages")[0][0]
        for argv, code in ((("--tells", "owner", "--blocks", "piece:" + piece), "BLOCKS_NEEDS_ASK"),
                           (("--asks", "owner", "--go-ahead", "--blocks", "piece:p-nothing"), "BLOCKS_UNKNOWN"),
                           (("--asks", "owner", "--go-ahead", "--blocks", "release:44"), "BLOCKS_UNKNOWN")):
            status, out, err = self.run_cli("post", "t1", "--divergence-reason", "Resolve the restart",
                                            *argv, "Please restart fseventsd.")
            self.assertEqual((status, out), (2, ""), argv)
            self.assertIn(code, err)
        self.assertEqual(self.sql("SELECT count(*) FROM messages")[0][0], before, "a refused post sends nothing")
        out = self.post_blocker(piece, "Please restart fseventsd.\nIt stopped at 9.", ASK_REMINDER)
        message = out.split()[1]
        self.assertRegex(out, r"^posted (m-\S+) in t1 \(\d+ deliveries queued\); it holds piece %s until it is answered\n"
                              r"Cover next · Please restart fseventsd\. · updated \d+s ago\n"
                              r"to add or correct: aim-next edit \1 --expected 1 -\n$" % piece)
        self.assertIn("  (holds piece %s until it is answered)\n" % piece, self.ok("read", "t1"))
        held = "     held: waiting on owner — Please restart fseventsd. (%s)\n" % message
        self.assertIn(held, self.ok("pipeline", "w1", "--section", "now"))
        # The owner's outcomes line says it holds work; whoever was not asked sees no wait at all.
        line = "w1  Isolated test  (owner owner, to keep)  %s\n"
        self.assertEqual(self.ok("outcomes", actor="owner"), line % "blocking a piece: waiting on you · 1 question")
        self.assertNotIn("waiting on you", self.ok("outcomes"))
        self.ok("post", "t1", "--reply-to", message, "Restarted.", actor="owner")
        self.assertNotIn("held:", self.ok("pipeline", "w1", "--section", "now"))
        self.assertNotIn("waiting on you", self.ok("outcomes", actor="owner"))
        # A plain ask leaves the listing as it was, and the outcomes line counts it without saying it blocks.
        self.ok("post", "t1", "--divergence-reason", "Check for other work", "--asks", "owner",
                "--option", "Yes", "--option", "No", "--default", "No", "Anything else?")
        self.assertNotIn("held:", self.ok("pipeline", "w1", "--section", "now"))
        self.assertEqual(self.ok("outcomes", actor="owner"), line % "waiting on you · 1 question")

    def test_an_ask_its_author_has_open_in_edit_prints_held_in_the_listing_and_the_item_and_its_words_after(self):
        # Item 452: every CLI printer of an excerpt or line prints "(held)" for a withheld entry.
        self.ok("pipeline-on", "w1")
        stages = Path(self.temp.name) / "stages.json"
        stages.write_text(json.dumps([{"stage_id": "build", "name": "Build"}]))
        self.ok("stages", "w1", "--set", str(stages))
        self.ok("add", "w1", "--title", "Build me", "--section", "now", "--size", "medium", "--note", "n", "-")
        piece = self.ok("piece", "w1", "1", "--topic", "t1", "--stage", "build").split()[2]
        # The ask about the item first: it is the one t1 waits on agent-a for.
        about = self.ok("post", "t1", "--asks", "agent-a", "--no-go-ahead", "--subject", "item:1", "Which way for 1?", actor="owner").split()[1]
        holds = self.ok("post", "t1", "--asks", "agent-a", "--no-go-ahead", "--blocks", "piece:" + piece,
                        "Please restart fseventsd.", actor="owner").split()[1]
        for message in (holds, about):
            self.committed(self.command("message.edit_open", {"holder": "h-laptop"}, target={"message_id": message}))
        for out in (self.ok("pipeline", "w1", "--section", "now"), self.ok("item", "w1", "1")):
            self.assertIn("     held: waiting on agent-a — (held) (%s)\n" % holds, out)
            self.assertRegex(out, r"\n     owner asked you [^\n]* in [^\n]*: \(held\)\n")
            self.assertNotIn("fseventsd", out)
            self.assertNotIn("Which way", out)
        # A person is never held: the owner reads the words of the same lines.
        self.assertIn("     held: waiting on agent-a — Please restart fseventsd. (%s)\n" % holds, self.ok("pipeline", "w1", "--section", "now", actor="owner"))
        for message in (holds, about):
            self.committed(self.command("message.edit_close", {"holder": "h-laptop"}, target={"message_id": message}))
        out = self.ok("pipeline", "w1", "--section", "now")
        self.assertIn("     held: waiting on agent-a — Please restart fseventsd. (%s)\n" % holds, out)
        self.assertRegex(out, r"\n     owner asked you [^\n]* in [^\n]*: Which way for 1\?\n")
        self.assertNotIn("(held)", out)

    def test_the_listing_prints_the_asks_that_hold_a_piece_newest_first(self):
        # Item 259: the one order every reader of blocking asks keeps; the clock moves on by hand, so newer is exact.
        clock = [1_800_000_000_000]
        patch = mock.patch("aim_next.conversation._now_ms", side_effect=lambda: clock[0])
        patch.start()
        self.addCleanup(patch.stop)
        self.ok("pipeline-on", "w1")
        stages = Path(self.temp.name) / "stages.json"
        stages.write_text(json.dumps([{"stage_id": "build", "name": "Build"}]))
        self.ok("stages", "w1", "--set", str(stages))
        self.ok("add", "w1", "--title", "Build me", "--section", "now", "--size", "medium", "--note", "n", "-")
        piece = self.ok("piece", "w1", "1", "--topic", "t1", "--stage", "build").split()[2]
        messages = []
        for words, expected_stderr in (("Please restart fseventsd.", ASK_REMINDER), ("May I rebase it?", "")):
            clock[0] += 1000
            messages.append(self.post_blocker(piece, words, expected_stderr).split()[1])
        held = [line for line in self.ok("pipeline", "w1", "--section", "now").splitlines() if line.startswith("     held:")]
        self.assertEqual(held, ["     held: waiting on owner — May I rebase it? (%s)" % messages[1],
                                "     held: waiting on owner — Please restart fseventsd. (%s)" % messages[0]])

    def test_stages_and_a_piece_of_work_move_along_from_the_command_line(self):
        self.ok("pipeline-on", "w1")
        stages = Path(self.temp.name) / "stages.json"
        stages.write_text(json.dumps([{"stage_id": "build", "name": "Build", "rounds": "split"}, {"stage_id": "review", "name": "Review"}]))
        self.assertEqual(self.ok("stages", "w1", "--set", str(stages)), "1 Build (build, split): \n2 Review (review, none): \n")
        self.ok("add", "w1", "--title", "Build me", "--section", "now", "--size", "medium", "--note", "n", "-")
        out = self.ok("piece", "w1", "1", "--topic", "t1", "--stage", "build")
        piece = out.split()[2]
        self.assertEqual(out, "started piece %s with 1 in build\n" % piece)
        self.assertEqual(self.ok("enter-stage", piece, "review", "--left", "approved"), "%s entered review, round 1\n" % piece)
        listing = self.ok("pipeline", "w1", "--section", "now")
        self.assertIn("1    Build me  [now · being built]\n", listing)
        self.assertRegex(listing, r"     Review since \d{4}-\d\d-\d\d \d\d:\d\d\n")
        self.assertEqual(self.ok("stage-note", piece, "Half read"), "noted on %s\n" % piece)
        self.assertEqual(self.ok("finish", piece), "%s finished\n" % piece)
        self.assertIn("1    Build me  [now · shipped]", self.ok("item", "w1", "1"))

    def test_move_with_a_note_sets_a_piece_aside_and_the_item_shows_its_stages_and_the_note(self):
        self.ok("pipeline-on", "w1")
        stages = Path(self.temp.name) / "stages.json"
        stages.write_text(json.dumps([{"stage_id": "build", "name": "Build"}, {"stage_id": "review", "name": "Review"}]))
        self.ok("stages", "w1", "--set", str(stages))
        for title in ("Build me", "And me"):
            self.ok("add", "w1", "--title", title, "--section", "now", "--size", "small", "--note", "n", "-")
        piece = self.ok("piece", "w1", "1,2", "--topic", "t1", "--stage", "build").split()[2]
        code, out, err = self.run_cli("move", "w1", "1", "--to", "later")
        self.assertEqual((code, out), (2, ""))
        self.assertIn("NOTE_REQUIRED: 1 is being built now, so moving it to Later sets its piece aside, with 2: say why in a short note", err)
        code, out, err = self.run_cli("move", "w1", "1", "--to", "later", "--note", "Rethink the tests", actor="agent-b")
        self.assertEqual((code, out), (2, ""))
        self.assertIn("FORBIDDEN", err)
        out = self.ok("move", "w1", "1", "--to", "later", "--note", "Rethink the tests")
        self.assertRegex(out, r"^moved 1 to later \(event \d+\), setting aside piece %s with 1 and 2\n$" % piece)
        self.assertEqual([line.split()[0] for line in self.ok("pipeline", "w1", "--section", "later").splitlines()[1::3]], ["1", "2"])
        record = self.ok("item", "w1", "2")
        self.assertRegex(record, r"\n     Build: \d{4}-\d\d-\d\d \d\d:\d\d to \d{4}-\d\d-\d\d \d\d:\d\d · set aside: Rethink the tests\n")
        self.assertRegex(record, r"event \d+: set aside to later by agent-a .*: Rethink the tests\n")

    def test_the_coordinator_sets_aside_a_piece_holding_an_item_the_owner_placed_on_the_owners_word(self):
        # Items 170 and 183 together. The clock is held, so the word is exactly newer than the owner's placement.
        clock = [1_800_000_000_000]
        for name in ("pipeline", "conversation"):
            patch = mock.patch("aim_next.%s._now_ms" % name, side_effect=lambda: clock[0])
            patch.start()
            self.addCleanup(patch.stop)

        def ok(*argv, actor="agent-a"):
            clock[0] += 1000
            return self.ok(*argv, actor=actor)

        ok("pipeline-on", "w1")
        stages = Path(self.temp.name) / "stages.json"
        stages.write_text(json.dumps([{"stage_id": "build", "name": "Build"}]))
        ok("stages", "w1", "--set", str(stages))
        ok("add", "w1", "--title", "Mine", "--section", "now", "--size", "small", "--note", "n", "-")
        ok("add", "w1", "--title", "The owner's", "--section", "now", "--size", "small", "--note", "n", "-", actor="owner")
        ok("piece", "w1", "1,2", "--topic", "t1", "--stage", "build")
        code, out, err = self.run_cli("move", "w1", "1", "--to", "later", "--note", "Rethink the tests")
        self.assertEqual((code, out), (2, ""))
        self.assertIn("OWNER_PLACED: owner placed 2, which is built with 1,", err)
        ok("post", "t1", "Go ahead, set 2 aside", actor="owner")
        word = self.sql("SELECT id FROM messages ORDER BY seq DESC LIMIT 1")[0][0]
        out = ok("move", "w1", "1", "--to", "later", "--note", "Rethink the tests", "--because", word)
        self.assertRegex(out, r"^moved 1 to later \(event \d+\), setting aside piece \S+ with 1 and 2\n$")
        for number in ("1", "2"):
            self.assertRegex(self.ok("item", "w1", number),
                             r"event \d+: set aside to later by agent-a \S+ \S+ on owner's word \(%s\): Rethink the tests\n" % word)

    def test_stages_set_whose_read_back_fails_says_the_stages_were_recorded(self):
        """`stages --set` reads the pipeline again after the write: a busy database
        there is not the write's failure, so it never asks for the write again."""
        self.ok("pipeline-on", "w1")
        stages = Path(self.temp.name) / "stages.json"
        stages.write_text(json.dumps([{"stage_id": "build", "name": "Build", "rounds": "split"}]))
        original, reads = Store.view, []

        def view(store, actor, name, args):
            reads.append(name)
            if name == "pipeline" and reads.count("pipeline") == 2:
                return {"recorded": False, "error": {"code": "DATABASE_BUSY", "message": "The database is busy", "retryable": True}}
            return original(store, actor, name, args)
        with mock.patch.object(Store, "view", view):
            code, out, err = self.run_cli("stages", "w1", "--set", str(stages))
        [operation] = [row[0] for row in self.sql("SELECT id FROM operations WHERE kind='pipeline.stages_set'")]
        self.assertEqual((code, out), (1, ""))
        self.assertEqual(err, "READ_BACK_UNCONFIRMED: the stages of w1's pipeline were recorded (pipeline.stages_set, operation %s), "
                              "but reading them back failed (DATABASE_BUSY: The database is busy); do not send them again: "
                              "`stages w1` lists them.\n" % operation)
        self.assertEqual(self.ok("stages", "w1"), "1 Build (build, split): \n")

    def test_now_lists_the_items_of_its_pieces_nearest_to_live_first_then_what_is_not_started(self):
        # Item 567: the pipeline view's order of Now's pieces, as the page draws it: Waits to combine, then Review,
        # then Build, and after them the items in Now not in a piece, in their placed order. The clock is held, so
        # the pieces' starts are exact.
        clock = [1_800_000_000_000]
        patch = mock.patch("aim_next.pipeline._now_ms", side_effect=lambda: clock[0])
        patch.start()
        self.addCleanup(patch.stop)
        self.open_topics("t2", "t3")
        self.ok("pipeline-on", "w1")
        stages = Path(self.temp.name) / "stages.json"
        stages.write_text(json.dumps([{"stage_id": "build", "name": "Build"}, {"stage_id": "review", "name": "Review"},
                                      {"stage_id": "wait", "name": "Waits to combine"}]))
        self.ok("stages", "w1", "--set", str(stages), actor="owner")
        for title in ("Not started", "Built", "Waits", "Reviewed"):
            self.ok("add", "w1", "--title", title, "--section", "now", "--size", "small", "--note", "n", "-")
        for minute, (number, topic, stage) in enumerate((("2", "t1", "build"), ("3", "t2", "wait"), ("4", "t3", "review")), 1):
            clock[0] += minute * 60000
            self.ok("piece", "w1", number, "--topic", topic, "--stage", stage)
        listed = self.ok("pipeline", "w1", "--section", "now")
        self.assertEqual([line.split()[0] for line in listed.splitlines() if line[:1].isdigit()], ["3", "4", "2", "1"], listed)
        # Next keeps its placed order.
        for title in ("Next 5", "Next 6"):
            self.ok("add", "w1", "--title", title, "--section", "next", "--note", "n", "-")
        self.ok("move", "w1", "6", "--above", "5")
        self.assertEqual([line.split()[0] for line in self.ok("pipeline", "w1", "--section", "next").splitlines() if line[:1].isdigit()], ["6", "5"])

    def test_now_lists_the_release_being_put_together_first_and_each_pieces_items_in_its_member_order(self):
        # Item 567: the page draws the release being put together above Now, and a piece card names its items in
        # the piece's member order (the order it was started on), not the placed order. The CLI prints the same.
        self.open_topics("t2", "t3")
        self.store.record_release({"release": 22, "commit": "4" * 40, "deployed_at": "2026-11-06T05:28:35-08:00", "items": [], "source": "backfill"})
        self.ok("pipeline-on", "w1", "--releases", actor="owner")
        stages = Path(self.temp.name) / "stages.json"
        stages.write_text(json.dumps([{"stage_id": "build", "name": "Build"}, {"stage_id": "wait", "name": "Waits to combine"},
                                      {"stage_id": "ship", "name": "Ship", "scope": "release"}]))
        self.ok("stages", "w1", "--set", str(stages), actor="owner")
        for number in range(1, 8):
            self.ok("add", "w1", "--title", "Item %d" % number, "--section", "now", "--size", "small", "--note", "n", "-")
        # Placed 1 to 7. The release is combined from a piece started on 7 then 5; a piece waits to combine with 4
        # then 3; 1 is in Build; 2 and 6 are not started.
        released = self.ok("piece", "w1", "7,5", "--topic", "t1", "--stage", "wait").split()[2]
        combine = ("combine", "w1", "--release", "23", "--pieces", released, "--topic", "t1")
        code, out, err = self.run_cli(*combine)
        self.assertEqual((code, out), (2, ""), err)
        self.assertIn("FREEZE_REQUIRED", err)
        target = {"piece_id": released}
        revision = self.store.view("agent-a", "pipeline_freeze", target)["piece_revision"]
        result = self.committed(self.command("pipeline.freeze", {
            "base_commit": "a" * 40, "head_commit": "b" * 40, "files": ["web/stage-fixture.mjs"],
        }, target, {"piece_revision": revision}, actor="agent-a"))
        self.assertFalse(result["freeze"]["judged"])
        self.assertRegex(self.ok(*combine), r"^release 23 combined as p-\w+ with 7, 5\n$")
        self.ok("piece", "w1", "4,3", "--topic", "t2", "--stage", "wait")
        self.ok("piece", "w1", "1", "--topic", "t3", "--stage", "build")
        listed = [int(line.split()[0]) for line in self.ok("pipeline", "w1", "--section", "now").splitlines() if line[:1].isdigit()]
        self.assertEqual(listed, [7, 5, 4, 3, 1, 2, 6])
        # The order the page draws, from the same view: the release's items, each piece's items, then the rest placed.
        head = self.store.view("agent-a", "pipeline", {"workspace_id": "w1", "section": "now", "limit": 100})
        self.assertEqual(head["release_piece"]["items"], [7, 5])
        drawn = head["release_piece"]["items"] + [number for piece in head["pieces"] for number in piece["items"]]
        self.assertEqual(listed, drawn + [item["number"] for item in head["items"] if item["number"] not in drawn])

    def test_combining_into_a_release_stage_on_the_owners_word_takes_an_ask(self):
        self.store.record_release({"release": 22, "commit": "4" * 40, "deployed_at": "2026-11-06T05:28:35-08:00", "items": [], "source": "backfill"})
        self.ok("pipeline-on", "w1", "--releases", actor="owner")
        stages = Path(self.temp.name) / "stages.json"
        stages.write_text(json.dumps([{"stage_id": "wait", "name": "Waits to combine"},
                                      {"stage_id": "approve", "name": "Approve", "scope": "release", "gate": {"owner": True}}]))
        self.ok("stages", "w1", "--set", str(stages), actor="owner")
        self.ok("add", "w1", "--title", "Ship me", "--section", "now", "--size", "small", "--note", "n", "-")
        piece = self.ok("piece", "w1", "1", "--topic", "t1", "--stage", "wait").split()[2]
        code, out, err = self.run_cli("combine", "w1", "--pieces", piece, "--topic", "t1")
        self.assertEqual(code, 2)
        self.assertIn("ASK_REQUIRED", err)
        self.ok("post", "t1", "--divergence-reason", "Request release approval", "--asks", "owner", "--go-ahead", "May release 23 go out?")
        ask = self.sql("SELECT id FROM messages WHERE intent='ask' ORDER BY seq DESC LIMIT 1")[0][0]
        self.assertRegex(self.ok("combine", "w1", "--release", "23", "--pieces", piece, "--topic", "t1", "--ask", ask),
                         r"^release 23 combined as p-\w+ with 1\n$")


if __name__ == "__main__":
    unittest.main()
