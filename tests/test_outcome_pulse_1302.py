"""Outcome Wheelhouse exercises public commands and reads in a disposable instance."""

from contextlib import closing
import json
import sqlite3

from aim_next.contract import LIMITS
from aim_next.health import HEALTH_ACTOR
from aim_next.store import _connect
from reader_fixture import ReaderCase
import test_agent_verbs
import test_for_you_721
from test_topic_pulse_cadence_1300 import clock, HOUR, START


WORKSPACE = {"workspace_id": "w1"}
TOPIC = {"topic_id": "t1"}


class OutcomePulseCase(ReaderCase):
    def setUp(self):
        with clock(1):
            super().setUp()
        self.conversation = self.sql("SELECT id FROM topics WHERE workspace_id='w1' AND kind='conversation'")[0][0]
        self.chat = {"topic_id": self.conversation}

    def read(self, actor="owner"):
        view = self.store.view(actor, "outcome_pulse", WORKSPACE)
        self.assertNotIn("error", view, view)
        return view

    def write(self, headline="Ready.", revision=0, moves=(), actor="agent-b", op=None):
        return self.command("outcome.pulse", {"headline": headline, "moves": list(moves)}, WORKSPACE,
                            {"pulse_revision": revision}, actor, op)

    def refresh(self, revision=0, actor="owner", op=None):
        return self.command("outcome.pulse_refresh", {}, WORKSPACE, {"pulse_revision": revision}, actor, op)

    def post(self, topic=TOPIC, actor="owner", body="A new message", **args):
        return self.committed(self.command("message.post", dict(body=body, **args), topic,
                                           actor=actor))["message_id"]

    def test_revision_replay_and_cross_topic_moves(self):
        self.assertIsNone(self.read()["pulse"])
        first = self.opening["id"]
        second = self.post(self.chat)
        moves = [{"root_id": first, "words": "First"}, {"root_id": second, "words": "Second"}]
        saved = self.write(moves=moves, op="once")
        self.assertTrue(self.committed(saved)["changed"])
        view = self.read("agent-a")
        self.assertEqual(view["pulse"]["moves"], [dict(moves[0], **TOPIC), dict(moves[1], **self.chat)])
        self.assertEqual(view["relevant_versions"], {"outcome_pulse": 1})
        stale = self.write(op="late")
        self.rejected(stale, "REVISION_CONFLICT")
        self.assertEqual(stale["error"]["current_versions"], {"pulse_revision": 1})
        self.assertFalse(self.committed(self.write(revision=1, moves=moves, actor="agent-a"))["changed"])
        self.assertEqual(self.read()["pulse"], view["pulse"])
        self.assertEqual(self.committed(self.write("Finished.", 1))["revision"], 2)
        self.assertEqual(self.write(moves=moves, op="once"), saved)
        self.assertEqual(self.write(op="late"), stale)
        self.rejected(self.write("Different.", op="once"), "OPERATION_PAYLOAD_MISMATCH")
        self.assertEqual(self.sql("SELECT count(*) FROM outcome_pulses"), [(2,)])
        self.assertEqual(self.sql("SELECT count(*) FROM topic_pulses"), [(0,)])

    def test_only_public_roots_and_current_readers(self):
        self.participation("outsider", True)
        self.rejected(self.write(actor="owner"), "FORBIDDEN")
        self.rejected(self.write(actor="outsider"), "FORBIDDEN")
        self.rejected(self.refresh(actor="outsider"), "FORBIDDEN")
        self.assertEqual(self.store.view("outsider", "outcome_pulse", WORKSPACE)["error"]["code"], "FORBIDDEN")
        for headline in ("", "x" * 141, "Two. Sentences.", "One\nTwo"):
            self.rejected(self.write(headline), "INVALID_ARGUMENT")
        whisper = self.post(whisper=True, addressees=["agent-b"])
        reply = self.post(reply_to=self.opening["id"])
        self.rejected(self.write(moves=[{"root_id": whisper, "words": "Private"}]), "FORBIDDEN")
        self.rejected(self.write(moves=[{"root_id": reply, "words": "Nested"}]), "INVALID_ARGUMENT")
        self.rejected(self.write(moves=[{"root_id": self.opening["id"], "words": "x" * 101}]), "INVALID_ARGUMENT")
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Other", "team": ["agent-b"]}))
        other = self.sql("SELECT id FROM topics WHERE workspace_id='w2' AND kind='conversation'")[0][0]
        foreign = self.post({"topic_id": other})
        self.rejected(self.write(moves=[{"root_id": foreign, "words": "Elsewhere"}]), "FORBIDDEN")
        self.assertIsNone(self.read()["pulse"])

    def test_notices_are_private_and_conversation_has_an_independent_revision(self):
        self.committed(self.write())
        self.committed(self.command("topic.pulse", {"headline": "Chat."}, self.chat,
                                    {"pulse_revision": 0}, "agent-b"))
        before = self.read("agent-a")
        self.rejected(self.refresh(0), "REVISION_CONFLICT")
        first = self.refresh(1, op="update")
        self.assertTrue(self.committed(first)["requested"])
        self.assertEqual(self.refresh(1, op="update"), first)
        self.assertFalse(self.committed(self.refresh(1, actor="agent-a"))["requested"])
        self.assertFalse(self.store.view("owner", "topic_pulse", self.chat)["refresh"]["pending"])
        self.assertTrue(self.committed(self.command("topic.pulse_refresh", {}, self.chat,
                                                    {"pulse_revision": 1}))["requested"])
        after = self.read("agent-a")
        self.assertEqual(before["activity"]["buckets"], after["activity"]["buckets"])
        self.assertEqual(before["asks"], after["asks"])
        self.assertEqual(set(after["refresh"]), {"pending", "requested_ms"})
        self.assertTrue(after["refresh"]["pending"])
        rows = self.sql("SELECT operation_id,private_to,topic_id,body,id FROM messages WHERE author_id='theseus' "
                        "AND operation_id LIKE 'pulse-refresh:%' ORDER BY seq")
        self.assertEqual([r[:3] for r in rows], [("pulse-refresh:outcome:w1:1", "agent-b", self.conversation),
                                                  (f"pulse-refresh:{self.conversation}:1", "agent-b", self.conversation)])
        self.assertIn("aim-next outcome-pulse w1 --expected 1", rows[0][3])
        self.assertNotIn("counts of open questions", rows[0][3])
        self.assertIn("counts of open questions", rows[1][3])
        self.assertEqual(self.sql("SELECT recipient_id FROM deliveries WHERE message_id=?", (rows[0][4],)),
                         [("agent-b",)])
        self.assertNotIn(rows[0][4], json.dumps(self.store.view("owner", "topic_messages", self.chat)))
        for scope, row in zip(("outcome:w1", self.conversation), rows):
            mark = self.sql("SELECT value FROM metadata WHERE key=?", ("pulse_request:" + scope,))[0][0]
            self.assertEqual(json.loads(mark)["message_id"], row[4])
        self.assertFalse(self.committed(self.write(revision=1))["changed"])
        self.assertTrue(self.read()["refresh"]["pending"])
        self.committed(self.write("Done.", 1))
        self.assertFalse(self.read()["refresh"]["pending"])
        self.assertTrue(self.store.view("owner", "topic_pulse", self.chat)["refresh"]["pending"])
        self.assertTrue(self.committed(self.refresh(2))["requested"])

    def custom_topic(self):
        target = {"topic_id": "outcome:w1"}
        self.committed(self.command("opening.save", dict(target, workspace_id="w1", title="Named topic",
                                                          participants=[], body="", attachments=[]),
                                    {"opening_id": "reserved"}, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "reserved"},
                                    expected={"opening_revision": 1}))
        return target

    def test_custom_topic_id_cannot_control_its_namesake_outcome(self):
        target = self.custom_topic()
        with clock(START):
            self.committed(self.command("topic.pulse_cadence", {"cadence": "morning"}, target,
                                        {"cadence_revision": 0}))
            self.assertEqual(self.read()["heartbeat"]["cadence"], "hand")
            self.assertTrue(self.committed(self.command("topic.pulse_refresh", target=target))["requested"])
            self.assertFalse(self.read()["refresh"]["pending"])
            self.assertTrue(self.committed(self.refresh())["requested"])
            self.assertTrue(self.read()["refresh"]["pending"])
            self.assertTrue(self.store.view("owner", "topic_pulse", target)["refresh"]["pending"])

    def legacy_request(self, target, *, save_mark=True):
        # Keep the unrelated fixture opening out of these two-scope wake counts.
        self.committed(self.command("topic.pulse_cadence", {"cadence": "hand"}, TOPIC, {"cadence_revision": 0}))
        # Release 1011 wrote the topic ID verbatim, even for custom IDs
        # beginning with "outcome:". Seed a real private message and delivery.
        connection, _ = _connect(self.path, write=True)
        with closing(connection) as db, db:
            db.execute("BEGIN IMMEDIATE")
            topic = self.store._topic(db, "owner", target["topic_id"])
            self.assertTrue(self.store._health_author(db))
            notice, _ = self.store._publish(
                db, HEALTH_ACTOR, "pulse-refresh:outcome:w1:0", topic["id"],
                {"body": "Update this topic.", "attachments": [], "quotes": [],
                 "addressees": ["agent-a"], "whisper": True},
                topic=topic, record_only=True, private_agent_notice=True)
            if save_mark:
                mark = {"observed_revision": 0, "message_id": notice["message_id"],
                        "requester_id": "owner", "requested_ms": START}
                db.execute("INSERT INTO metadata(key,value) VALUES ('pulse_request:outcome:w1',?)", (json.dumps(mark),))

    def test_upgrade_preserves_pending_topic_and_one_wake_per_scope(self):
        target = self.custom_topic()
        with clock(START):
            self.legacy_request(target)
            self.post(target)
            self.committed(self.command("topic.pulse_cadence", {"cadence": "after_activity"}, target,
                                        {"cadence_revision": 0}))
            self.committed(self.schedule("after_activity"))
        pending = {"pending": True, "requested_ms": START}
        self.assertEqual(self.store.view("owner", "topic_pulse", target)["refresh"], pending)
        self.assertFalse(self.read()["refresh"]["pending"])
        self.assertFalse(self.committed(self.command("topic.pulse_refresh", target=target))["requested"])
        self.heartbeat(START + 1000)
        self.assertEqual(self.read()["refresh"], {"pending": True, "requested_ms": START + 1000})
        self.assertFalse(self.committed(self.refresh())["requested"])
        self.assertEqual(self.store.view("owner", "topic_pulse", target)["refresh"], pending)
        self.assertEqual(self.sql("SELECT m.topic_id,m.operation_id,d.recipient_id FROM messages m JOIN deliveries d "
                                  "ON d.message_id=m.id WHERE m.author_id='theseus' ORDER BY m.seq"),
                         [("outcome:w1", "pulse-refresh:outcome:w1:0", "agent-a"),
                          (self.conversation, "pulse-outcome-refresh:w1:0", "agent-a")])
        self.committed(self.command("topic.pulse", {"headline": "Topic updated."}, target,
                                    {"pulse_revision": 0}, actor="agent-a"))
        self.assertFalse(self.store.view("owner", "topic_pulse", target)["refresh"]["pending"])
        self.assertTrue(self.read()["refresh"]["pending"])
        self.assertTrue(self.committed(self.command("topic.pulse_refresh", target=target))["requested"])
        self.committed(self.write())
        self.assertFalse(self.read()["refresh"]["pending"])
        self.assertTrue(self.store.view("owner", "topic_pulse", target)["refresh"]["pending"])
        self.assertTrue(self.committed(self.refresh(1))["requested"])
        self.assertFalse(self.committed(self.refresh(1))["requested"])
        self.assertEqual(self.sql("SELECT operation_id FROM messages WHERE author_id='theseus' ORDER BY seq DESC LIMIT 2"),
                         [("pulse-outcome-refresh:w1:1",), ("pulse-refresh:outcome:w1:1",)])

    def test_legacy_operation_alone_cannot_block_manual_outcome_refresh(self):
        target = self.custom_topic()
        with clock(START):
            self.legacy_request(target, save_mark=False)
            self.assertTrue(self.committed(self.refresh())["requested"])
            self.assertFalse(self.committed(self.refresh())["requested"])
            self.assertTrue(self.read()["refresh"]["pending"])
            self.assertFalse(self.store.view("owner", "topic_pulse", target)["refresh"]["pending"])
            self.committed(self.schedule("after_activity"))
        self.heartbeat(START + 1000)
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE author_id='theseus'"), [(2,)])

    def test_request_changes_only_shared_dots_for_everyone_but_the_recipient(self):
        def view(name, args, reader="owner"):
            result = self.store.view(reader, name, args)
            self.assertNotIn("error", result, result)
            result.pop("commit_seq", None)
            return result

        def visible_state():
            return {
                "owner_feed": view("topic_messages", self.chat)["items"],
                "other_feed": view("topic_messages", self.chat, "agent-a")["items"],
                "unread": view("topic_unread", dict(self.chat, agent_attention=True)),
                "attention": view("attention", {}),
                "for_you": view("for_you", dict(WORKSPACE, window=True)),
                "inbox": view("deliveries", {}),
                "other_inbox": view("deliveries", {}, "agent-a"),
                "chart": self.read()["activity"],
                "chat": view("topic_pulse", self.chat),
            }

        with clock(START):
            self.post(self.chat)
            self.committed(self.write())
            view("topic_messages", self.chat, "agent-a")
            before = visible_state()
            scope = {"kind": "workspace", "id": "w1"}
            cursor = view("changes", {"scope": scope})["checkpoint"]
            self.committed(self.refresh(1))
            self.assertEqual(visible_state(), before)
            changes = view("changes", {"scope": scope, "cursor": cursor})["items"]
            self.assertEqual(changes, [{"seq": changes[0]["seq"], "resource_kind": "outcome_pulse_refresh",
                                        "resource_id": "w1", "version": 2}])
            self.assertEqual(sum(self.read("agent-b")["activity"]["buckets"]),
                             sum(before["chart"]["buckets"]) + 1)

    def test_no_notice_without_an_eligible_agent_or_conversation(self):
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        self.rejected(self.refresh(), "PULSE_NO_RECIPIENT")
        self.assertFalse(self.read()["refresh"]["pending"])
        self.sql("UPDATE topics SET kind='topic' WHERE id=?", (self.conversation,))
        self.rejected(self.refresh(), "PULSE_NOTICE_UNAVAILABLE")
        self.assertIsNone(self.read()["heartbeat"]["writer_id"])
        self.assertFalse(self.sql("SELECT id FROM messages WHERE operation_id LIKE 'pulse-refresh:outcome:%'"))

    def test_activity_and_questions_are_local_to_reader_and_outcome(self):
        with clock(START - 1):
            mine = self.post(intent="ask", addressees=["agent-a"], body="Question for A")
            theirs = self.post(intent="ask", addressees=["agent-b"], body="Question for B")
            self.committed(self.command("workspace.create", {"id": "w2", "title": "Other", "team": ["agent-a"],
                                                               "coordinator": "agent-a"}))
            other = self.sql("SELECT id FROM topics WHERE workspace_id='w2' AND kind='conversation'")[0][0]
        with clock(START):
            self.post()
            self.post({"topic_id": other}, intent="ask", addressees=["agent-a"], body="Elsewhere")
        with clock(START + HOUR):
            self.post(self.chat)
            joined = self.post()
            self.committed(self.command("stack.join", {"into": self.opening["id"]},
                                        {"message_id": joined}, {"join_revision": 0}))
        with clock(START + 24 * HOUR):
            before = self.read("agent-b")
            self.post(whisper=True, addressees=["agent-a"], body="Private for A")
            removed = self.post()
            self.committed(self.command("message.unsend", target={"message_id": removed}))
            a, b = self.read("agent-a"), self.read("agent-b")
            self.assertEqual(b["activity"], before["activity"])
            self.assertEqual(b["activity"]["buckets"], [1, 2] + [0] * 22)
            self.assertEqual(b["activity"]["dossier_births_ms"], [START, START + HOUR])
            self.assertEqual(self.read()["activity"], b["activity"])
            self.assertEqual(a["activity"]["buckets"], [1, 2] + [0] * 21 + [1])
            self.assertEqual([q["message_id"] for q in a["asks"]], [mine])
            self.assertEqual([q["message_id"] for q in b["asks"]], [theirs])
            self.assertEqual(a["asks"][0]["excerpt"], "Question for A")
            self.assertEqual(a["asks"][0]["since_ms"], START - 1)
            self.assertEqual([q["message_id"] for q in a["asks"]],
                             [item["wait"]["message_id"] for item in self.store.view(
                                 "agent-a", "for_you", WORKSPACE)["items"]])
            self.assertNotIn("Question for B", json.dumps(a))
            self.assertNotIn("Elsewhere", json.dumps(a))

    def test_global_cap_ignores_hidden_rows_and_stops_at_one_day(self):
        limit = LIMITS["pulse_activity_messages"]
        with sqlite3.connect(str(self.path)) as db:
            db.executemany(
                "INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id,"
                "sent_ms,private_to) VALUES (?,?,'owner','History','[]','[]',?,?,?,?)",
                ((f"m-{i}", self.conversation if i % 2 else "t1", json.dumps(["agent-a"] if i >= limit else []),
                  f"history-{i}", START + i,
                  "agent-a" if i >= limit else None) for i in range(limit + 50)))
        with clock(START + HOUR):
            public = self.read()["activity"]
            private = self.read("agent-a")["activity"]
            self.assertFalse(public["capped"])
            self.assertTrue(private["capped"])
            self.assertEqual(public["dossier_births_ms"], list(range(START, START + limit)))
            self.assertEqual(private["dossier_births_ms"], list(range(START + 50, START + limit + 50)))
        with clock(START + 25 * HOUR):
            self.assertEqual(sum(self.read()["activity"]["buckets"]), 0)

    def test_join_and_unsend_remove_stale_moves_without_changing_the_revision(self):
        first, second = self.post(), self.post()
        self.committed(self.write(moves=[{"root_id": root, "words": "Current"} for root in (first, second)]))
        self.committed(self.command("stack.join", {"into": self.opening["id"]}, {"message_id": first},
                                    {"join_revision": 0}))
        self.committed(self.command("message.unsend", target={"message_id": second}))
        self.assertEqual(self.read()["pulse"]["moves"], [])
        self.assertEqual(self.read()["pulse"]["revision"], 1)

    def test_lost_membership_even_with_conversation_access_cannot_receive_a_refresh(self):
        self.committed(self.write())
        self.sql("DELETE FROM workspace_members WHERE workspace_id='w1' AND actor_id='agent-b'")
        self.sql("INSERT OR IGNORE INTO topic_participants(topic_id,actor_id,active,epoch) VALUES (?,'agent-b',1,1)",
                 (self.conversation,))
        self.assertNotIn("error", self.store.view("agent-b", "topic", self.chat))
        self.rejected(self.refresh(1, actor="agent-b"), "FORBIDDEN")
        self.assertEqual(self.read()["heartbeat"]["writer_id"], "agent-a")
        self.assertTrue(self.committed(self.refresh(1))["requested"])
        self.assertEqual(self.sql("SELECT private_to FROM messages WHERE operation_id='pulse-refresh:outcome:w1:1'"),
                         [("agent-a",)])

    def schedule(self, cadence, revision=0, actor="owner"):
        return self.command("outcome.pulse_cadence", {"cadence": cadence}, WORKSPACE,
                            {"cadence_revision": revision}, actor)

    def heartbeat(self, now):
        with clock(now), self.store.runner_guard("outcome-heartbeat") as guard:
            runner = self.store.acquire_runner(guard, lease_ms=1000)
            self.assertEqual(runner["status"], "acquired")
            self.assertEqual(self.store.renew_runner(guard, runner["runner_token"], lease_ms=1000)["status"], "renewed")

    def test_after_activity_uses_only_public_posts_and_shares_manual_request(self):
        with clock(START):
            self.committed(self.write())
            self.rejected(self.schedule("after_activity", actor="agent-b"), "FORBIDDEN")
            self.assertTrue(self.committed(self.schedule("after_activity", actor="agent-a"))["changed"])
            self.rejected(self.schedule("morning"), "REVISION_CONFLICT")
            self.assertEqual(self.read()["heartbeat"]["cadence"], "after_activity")
            self.assertFalse(self.read("agent-b")["heartbeat"]["can_change"])
            conversation = self.store.view("owner", "topic_pulse", self.chat)["heartbeat"]
            self.assertEqual((conversation["cadence"], conversation["revision"]), ("after_activity", 0))
            self.post(whisper=True, addressees=["agent-b"])
            removed = self.post()
            self.committed(self.command("message.unsend", target={"message_id": removed}))
            self.committed(self.command("topic.pulse_refresh", target=self.chat))
        self.heartbeat(START + HOUR)
        self.assertFalse(self.read()["refresh"]["pending"])
        with clock(START + HOUR + 1):
            self.post()
        self.heartbeat(START + HOUR + 2000)
        self.assertTrue(self.read()["refresh"]["pending"])
        self.assertFalse(self.committed(self.refresh(1))["requested"])
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE operation_id LIKE 'pulse-refresh:outcome:%'"),
                         [(1,)])

    def test_morning_only_prompts_for_active_outcome(self):
        with clock(START):
            self.committed(self.write())
            self.committed(self.schedule("morning"))
            due = self.read()["heartbeat"]["next_due_ms"]
            self.assertGreater(due, START)
        self.heartbeat(due)
        self.assertFalse(self.read()["refresh"]["pending"])
        with clock(due + 1):
            self.post(self.chat)
            tomorrow = self.read()["heartbeat"]["next_due_ms"]
        self.heartbeat(tomorrow)
        self.assertTrue(self.read()["refresh"]["pending"])

    def test_tail_and_recent_reads_use_indices_without_history_sorts(self):
        from aim_next.outcome_pulse import RECENT_TOPICS
        from aim_next.topic_pulse import ACTIVITY
        params = {"actor": "owner", "workspace": "w1", "topic": "t1", "now": START, "start": 1, "probe": 3001}
        for query in (RECENT_TOPICS, ACTIVITY):
            plan = [row[3] for row in self.sql("EXPLAIN QUERY PLAN " + query, params)]
            self.assertTrue(any("SEARCH m USING INDEX topic_messages" in step for step in plan), plan)
            if query == RECENT_TOPICS:
                self.assertTrue(any("workspace_topics" in step for step in plan), plan)
            self.assertFalse(any("TEMP B-TREE" in step or "SCAN m" in step for step in plan), plan)


class OutcomeQuestionCase(ReaderCase):
    post = test_for_you_721.ForYouCase.post
    ask = test_for_you_721.ForYouCase.ask
    cover = test_for_you_721.ForYouCase.cover

    def questions(self):
        result = self.store.view("owner", "outcome_pulse", WORKSPACE)
        self.assertNotIn("error", result, result)
        return [item["message_id"] for item in result["asks"]]

    def test_checks_and_answers_hide_questions_without_truncating_at_one_page(self):
        ids = [self.ask(f"Question {i}") for i in range(8)]
        self.assertEqual(self.questions(), ids[::-1])
        self.committed(self.command("for_you.check", target={"ask_id": ids[-1]}))
        self.assertEqual(self.questions(), ids[-2::-1])
        self.post("Yes.", actor="owner", reply_to=ids[0])
        self.assertEqual(self.questions(), ids[-2:0:-1])

    def test_newer_payload_cannot_displace_an_open_question(self):
        root = self.post("Design review")
        ask = self.ask("Choose the review date", root=root, author="agent-b")
        preview = self.post("Review this sketch.", reply_to=root, intent="tell", addressees=["owner"])
        self.cover(root, payload={"kind": "preview", "message_id": preview, "text": "Sketch"})
        self.assertEqual(self.questions(), [ask])

    def test_untimed_legacy_questions_keep_their_original_order(self):
        old = self.ask("Legacy question")
        current = self.ask("Current question")
        # Reproduce a pre-timestamp database in this disposable fixture.
        with sqlite3.connect(str(self.path)) as db:
            trigger = db.execute("SELECT sql FROM sqlite_master WHERE name='immutable_messages_update'").fetchone()[0]
            db.execute("DROP TRIGGER immutable_messages_update")
            db.execute("UPDATE messages SET sent_ms=NULL WHERE id=?", (old,))
            db.execute(trigger)
        self.assertEqual(self.questions(), [current, old])


class OutcomePulseCLICase(test_agent_verbs.AgentVerbCase):
    def test_read_write_and_replay(self):
        args = ("outcome-pulse", "w1", "--expected", "0", "--headline", "Ready.",
                "--move", self.opening["id"] + "=A=B", "--operation", "my-outcome")
        code, out, err = self.run_cli(*args)
        self.assertEqual((code, err), (0, ""), err)
        self.assertIn("revision 1", out)
        self.assertEqual(self.run_cli(*args), (code, out, err))
        code, out, err = self.run_cli("outcome-pulse", "w1")
        self.assertEqual((code, err), (0, ""))
        self.assertIn("Ready.", out)
        self.assertIn("A=B", out)
        self.assertEqual(self.run_cli("outcome-pulse", "w1", "--headline", "No revision")[0], 2)
        self.assertEqual(self.run_cli("outcome-pulse", "w1", "--move", "a=x")[0], 2)
