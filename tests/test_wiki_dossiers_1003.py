from __future__ import annotations

import sqlite3
from unittest.mock import patch

from aim_next import Store
from aim_next.contract import StoreError
from aim_next.delivery import _now_ms
from aim_next.runner import RunnerError
from aim_next.wiki_dossiers import DONE_NOTICE_DUE, OFFER_PROPOSALS, ORIGIN_DOSSIERS
from reader_fixture import ReaderCase


class WikiDossiersCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.root = self.opening["id"]
        self.open_topic("wiki-home", "w1")
        self.wiki = self.committed(self.command("wiki.create", {
            "name": "Reference", "purpose": "keeps", "keeper_id": "agent-a",
        }, {"topic_id": "wiki-home"}))["wiki_id"]

    def open_topic(self, topic, workspace):
        opening = {"opening_id": f"opening-{topic}"}
        self.committed(self.command("opening.save", {"workspace_id": workspace, "topic_id": topic,
                                                    "title": topic, "participants": [],
                                                    "body": "A reference dossier.", "attachments": []},
                                    opening, {"opening_revision": 0}))
        return self.committed(self.command("opening.publish", target=opening,
                                           expected={"opening_revision": 1}))["message_id"]

    def mode(self, mode):
        topic = {"topic_id": "t1"}
        revision = self.store.view("owner", "topic", topic)["topic"]["version"]
        self.committed(self.command("wiki.reading_mode_set", {"keeper_id": "agent-a", "mode": mode},
                                    topic, {"topic_revision": revision}))

    def done(self, op="done", revision=0, *, defer=True):
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (self.root,))[0][0]
        envelope = self.envelope("stack.aside", {"message_id": self.root}, {"through": seq, "done": True},
                                 {"aside_revision": revision}, op=op)
        return self.store.command("owner", envelope, defer_wiki_notice=defer)

    def offer(self, message=None):
        return self.store.view("owner", "wiki_dossier_offer", {
            "wiki_id": self.wiki, "message_id": message or self.root,
        })

    def settle_notice(self, now=None):
        now = _now_ms() if now is None else now
        with patch("aim_next.delivery._now_ms", return_value=now):
            return self.store.settle_health_due(now)["status"]

    def propose(self, source, **changes):
        return self.committed(self.command("knowledge.propose", {
            "subject": "One useful fact", "words": "Worth keeping.", "why": "Fits Keeps",
            "source": {"kind": "message", "ref": source}, **changes,
        }, {"wiki_id": self.wiki, "topic_id": "t1"}, actor="agent-a"))["fact_id"]

    def test_explicit_filing_sends_an_about_message_to_the_wiki_keeper(self):
        self.mode("off")
        target = {"wiki_id": self.wiki, "message_id": self.root}
        receipt = self.command("wiki.file_dossier", target=target, op="request-filing")
        requested = self.committed(receipt)
        self.assertEqual(self.command("wiki.file_dossier", target=target, op="request-filing"), receipt)
        items = self.store.view("agent-a", "topic_messages", {"topic_id": "wiki-home"})["items"]
        ask = next(item for item in items if item["id"] == requested["message_id"])
        self.assertEqual((ask["intent"], ask["addressees"], ask["about"]["message_id"]),
                         ("ask", ["agent-a"], self.root))
        self.assertEqual(ask["subjects"], [{"kind": "wiki", "ref": self.wiki, "title": "Reference"}])
        agent_request = self.committed(self.command("wiki.file_dossier", target=target, actor="agent-b"))
        self.assertEqual(agent_request["dossier_id"], self.root)
        self.rejected(self.command("wiki.file_dossier", target=target, actor="outsider"), "FORBIDDEN")
        whisper = self.committed(self.command("message.post", {
            "body": "Private detail.", "addressees": ["agent-b"], "whisper": True,
        }, {"topic_id": "t1"}))["message_id"]
        self.rejected(self.command("wiki.file_dossier", target={**target, "message_id": whisper}), "FORBIDDEN")

    def batch_done(self, *roots, op="batch-done", stale=False):
        selected = self.store.view("owner", "dossier_selection", {"topic_id": "t1", "message_ids": list(roots)})
        targets = [dict(message_id=item["message_id"], revision=item["aside_revision"], through=item["through"])
                   for item in selected["items"]]
        if stale:
            targets[-1]["revision"] += 1
        return self.envelope("stack.batch", {"topic_id": "t1"},
                             {"act": "stack.aside", "done": True, "targets": targets}, op=op)

    def test_batch_done_offers_are_root_specific_and_replay_safe(self):
        self.mode("nightly")
        self.participation("agent-b", True)
        other = self.committed(self.command("message.post", {"body": "Another record."},
                                             {"topic_id": "t1"}))["message_id"]
        private = self.committed(self.command("message.post", {
            "body": "Private.", "addressees": ["agent-b"], "whisper": True,
        }, {"topic_id": "t1"}))["message_id"]
        request = self.batch_done(self.root, other, private)
        receipt = self.store.command("owner", request)
        offers = self.committed(receipt)["wiki_offers"]
        self.assertEqual(set(offers), {self.root, other})
        self.assertEqual(self.store.command("owner", request), receipt)
        self.assertEqual(set(self.sql("SELECT about_id,id FROM messages WHERE about_id IS NOT NULL")),
                         {(root, offer["notice_id"]) for root, offer in offers.items()})
        for root, offer in offers.items():
            self.assertEqual(self.offer(root)["expires_ms"], offer["expires_ms"])
        repeated = self.batch_done(self.root, other, op="again")
        self.assertNotIn("wiki_offers", self.committed(self.store.command("owner", repeated)))
        self.committed(self.command("stack.batch_undo", {}, {"topic_id": "t1", "operation_id": "batch-done"}))
        for root in offers:
            self.assertIsNone(self.offer(root)["expires_ms"])

    def test_batch_done_refusal_off_and_undo_before_publication_leave_no_notices(self):
        self.mode("live")
        other = self.committed(self.command("message.post", {"body": "Second record."},
                                             {"topic_id": "t1"}))["message_id"]
        stale = self.batch_done(self.root, other, stale=True, op="bad")
        self.rejected(self.store.command("owner", stale, defer_wiki_notice=True), "BATCH_REFUSED")
        pending = lambda: self.sql("SELECT key FROM metadata WHERE key LIKE 'wiki_done_notice:%'")
        self.assertFalse(pending())
        request = self.batch_done(self.root, other)
        self.committed(self.store.command("owner", request, defer_wiki_notice=True))
        self.assertEqual(len(pending()), 2)
        self.committed(self.command("stack.batch_undo", {}, {"topic_id": "t1", "operation_id": "batch-done"}))
        self.committed(self.store.command("owner", request))
        self.assertFalse(pending())
        self.assertFalse(self.sql("SELECT id FROM messages WHERE about_id IS NOT NULL"))
        self.mode("off")
        off = self.batch_done(self.root, other, op="off")
        self.assertNotIn("wiki_offers", self.committed(self.store.command("owner", off, defer_wiki_notice=True)))
        self.assertFalse(pending())

    def test_done_in_off_topic_has_no_keeper_notice(self):
        self.mode("off")
        done = self.committed(self.done())
        self.assertNotIn("wiki_offer", done)
        self.assertEqual(self.sql("SELECT key FROM metadata WHERE key LIKE 'wiki_done_notice:%'"), [])
        self.assertEqual(self.sql("SELECT id FROM messages WHERE about_id=?", (self.root,)), [])
        self.assertIsNone(self.offer()["expires_ms"])
        self.assertEqual(self.filing_wikis(done_only=True)["items"], [])
        self.assertEqual([wiki["id"] for wiki in self.filing_wikis()["items"]], [self.wiki])

    def filing_wikis(self, **args):
        return self.store.view("owner", "wiki_dossier_wikis", {"message_id": self.root, **args})

    def dossier_proposals(self, **args):
        return self.store.view("owner", "knowledge_proposed", {"wiki_id": self.wiki, "dossier_id": self.root, **args})

    def test_done_notifies_a_nightly_keeper_once_and_offers_only_for_thirty_minutes(self):
        self.mode("nightly")
        self.participation("agent-b", True)
        self.propose(self.root)
        self.committed(self.command("stack.place", {"key": 9000}, {"message_id": self.root},
                                    {"place_revision": 0}, actor="agent-b"))
        start = 4_000_000
        with patch("aim_next.wiki_dossiers._now_ms", return_value=start):
            receipt = self.done()
            done = self.committed(receipt)
            self.assertEqual(self.done(), receipt)
            self.assertNotIn("wiki_offer", self.committed(self.done("again", done["aside_revision"])))
            self.assertIsNone(self.offer()["expires_ms"])
            self.assertEqual(self.sql("SELECT id FROM messages WHERE about_id=?", (self.root,)), [])
            self.assertEqual(self.sql("SELECT value FROM metadata WHERE key=?", (DONE_NOTICE_DUE,)),
                             [(str(start + 1),)])
            self.store = Store(self.path, "test-instance", expected_binding=self.binding)
            self.assertEqual(self.settle_notice(start + 1), "settled")
            self.settle_notice(start + 2)
            self.assertEqual(self.sql("SELECT value FROM metadata WHERE key=?", (DONE_NOTICE_DUE,)), [])
            offer = self.offer()
        self.assertEqual(offer["proposal_count"], 1)
        self.assertEqual(offer["expires_ms"], start + 30 * 60 * 1000)
        notice = done["wiki_offer"]["notice_id"]
        self.assertEqual(self.sql("SELECT id,reply_to FROM messages WHERE about_id=?", (self.root,)), [(notice, None)])
        self.assertEqual(self.sql("SELECT recipient_id FROM deliveries WHERE message_id=? AND state='pending'", (notice,)),
                         [("agent-a",)])
        self.assertEqual(self.sql("SELECT state FROM deliveries WHERE message_id=? AND recipient_id='agent-b'", (notice,)),
                         [("acknowledged",)])
        self.assertEqual(self.sql("SELECT key,entry_key FROM dossier_order WHERE root_id=? AND actor_id='agent-b'", (notice,)),
                         [(9001.0, 9001.0)])
        archived = self.store.view("owner", "dossier_archive", {"topic_id": "t1"})["items"]
        self.assertIn(self.root, [item["message_id"] for item in archived])
        with patch("aim_next.wiki_dossiers._now_ms", return_value=offer["expires_ms"]):
            self.assertIsNone(self.offer()["expires_ms"])
        self.committed(self.command("stack.aside", {"through": None, "undo_done": "done"},
                                    {"message_id": self.root}, {"aside_revision": done["aside_revision"]}))
        with patch("aim_next.wiki_dossiers._now_ms", return_value=start):
            self.assertIsNone(self.offer()["expires_ms"])

    def test_done_offer_counts_proposals_from_a_joined_dossier(self):
        self.mode("live")
        fact = self.propose(self.root)
        other = self.open_topic("unrelated", "w1")
        self.committed(self.command("knowledge.propose", {
            "subject": "Unrelated fact", "words": "Keep this independently.", "why": "Fits Keeps",
            "source": {"kind": "message", "ref": other},
        }, {"wiki_id": self.wiki, "topic_id": "unrelated"}, actor="agent-a"))
        new_root = self.committed(self.command("message.post", {"body": "Related dossier."},
                                               {"topic_id": "t1"}))["message_id"]
        self.committed(self.command("stack.join", {"into": new_root}, {"message_id": self.root},
                                    {"join_revision": 0}))
        self.root = new_root
        done = self.committed(self.done())
        self.assertEqual(self.settle_notice(), "settled")
        self.assertEqual(self.offer()["proposal_count"], 1)
        listed = self.filing_wikis(done_only=True)
        self.assertEqual(listed["expires_ms"], done["wiki_offer"]["expires_ms"])
        self.assertEqual(listed["proposal_count"], 1)
        self.assertEqual([wiki["id"] for wiki in listed["items"]], [self.wiki])
        queue = self.dossier_proposals()
        self.assertEqual((queue["count"], queue["page_count"], queue["unplaced_count"]), (1, 0, 1))
        self.assertEqual([entry["fact_id"] for group in queue["groups"] for entry in group["facts"]], [fact])
        self.committed(self.command("knowledge.record_proposed", {"facts": [{"fact_id": fact, "fact_revision": 1}]},
                                    {"wiki_id": self.wiki}, op="file-joined"))
        self.assertEqual(self.dossier_proposals()["count"], 0)
        self.assertEqual(self.filing_wikis(done_only=True)["proposal_count"], 0)
        self.committed(self.command("knowledge.record_undo", target={"wiki_id": self.wiki, "operation_id": "file-joined"}))
        self.assertEqual(self.dossier_proposals()["count"], 1)
        self.mode("off")
        self.assertEqual(self.filing_wikis(done_only=True)["items"], [])

    def test_filing_picker_pages_same_outcome_wikis_and_refuses_whispers(self):
        self.open_topic("more-wikis", "w1")
        more = [self.committed(self.command("wiki.create", {
            "name": name, "purpose": "keeps",
        }, {"topic_id": "more-wikis"}))["wiki_id"] for name in ("Garden", "Kitchen")]
        ids, args = [], {"limit": 1}
        for _ in range(3):
            page = self.filing_wikis(**args)
            ids.extend(wiki["id"] for wiki in page["items"])
            args["cursor"] = page["next_cursor"]
        self.assertIsNone(args["cursor"])
        self.assertCountEqual(ids, [self.wiki, *more])
        whisper = self.committed(self.command("message.post", {
            "body": "Private detail.", "addressees": ["agent-b"], "whisper": True,
        }, {"topic_id": "t1"}))["message_id"]
        self.rejected(self.store.view("owner", "wiki_dossier_wikis", {"message_id": whisper}), "FORBIDDEN")
        self.rejected(self.dossier_proposals(dossier_id=whisper), "FORBIDDEN")

    def test_nightly_proposed_and_dossier_offer_count_the_same_new_page(self):
        wiki = self.store.view("owner", "knowledge_wiki", {"wiki_id": self.wiki})
        self.committed(self.command("wiki.update", {"approve_first": True}, {"wiki_id": self.wiki},
                                    {"topic_revision": wiki["topic_revision"]}))
        self.mode("nightly")
        for name in ("River trail", "river  trail"):
            self.propose(self.root, placement={
                "new_page": {"name": name, "kind": "Trail"}, "field": "Status", "section": "Walking",
            })
        unrelated = self.committed(self.command("message.post", {"body": "Another dossier."},
                                                {"topic_id": "t1"}))["message_id"]
        self.propose(unrelated, placement={
            "new_page": {"name": "Other trail", "kind": "Trail"}, "field": "Status", "section": "Walking",
        })
        self.committed(self.done())
        self.assertEqual(self.settle_notice(_now_ms() + 1), "settled")
        offer = self.offer()
        tonight = self.store.view("owner", "knowledge_proposed", {"wiki_id": self.wiki, "tonight": True})
        group = next(group for group in tonight["groups"] if group["dossier_id"] == self.root)
        self.assertEqual((offer["proposal_count"], offer["new_page_count"]), (2, 1))
        self.assertEqual((len(group["facts"]), group["new_page_count"]), (2, 1))
        self.assertEqual(tonight["new_page_count"], 2)
        dossier = self.dossier_proposals()
        self.assertEqual((dossier["count"], dossier["new_page_count"], dossier["unplaced_count"]), (2, 1, 0))
        self.assertEqual(self.filing_wikis(done_only=True)["proposal_count"], 2)
        current_pages = {"include_named_pages": False}
        self.assertEqual(self.filing_wikis(done_only=True, **current_pages)["proposal_count"], 0)
        filing = self.dossier_proposals(**current_pages)
        self.assertEqual((filing["count"], filing["has_named_pages"], filing["groups"]), (0, True, []))
        fact = self.propose(self.root)
        filing = self.dossier_proposals(limit=1, **current_pages)
        self.assertEqual((filing["count"], filing["page_count"], filing["unplaced_count"]), (1, 0, 1))
        self.assertIsNone(filing["next_cursor"])
        self.assertEqual(filing["groups"][0]["facts"][0]["fact_id"], fact)
        self.assertEqual(self.filing_wikis(done_only=True, **current_pages)["proposal_count"], 1)

    def choice_ask(self, options, *, closes=None):
        question = {"actor_id": "owner", "text": "Review these facts?",
                    "options": options, "default": options[0], "reason": None}
        if closes is not None:
            question["closes"] = closes
        return self.committed(self.command("message.post", {
            "body": "Review these facts?", "intent": "ask", "addressees": ["owner"],
            "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [question]},
        }, {"topic_id": "t1"}, actor="agent-a"))["message_id"]

    def choose(self, ask, ordinal):
        return self.committed(self.command("message.choose", {"ordinal": ordinal}, {"message_id": ask},
                                           {"message_revision": 1}))

    def test_mark_done_choice_also_notifies_the_keeper(self):
        self.mode("live")
        ask = self.choice_ask(["Looks right · Mark done", "Discuss"], closes=0)
        chosen = self.choose(ask, 0)
        self.assertEqual(chosen["archived"]["root_id"], ask)
        self.assertEqual(chosen["wiki_offer"]["keepers"], ["agent-a"])
        self.assertIsNotNone(self.offer(ask)["expires_ms"])

    def test_headless_retry_reconciles_notice_after_a_busy_settlement(self):
        self.mode("nightly")
        busy = RunnerError("DATABASE_BUSY", "Busy test fixture", retryable=True)
        with patch.object(self.store, "settle_health_due", side_effect=busy):
            receipt = self.done(defer=False)
        notice = self.committed(receipt)["wiki_offer"]["notice_id"]
        self.assertEqual(self.sql("SELECT id FROM messages WHERE about_id=?", (self.root,)), [])
        with patch.object(self.store, "settle_health_due", side_effect=StoreError("Failed after archive commit")):
            self.assertEqual(self.done(defer=False), receipt)
        self.assertEqual(self.done(defer=False), receipt)
        self.assertEqual(self.done(defer=False), receipt)
        self.assertEqual(self.sql("SELECT id FROM messages WHERE about_id=?", (self.root,)), [(notice,)])

    def test_undo_before_publication_cancels_the_pending_notice(self):
        self.mode("nightly")
        done = self.committed(self.done())
        self.committed(self.command("stack.aside", {"through": None, "undo_done": "done"},
                                    {"message_id": self.root}, {"aside_revision": done["aside_revision"]}))
        self.assertEqual(self.settle_notice(), "settled")
        self.assertIsNone(self.offer()["expires_ms"])
        self.assertEqual(self.sql("SELECT id FROM messages WHERE about_id=?", (self.root,)), [])

    def test_switching_off_before_publication_cancels_the_pending_notice(self):
        self.mode("live")
        self.committed(self.done())
        self.mode("off")
        self.assertEqual(self.settle_notice(), "settled")
        self.assertIsNone(self.offer()["expires_ms"])
        self.assertEqual(self.sql("SELECT id FROM messages WHERE about_id=?", (self.root,)), [])

    def test_skip_tonight_answers_the_ask_and_preserves_the_proposal(self):
        fact = self.propose(self.root)
        ask = self.choice_ask(["Review", "Record all", "Skip tonight"])
        choice = self.choose(ask, 2)
        self.assertEqual(choice["choice"]["option"], "Skip tonight")
        self.assertNotIn("archived", choice)
        self.assertEqual(self.sql("SELECT state,revision FROM knowledge_facts WHERE id=?", (fact,)), [("proposed", 1)])

    def test_page_dossiers_deduplicate_and_page_readable_sources(self):
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Other space", "team": []}))
        foreign = self.open_topic("outside", "w2")
        reply = self.committed(self.command("message.post", {"body": "A useful citation.", "reply_to": self.root},
                                            {"topic_id": "t1"}))["message_id"]
        page = self.committed(self.command("knowledge.page_create", {"name": "References", "kind": "Subject"},
                                          {"topic_id": "wiki-home"}))["page_id"]
        for source in (self.root, reply, foreign):
            args = {"subject": "Citation", "words": "Linked proof.", "sources": [{"kind": "message", "ref": source}]}
            if source == foreign:
                args["dossier_id"] = self.root
            fact = self.committed(self.command("knowledge.add", args, {"topic_id": "t1"}))["fact_id"]
            self.committed(self.command("knowledge.place", {"page_id": page, "field": "Sources", "section": "Links"},
                                        {"fact_id": fact}, {"fact_revision": 1}))
        target = {"page_id": page, "limit": 1}
        result = self.store.view("owner", "knowledge_page_dossiers", target)
        self.assertEqual(result["dossier_count"], 2)
        self.assertEqual([item["message_id"] for item in result["items"]], [foreign])
        rest = self.store.view("owner", "knowledge_page_dossiers", {**target, "cursor": result["next_cursor"]})
        self.assertEqual([item["message_id"] for item in rest["items"]], [self.root])
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE workspaces SET owner_id='other-reader' WHERE id='w2'")
            db.execute("UPDATE topics SET creator_id='other-reader' WHERE id='outside'")
            db.execute("DELETE FROM workspace_members WHERE workspace_id='w2' AND actor_id='owner'")
            db.execute("DELETE FROM topic_participants WHERE topic_id='outside' AND actor_id='owner'")
        result = self.store.view("owner", "knowledge_page_dossiers", target)
        self.assertEqual(result["dossier_count"], 1)
        self.assertEqual([item["message_id"] for item in result["items"]], [self.root])
        self.rejected(self.store.view("outsider", "knowledge_page_dossiers", target), "FORBIDDEN")
        self.committed(self.command("message.retract", target={"message_id": self.root}))
        final = self.store.view("owner", "knowledge_page_dossiers", target)
        self.assertEqual(final["dossier_count"], 1)
        self.assertEqual([item["message_id"] for item in final["items"]], [self.root])

    def test_offer_and_source_dossiers_use_the_existing_fact_and_source_indexes(self):
        params = {"actor": "owner", "wiki": self.wiki, "workspace": "w1", "state": "proposed",
                  "root": self.root, "page": "fixture-page"}
        offers = str(self.sql("EXPLAIN QUERY PLAN " + OFFER_PROPOSALS, params))
        ancestry = str(self.sql("EXPLAIN QUERY PLAN " + ORIGIN_DOSSIERS + " SELECT id FROM roots", params))
        self.assertIn("knowledge_workspace_recent (workspace_id=? AND state=?)", offers)
        self.assertIn("sqlite_autoindex_knowledge_links", offers)
        self.assertIn("knowledge_page_facts (about=? AND state=?)", ancestry)
        self.assertIn("sqlite_autoindex_knowledge_sources", ancestry)
