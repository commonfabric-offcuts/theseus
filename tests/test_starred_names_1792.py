"""Dossier names on a page of the reader's starred messages."""

from unittest import mock

from aim_next import store as store_module
from test_stacks import StackCase


class StarredNames(StackCase):
    def traced(self, name, args, actor="owner"):
        original, statements = store_module._connect, []

        def connect(*args, **kwargs):
            db, settings = original(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db, settings

        with mock.patch.object(store_module, "_connect", connect):
            page = self.store.view(actor, name, args)
        lookups = [sql for sql in statements if "SELECT a.* FROM" in sql and "message_acts a" in sql]
        return page, lookups

    def test_one_lookup_per_page_for_distinct_roots_excluding_the_extra_cursor_row(self):
        older, first, second, third, fourth = roots = [
            self.post(f"Dossier {n}", actor="owner") for n in range(5)]
        for root in roots:
            self.committed(self.star(root))
        self.committed(self.name(older, "Next page"))
        self.committed(self.name(first, "Old title"))
        self.committed(self.name(first, "New title", revision=1))
        self.committed(self.name(second, "Temporary"))
        self.committed(self.name(second, "", revision=1))
        reply = self.post("Also starred", reply_to=first,
                          reply_without_quote="This reply shares its dossier's name.")
        self.committed(self.star(reply))

        page, queries = self.traced("stars", {"topic_id": "t1", "limit": 5})
        self.assertEqual([(s["message_id"], s["dossier"]["id"], s["dossier"]["name"]) for s in page["items"]],
                         [(reply, first, "New title"), (fourth, fourth, ""), (third, third, ""),
                          (second, second, ""), (first, first, "New title")])
        self.assertEqual(len(queries), 1, queries)
        self.assertNotIn(older, queries[0])
        self.assertNotIn(reply, queries[0])
        for root in roots[1:]:
            self.assertEqual(queries[0].count(root), 1, queries)
        outline, queries = self.traced("outline_star_pages", {"topic_ids": ["missing", "t1"]})
        denied, visible = outline["items"]
        self.assertEqual(denied["error"]["code"], "FORBIDDEN")
        self.assertEqual(visible["stars"], page)
        self.assertEqual(len(queries), 1, queries)
        more, queries = self.traced("stars", {"topic_id": "t1", "cursor": page["next_cursor"]})
        self.assertEqual([s["dossier"]["name"] for s in more["items"]], ["Next page"])
        self.assertIsNone(more["next_cursor"])
        self.assertEqual(len(queries), 1, queries)

    def test_no_name_reads_for_unscoped_empty_or_forbidden_pages(self):
        root = self.post("Only my star", actor="owner")
        self.committed(self.name(root, "A private list"))
        self.committed(self.star(root))
        unscoped, queries = self.traced("stars", {})
        self.assertNotIn("dossier", unscoped["items"][0])
        self.assertEqual(queries, [])
        empty, queries = self.traced("stars", {"topic_id": "t1"}, actor="agent-a")
        self.assertEqual(empty["items"], [])
        self.assertEqual(queries, [])
        denied, queries = self.traced("stars", {"topic_id": "t1"}, actor="outsider")
        self.assertEqual(denied["error"]["code"], "FORBIDDEN")
        self.assertEqual(queries, [])

    def test_a_starred_reply_follows_its_unstarred_root_through_join_and_split(self):
        root = self.post("Original", actor="owner")
        other = self.post("Destination", actor="owner")
        reply = self.post("Child", reply_to=root, reply_without_quote="Group this reply under its parent.")
        self.committed(self.star(reply))
        self.committed(self.name(other, "Shared name"))

        def dossier():
            page = self.store.view("owner", "stars", {"topic_id": "t1"})
            item, = page["items"]
            return item["dossier"]["id"], item["dossier"]["name"]

        self.assertEqual(dossier(), (root, ""))
        self.committed(self.join(root, other))
        self.assertEqual(dossier(), (other, "Shared name"))
        self.committed(self.join(root, None, revision=1))
        self.assertEqual(dossier(), (root, ""))
