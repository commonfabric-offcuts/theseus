from __future__ import annotations

from contextlib import closing
import sqlite3

from aim_next.blocking import ask_waits
from aim_next.contract import Refusal
from aim_next.health_watchers import owner_asks
from test_pipeline_steering import PipelineCase


def work(db, operation):
    """Count SQLite instructions in hundreds, independent of machine load."""
    ticks = 0

    def tick():
        nonlocal ticks
        ticks += 1
        return 0

    db.set_progress_handler(tick, 100)
    try:
        operation()
    finally:
        db.set_progress_handler(None, 0)
    return ticks


class SendCost(PipelineCase):
    def ask(self, text, **extra):
        return self.post(text, actor="owner", intent="ask", addressees=["agent-a", "agent-b"], **extra)

    def watches(self):
        with closing(sqlite3.connect(self.path)) as db:
            db.row_factory = sqlite3.Row
            statements = []
            db.set_trace_callback(lambda _: statements.append(1))
            actual = [(row["id"], row["agent_id"]) for row in owner_asks(db, "w1")]
            db.set_trace_callback(None)
            expected = []
            for message in db.execute("SELECT * FROM messages WHERE author_id='owner' AND intent='ask'"):
                topic = db.execute("SELECT * FROM topics WHERE id=?", (message["topic_id"],)).fetchone()
                for actor in ("agent-a", "agent-b"):
                    if ask_waits(db, topic, message, actor):
                        expected.append((message["id"], actor))
            self.assertCountEqual(actual, expected)
            return actual, len(statements)

    def test_more_open_asks_to_the_same_recipients_need_no_more_queries(self):
        self.committed(self.on(ships_in_releases=True))
        self.participation("agent-b", True)
        self.ask("First check")
        _, before = self.watches()
        for i in range(12):
            self.ask("Check %s" % i)
        for _ in range(2):
            rows, after = self.watches()
            self.assertEqual(len(rows), 26)
            self.assertLessEqual(after, before + 2)

    def test_each_recipient_keeps_their_own_wait_after_replies_and_withdrawal(self):
        self.committed(self.on(ships_in_releases=True))
        self.participation("agent-b", True)
        first = self.ask("Check both copies")
        withdrawn = self.ask("Check the old draft")
        current = self.ask("Check the current draft")
        self.post("Checked.", actor="agent-a", reply_to=first, reply_without_quote="The whole request.")
        self.committed(self.command("message.withdraw", target={"message_id": withdrawn}))
        conversation = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]
        partial = self.post("Check both files", actor="owner", topic=conversation, intent="ask", addressees=["agent-a"])
        self.post("Checked one.", actor="agent-a", topic=conversation, reply_to=partial, part=True,
                  reply_without_quote="A partial answer.")
        expected = [(first, "agent-b"), (current, "agent-a"), (current, "agent-b"), (partial, "agent-a")]
        for _ in range(2):
            self.assertCountEqual(self.watches()[0], expected)

    def test_record_owned_question_waits_after_a_reply_only_until_settled(self):
        self.committed(self.on(ships_in_releases=True))
        self.participation("agent-b", True)
        held = self.ask("Confirm the target")
        other = self.ask("Another open question")
        self.sql("INSERT INTO outcome_targets(workspace_id,version) VALUES ('w1',1)")
        self.sql("INSERT INTO outcome_target_revisions(workspace_id,revision,text,proposed_by,proposed_ms,ask_message_id) "
                 "VALUES ('w1',1,'Target','owner',1,?)", (held,))
        self.post("Checked.", actor="agent-a", reply_to=held, reply_without_quote="The whole target.")
        both = [(other, "agent-a"), (other, "agent-b")]
        self.assertCountEqual(self.watches()[0], both + [(held, "agent-a"), (held, "agent-b")])
        self.sql("UPDATE outcome_target_revisions SET outcome='accepted',settled_by='owner',settled_ms=2 "
                 "WHERE workspace_id='w1' AND revision=1")
        self.assertCountEqual(self.watches()[0], both)

    def test_multiple_closed_outcomes_keep_the_same_first_refusal(self):
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Second", "purpose": "Other outcome",
                                                          "team": ["agent-a"], "coordinator": "agent-a"}))
        with closing(sqlite3.connect(self.path)) as db:
            db.row_factory = sqlite3.Row
            db.executemany("INSERT INTO outcome_ends(workspace_id,seq,state,set_by,set_ms) VALUES (?,1,?,'owner',1)",
                           [("w1", "archived"), ("w2", "completed")])
            since = db.execute("SELECT max(seq) FROM changes").fetchone()[0]
            # The original scope index checks topics before workspaces, even
            # when the command touched the workspace first.
            db.executemany("INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version) "
                           "VALUES (?,?,'topic','t1',1)", [("workspace", "w2"), ("topic", "t1")])
            with self.assertRaises(Refusal) as caught:
                self.store._refuse_closed(db, "owner", "message.send", since)
            self.assertEqual(caught.exception.code, "OUTCOME_ARCHIVED")

    def test_closed_outcome_guard_only_reads_this_commands_changes(self):
        with closing(sqlite3.connect(self.path)) as db:
            db.row_factory = sqlite3.Row
            db.execute("INSERT INTO outcome_ends(workspace_id,seq,state,set_by,set_ms) VALUES ('w1',1,'archived','owner',1)")

            def guard():
                with self.assertRaises(Refusal) as caught:
                    self.store._refuse_closed(db, "owner", "message.send", since)
                self.assertEqual(caught.exception.code, "OUTCOME_ARCHIVED")

            for i, count in enumerate((1, 2000)):
                db.executemany("INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version) "
                               "VALUES ('topic','t1','topic','t1',?)", ((n,) for n in range(count)))
                since = db.execute("SELECT max(seq)-1 FROM changes").fetchone()[0]
                steps = work(db, guard)
                if i == 0:
                    baseline = steps
                else:
                    self.assertLessEqual(steps, baseline + 10)

    def test_supersession_does_not_read_the_authors_other_dossiers(self):
        mid = self.post("New question", actor="owner", intent="ask", addressees=["agent-a"],
                        reply_to=self.opening["id"])
        with closing(sqlite3.connect(self.path)) as db:
            db.row_factory = sqlite3.Row
            topic = db.execute("SELECT * FROM topics WHERE id='t1'").fetchone()

            def check():
                self.assertEqual(self.store._supersede_questions(db, "owner", topic, mid, None), ([], [], []))

            baseline = work(db, check)
            db.executemany("INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id,intent) "
                           "VALUES (?,'t1','owner','Unrelated','[]','[]','[\"agent-a\"]',?,'ask')",
                           (("other-%s" % n, "op-other-%s" % n) for n in range(1000)))
            self.assertLessEqual(work(db, check), baseline + 10)
