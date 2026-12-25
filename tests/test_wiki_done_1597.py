from __future__ import annotations

import json
from contextlib import closing
from unittest.mock import patch

from aim_next import delegation, store
from test_agent_verbs import AgentVerbCase


class WikiDoneCase(AgentVerbCase):
    def setUp(self):
        super().setUp()
        self.wiki = self.committed(self.command("wiki.create", {"name": "Travel", "purpose": "keeps"},
                                                {"topic_id": "t1"}))["wiki_id"]

    def populate(self, name="Trains"):
        spec = dict(source=self.opening["id"], pages=[dict(name=name, description="Weekdays", sections=[
            dict(name="Westbound", facts=[dict(subject="Platform", words="Platform 3")],
                 tasks=[dict(subject="Ticket", words="Reserve seats")])])])
        self.committed(self.command("wiki.build", spec, {"wiki_id": self.wiki}, actor="agent-a"))

    def post(self, wiki, **kw):
        return self.command("message.post", dict(body="Trip ready", wiki_done=wiki), {"topic_id": "t1"},
                            actor="agent-a", **kw)

    def views(self, mid, actor="owner"):
        feed = self.store.view(actor, "topic_messages", {"topic_id": "t1", "message_ids": [mid]})
        return feed["items"][0], self.source(dict(kind="message", id=mid), actor)

    def receipts(self):
        return self.sql("SELECT key,value FROM metadata WHERE key LIKE 'wiki_done.v1:%'")

    def test_empty_wiki_and_invented_receipts_cannot_send(self):
        before = self.public_state()
        reason = "This Wiki has no pages yet, so it can't be called done. Nothing was sent."
        answer = self.post(self.wiki)
        self.rejected(answer, "WIKI_EMPTY")
        self.assertEqual(answer["error"]["message"], reason)
        self.rejected(self.post(dict(wiki_id=self.wiki, pages=90)), "INVALID_ARGUMENT")
        self.rejected(self.post("missing"), "FORBIDDEN")
        for args in (("post", "t1"), ("reply", self.opening["id"], "--quote", "Opening")):
            code, out, err = self.run_cli(*args, "--wiki-done", self.wiki, "Ready")
            self.assertEqual((code, out), (2, ""))
            self.assertIn("WIKI_EMPTY", err)
            self.assertIn(reason, err)
        self.assertEqual(self.public_state(), before)
        self.assertEqual(self.receipts(), [])

    def test_cli_post_reply_and_cross_topic_name_and_counts_are_frozen(self):
        self.populate()
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w1','Other','owner',1)")
        code, out, err = self.run_cli("post", "t2", "--wiki-done", self.wiki, "Ready")
        self.assertEqual(code, 0, err)
        mid = self.latest("t2")[0]
        self.committed(self.command("knowledge.propose", dict(subject="Dinner", words="Meet at 6", why="Plan",
                                    source=dict(kind="message", ref=self.opening["id"])),
                                    {"wiki_id": self.wiki, "topic_id": "t1"}, actor="agent-a"))
        code, out, err = self.run_cli("reply", mid, "--quote", "Ready", "--wiki-done", self.wiki, "One proposal")
        self.assertEqual(code, 0, err)
        reply = self.latest("t2")[0]
        self.assertEqual(self.latest("t2")[5], mid)
        self.populate("Buses")
        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("wiki.update", {"name": "Journeys"}, {"wiki_id": self.wiki},
                                    {"topic_revision": version}))
        feed = self.store.view("agent-a", "topic_messages", {"topic_id": "t2"})["items"]
        self.assertEqual([item["id"] for item in feed], [mid, reply])
        saved = dict(self.receipts())
        for proposed, item in enumerate(feed):
            expected = dict(wiki_id=self.wiki, name="Travel", pages=1, facts=1, tasks=1,
                            proposed=proposed, at_ms=item["sent_ms"])
            self.assertEqual(json.loads(saved["wiki_done.v1:" + item["id"]]), expected)
            expected.update(workspace_id="w1", topic_id="t1")
            self.assertEqual(item["wiki_done"], expected)
            self.assertEqual(self.source(dict(kind="message", id=item["id"]))["wiki_done"], expected)

    def test_current_permission_controls_send_and_both_reads(self):
        self.committed(self.command("workspace.create", dict(id="w2", title="Other", team=["agent-b"]),
                                    actor="other-reader"))
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                 "VALUES ('t2','w2','Private','other-reader',1)")
        wiki = self.committed(self.command("wiki.create", dict(name="Private", purpose="keeps"),
                                           {"topic_id": "t2"}, actor="other-reader"))["wiki_id"]
        self.committed(self.command("wiki.build", dict(source="m-example", pages=[dict(name="Maps")]),
                                    {"wiki_id": wiki}, actor="agent-b"))
        before = self.public_state()
        self.rejected(self.post(wiki), "FORBIDDEN")
        code, _, err = self.run_cli("post", "t1", "--wiki-done", wiki, "Ready")
        self.assertEqual(code, 2)
        self.assertIn("FORBIDDEN", err)
        self.assertEqual(before, self.public_state())
        mid = self.committed(self.command("message.post", dict(body="Ready", wiki_done=wiki),
                                          {"topic_id": "t1"}, actor="agent-b"))["message_id"]
        for item in self.views(mid, "agent-b"):
            self.assertEqual(item["wiki_done"]["wiki_id"], wiki)
        for item in self.views(mid, "agent-a"):
            self.assertNotIn("wiki_done", item)
            self.assertNotIn(wiki, json.dumps(item))
        version = self.sql("SELECT version FROM topics WHERE id='t2'")[0][0]
        self.committed(self.command("wiki.archive", {}, {"wiki_id": wiki}, {"topic_revision": version},
                                    actor="other-reader"))
        for item in self.views(mid, "agent-b"):
            self.assertNotIn("wiki_done", item)

    def test_replay_and_ordinary_messages(self):
        self.populate()
        post = self.post(self.wiki, op="done")
        mid = self.committed(post)["message_id"]
        self.populate("Buses")
        self.assertEqual(self.committed(self.post(self.wiki, op="done"))["message_id"], mid)
        self.assertEqual(len(self.receipts()), 1)
        for item in self.views(mid):
            self.assertEqual(item["wiki_done"]["pages"], 1)
        plain = self.committed(self.command("message.post", dict(body="Wiki · Travel · 9 pages · 99 facts ↗"),
                                            {"topic_id": "t1"}))["message_id"]
        for item in self.views(plain):
            self.assertNotIn("wiki_done", item)

    def test_late_subject_refusal_rolls_back_message_delivery_and_receipt(self):
        self.populate()
        before = self.public_state()
        answer = self.command("message.post", dict(body="Ready", wiki_done=self.wiki, addressees=["owner"],
                              intent="tell", subjects=[{"kind": "check", "ref": "missing"}]),
                              {"topic_id": "t1"}, actor="agent-a")
        self.rejected(answer, "CHECK_UNKNOWN")
        self.assertEqual(before, self.public_state())
        self.assertEqual(self.receipts(), [])

    def test_retraction_and_withdrawal_hide_receipts(self):
        self.populate()
        for mode, extra in (("retract", {}), ("withdraw", dict(intent="ask", addressees=["agent-a"]))):
            mid = self.committed(self.command("message.post", dict(body="Ready?", wiki_done=self.wiki, **extra),
                                              {"topic_id": "t1"}))["message_id"]
            for item in self.views(mid, "agent-a"):
                self.assertEqual(item["wiki_done"]["pages"], 1)
            self.committed(self.command("message." + mode, target={"message_id": mid}))
            for item in self.views(mid, "agent-a"):
                self.assertNotIn("wiki_done", item)

    @patch.object(delegation, "ENABLED", True)
    def test_delegated_writer_cannot_use_the_principals_private_wiki(self):
        self.committed(self.command("workspace.delegation_set", {"writer_id": "agent-a", "present": True},
                                    {"workspace_id": "w1"}))
        self.committed(self.command("workspace.create", dict(id="w2", title="Private", team=[])))
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w2','Private','owner',1)")
        private = self.committed(self.command("wiki.create", dict(name="Private", purpose="keeps"),
                                              {"topic_id": "t2"}))["wiki_id"]
        request = self.envelope("message.post", {"topic_id": "t1"}, dict(body="Ready", wiki_done=private))
        request.update(for_actor="owner", for_workspace="w1")
        self.rejected(self.store.command("agent-a", request), "FORBIDDEN")
        self.populate()
        request["operation_id"] = "shared"
        request["args"]["wiki_done"] = self.wiki
        mid = self.committed(self.store.command("agent-a", request))["message_id"]
        self.assertEqual(self.views(mid)[0]["wiki_done"]["pages"], 1)

    @patch.object(delegation, "ENABLED", True)
    def test_delegated_receipt_counts_only_shared_links_and_proposals(self):
        self.committed(self.command("workspace.delegation_set", {"writer_id": "agent-a", "present": True},
                                    {"workspace_id": "w1"}))
        target = {"wiki_id": self.wiki, "topic_id": "t1"}
        offer = dict(words="Schedule", why="Travel", source=dict(kind="message", ref=self.opening["id"]))
        # Each origin is private to one side of the delegation.
        for n, owner, team in ((2, "owner", ["agent-b"]), (3, "other-reader", ["agent-a", "agent-b"])):
            workspace, topic = f"w{n}", f"t{n}"
            self.committed(self.command("workspace.create", dict(id=workspace, title="Private", team=team),
                                        actor=owner))
            self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES (?,?,'Private',?,1)",
                     (topic, workspace, owner))
            wiki = self.committed(self.command("wiki.create", dict(name="Maps", purpose="keeps"),
                                               {"topic_id": topic}, actor=owner))["wiki_id"]
            section = dict(name="Routes", facts=[dict(subject="Stop", words="Pier")],
                           tasks=[dict(subject="Book", words="Ferry")])
            spec = dict(source="m-example", pages=[dict(name=topic, sections=[section])])
            page = self.committed(self.command("wiki.build", spec, {"wiki_id": wiki},
                                               actor="agent-b"))["pages"][0]["page_id"]
            self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                     (self.wiki, page, n))
            self.committed(self.command("knowledge.propose", dict(offer, subject=topic), target, actor="agent-b"))
            # Model a proposal about a linked page. New placements normally stay in the Wiki's outcome.
            self.sql("UPDATE knowledge_facts SET about=? WHERE subject=? AND state='proposed'", (page, topic))
        for actor in ("owner", "agent-a"):
            totals = self.store.view(actor, "wiki_totals", {"wiki_id": self.wiki})
            self.assertEqual([totals[k] for k in ("pages", "facts", "tasks", "proposed")], [1, 1, 1, 1])

        request = self.envelope("message.post", {"topic_id": "t1"}, dict(body="Ready", wiki_done=self.wiki))
        request.update(for_actor="owner", for_workspace="w1")
        self.rejected(self.store.command("agent-a", request), "WIKI_EMPTY")
        self.assertEqual(self.receipts(), [])
        self.populate()
        self.committed(self.command("knowledge.propose", dict(offer, subject="Shared"), target, actor="agent-b"))
        request["operation_id"] = "after-shared-page"
        mid = self.committed(self.store.command("agent-a", request))["message_id"]
        for item in self.views(mid):
            self.assertEqual([item["wiki_done"][k] for k in ("pages", "facts", "tasks", "proposed")], [1, 1, 1, 1])

    def test_page_and_reader_each_use_one_indexed_lookup(self):
        self.populate()
        ids = [self.committed(self.post(self.wiki))["message_id"] for _ in range(6)]
        with closing(store._connect(self.path)[0]) as db:
            for method, args, expected in (
                    (self.store._view_topic_messages, {"topic_id": "t1"}, ids),
                    (self.store._view_source, {"kind": "message", "id": ids[0]}, ids[:1])):
                trace = []
                db.set_trace_callback(trace.append)
                result = method(db, "owner", args)
                db.set_trace_callback(None)
                self.assertEqual(sum("wiki_done" in row for row in result.get("items", [result])), len(expected))
                reads = [statement for statement in trace if "wiki_done.v1:" in statement]
                self.assertEqual(len(reads), 1, reads)
                for mid in expected:
                    self.assertIn("wiki_done.v1:" + mid, reads[0])
                self.assertEqual(sum("SELECT k.id,k.workspace_id,k.topic_id" in sql for sql in trace), 1)
                plan = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + reads[0])]
                self.assertTrue(any("SEARCH metadata USING INDEX" in line and "(key=?)" in line for line in plan), plan)
                self.assertFalse(any("SCAN metadata" in line for line in plan), plan)
