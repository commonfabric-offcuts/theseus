from __future__ import annotations

import sqlite3
from unittest.mock import patch

from aim_next import knowledge, media_removal
from aim_next.contract import LIMITS, _json
from reader_fixture import ReaderCase
import test_file_tags_253


class KnowledgeViewsCase(ReaderCase):
    begin = test_file_tags_253.FileTagsCase.begin
    publish = test_file_tags_253.FileTagsCase.publish
    ready = test_file_tags_253.FileTagsCase.ready
    other_topic = test_file_tags_253.FileTagsCase.other_topic
    carrier = test_file_tags_253.FileTagsCase.carrier

    def add(self, subject, words, *, actor="owner", topic="t1", when=10, **overrides):
        with patch.object(knowledge, "_now_ms", return_value=when):
            args = {"subject": subject, "words": words, "sources": [], **overrides}
            result = self.command("knowledge.add", args, {"topic_id": topic}, actor=actor)
        return self.committed(result)["fact_id"]

    def change(self, verb, fact, revision, *, actor="owner", when=40, **args):
        with patch.object(knowledge, "_now_ms", return_value=when):
            return self.committed(self.command("knowledge." + verb, args, {"fact_id": fact},
                                              {"fact_revision": revision}, actor=actor))

    def listing(self, actor="owner", **args):
        result = self.store.view(actor, "knowledge", {"topic_id": "t1", **args})
        self.assertNotIn("error", result, result)
        return result

    def card(self, fact, actor="owner"):
        result = self.store.view(actor, "knowledge_fact", {"fact_id": fact})
        self.assertNotIn("error", result, result)
        return result["fact"]

    @staticmethod
    def rows(answer):
        return [row for group in answer["groups"] for row in group["facts"]]

    def test_pages_group_current_facts_and_follow_the_correction_chain(self):
        original = self.add("Metals", "Original rotor")
        middle = self.change("supersede", original, 1, when=20, subject="Metals", words="Interim rotor", sources=[])["fact_id"]
        latest = self.change("supersede", middle, 1, when=30, subject="Revised", words="Corrected rotor", sources=[])["fact_id"]
        newer = self.add("Metals", "More recent fact", when=50)
        second = self.add("Metals", "Second current fact", when=40)
        wrong = self.add("Metals", "Incorrect idea", when=55)
        retired = self.add("Retired", "Saved history", when=60)
        self.change("pin", second, 1, pinned=True)
        self.change("mark_wrong", wrong, 1)
        self.change("retire", retired, 1)

        first = self.listing(limit=2)
        self.assertEqual(first["current_count"], 3)
        self.assertEqual(first["in_context_count"], 3)
        self.assertEqual(first["groups"][0]["subject"], "Metals")
        self.assertEqual(first["groups"][0]["current_count"], 2)
        self.assertEqual([row["fact_id"] for row in self.rows(first)], [newer, second])
        self.assertEqual([row["pinned"] for row in self.rows(first)], [False, True])

        last = self.listing(limit=2, cursor=first["next_cursor"])
        rows = self.rows(last)
        self.assertEqual([row["fact_id"] for row in rows], [latest, wrong])
        self.assertEqual(last["groups"][1]["current_count"], 2)
        self.assertEqual(rows[0]["supersedes"]["fact_id"], middle)
        self.assertEqual(rows[0]["supersedes"]["subject"], "Metals")
        self.assertEqual(rows[1]["validation_status"], "disputed")
        self.assertFalse(rows[1]["in_context"])
        self.assertIsNone(last["next_cursor"])

        self.assertEqual(self.card(middle)["supersedes"]["fact_id"], original)
        self.assertEqual(self.card(middle)["replaced_by"]["fact_id"], latest)
        self.assertEqual(self.card(retired)["state"], "retired")

    def test_tied_dates_page_in_id_order_even_if_pinning_changes(self):
        ids = sorted(self.add("Metals", f"Fact {i}") for i in range(6))
        self.change("pin", ids[2], 1, pinned=True)
        page = self.listing(limit=2)
        self.assertEqual([row["fact_id"] for row in self.rows(page)], ids[:2])
        self.change("pin", ids[0], 1, pinned=True)
        self.change("pin", ids[2], 2, pinned=False)
        following = self.listing(limit=2, cursor=page["next_cursor"])
        last = self.listing(limit=2, cursor=following["next_cursor"])
        self.assertEqual([row["fact_id"] for row in self.rows(following) + self.rows(last)], ids[2:])
        self.assertIsNone(last["next_cursor"])

    def test_linked_facts_are_paged_and_counted_only_for_readers_of_both_outcomes(self):
        self.committed(self.command("workspace.create", {
            "id": "w2", "title": "Build", "team": ["other-reader", "agent-a"],
        }))
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE workspaces SET title='Good life' WHERE id='w1'")
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w2','Build topic','owner',1)")
        fact = self.add("Metals", "Linked copper rotor", when=20, sources=[{"kind": "path", "ref": "web/app.mjs:120"}])
        other = self.add("Metals", "Local copper bearing", topic="t2", when=10)
        relationship = {"rel": "linked_into", "target_kind": "workspace", "target_id": "w2"}
        self.change("link", fact, 1, **relationship)

        def target_list(actor="owner", **args):
            return self.store.view(actor, "knowledge", {"topic_id": "t2", **args})

        def search(actor="owner", **scope):
            return self.store.view(actor, "search", {"query": "copper", "kinds": ["knowledge"], **scope})["groups"][0]

        first = target_list(limit=1)
        row = self.rows(first)[0]
        self.assertEqual(first["current_count"], 2)
        self.assertEqual(first["in_context_count"], 1)
        self.assertEqual(first["groups"][0]["current_count"], 2)
        self.assertEqual((row["fact_id"], row["workspace_id"], row["fact_revision"]), (fact, "w1", 2))
        self.assertFalse(row["in_context"])
        self.assertEqual(row["linked_from"]["title"], "Good life")
        self.assertEqual(row["sources"][0]["ref"], "web/app.mjs:120")
        self.assertEqual([item["fact_id"] for item in self.rows(target_list(cursor=first["next_cursor"]))], [other])
        self.assertEqual(self.card(fact)["outcome"]["id"], "w1")

        target_hits = search(workspace_id="w2")
        self.assertEqual(target_hits["total"], 2)
        hit = next(hit for hit in target_hits["results"] if hit["id"] == fact)
        self.assertEqual(hit["linked_from"]["id"], "w1")
        all_hits = search(everywhere=True)
        self.assertEqual(all_hits["total"], 2)
        self.assertTrue(all("linked_from" not in hit for hit in all_hits["results"]))
        self.assertEqual(target_list("agent-b")["error"]["code"], "FORBIDDEN")
        self.assertEqual(target_list("other-reader")["current_count"], 1)
        self.assertEqual(search("other-reader", workspace_id="w2")["total"], 1)
        self.assertEqual(self.store.view("other-reader", "knowledge_fact", {"fact_id": fact})["error"]["code"], "FORBIDDEN")

        replacement = self.change("supersede", fact, 2, subject="Metals", words="Improved copper rotor", sources=[])["fact_id"]
        self.assertEqual([row["fact_id"] for row in self.rows(target_list())], [other])
        self.assertEqual(search(workspace_id="w2")["total"], 1)
        self.change("link", replacement, 1, **relationship)
        self.assertEqual(search(workspace_id="w2")["total"], 2)
        self.change("retire", replacement, 2)
        self.assertEqual([row["fact_id"] for row in self.rows(target_list())], [other])
        self.assertEqual(search(workspace_id="w2")["total"], 1)

    def test_unlink_and_source_access_changes_keep_link_signals_private(self):
        self.committed(self.command("workspace.create", {
            "id": "w2", "title": "Build", "team": ["other-reader", "agent-a"],
        }))
        fact = self.add("Metals", "Linked copper rotor")
        relationship = {"rel": "linked_into", "target_kind": "workspace", "target_id": "w2"}

        def checkpoint(actor):
            scope = {"kind": "actor", "id": actor}
            return self.store.view(actor, "changes", {"scope": scope})["checkpoint"]

        def links(actor, cursor):
            view = self.store.view(actor, "changes", {"scope": {"kind": "actor", "id": actor}, "cursor": cursor})
            return [row["resource_id"] for row in view["items"] if row["resource_kind"] == "linked_knowledge"]

        both, target_only = checkpoint("agent-a"), checkpoint("other-reader")
        self.change("link", fact, 1, **relationship)
        self.change("link", fact, 2, linked=False, **relationship)
        self.assertEqual(links("agent-a", both), ["w2", "w2"])
        self.assertEqual(links("other-reader", target_only), [])
        self.change("link", fact, 3, **relationship)
        revision = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "agent-a", "present": False},
                                    {"workspace_id": "w1"}, {"workspace_revision": revision}))
        self.assertEqual(links("agent-a", both), [])
        hits = self.store.view("agent-a", "search", {"query": "copper", "workspace_id": "w2", "kinds": ["knowledge"]})
        self.assertEqual(hits["groups"][0]["total"], 0)

    def test_context_is_shared_and_stays_within_its_byte_limit(self):
        pinned = self.add("Pinned", "Old but pinned", when=0)
        self.change("pin", pinned, 1, pinned=True)
        oversized = self.add("📚" * 500, "🧭" * 500, when=99)
        candidates = [self.add("Subject", "📚" * 250, when=n) for n in range(1, 5)]
        with sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row
            chosen = self.store._knowledge_context(db, "t1")
        included = [row["id"] for row in chosen]
        self.assertEqual(included, [pinned, *reversed(candidates[2:])])
        self.assertNotIn(oversized, included)
        self.assertLessEqual(len(_json(chosen).encode("utf-8")), 3072)
        answer = self.listing()
        self.assertEqual(answer["in_context_count"], 3)
        self.assertCountEqual([row["fact_id"] for row in self.rows(answer) if row["in_context"]], included)
        self.assertTrue(self.card(pinned)["in_context"])
        self.assertFalse(self.card(candidates[0])["in_context"])

    def test_card_provenance_color_sources_and_readable_uses(self):
        source = self.opening["id"]
        private = self.committed(self.command("message.post", {
            "body": "A private source", "whisper": True, "addressees": ["agent-a"],
        }, {"topic_id": "t1"}))["message_id"]
        fact = self.committed(self.command("knowledge.add", {
            "subject": "Metals", "words": "Rotor", "unchecked": "Unverified under load",
            "sources": [{"kind": "message", "ref": source, "label": "Public"},
                        {"kind": "message", "ref": private, "label": "Private"},
                        {"kind": "page", "ref": "absent", "label": "Unknown"},
                        {"kind": "path", "ref": "test.py:4"},
                        {"kind": "url", "ref": "https://example.test/rotor"}],
        }, {"topic_id": "t1"}, actor="agent-a"))["fact_id"]
        self.committed(self.command("outcome.color_set", {"color": "cyan"}, {"workspace_id": "w1"},
                                    {"color_revision": 0}, actor="agent-b"))
        self.committed(self.command("workspace.create", {
            "id": "w2", "title": "Other work", "team": ["agent-a"],
        }))
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w2','Other topic','owner',1)")
        foreign_fact = self.add("Other", "Other outcome fact", topic="t2")
        local_fact = self.add("Metals", "Local fact")
        for revision, target in enumerate((foreign_fact, local_fact), 1):
            self.change("link", fact, revision, actor="agent-a", rel="related", target_kind="fact", target_id=target)
        foreign = self.committed(self.command("message.post", {"body": "Other source"}, {"topic_id": "t2"}))["message_id"]
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO knowledge_uses(fact_id,user_id,message_id,dossier_id,at_ms) VALUES (?,?,?,?,?)",
                           [(fact, "owner", source, source, 5), (fact, "agent-b", None, None, 6),
                            (fact, "agent-a", private, source, 7), (fact, "agent-a", foreign, foreign, 8)])
        self.change("confirm", fact, 3, when=71)
        self.change("mark_wrong", fact, 4, actor="agent-a", when=80)

        card = self.card(fact, actor="agent-b")
        self.assertEqual(card["outcome"]["color"], "cyan")
        self.assertEqual(card["added_by"]["id"], "agent-a")
        self.assertEqual(card["added_by"]["kind"], "agent")
        self.assertEqual(card["unchecked"], "Unverified under load")
        self.assertEqual((card["validation_status"], card["confirmed_by"], card["confirmed_ms"],
                          card["wrong_by"], card["wrong_ms"]), ("disputed", "owner", 71, "agent-a", 80))
        self.assertEqual(card["confirmed_actor"]["kind"], "human")
        self.assertEqual(card["wrong_actor"]["kind"], "agent")
        self.assertEqual([item["ref"] for item in card["sources"]], [source, "test.py:4", "https://example.test/rotor"])
        self.assertEqual([item["user_id"] for item in card["used_by"]], ["agent-b", "owner"])
        self.assertEqual([item["fact_id"] for item in card["related"]], [local_fact])
        self.assertEqual(card["who_reads"], "Everyone on " + card["outcome"]["title"] + ", including its agents")
        self.assertEqual([row["user_id"] for row in self.card(fact)["used_by"]], ["agent-a", "agent-b", "owner"])

    def test_large_groups_keep_the_reply_bounded_and_cursor_complete(self):
        fact_ids = [f"k-large-{i:03}" for i in range(30)]
        subjects = [(str(i) + "📚" * 495) for i in range(len(fact_ids))]
        with sqlite3.connect(self.path) as db:
            db.executemany(
                "INSERT INTO knowledge_facts(id,workspace_id,topic_id,subject,words,author_id,created_ms) "
                "VALUES (?,'w1','t1',?,?,'owner',20)", zip(fact_ids, subjects, ["📚" * 500] * len(fact_ids)))
            db.execute("UPDATE workspaces SET title=? WHERE id='w1'", ("📚" * 600,))

        returned = []
        cursor = None
        while True:
            answer = self.listing(limit=100, **({"cursor": cursor} if cursor else {}))
            self.assertEqual(answer["current_count"], len(fact_ids))
            self.assertTrue(answer["outcome"]["title_truncated"])
            self.assertLessEqual(len(_json(answer).encode("utf-8")), LIMITS["summary_utf8_bytes"])
            self.assertTrue(all(group["current_count"] == 1 for group in answer["groups"]))
            returned.extend(row["fact_id"] for row in self.rows(answer))
            cursor = answer["next_cursor"]
            if not cursor:
                break
        self.assertEqual(returned, fact_ids)

    def test_shared_file_source_opens_and_survives_a_carrier_move(self):
        self.ready()
        self.other_topic()
        fact = self.committed(self.command("knowledge.add", {
            "subject": "Files", "words": "A shared document", "sources": [{"kind": "file", "ref": "media-one"}],
        }, {"topic_id": "t1"}))["fact_id"]
        self.assertEqual(self.card(fact)["sources"], [{"kind": "file", "ref": "media-one", "label": ""}])
        self.assertEqual(self.card(fact, "agent-b")["sources"], [])
        carrier = self.carrier()

        source = self.rows(self.listing(actor="agent-b"))[0]["sources"][0]
        self.assertEqual(source["source_ref"], {"kind": "message", "id": carrier})
        self.assertEqual(self.store.view("agent-b", "media", {
            "media_id": source["ref"], "source_ref": source["source_ref"],
        })["state"], "ready")
        self.committed(self.command("stack.move", {"topic_id": "second"}, {"message_id": carrier},
                                    {"source_topic_id": "t1", "move_revision": 0}))
        self.assertEqual(self.card(fact, "agent-b")["sources"], [source])
        self.assertEqual(self.card(fact)["sources"], [source], "its uploader gets the carrying message too")
        approved = media_removal.plan(self.store, "owner", {"media_ids": ["media-one"]})
        media_removal.remove(self.store, "owner", dict(approved, operation_id="remove-knowledge-source"))
        self.assertEqual(self.card(fact, "agent-b")["sources"], [])
        self.assertEqual(self.card(fact)["sources"], [])

    def test_large_card_preserves_full_source_refs_across_bounded_pages(self):
        sources = [{"kind": "path", "ref": f"{i:02d}-" + "r" * 4080 + ":1", "label": "📚" * 500}
                   for i in range(32)]
        fact = self.committed(self.command("knowledge.add", {
            "subject": "Sources", "words": "A fact with long references", "sources": sources,
        }, {"topic_id": "t1"}))["fact_id"]

        refs, offset, pages = [], 0, 0
        while offset is not None:
            answer = self.store.view("owner", "knowledge_fact", {"fact_id": fact, "source_offset": offset})
            self.assertNotIn("error", answer, answer)
            self.assertLessEqual(len(_json(answer).encode("utf-8")), LIMITS["summary_utf8_bytes"])
            card = answer["fact"]
            self.assertTrue(card["sources"])
            refs.extend(card["sources"])
            pages += 1
            offset = card["next_source_offset"]
            self.assertLessEqual(pages, len(sources))
        self.assertGreater(pages, 1)
        self.assertEqual(refs, sources)

    def test_outcome_access_is_required_for_both_views_and_cursors_are_checked(self):
        fact = self.add("Metals", "Rotor")
        self.participation("other-reader", True)
        self.assertIn("topic", self.store.view("other-reader", "topic", {"topic_id": "t1"}))
        for actor in ("other-reader", "outsider"):
            self.assertEqual(self.store.view(actor, "knowledge", {"topic_id": "t1"})["error"]["code"], "FORBIDDEN")
            denied = self.store.view(actor, "knowledge_fact", {"fact_id": fact})
            missing = self.store.view(actor, "knowledge_fact", {"fact_id": "missing"})
            self.assertEqual(denied["error"], missing["error"])
        for cursor in ("retired:1:id", "current:-1:id", "wrong:9223372036854775808:id", [], "wrong:12:"):
            self.assertEqual(self.store.view("owner", "knowledge", {"topic_id": "t1", "cursor": cursor})
                             ["error"]["code"], "INVALID_ARGUMENT", cursor)
        for offset in (-1, True, "2", 32):
            self.assertEqual(self.store.view("owner", "knowledge_fact", {"fact_id": fact, "source_offset": offset})
                             ["error"]["code"], "INVALID_ARGUMENT", offset)

    def test_topic_changes_signal_knowledge_to_outcome_readers_only(self):
        self.participation("other-reader", True)
        scope = {"kind": "topic", "id": "t1"}
        readers = ("owner", "agent-a", "other-reader")
        checkpoints = {actor: self.store.view(actor, "changes", {"scope": scope})["checkpoint"] for actor in readers}
        fact = self.add("Metals", "First rotor")
        self.change("supersede", fact, 1, subject="Metals", words="Second rotor", sources=[])
        for actor in readers:
            cursor = checkpoints[actor]
            keys = []
            while True:
                page = self.store.view(actor, "changes", {
                    "scope": scope, "cursor": cursor, "limit": 1, "topic_knowledge": True,
                })
                self.assertNotIn("error", page, page)
                keys.extend(item for item in page["items"] if item["resource_kind"] == "topic_knowledge")
                if not page["has_more"]:
                    break
                cursor = page["continuation"]
            self.assertEqual([item["resource_id"] for item in keys], [] if actor == "other-reader" else ["t1", "t1"])
            self.assertNotIn(fact, _json(keys))
        self.assertEqual(self.store.view("other-reader", "changes", {
            "scope": {"kind": "topic_knowledge", "id": "t1"},
        })["error"]["code"], "INVALID_ARGUMENT")
        old_client = self.store.view("owner", "changes", {"scope": scope, "cursor": checkpoints["owner"]})
        self.assertFalse(any(item["resource_kind"] == "topic_knowledge" for item in old_client["items"]))
