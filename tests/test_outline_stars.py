from __future__ import annotations

import unittest
from test_stacks import StackCase


class OutlineStars(StackCase):
    def scoped(self, actor="owner", **args):
        return self.store.view(actor, "stars", dict(topic_id="t1", **args))

    def test_titles_follow_real_roots_names_and_live_star_order(self):
        first = self.post("**First words**\n\nMore words")
        second = self.post("Second words")
        reply = self.post("A reply", reply_to=first)
        self.committed(self.star(first))
        self.committed(self.star(second))
        self.committed(self.star(reply))
        self.committed(self.name(first, "Equal names"))
        page = self.scoped(limit=2)
        self.assertNotIn("error", page, page)
        self.assertEqual([r["message_id"] for r in page["items"]], [reply, second])
        self.assertEqual([r["dossier"]["id"] for r in page["items"]], [first, second])
        self.assertEqual(page["items"][0]["dossier"]["name"], "Equal names")
        next_page = self.scoped(limit=2, cursor=page["next_cursor"])
        self.assertEqual([r["dossier"]["id"] for r in next_page["items"]], [first])
        self.committed(self.name(first, "", revision=1))
        self.assertEqual(self.scoped()["items"][0]["dossier"]["body"], "**First words**\n\nMore words")
        self.assertEqual(self.scoped()["items"][0]["dossier"]["name"], "")
        self.committed(self.star(reply, False, revision=1))
        self.assertEqual(self.scoped()["items"][0]["message_id"], second)
        self.committed(self.join(second, first))
        self.assertEqual({r["dossier"]["id"] for r in self.scoped()["items"]}, {first})

    def test_scoped_reads_do_not_expose_another_actor_or_private_note(self):
        first = self.post("Public title")
        self.committed(self.star(first))
        self.assertNotIn("error", self.scoped())
        self.assertEqual(self.scoped(actor="agent-a")["items"], [])
        self.assertEqual(self.scoped(actor="outsider")["error"]["code"], "FORBIDDEN")
        dossier = self.scoped()["items"][0]["dossier"]
        self.assertEqual(set(dossier), {"id", "name", "body", "attachments", "removal", "withheld", "unread", "oldest_unread"})
        self.assertIsNone(dossier["removal"])
        self.assertIs(dossier["withheld"], False)
        self.assertNotIn("dossier", self.store.view("owner", "stars", {})["items"][0], "existing unscoped shape is unchanged")

    def test_whispers_private_notes_and_membership_are_checked_at_each_read(self):
        root = self.post("Public root")
        secret = self.post("Private title", actor="owner", addressees=["agent-a"], whisper=True)
        self.committed(self.star(root, actor="agent-b"))
        self.committed(self.star(secret, actor="owner"))
        self.committed(self.command("note.save", {"source_ref": {"kind": "message", "id": root}, "body": "PRIVATE NOTE SENTINEL"},
                                    target={"note_id": "outline-private-note"}, expected={"note_revision": 0}))
        answer = self.scoped(actor="agent-b")
        self.assertNotIn("error", answer, answer)
        self.assertEqual([r["dossier"]["id"] for r in answer["items"]], [root])
        self.assertNotIn("PRIVATE NOTE SENTINEL", str(answer))
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "agent-b", "present": False},
                                    target={"workspace_id": "w1"}, expected={"workspace_revision": version}))
        self.assertEqual(self.scoped(actor="agent-b")["error"]["code"], "FORBIDDEN")
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("outcome.end_set", {"state": "completed"}, target={"workspace_id": "w1"}, expected={"workspace_revision": version}))
        self.assertEqual(self.scoped()["items"][0]["dossier"]["id"], secret, "read-only outcomes keep the reader's titles readable")

    def test_scoped_empty_and_denied_topic_have_no_fallback_to_other_topics(self):
        self.assertEqual(self.scoped()["items"], [])
        root = self.post("Only in t1")
        self.committed(self.star(root))
        denied = self.store.view("owner", "stars", {"topic_id": "missing"})
        self.assertEqual(denied["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.scoped(limit=0)["error"]["code"], "INVALID_ARGUMENT")

    def test_outline_first_pages_reuse_exact_scoped_cursors_and_fence_each_topic(self):
        roots = [self.post(f"Batch dossier {index}") for index in range(6)]
        for root in roots:
            self.committed(self.star(root))
        for index in range(6):
            target = {"item_id": f"batch-memory-{index}", "owner_scope": {"kind": "topic", "id": "t1"}}
            self.committed(self.command("memory.create", {"title": f"Page {index}", "body": "Notebook words",
                                                         "attachments": [], "references": []},
                                        target=target, expected={"item_revision": 0}))
            self.committed(self.command("memory.star", {"starred": True},
                                        target={"item_id": target["item_id"]}, expected={"star_revision": 0}))
        answer = self.store.view("owner", "outline_star_pages", {"topic_ids": ["missing", "t1"]})
        missing, topic = answer["items"]
        self.assertEqual(missing["topic_id"], "missing")
        self.assertEqual(set(missing), {"topic_id", "error"})
        self.assertEqual(missing["error"]["code"], "FORBIDDEN")
        self.assertEqual(topic["stars"], self.scoped(limit=5))
        self.assertEqual(topic["memory_stars"], self.store.view("owner", "memory_stars", {"topic_id": "t1", "limit": 5}))
        self.assertEqual(answer["next_cursor"], None)
        self.assertEqual(self.scoped(cursor=topic["stars"]["next_cursor"])["items"][0]["dossier"]["id"], roots[0])
        memory = self.store.view("owner", "memory_stars", {"topic_id": "t1", "cursor": topic["memory_stars"]["next_cursor"]})
        self.assertEqual([item["item_id"] for item in memory["items"]], ["batch-memory-0"])
        self.assertEqual(self.store.view("owner", "outline_star_pages", {"topic_ids": ["t1", "t1"]})["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.store.view("outsider", "outline_star_pages", {"topic_ids": ["t1"]})["items"][0]["error"]["code"], "FORBIDDEN")

    def test_dossier_landing_keeps_root_and_scopes_members_before_limiting(self):
        root = self.post("Old dossier root")
        first = self.post("First reply", reply_to=root)
        self.post("An unrelated dossier")
        joined = self.post("A joined dossier")
        self.committed(self.join(joined, root))
        self.post("Private reply", actor="owner", addressees=["agent-a"], whisper=True, reply_to=root)
        newest = self.post("Newest public reply", reply_to=root)
        args = {"topic_id": "t1", "dossier_id": root}
        full = self.store.view("agent-b", "topic_messages", args)
        self.assertNotIn("error", full, full)
        self.assertEqual([row["id"] for row in full["items"]], [root, first, joined, newest])
        limited = self.store.view("agent-b", "topic_messages", dict(args, limit=2))
        self.assertEqual([row["id"] for row in limited["items"]], [root, newest])
        self.assertIsNotNone(limited["next_cursor"])
        self.assertEqual(self.store.view("outsider", "topic_messages", args)["error"]["code"], "FORBIDDEN")
        earlier = self.store.view("agent-b", "topic_messages", dict(args, cursor=limited["next_cursor"]))
        self.assertEqual([row["id"] for row in earlier["items"]], [first, joined])
        self.assertIsNone(earlier["next_cursor"])
        for wrong in (dict(args, dossier_id=first), dict(args, cursor=True)):
            self.assertEqual(self.store.view("agent-b", "topic_messages", wrong)["error"]["code"], "INVALID_ARGUMENT")


    def test_notebook_continuation_confirms_readable_outcome_even_when_empty(self):
        workspace = {"workspace_id": "w1"}
        conversation = self.store.view("owner", "conversation", workspace)["conversation"]["topic_id"]
        version = self.store.view("owner", "workspace", workspace)["workspace"]["version"]
        answer = self.store.view("owner", "memory_stars", {"topic_id": conversation, "cursor": 1})
        self.assertEqual(answer["items"], [])
        self.assertEqual(answer["outcome_notebook_id"], "w1")
        transfer = self.committed(self.command("workspace.owner_set", {"owner_id": "agent-b"}, workspace,
                                               {"workspace_revision": version}))
        self.committed(self.command("workspace.member_set", {"actor_id": "owner", "present": False}, workspace,
                                    {"workspace_revision": transfer["version"]}, actor="agent-b"))
        answer = self.store.view("owner", "memory_stars", {"topic_id": conversation, "cursor": 1})
        self.assertEqual(answer["items"], [])
        self.assertNotIn("outcome_notebook_id", answer)


if __name__ == "__main__":
    unittest.main()
