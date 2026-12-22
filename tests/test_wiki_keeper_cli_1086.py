from __future__ import annotations

import json
import sqlite3
from unittest.mock import patch

from aim_next import Store
from aim_next.knowledge import RESEARCH_AGENT_KEY
from aim_next.wiki_records import KEEPER_OUTCOMES, KEPT_TOPICS, KEPT_WIKIS
from test_agent_verbs import AgentVerbCase


class WikiKeeperCLICase(AgentVerbCase):
    def wiki(self, keeper="agent-a", *, topic="t1", name="Field journal", purpose="keeps", approve_first=False):
        return self.committed(self.command("wiki.create", {
            "name": name, "keeper_id": keeper, "purpose": purpose, "keeps": "Read sourced field notes",
            "cadence": "nightly", "approve_first": approve_first,
        }, {"topic_id": topic}))["wiki_id"]

    def wiki_page(self, wiki):
        page = self.committed(self.command("knowledge.page_create", {
            "name": "Transit", "kind": "Project",
        }, {"topic_id": "t1"}))["page_id"]
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,0)", (wiki, page))
        return page

    def topic(self, topic, workspace="w1"):
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES (?,?,?,'owner',1)",
                       (topic, workspace, topic))
            db.execute("INSERT INTO topic_summaries(topic_id,message_count) VALUES (?,0)", (topic,))

    def mode(self, topic, keeper, mode):
        current = self.store.view("owner", "topic", {"topic_id": topic})["topic"]["version"]
        self.committed(self.command("wiki.reading_mode_set", {"mode": mode, "keeper_id": keeper},
                                    {"topic_id": topic}, {"topic_revision": current}))

    def read(self, *args, actor="agent-a"):
        code, output, error = self.run_cli("--json", *args, actor=actor)
        self.assertEqual(code, 0, (output, error))
        return json.loads(output)

    def propose(self, wiki, *args, op=None, source=None, stdin=b""):
        if source is None:
            source = ("--message", self.opening["id"])
        stamp = ("--operation", op) if op is not None else ()
        return self.run_cli("--json", "know", "propose", wiki, "t1", "--why", "Relevant source",
                            *source, *args, *stamp, stdin=stdin)

    def offered(self, wiki, *args, **kwargs):
        code, output, error = self.propose(wiki, *args, **kwargs)
        self.assertEqual(code, 0, (output, error))
        result = self.committed(json.loads(output))
        self.assertEqual(result["fact_revision"], 1)
        return result

    def test_retire_withdraws_own_offer_and_refreshes_the_other_wiki_topic(self):
        self.topic("wiki-home")
        wiki = self.wiki(topic="wiki-home", approve_first=True)
        page = self.wiki_page(wiki)
        fact = self.offered(wiki, "--page", page, "--field", "Route", "--section", "Travel",
                            "--subject", "Station", "--words", "Union Station.")["fact_id"]
        self.assertEqual(self.read("wiki", "proposed", wiki)["count"], 1)
        before = self.sql("SELECT max(seq) FROM changes")[0][0]
        result = self.committed(self.read("know", "retire", fact, "--expected", "1"))
        self.assertEqual(result, {"fact_id": fact, "fact_revision": 2, "changed": True})
        self.assertFalse(self.committed(self.read("know", "retire", fact, "--expected", "2"))["changed"])
        queue = self.read("wiki", "proposed", wiki)
        self.assertEqual((queue["count"], queue["groups"]), (0, []))
        self.assertEqual(self.sql("SELECT scope_id FROM changes WHERE seq>? AND resource_kind='topic_knowledge' "
                                  "ORDER BY scope_id", (before,)), [("t1",), ("wiki-home",)])

    def test_propose_date_without_a_task_or_placement(self):
        wiki = self.wiki()
        fact = self.offered(wiki, "--subject", "Date", "--words", "Opening observation", "--date-ms", "0")
        rows = self.store.view("owner", "knowledge_proposed", {"wiki_id": wiki})["groups"][0]["facts"]
        self.assertEqual([(row["fact_id"], row["date_ms"]) for row in rows], [(fact["fact_id"], 0)])
        self.assertNotIn("task", rows[0])

    def test_mine_pages_both_sections_and_checks_current_scope(self):
        self.topic("t-shared")
        self.topic("t-other")
        first = self.wiki()
        second = self.wiki(topic="t-shared", name="Ocean", purpose="learns")
        other = self.wiki("agent-b", topic="t-other", name="Other keeper's notes")
        self.mode("t1", "agent-a", "nightly")
        self.mode("t-shared", "agent-a", "live")
        self.mode("t-other", "agent-b", "nightly")
        self.committed(self.command("workspace.create", {"id": "private", "title": "Other outcome", "team": ["agent-a"]}))
        self.topic("t-private", "private")
        hidden = self.wiki(topic="t-private", name="Private notes")
        self.mode("t-private", "agent-a", "nightly")
        self.committed(self.command("workspace.member_set", {"actor_id": "agent-a", "present": False},
                                    {"workspace_id": "private"}, {"workspace_revision": self.store.view(
                                        "owner", "workspace", {"workspace_id": "private"})["workspace"]["version"]}))

        initial = self.read("wiki", "mine", "--limit", "1")
        self.assertTrue(initial["topics"]["next_cursor"])
        more_wikis = self.read("wiki", "mine", "--section", "wikis", "--cursor",
                               json.dumps(initial["wikis"]["next_cursor"]), "--limit", "1")
        self.assertEqual({row["id"] for row in initial["wikis"]["items"] + more_wikis["wikis"]["items"]}, {first, second})
        self.assertNotIn("topics", more_wikis)
        self.assertIsNone(more_wikis["wikis"]["next_cursor"])
        more_topics = self.read("wiki", "mine", "--section", "topics", "--cursor",
                                json.dumps(initial["topics"]["next_cursor"]), "--limit", "1")
        self.assertEqual({(row["topic_id"], row["mode"]) for row in initial["topics"]["items"] + more_topics["topics"]["items"]},
                         {("t1", "nightly"), ("t-shared", "live")})
        self.assertNotIn(other, json.dumps(initial))
        self.assertNotIn(hidden, json.dumps(initial))
        self.assertNotIn("t-private", json.dumps(initial))
        self.mode("t1", "agent-a", "off")
        self.assertEqual([row["topic_id"] for row in self.read("wiki", "mine")["topics"]["items"]], ["t-shared"])
        only_other = self.read("wiki", "mine", actor="agent-b")
        self.assertEqual([row["id"] for row in only_other["wikis"]["items"]], [other])
        self.assertEqual([row["topic_id"] for row in only_other["topics"]["items"]], ["t-other"])

        invalid = (
            {"keeper_id": "agent-b"},
            {"cursor": "t-shared"},
            {"section": "topics", "cursor": ["w1", "t1", first]},
            {"section": "wikis", "cursor": "t-shared"},
            {"limit": 101},
        )
        for args in invalid:
            with self.subTest(args=args):
                self.rejected(self.store.view("agent-a", "knowledge_kept", args), "INVALID_ARGUMENT")

    def test_kept_queries_start_at_actor_scoped_indexes(self):
        params = {"actor": "agent-a", "workspace": "w1", "topic": "t-z", "wiki": "wiki-a",
                  "limit": 4, "title_limit": 1000, "research_key": RESEARCH_AGENT_KEY, "researcher": None}
        outcomes = self.sql("EXPLAIN QUERY PLAN " + KEEPER_OUTCOMES, params)
        wikis = self.sql("EXPLAIN QUERY PLAN " + KEPT_WIKIS, params)
        topics = self.sql("EXPLAIN QUERY PLAN " + KEPT_TOPICS, params)
        self.assertIn("actor_workspaces (actor_id=? AND workspace_id>?)", str(outcomes))
        self.assertIn("workspace_topics (workspace_id=? AND id>?)", str(wikis))
        self.assertIn("knowledge_wiki_topic (topic_id=? AND id>?)", str(wikis))
        self.assertIn("participant_topics (actor_id=? AND active=? AND topic_id>?)", str(topics))
        self.assertIn("sqlite_autoindex_workspace_members", str(topics))

    def test_learns_discovery_uses_the_researcher_when_no_keeper_is_set(self):
        fallback = self.wiki(None, name="Research Home", purpose="learns")
        keeps = self.wiki(None, name="Unassigned journal")
        explicit = self.wiki("agent-b", name="Assigned research", purpose="learns")
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-a"}, {"workspace_id": "w1"}))
        own = self.read("wiki", "mine", "--section", "wikis")
        self.assertEqual([row["id"] for row in own["wikis"]["items"]], [fallback])
        other = self.read("wiki", "mine", "--section", "wikis", actor="agent-b")
        self.assertEqual([row["id"] for row in other["wikis"]["items"]], [explicit])
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE actors SET enabled=0 WHERE id='agent-b'")
        inactive = self.read("wiki", "mine", "--section", "wikis")
        self.assertEqual([row["id"] for row in inactive["wikis"]["items"]], [fallback])
        self.assertNotIn(keeps, json.dumps(inactive))

    def test_continuation_does_not_rescan_earlier_topics_in_the_same_outcome(self):
        self.topic("t-z")
        visible = self.wiki(topic="t-z")

        def used_steps(db):
            steps = []
            db.set_progress_handler(lambda: steps.append(1) or 0, 1)
            try:
                cursor = db.execute(KEPT_WIKIS, {
                    "actor": "agent-a", "workspace": "w1", "topic": "t-y", "wiki": "wiki-cursor",
                    "limit": 1, "researcher": None,
                })
                self.assertEqual([row[0] for row in cursor.fetchall()], [visible])
            finally:
                db.set_progress_handler(None, 0)
            return len(steps)

        with sqlite3.connect(self.path) as db:
            before = used_steps(db)
            db.executemany("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES (?,'w1',?,'owner',1)",
                           [(f"t-old-{index:04d}", "Earlier topic") for index in range(500)])
            # The page should also stop before scanning its later topics.
            later = [(f"t-zz-{index:04d}", "Later topic") for index in range(500)]
            db.executemany("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES (?,'w1',?,'owner',1)", later)
            db.executemany("INSERT INTO knowledge_wikis(id,workspace_id,topic_id,name,mode,keeper_id) "
                           "VALUES (?,'w1',?,?,'keeps','agent-a')",
                           [(f"wiki-later-{index:04d}", topic, title) for index, (topic, title) in enumerate(later)])
            self.assertLessEqual(used_steps(db), before + 100)

    def test_proposes_all_offer_shapes_and_reads_the_queues(self):
        wiki = self.wiki(approve_first=True)
        page = self.wiki_page(wiki)
        origin = self.committed(self.command("knowledge.add", {
            "subject": "Travel account", "words": "Active in Portland.", "sources": [],
        }, {"topic_id": "t1"}))["fact_id"]
        place = ("--page", page, "--field", "Travel", "--section", "About")
        question = self.offered(wiki, *place, "--question", "--subject", "Station",
                                "--words", "Which station serves the city?")["fact_id"]
        self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": question, "fact_revision": 1}],
        }, {"wiki_id": wiki}))
        args = (*place, "--subject", "Station", "--words", "-", "--answers", question)
        first = self.offered(wiki, *args, op="station-answer", stdin=b"Union Station.")
        self.assertEqual(self.offered(wiki, *args, op="station-answer", stdin=b"Union Station."), first)
        self.offered(wiki, *place, "--move", origin)
        self.offered(wiki, "--new-page", "Ferries", "--page-kind", "Project",
                     "--field", "Route", "--section", "Routes", "--subject", "Route", "--words", "Pier 3.")
        self.offered(wiki, *place, "--subject", "Book the train", "--words", "Book for Friday.",
                     "--task", "--date-ms", "1700000000000", "--owner", "agent-b")

        contents = self.read("wiki", "contents", wiki)
        self.assertEqual([row["id"] for row in contents["items"]], [page])
        first_page = self.read("wiki", "proposed", wiki, "--limit", "2")
        cursor = json.dumps(first_page["next_cursor"])
        second_page = self.read("wiki", "proposed", wiki, "--limit", "2", "--cursor", cursor)
        offers = {fact["subject"]: fact for result in (first_page, second_page)
                  for group in result["groups"] for fact in group["facts"]}
        self.assertEqual(offers["Station"]["answers"]["fact_id"], question)
        self.assertEqual(offers["Travel account"]["move"]["fact_id"], origin)
        self.assertEqual(offers["Route"]["new_page"]["name"], "Ferries")
        self.assertEqual(offers["Book the train"]["task"], {"date_ms": 1700000000000, "owner_id": "agent-b"})
        self.committed(self.command("knowledge.dismiss_proposed", {"reason": "Already recorded elsewhere"},
                                    {"wiki_id": wiki, "fact_id": offers["Route"]["fact_id"]}, {"fact_revision": 1}))
        aside = self.read("wiki", "proposed", wiki, "--set-aside")
        self.assertEqual([fact["subject"] for group in aside["groups"] for fact in group["facts"]], ["Route"])
        code, output, error = self.run_cli("wiki", "proposed", wiki, "--set-aside")
        self.assertEqual(code, 0, error)
        self.assertIn("Already recorded elsewhere", output)
        self.assertEqual(self.read("wiki", "ran", wiki, "--operation", "keeper-finished")["status"], "committed")
        self.assertGreater(self.read("wiki", "mine")["wikis"]["items"][0]["last_run_ms"], 0)

    def test_aside_reason_reaches_the_underlying_propose_command(self):
        wiki = self.wiki()
        actual_command = Store.command
        sent = []

        def expect_1072(store, actor, envelope):
            if envelope["kind"] != "knowledge.propose":
                return actual_command(store, actor, envelope)
            sent.append(envelope["args"])
            return {"status": "committed", "recorded": True, "result": {
                "state": "set_aside", "fact_id": "k-noise", "fact_revision": 1,
            }}

        # The approved 1073 Build base predates the separately shipped 1072
        # command support. Check the real CLI envelope at that boundary.
        with patch.object(Store, "command", expect_1072):
            result = self.offered(wiki, "--subject", "Noise", "--words", "Unrelated chatter.",
                                  "--aside", "Outside the Keeps instructions")
        self.assertEqual(result["state"], "set_aside")
        self.assertEqual(sent[0]["aside"], "Outside the Keeps instructions")

    def test_notebook_source_uses_exact_lines_and_saved_operation(self):
        wiki = self.wiki()
        self.committed(self.memory(item="keeper-note", body="Unrelated private context\r\nRails are open.\r\nBring a pass.\r\nNext"))
        self.committed(self.memory(item="keeper-note", body="Heading\r\nRails are open.\r\nBring a pass.\r\nNext",
                                   revision=1))
        source = ("--note", "keeper-note", "--quote", "Rails are open.\r\nBring a pass.")
        args = ("--subject", "Rail notes", "--words", "Pass needed.")
        offer = self.offered(wiki, *args, op="read-note", source=source)
        fact = offer["fact_id"]
        citation, = self.sql("SELECT ref,revision,line_start,line_end FROM knowledge_sources WHERE fact_id=?", (fact,))
        self.assertEqual(citation, ("keeper-note", 2, 2, 3))
        self.assertEqual(self.offered(wiki, *args, op="read-note", source=source), offer)
        self.committed(self.memory(item="keeper-note", revision=2, body="Changed source"))
        code, output, error = self.run_cli("--json", "retry", "read-note")
        self.assertEqual(code, 0, (output, error))
        self.assertEqual(self.committed(json.loads(output)), offer)
        self.assertEqual(self.sql("SELECT revision,line_start,line_end FROM knowledge_sources WHERE fact_id=?", (fact,)),
                         [(2, 2, 3)])

    def test_refuses_ambiguous_missing_draft_and_unreadable_notebook_quotes(self):
        wiki = self.wiki()
        self.committed(self.memory(item="duplicate-note", body="prefix overlap overlap"))
        self.committed(self.memory(item="owner-draft", actor="owner", body="Secret draft", draft=True))
        self.committed(self.command("workspace.create", {"id": "w-no-access", "title": "Private", "team": []}))
        self.committed(self.memory(item="hidden-note", actor="owner", body="Secret elsewhere",
                                   scope={"kind": "workspace", "id": "w-no-access"}))
        cases = (("duplicate-note", "overlap", "INVALID_ARGUMENT"),
                 ("duplicate-note", "absent", "INVALID_ARGUMENT"),
                 ("owner-draft", "Secret draft", "FORBIDDEN"),
                 ("hidden-note", "Secret elsewhere", "FORBIDDEN"))
        before = set(self.saved())
        for item, passage, code in cases:
            with self.subTest(item=item, passage=passage):
                rc, output, error = self.propose(wiki, "--subject", "Invalid note", "--words", "An unsent offer",
                                                 source=("--note", item, "--quote", passage))
                self.assertEqual(rc, 2, (output, error))
                self.assertEqual(json.loads(output)["error"]["code"], code)
                self.assertNotIn(passage, output + error)
        self.assertEqual(set(self.saved()), before)
        self.assertFalse(self.sql("SELECT id FROM knowledge_facts"))
