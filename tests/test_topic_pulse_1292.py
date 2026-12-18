from __future__ import annotations

import json
import sqlite3

from aim_next.migrations import MigrationError, STEPS, migrate
from fixtures.scale_1250 import digest as database_digest
from reader_fixture import ReaderCase
from test_agent_verbs import AgentVerbCase
from tests.migration_fixtures import everything, schema


def move(root, words="Ready for review"):
    return {"root_id": root, "words": words}


class TopicPulseCase(ReaderCase):
    def pulse(self, headline="Review is ready.", moves=None, revision=0, actor="agent-a", op=None):
        args = {"headline": headline}
        if moves is not None:
            args["moves"] = moves
        return self.command("topic.pulse", args, {"topic_id": "t1"}, {"pulse_revision": revision}, actor, op)

    def pulse_for(self, actor="owner"):
        answer = self.store.view(actor, "topic_pulse", {"topic_id": "t1"})
        self.assertNotIn("error", answer, answer)
        self.assertEqual(answer["topic_id"], "t1")
        revision = answer["pulse"]["revision"] if answer["pulse"] else 0
        self.assertEqual(answer["relevant_versions"]["topic_pulse"], revision)
        return answer["pulse"]

    def post(self, **args):
        return self.committed(self.command("message.post", dict(body="Public opening", **args),
                                           {"topic_id": "t1"}))["message_id"]

    def test_full_width_latest_pulse_retry_conflict_and_unchanged_words(self):
        self.assertIsNone(self.pulse_for())
        roots = [self.post() for _ in range(3)]
        for root in roots:
            self.assertRegex(root, "^m-[0-9a-f]{32}$")
        moves = [move(root, word * 100) for root, word in zip(roots, ("a", "界", "🚢"))]
        headline = "船" * 139 + "。"
        before = self.sql("SELECT state,activity_ms FROM topics WHERE id='t1'"), self.sql("SELECT * FROM deliveries")
        first = self.pulse(headline, moves, op="first")
        result = self.committed(first)
        self.assertEqual((result["revision"], result["writer_id"], result["changed"]), (1, "agent-a", True))
        self.assertGreater(result["written_ms"], 0)
        expected = dict(revision=1, writer_id="agent-a", written_ms=result["written_ms"], headline=headline, moves=moves)
        self.assertEqual(self.pulse_for("agent-b"), expected)
        self.assertEqual(self.pulse_for(), expected)
        self.assertEqual(before, (self.sql("SELECT state,activity_ms FROM topics WHERE id='t1'"), self.sql("SELECT * FROM deliveries")))
        stale = self.pulse("Too late.", op="late")
        self.rejected(stale, "REVISION_CONFLICT")
        self.assertEqual(stale["error"]["current_versions"], {"pulse_revision": 1})
        self.assertFalse(self.committed(self.pulse(headline, moves, revision=1, actor="agent-b"))["changed"])
        self.assertEqual(self.pulse_for(), expected)
        second = self.committed(self.pulse("All done", revision=1, actor="agent-b"))
        self.assertEqual((second["revision"], second["writer_id"]), (2, "agent-b"))
        self.assertEqual(self.pulse(headline, moves, op="first"), first)
        self.assertEqual(self.pulse("Too late.", op="late"), stale)
        self.rejected(self.pulse("Changed.", op="first"), "OPERATION_PAYLOAD_MISMATCH")
        self.assertEqual(self.pulse_for(), dict(revision=2, writer_id="agent-b", written_ms=second["written_ms"],
                                           headline="All done", moves=[]))
        self.assertEqual(self.sql("SELECT revision,headline,writer_id FROM topic_pulses ORDER BY revision"),
                         [(1, headline, "agent-a"), (2, "All done", "agent-b")])

    def test_sentence_and_move_edges(self):
        root = self.opening["id"]
        for headline in ("", " \t", "x" * 141, "é" * 141, "One. Two", "First! Second?", "開。閉。",
                         "First\nSecond", "One\u2028Two", "x\x00y", True, None, ["x"]):
            with self.subTest(headline=headline):
                self.rejected(self.pulse(headline), "INVALID_ARGUMENT")
        for moves in ([move(root)] * 4, [move(root, "🚢" * 101)], [move(root, "x" * 101)], [move(root, "")],
                      [move(root, "a\nb")], [move(root, 1)], [dict(move(root), extra=True)], [{}], [None], {}, "words"):
            with self.subTest(moves=moves):
                self.rejected(self.pulse(moves=moves), "INVALID_ARGUMENT")
        for expected in ({}, {"pulse_revision": True}, {"pulse_revision": -1}, {"topic_revision": 0}):
            self.rejected(self.command("topic.pulse", {"headline": "Ready"}, {"topic_id": "t1"}, expected,
                                       actor="agent-a"), "INVALID_ARGUMENT")
        self.assertIsNone(self.pulse_for())
        self.committed(self.pulse("Dr. Smith shipped v1.2."))
        self.committed(self.pulse("a" * 140, revision=1))

    def test_time_abbreviation_can_end_a_sentence(self):
        for headline in ("The build ended at 5 p.m. Deployment resumed at 6 p.m.",
                         "“Ready at 5 p.m.” Deployment resumed.",
                         "The build ended at 5 p.m. “Deployment resumed.”",
                         "It stopped at 8 A.M. Work resumed.", "Ready at 5 a.m. Next step"):
            with self.subTest(headline=headline):
                self.rejected(self.pulse(headline), "INVALID_ARGUMENT")
        self.assertIsNone(self.pulse_for())
        self.committed(self.pulse("The build ended at 5 p.m. and resumed at 6 p.m."))
        self.committed(self.pulse("Dr. Smith shipped v1.2 at 8 a.m. Friday.", revision=1))
        self.committed(self.pulse("Checks resumed at 5 p.m. UTC.", revision=2))
        self.committed(self.pulse("Release shipped at 5 p.m. (Web).", revision=3))
        self.committed(self.pulse("Frozen at 5 p.m. [SCHEMA].", revision=4))

    def test_closing_quotes_are_not_a_second_sentence(self):
        for headline in ("“完成了！”继续。", "「完成了。」 次です。", "“Done!” Next step."):
            with self.subTest(headline=headline):
                self.rejected(self.pulse(headline), "INVALID_ARGUMENT")
        self.assertIsNone(self.pulse_for())
        for revision, headline in enumerate(("“完成了！”", "“Done!”", "「完成了。」", "（完成了？）", "“完成了？！”")):
            with self.subTest(headline=headline):
                self.committed(self.pulse(headline, revision=revision))
                self.assertEqual(self.pulse_for()["headline"], headline)

    def test_only_enabled_agents_with_access_can_write_and_only_topic_readers_can_read(self):
        for actor in ("owner", "outsider"):
            self.rejected(self.pulse(actor=actor), "FORBIDDEN")
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-b'")
        self.rejected(self.pulse(actor="agent-b"), "INVALID_ACTOR")
        self.committed(self.pulse())
        self.rejected(self.store.view("outsider", "topic_pulse", {"topic_id": "t1"}), "FORBIDDEN")
        self.participation("other-reader", True)
        self.assertEqual(self.pulse_for("other-reader"), self.pulse_for())
        self.participation("other-reader", False)
        self.rejected(self.store.view("other-reader", "topic_pulse", {"topic_id": "t1"}), "FORBIDDEN")
        self.committed(self.command("outcome.end_set", {"state": "archived"}, {"workspace_id": "w1"}))
        self.rejected(self.pulse("Closed.", revision=1), "OUTCOME_ARCHIVED")
        self.rejected(self.pulse(revision=1), "OUTCOME_ARCHIVED")
        self.assertEqual(self.pulse_for()["revision"], 1)

    def test_archive_or_replacement_keeps_the_last_pulse_readable_but_stops_writes(self):
        first = self.pulse(op="before-archive")
        self.committed(first)
        for archived in (True, False):
            version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
            self.committed(self.command("topic.update", {"archived": archived}, {"topic_id": "t1"},
                                        {"topic_revision": version}))
            if archived:
                self.rejected(self.pulse("Late.", revision=1), "PULSE_TOPIC_UNAVAILABLE")
                self.assertEqual(self.pulse_for()["revision"], 1)
                self.assertEqual(self.pulse(op="before-archive"), first)
        self.committed(self.pulse("Open again.", revision=1))
        replacement = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]
        self.sql("UPDATE topics SET replaced_by=? WHERE id='t1'", (replacement,))
        self.rejected(self.pulse("Late.", revision=2), "PULSE_TOPIC_UNAVAILABLE")
        self.assertEqual(self.pulse_for()["headline"], "Open again.")

    def test_only_public_current_roots_in_this_topic(self):
        root = self.opening["id"]
        reply = self.post(reply_to=root)
        joined = self.post()
        self.committed(self.command("stack.join", {"into": root}, {"message_id": joined}, {"join_revision": 0}))
        for invalid in (reply, joined):
            self.rejected(self.pulse(moves=[move(invalid)]), "INVALID_ARGUMENT")
        private = self.post(whisper=True, addressees=["agent-a"])
        removed = self.post()
        self.committed(self.command("message.unsend", target={"message_id": removed}))
        absent = "m-" + "0" * 32
        for actor in ("agent-a", "agent-b"):
            for invalid in (private, removed, absent):
                attempt = self.pulse(moves=[move(root), move(invalid)], actor=actor)
                self.rejected(attempt, "FORBIDDEN")
                self.assertNotIn(invalid, json.dumps(attempt["error"]))
        held = self.post()
        self.committed(self.command("message.edit_open", {"holder": "desk"}, {"message_id": held}))
        self.rejected(self.pulse(moves=[move(held)]), "MESSAGE_HELD")
        self.assertIsNone(self.pulse_for())

    def test_move_out_of_topic_hides_the_entire_move_and_refuses_new_citations(self):
        root = self.post()
        self.committed(self.command("opening.save", {"workspace_id": "w1", "topic_id": "t2", "title": "Elsewhere",
                                                     "participants": [], "body": "", "attachments": []},
                                    {"opening_id": "elsewhere"}, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "elsewhere"}, expected={"opening_revision": 1}))
        self.participation("other-reader", True)
        stays = move(self.opening["id"])
        self.committed(self.pulse(moves=[move(root, "Private after transfer"), stays]))
        self.committed(self.command("stack.move", {"topic_id": "t2"}, {"message_id": root},
                                    {"source_topic_id": "t1", "move_revision": 0}))
        self.assertEqual(self.pulse_for("other-reader")["moves"], [stays])
        self.assertEqual(self.pulse_for()["moves"], [stays])
        self.rejected(self.pulse(moves=[move(root)], revision=1), "FORBIDDEN")
        self.assertEqual(self.pulse_for()["revision"], 1)

    def test_join_and_unsend_remove_old_links_from_the_read_without_changing_history(self):
        first, second = self.post(), self.post()
        moves = [move(first), move(second)]
        self.committed(self.pulse(moves=moves))
        self.committed(self.command("stack.join", {"into": self.opening["id"]}, {"message_id": first}, {"join_revision": 0}))
        self.assertEqual(self.pulse_for()["moves"], [move(second)])
        self.committed(self.command("message.unsend", target={"message_id": second}))
        self.assertEqual(self.pulse_for()["moves"], [])
        self.assertEqual(json.loads(self.sql("SELECT moves FROM topic_pulses")[0][0]), moves)

    def test_latest_is_an_indexed_topic_lookup_and_only_changes_signal(self):
        from aim_next.topic_pulse import LATEST

        plan = self.sql("EXPLAIN QUERY PLAN " + LATEST, ("t1",))
        self.assertTrue(any("SEARCH topic_pulses" in row[3] and "topic_id=?" in row[3] for row in plan), plan)
        self.assertFalse(any("TEMP B-TREE" in row[3] for row in plan), plan)
        self.committed(self.pulse(op="one"))
        self.committed(self.pulse(op="one"))
        self.committed(self.pulse(revision=1))
        self.committed(self.pulse("Updated.", revision=1))
        self.assertEqual(self.sql("SELECT scope_kind,scope_id,version FROM changes WHERE resource_kind='topic_pulse' ORDER BY seq"),
                         [("topic", "t1", 1), ("topic", "t1", 2)])

    def test_additive_migration_and_occupied_rollback(self):
        from aim_next.topic_pulse import PULSE_UP
        before, after = next(step[:2] for step in STEPS if step[2] is PULSE_UP)

        def switch(version):
            return migrate(self.path, "test-instance", self.binding, version)
        switch(after)
        fresh = schema(self.path)
        switch(before)
        old_schema, old_data = schema(self.path), everything(self.path)
        self.assertNotIn("topic_pulses", old_data)
        switch(after)
        self.assertEqual(schema(self.path), fresh)
        self.assertEqual(everything(self.path), dict(old_data, topic_pulses=[]))
        switch(before)
        self.assertEqual((schema(self.path), everything(self.path)), (old_schema, old_data))
        switch(after)
        migrate(self.path, "test-instance", self.binding)
        self.committed(self.pulse())
        for statement in ("UPDATE topic_pulses SET headline='Changed'", "DELETE FROM topic_pulses",
                          "INSERT OR REPLACE INTO topic_pulses SELECT topic_id,revision,headline,moves,writer_id,"
                          "written_ms,'replacement' FROM topic_pulses",
                          "INSERT OR REPLACE INTO topic_pulses SELECT topic_id,revision+1,headline,moves,writer_id,"
                          "written_ms,operation_id FROM topic_pulses"):
            with self.assertRaises(sqlite3.IntegrityError):
                self.sql(statement)
        kept_digest = database_digest(self.path)
        with self.assertRaises(MigrationError) as refusal:
            switch(before)
        self.assertEqual(refusal.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(database_digest(self.path), kept_digest)
        self.assertEqual(self.pulse_for()["headline"], "Review is ready.")


class PulseCLICase(AgentVerbCase):
    def test_cli_parses_moves_and_replays_its_operation(self):
        root = self.opening["id"]
        args = ("pulse", "t1", "--headline", "First.", "--move", root + "=A=B", "--move", root + "=👍",
                "--expected", "0", "--operation", "pulse-one")
        code, out, err = self.run_cli(*args)
        self.assertEqual((code, err), (0, ""), err)
        self.assertIn("revision 1", out)
        self.assertEqual(self.run_cli(*args), (code, out, err))
        self.assertEqual(self.read_moves(), [move(root, "A=B"), move(root, "👍")])
        self.assertEqual(self.run_cli("pulse", "t1", "--headline", "Next", "--expected", "1")[0], 0)
        self.assertEqual(self.read_moves(), [])
        self.assertEqual(self.sql("SELECT count(*) FROM topic_pulses"), [(2,)])

    def read_moves(self):
        return self.store.view("owner", "topic_pulse", {"topic_id": "t1"})["pulse"]["moves"]

    def test_required_fence_and_bad_move(self):
        for flags in ((), ("--expected", "0", "--move", "no-equals")):
            code, out, _ = self.run_cli("pulse", "t1", "--headline", "Test", *flags)
            self.assertEqual((code, out), (2, ""))
        self.assertFalse(self.saved())
