from __future__ import annotations

from unittest import mock

from aim_next import source_item_covers
from test_source_item_covers import Fixture


class MetWaitCountCase(Fixture):
    def wait(self, text):
        return {"text": text, "default": "Keep the current plan"}

    def counts(self, actor="owner"):
        with mock.patch.object(source_item_covers, "project", side_effect=AssertionError("count reads project no covers")):
            workspace = self.store.view(actor, "workspace_counts", {"workspace_ids": ["w1"]})["items"][0]["cover_waiting"]
            listed = next(row for row in self.store.view(actor, "workspaces", {})["items"]
                          if row["id"] == "w1")["cover_waiting"]
            topic = next(row for row in self.store.view(actor, "workspace_topics", {"workspace_id": "w1"})["items"]
                         if row["id"] == "t1")["cover_waiting"]
        return workspace, listed, topic

    def assert_count(self, count, actor="owner"):
        self.assertEqual(self.counts(actor), (count,) * 3)

    def actual_release(self, *numbers):
        record = {"release": 1, "commit": "4" * 40, "deployed_at": "2026-11-06T05:28:35-08:00",
                  "items": list(numbers), "source": "backfill"}
        self.assertTrue(self.store.record_release(record)["recorded"])

    def test_all_met_changes_one_card_count_and_reverse_restores_it(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("Wait for work")
        linked_member = self.post("Linked source under the cover", reply_to=root)
        first = self.file("Rollout one", linked_member)
        second = self.file("Rollout two", root)
        unrelated = self.post("Independent owner wait")
        self.cover(unrelated, waiting=[self.wait("Review labels")])
        self.cover(root, waiting=[self.wait(f"Waits on item:{first}."), self.wait(f"Waits on item:{second}.")])
        revision = self.shown(root)["cover_revision"]
        self.assert_count(2)
        self.actual_release(first, second)
        self.assertTrue(all(wait["met"] for wait in self.shown(root)["cover"]["waiting"]))
        self.assert_count(1)
        self.assert_count(0, "agent-b")
        self.assertEqual(self.shown(root)["cover_revision"], revision)

        self.committed(self.on(ships_in_releases=False))
        self.assertTrue(all("met" not in wait for wait in self.shown(root)["cover"]["waiting"]))
        self.assert_count(2)
        self.committed(self.on(ships_in_releases=True))
        self.assert_count(1)
        self.assertEqual(self.shown(root)["cover_revision"], revision)

    def test_cover_write_uses_current_projection_and_keeps_explicit_ask(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("Wait under the opening")
        live = self.file("Shipped", root)
        self.actual_release(live)
        met = self.wait(f"Waits on item:{live}.")
        self.cover(root, waiting=[met, self.wait("Review instructions")])
        self.assert_count(1)
        self.cover(root, waiting=[met])
        self.assert_count(0)

        current = self.shown(root)
        ask = self.post("Does the result answer the request?", actor="agent-a", reply_to=root,
                        intent="ask", addressees=["owner"], ask_wait={
                            "root_id": root, "cover_revision": current["cover_revision"], "questions": [{
                                "actor_id": "owner", "text": f"Did item:{live} answer the request?",
                                "options": [], "default": None, "reason": "This is an explicit human question.",
                            }],
                        })
        self.assert_count(1)
        topic = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]
        self.assertEqual(topic["asks"][0]["message_id"], ask)
        self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": ask}, {"thumb_revision": 0}))
        self.assert_count(0)

    def test_membership_and_owner_change_use_current_reader_permissions(self):
        root = self.post("Depends on a destination outside this outcome")
        destination = "private-wait-count"
        target = {"workspace_id": destination}
        self.committed(self.command("workspace.create", {"id": destination, "team": ["agent-a"], "title": "Private destination"},
                                    actor="agent-a"))
        self.committed(self.command("pipeline.configure", {"enabled": True, "ships_in_releases": True}, target,
                                    {"pipeline_revision": 0}, actor="agent-a"))
        number = self.committed(self.command("pipeline.item_add", {
            "title": "Private dependency", "sources": [{"message_id": root}],
        }, target, actor="agent-a"))["number"]
        self.cover(root, waiting=[self.wait(f"Waits on item:{number}.")])
        self.actual_release(number)
        self.assert_count(1)
        self.assertNotIn("met", self.shown(root)["cover"]["waiting"][0])
        self.assert_count(0, "agent-a")

        for present in (True, False):
            revision = self.store.view("agent-a", "workspace", target)["workspace"]["version"]
            self.committed(self.command("workspace.member_set", {"actor_id": "owner", "present": present}, target,
                                        {"workspace_revision": revision}, actor="agent-a"))
            self.assert_count(0 if present else 1)
            self.assertEqual(self.shown(root)["cover"]["waiting"][0].get("met", False), present)

        source = {"workspace_id": "w1"}
        revision = self.store.view("owner", "workspace", source)["workspace"]["version"]
        self.committed(self.command("workspace.owner_set", {"owner_id": "agent-a"}, source, {"workspace_revision": revision}))
        self.assert_count(0, "agent-a")
        self.assert_count(0)

    def test_join_and_split_recalculate_both_source_roots(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("A pending wait in one dossier")
        other = self.post("Source in a separate dossier")
        number = self.file("Already shipped", other)
        self.cover(root, waiting=[self.wait(f"Waits on item:{number}.")])
        self.actual_release(number)
        self.assert_count(1)
        self.committed(self.command("stack.join", {"into": root}, {"message_id": other}, {"join_revision": 0}))
        self.assertTrue(self.shown(root)["cover"]["waiting"][0]["met"])
        self.assert_count(0)
        self.committed(self.command("stack.join", {"into": None}, {"message_id": other}, {"join_revision": 1}))
        self.assertNotIn("met", self.shown(root)["cover"]["waiting"][0])
        self.assert_count(1)

    def test_first_release_indexes_and_refreshes_preexisting_met_waits(self):
        shipping = {"workspace_id": "rollout-shipping-442"}
        self.committed(self.command("workspace.create", {
            "id": shipping["workspace_id"], "title": "Separate shipping outcome", "team": ["agent-b"],
        }))
        self.committed(self.command("pipeline.configure", {"enabled": True, "ships_in_releases": True}, shipping,
                                    {"pipeline_revision": 0}))

        first = self.post("First saved cover from the previous release")
        second = self.post("Second saved cover from the previous release")
        self.topic("keeps-ask-442")
        mixed = self.post("A saved wait beside an open Ask", topic="keeps-ask-442")
        self.topic("overlap-442")
        overlap = self.post("A saved wait in a topic already refreshed by this release", topic="overlap-442")
        release_source = self.post("Separate dossier participating in the current release", topic="overlap-442")
        number = self.committed(self.command("pipeline.item_add", {
            "title": "Already shipped", "sources": [{"message_id": root} for root in (first, second, mixed, overlap)],
        }, shipping))["number"]
        next_item = self.committed(self.command("pipeline.item_add", {
            "title": "Ships in the next record", "sources": [{"message_id": release_source}],
        }, shipping))["number"]
        for root in (first, second, mixed, overlap):
            self.cover(root, waiting=[self.wait(f"Waits on item:{number}.")])
        current = self.shown(mixed)
        self.post("Is the description clear?", actor="agent-a", topic="keeps-ask-442", reply_to=mixed,
                  intent="ask", addressees=["owner"], ask_wait={
                      "root_id": mixed, "cover_revision": current["cover_revision"], "questions": [{
                          "actor_id": "owner", "text": "Review the description?", "options": [],
                          "default": None, "reason": "The Ask needs a person's answer.",
                      }],
                  })

        with mock.patch.object(self.store, "_index_met_owner"), mock.patch.object(self.store, "_initialize_met_wait_counts"):
            self.actual_release(number)
        self.assertTrue(self.shown(first)["cover"]["waiting"][0]["met"])
        self.assertEqual(self.counts(), (4, 4, 2), "open outline and topic rows before the first new release")
        before = self.sql("SELECT * FROM message_acts WHERE message_id IN (?,?,?,?)", (first, second, mixed, overlap))

        scopes = {actor: {"kind": "actor", "id": actor} for actor in ("owner", "agent-b")}
        checkpoints = {actor: self.store.view(actor, "changes", {"scope": scope})["checkpoint"]
                       for actor, scope in scopes.items()}
        record = {"release": 2, "commit": "5" * 40, "deployed_at": "2026-11-06T05:51:35-08:00",
                  "items": [next_item], "source": "backfill"}
        self.assertTrue(self.store.record_release(record)["recorded"])
        self.assertEqual(self.counts(), (1, 1, 0), "the other outcome retains only its explicit Ask")
        self.assertEqual(self.sql("SELECT * FROM message_acts WHERE message_id IN (?,?,?,?)", (first, second, mixed, overlap)), before)

        changes = {}
        for actor, scope in scopes.items():
            items = self.store.view(actor, "changes", {"scope": scope, "cursor": checkpoints[actor]})["items"]
            changes[actor] = [item["resource_id"] for item in items if item["resource_kind"] == "source_cover"]
        self.assertEqual(changes, {"owner": ["overlap-442", "t1"], "agent-b": ["overlap-442"]},
                         "reuse the normal release refresh for one topic and send one owner-only refresh for the other")

    def test_done_reindexes_only_the_affected_source_dossier(self):
        source = self.post("Work waiting for Done")
        member = self.post("Relevant source in that dossier", reply_to=source)
        unrelated = self.post("Unrelated wait in the same topic")
        linked = self.file("Finish this work", member)
        other = self.file("Still waiting", unrelated)
        self.cover(source, waiting=[self.wait(f"Waits on item:{linked}.")])
        self.cover(unrelated, waiting=[self.wait(f"Waits on item:{other}.")])
        piece = self.start(linked)
        self.assert_count(2)
        with mock.patch.object(self.store, "_index_met_owner", wraps=self.store._index_met_owner) as reindex:
            self.committed(self.command("pipeline.piece_finish", {}, {"piece_id": piece}))
            self.assertEqual([call.args[1] for call in reindex.call_args_list], [source])
        self.assert_count(1)
        self.assertEqual(self.shown(source)["cover"]["items"][0]["state"], "Done")

    def test_bulk_transition_resolves_sources_once_for_the_owner_topic(self):
        self.committed(self.on(ships_in_releases=True))
        numbers = []
        for index in range(5):
            root = self.post(f"Independent dependency {index}")
            number = self.file("Already shipped", root)
            numbers.append(number)
            self.cover(root, waiting=[self.wait(f"Waits on item:{number}.")])
        self.actual_release(*numbers)
        self.assert_count(0)
        with mock.patch.object(source_item_covers, "_source_rows", wraps=source_item_covers._source_rows) as sources:
            self.committed(self.on(ships_in_releases=False))
            self.assertEqual([(call.args[1], call.args[2]) for call in sources.call_args_list], [("owner", "t1")])
        self.assert_count(5)
