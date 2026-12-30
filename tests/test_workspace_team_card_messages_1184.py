from __future__ import annotations

from contextlib import closing
from unittest.mock import patch

from aim_next import reply_passages, store as storage
from reader_fixture import ReaderCase
import test_for_you_721 as for_you_fixture
import test_workspace_team_cards_486 as card_fixture


class TeamCardMessagesCase(ReaderCase):
    ask = for_you_fixture.ForYouCase.ask
    check_ask = for_you_fixture.ForYouCase.check_ask
    conversation = for_you_fixture.ForYouCase.conversation
    cover = for_you_fixture.ForYouCase.cover
    for_you = for_you_fixture.ForYouCase.for_you
    post = for_you_fixture.ForYouCase.post
    preview = for_you_fixture.ForYouCase.preview
    topic = card_fixture.CardReadCase.topic

    def cards(self, reader="owner", **scope):
        return self.store.view(reader, "workspace_team_card_messages", {
            "workspace_id": "w1", "actor_ids": ["agent-b", "agent-a"], **scope,
        })

    def test_latest_and_open_asks_in_one_read(self):
        self.topic("t2")
        oldest = self.ask("First choice")
        other = self.ask("Other agent's choice", author="agent-b")
        second = self.ask("Second choice", topic="t2")
        newest = self.ask("Newest choice", topic="t2")
        latest = self.post("> Older quote\n\n@owner **Current words** " + "q" * 200, "t2")
        page = self.cards()
        self.assertNotIn("error", page, page)
        b, a = page["items"]
        self.assertEqual([b["actor_id"], a["actor_id"]], ["agent-b", "agent-a"])
        self.assertEqual(b["asks_you"]["items"][0]["wait"]["ask_id"], other)
        asks = a["asks_you"]
        self.assertEqual(asks["count"], 3)
        self.assertEqual([row["message_id"] for row in asks["items"]], [newest, second])
        question = asks["items"][0]
        wait = question["wait"]
        self.assertEqual((question["topic_id"], question["topic_title"]), ("t2", "t2"))
        self.assertEqual((wait["ask_id"], wait["text"]), (newest, "Newest choice"))
        self.assertEqual((wait["options"], wait["default"], wait["can_choose"]), (["Now", "Later"], "Now", True))
        self.assertEqual([row["message_id"] for row in a["latest"]], [latest, newest, second, oldest])
        excerpt = a["latest"][0]["excerpt"]
        self.assertTrue(excerpt.startswith("Current words "))
        self.assertEqual(len(excerpt), 180)

        scoped = self.cards(topic_id="t1")["items"][1]
        self.assertEqual(scoped["asks_you"], asks)
        self.assertEqual([row["message_id"] for row in scoped["latest"]], [oldest])

        for_you = self.for_you()
        row = next(row for row in for_you["items"] if row["wait"].get("ask_id") == newest)
        self.assertEqual(wait, {key: row["wait"][key] for key in wait})
        self.committed(self.command("message.choose", {"ordinal": 1}, target={"message_id": wait["ask_id"]},
                                    expected={"message_revision": wait["revision"]}))
        remaining = self.cards()["items"][1]["asks_you"]
        self.assertEqual((remaining["count"], [row["message_id"] for row in remaining["items"]]),
                         (2, [second, oldest]))
        self.assertEqual(self.for_you()["count"], for_you["count"] - 1)
        self.assertNotIn(newest, [row["wait"].get("ask_id") for row in self.for_you()["items"]])

    def test_latest_is_five_by_default_and_more_is_ten_in_the_same_read(self):
        self.topic("t2")
        messages = []
        for count in range(13):
            if count:
                messages.insert(0, self.post(f"Update {count}", "t2" if count % 3 == 0 else "t1"))
            if count not in (0, 1, 5, 10, 12):
                continue
            for args, limit in (({}, 5), ({"limit": 1}, 1), ({"limit": 10}, 10)):
                with self.subTest(count=count, args=args):
                    other, card = self.cards(**args)["items"]
                    self.assertEqual(other["latest"], [])
                    self.assertEqual([row["message_id"] for row in card["latest"]], messages[:limit])
                    local = self.cards(topic_id="t1", **args)["items"][1]
                    expected = [mid for n, mid in zip(range(count, 0, -1), messages) if n % 3]
                    self.assertEqual([row["message_id"] for row in local["latest"]], expected[:limit])
        for invalid in (0, -1, 11, True, 1.5, "5", None):
            self.assertEqual(self.cards(limit=invalid)["error"]["code"], "INVALID_ARGUMENT")

    def test_latest_excerpt_uses_the_words_after_a_long_citation(self):
        cited = "Long cited passage. " * 80
        parent = self.post(cited, actor="owner")
        reply = self.committed(self.command("message.post", {
            "body": "@owner The agent's own words.", "reply_to": parent,
            "reply_passage": {"source": {"kind": "message", "id": parent, "revision": 1},
                              "start": 0, "end": len(cited)},
        }, target={"topic_id": "t1"}, actor="agent-a"))["message_id"]
        row, = self.cards()["items"][1]["latest"]
        self.assertEqual((row["message_id"], row["excerpt"]), (reply, "The agent's own words."))

    def test_overflow_includes_scoped_previews_and_omits_shown_asks(self):
        self.topic("t2")
        self.ask("An older Ask in the other topic", topic="t2")
        self.preview("Local preview", "Review the local preview")
        self.preview("Other preview", "Review the other preview", topic="t2")
        self.ask("Show this Ask from the other topic", topic="t2")
        self.ask("Show this Ask from this topic")
        checking = self.ask("Keep this under Checking", topic="t2")
        self.committed(self.check_ask(checking))

        no_asks, whole = self.cards(include_overflow=True)["items"]
        _, local = self.cards(include_overflow=True, topic_id="t1")["items"]
        _, other = self.cards(include_overflow=True, topic_id="t2")["items"]
        self.assertEqual(whole["asks_you"], local["asks_you"])
        self.assertEqual(whole["asks_you"]["count"], 3)
        self.assertNotIn("more_for_you", no_asks)
        self.assertEqual([whole["more_for_you"], local["more_for_you"], other["more_for_you"]], [3, 3, 3])
        self.assertNotIn("more_for_you", self.cards()["items"][1])
        self.assertEqual(self.cards(include_overflow=1)["error"]["code"], "INVALID_ARGUMENT")

    def edit_quoted_ask(self):
        cited = ("A long quoted passage with 🧭.\n\n" * 300).strip()
        parent = self.post(cited, actor="owner")
        posted = self.committed(self.command("message.post", {
            "body": "Original question?", "reply_to": parent, "intent": "ask", "addressees": ["owner"],
            "reply_passage": {"source": {"kind": "message", "id": parent, "revision": 1},
                              "start": 0, "end": len(cited)},
            "ask_wait": {"root_id": parent, "cover_revision": 0, "questions": [
                {"actor_id": "owner", "text": "Original question?", "options": ["Yes", "No"],
                 "default": "No", "reason": None},
            ]},
        }, target={"topic_id": "t1"}, actor="agent-a"))
        source = posted["message_id"]
        prefix = reply_passages.prefix(posted["reply_basis"])
        self.assertGreater(len(prefix), 8192)
        revised = "Revised question? " + "context " * 60
        self.committed(self.command("message.edit", {"body": prefix + revised}, target={"message_id": source},
                                    expected={"message_revision": 1}, actor="agent-a"))

        return source, revised

    def test_edited_ask_excerpt_starts_after_the_protected_reply_passage(self):
        source, revised = self.edit_quoted_ask()
        card = self.cards()["items"][1]
        row, = card["asks_you"]["items"]
        wait = row["wait"]
        self.assertEqual(wait["text"], revised[:280].strip())
        self.assertEqual((wait["ask_id"], wait["revision"], wait["options"], wait["can_choose"]),
                         (source, 2, ["Yes", "No"], True))
        self.committed(self.command("message.choose", {"ordinal": 0}, target={"message_id": source},
                                    expected={"message_revision": wait["revision"]}))
        self.assertEqual(self.cards()["items"][1]["asks_you"], {"count": 0, "items": []})
        self.assertEqual(self.for_you()["count"], 0)

    def test_asks_follow_checking_and_go_ahead(self):
        ask = self.ask("May I continue?", go_ahead=True)
        wait = self.cards()["items"][1]["asks_you"]["items"][0]["wait"]
        self.assertEqual((wait["go_ahead"], wait["answer_revision"], wait["revision"]), (True, 0, 1))
        check = self.committed(self.check_ask(ask))["question_id"]
        self.assertEqual(self.cards()["items"][1]["asks_you"], {"count": 0, "items": []})
        self.post("I still need it.", reply_to=check, intent="tell", addressees=["owner"])
        self.assertEqual(self.cards()["items"][1]["asks_you"]["count"], 1)
        self.committed(self.command("message.answer", {"answer": "yes"}, target={"message_id": ask},
                                    expected={"answer_revision": wait["answer_revision"]}))
        self.assertEqual(self.cards()["items"][1]["asks_you"], {"count": 0, "items": []})
        self.assertEqual(self.for_you()["count"], 0)

    def test_access_withdrawal_and_removal(self):
        outside = self.conversation("w2", owner="other-reader")
        self.assertEqual(self.cards(actor_ids=["outsider"])["error"]["code"], "FORBIDDEN")
        self.assertEqual([row["actor_id"] for row in self.cards(
            actor_ids=["agent-a", "outsider"], allow_missing=True)["items"]], ["agent-a"])
        self.assertEqual(self.cards(actor_ids=["agent-a", "agent-a"])["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.cards(actor_ids=["agent-%d" % n for n in range(33)])["error"]["code"],
                         "INVALID_ARGUMENT")
        self.assertEqual(self.cards("outsider")["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.cards(topic_id=outside)["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.cards("agent-b", topic_id=outside)["error"]["code"], "FORBIDDEN")
        visible = self.post("Selected outcome")
        outside_post = self.post("Outside outcome", outside)
        for reader in ("owner", "other-reader"):
            if reader != "owner":
                self.participation(reader, True)
            question = self.post("Private prompt", actor=reader, whisper=True, addressees=["agent-a"])
            self.post("Private words", reply_to=question, whisper=True, addressees=[reader])
        withdrawn = self.ask("Withdrawn")
        self.committed(self.command("message.withdraw", target={"message_id": withdrawn}, actor="agent-a"))
        retracted = self.post("Retracted")
        removed = self.post("Unsent")
        # Retained tombstones also cover agent-authored rows.
        for message, kind in ((retracted, "retracted"), (removed, "unsent")):
            self.sql("INSERT INTO message_removals VALUES (?,?,'agent-a',0,?)", (message, kind, kind))
        self.assertEqual(self.cards()["items"][1]["asks_you"], {"count": 0, "items": []})
        self.assertEqual([row["message_id"] for row in self.cards()["items"][1]["latest"]], [visible])
        self.assertNotIn("Private words", str(self.cards()))
        self.assertNotIn(outside_post, str(self.cards()))

    def test_latest_seeks_only_the_selected_topics_and_agents(self):
        self.topic("t2")
        self.edit_quoted_ask()
        self.post("Current in other topic", "t2")
        connect = storage._connect
        statements = []
        ticks = []

        def traced(*args, **kwargs):
            db, runtime = connect(*args, **kwargs)
            db.set_trace_callback(statements.append)
            db.set_progress_handler(lambda: ticks.append(1) or 0, 10)
            return db, runtime

        def measure(**scope):
            statements.clear()
            ticks.clear()
            with patch.object(storage, "_connect", side_effect=traced):
                args = {"workspace_id": "w1", "actor_ids": ["agent-a", "agent-b"], **scope}
                page = self.store._view("owner", "workspace_team_card_messages", args, marks=False)
            self.assertNotIn("error", page, page)
            return page, len(ticks)

        scopes = ({}, {"topic_id": "t1"})
        # With only a few members SQLite can prefer a table scan to two indexed lookups.
        self.sql(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<100) "
            "INSERT INTO actors(id,kind,name) SELECT 'bystander-'||i,'agent','Bystander '||i FROM n")
        self.sql(
            "INSERT INTO workspace_members(workspace_id,actor_id) "
            "SELECT 'w1',id FROM actors WHERE id LIKE 'bystander-%'")
        self.sql("ANALYZE")
        with closing(connect(self.path)[0]) as db:
            for scope in scopes:
                with self.subTest(scope=scope):
                    measure(**scope)
                    queries = [sql for sql in statements if sql.lstrip().startswith(("SELECT", "WITH"))
                               and not sql.startswith("SELECT key,value FROM metadata WHERE key IN (")]
                    plans = {sql: [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + sql)] for sql in queries}
                    reads = [plan for sql, plan in plans.items() if "public_actor_writing" in sql]
                    self.assertEqual(len(reads), 1)
                    basis, = [plan for sql, plan in plans.items() if sql.startswith("SELECT o.outcome FROM messages m")]
                    self.assertTrue(any("SEARCH o USING INDEX sqlite_autoindex_operations_1" in step for step in basis),
                                    basis)
                    self.assertTrue(any("SEARCH m USING INDEX public_actor_writing" in step for step in reads[0]),
                                    reads)
                    # StackRoots.prefetch may scan its JSON input. Both message lookups must seek by ID.
                    prefetch = [sql for sql in queries
                                if sql.startswith("SELECT m.id AS child, p.id,") and "FROM json_each(" in sql
                                and ") wanted CROSS JOIN messages m " in sql and "LEFT JOIN messages p " in sql]
                    self.assertEqual(len(prefetch), 1, plans)
                    plan = plans[prefetch[0]]
                    for alias in ("m", "p"):
                        seek = f"SEARCH {alias} USING INDEX sqlite_autoindex_messages_1 (id=?)"
                        self.assertTrue(any(step.startswith(seek) for step in plan), (seek, plan))
                    bad = [(sql, step) for sql, steps in plans.items() for step in steps
                           if step.startswith("SCAN ")
                           and not (sql == prefetch[0] and step.startswith("SCAN wanted VIRTUAL TABLE INDEX "))
                           and not ("json_each(a.value, '$.waiting') wait" in sql
                                    and step.startswith("SCAN wait EXISTS VIRTUAL TABLE INDEX "))
                           and not any(
                               step.startswith("SCAN " + alias) for alias in
                               ("requested", "found", "t VIRTUAL", "wait VIRTUAL", "newest", "(subquery-", "json_each",
                                "readable_topics", "CONSTANT ROW")
                           )]
                    self.assertEqual(bad, [], bad)

        # Saturate the longer preview before adding older history.
        for i in range(10):
            self.post(f"Recent {i}")
        baselines = []
        for scope in scopes:
            with self.subTest(scope=scope):
                measure(**scope)
                default_reads = len(statements)
                before, cost = measure(limit=10, **scope)
                self.assertEqual(len(statements), default_reads)
                baselines.append((scope, before, cost))
        outside = self.conversation("w2")
        # Add retained history older than the latest ten and unrelated work newer than them.
        self.sql(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<2000) "
            "INSERT INTO messages(seq,id,topic_id,author_id,body,attachments,quotes,addressees,operation_id,sent_ms) "
            "SELECT -i,'older-'||i,'t1','agent-a','Older body','[]','[]','[]','older-'||i,0 FROM n "
            "UNION ALL SELECT 100000+i,'outside-'||i,?,'agent-a','Outside body','[]','[]','[]','outside-'||i,0 FROM n",
            (outside,))
        # These reader waits would make a reader-leading index walk other outcomes.
        self.sql(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<100) "
            "INSERT INTO topics(id,workspace_id,title,creator_id,version) "
            "SELECT 'outside-topic-'||i,'w2','Elsewhere','owner',1 FROM n")
        self.sql(
            "INSERT INTO topic_waiting(topic_id,actor_id,state_ms,archived,said,ask_message_id) "
            "SELECT id,'owner',0,0,0,'outside-1' FROM topics WHERE id LIKE 'outside-topic-%'")
        for scope, before, cost in baselines:
            with self.subTest(scope=scope):
                after, expanded = measure(limit=10, **scope)
                self.assertEqual(after, before)
                self.assertLessEqual(expanded, cost + 20, (cost, expanded))
