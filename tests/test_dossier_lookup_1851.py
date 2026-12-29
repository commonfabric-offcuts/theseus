from __future__ import annotations

from collections import OrderedDict
from unittest.mock import patch

from aim_next import dossier_exchanges as exchanges
from aim_next.store import _connect
from reader_fixture import ReaderCase


class DossierLookup(ReaderCase):
    def setUp(self):
        super().setUp()
        self.participation("other-reader", True)
        self.root = self.opening["id"]
        self.topic = {"id": "t1"}
        self.db, _ = _connect(self.path, write=True)
        self.addCleanup(self.db.close)
        self.db.execute("BEGIN")
        for field, value in (("_snapshots", OrderedDict()), ("_large_snapshot", None),
                             ("_oversized_feeds", OrderedDict())):
            isolated = patch.object(exchanges, field, value, create=True)
            isolated.start()
            self.addCleanup(isolated.stop)

    def replies(self, count, *, root=None, prefix="reply"):
        # A private reply between public ones puts two readers on opposite
        # sides of the page boundary, with the same preview and attention IDs.
        ids = ["%s-%d" % (prefix, n) for n in range(count)]
        # Reply 2 is a child of reply 0, so traversal order differs from seq.
        parents = [root or self.root] * count
        parents[2] = ids[0]
        self.db.executemany(
            "INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,"
            "reply_to,operation_id,private_to,sent_ms) "
            "VALUES (?,'t1','agent-a','Reply','[]','[]',?,?,?,?,1)",
            [(mid, '["owner"]' if n == 3 else '[]', parents[n], mid, "owner" if n == 3 else None)
             for n, mid in enumerate(ids)],
        )
        self.db.executemany(
            "INSERT INTO message_exchanges(message_id,actor_id,label,label_key,revision,at_ms) "
            "VALUES (?,'agent-a',?,?,1,1)",
            [(ids[0], "First", "first"), (ids[1], "Second", "second")],
        )
        return ids

    def traced(self, operation, *args, **kwargs):
        queries = []
        self.db.set_trace_callback(queries.append)
        try:
            return operation(*args, **kwargs), queries
        finally:
            self.db.set_trace_callback(None)

    def test_member_listing_seeks_messages_by_id(self):
        self.replies(5)
        _, queries = self.traced(exchanges._dossier, self.store, self.db, "owner", self.topic, self.root)
        listing, = [q for q in queries if "author.kind AS author_kind" in q]
        plan = [row[3] for row in self.db.execute("EXPLAIN QUERY PLAN " + listing)]
        self.assertFalse(any(step.split()[:2] == ["SCAN", "m"] for step in plan), plan)
        self.assertIn("SCAN members", plan)
        # The recursive join arm also seeks m. Check the outer listing specifically.
        listing_steps = plan[plan.index("SCAN members") + 1:]
        self.assertIn("SEARCH m USING INDEX sqlite_autoindex_messages_1 (id=?)", listing_steps)

    def check_boundary(self, limit):
        ids = self.replies(limit)
        preview = [self.root, ids[-1], ids[-2]]
        attention = {ids[0]}
        for actor, visible in (("owner", ids), ("other-reader", ids[:3] + ids[4:])):
            with self.subTest(actor=actor, replies=len(visible)):
                args = self.store, self.db, actor, self.topic
                cold = exchanges.feed_layouts(*args, [self.root], preview, attention, limit)
                snapshot = exchanges._dossier(*args, self.root)
                self.assertEqual([mid for _, mid in snapshot[0]], visible)
                warm = exchanges.feed_layouts(*args, [self.root], preview, attention, limit)
                self.assertEqual(cold, warm)
                self.assertIs(snapshot, exchanges._dossier(*args, self.root))
                if len(visible) == limit:
                    self.assertEqual(cold, {})
                else:
                    extras, projection = cold[self.root]
                    self.assertEqual(extras, list(reversed(visible[:-2])))
                    self.assertEqual(projection, list(snapshot[1:]))

    def test_opening_with_31_or_32_replies(self):
        self.check_boundary(32)

    def test_feed_with_99_or_100_replies(self):
        self.check_boundary(100)

    def check_feed_reads(self, count):
        ids = self.replies(count)
        for actor, visible in (("owner", ids), ("other-reader", ids[:3] + ids[4:])):
            with self.subTest(actor=actor, replies=len(visible)):
                args = self.store, self.db, actor, self.topic
                feed = *args, [self.root], [self.root, ids[-1], ids[-2]], {ids[0]}, 100
                cold, queries = self.traced(exchanges.feed_layouts, *feed)
                self.assertEqual(self.root in cold, len(visible) < 100)
                listings = [q for q in queries if "author.kind AS author_kind" in q]
                self.assertEqual(len(listings), int(len(visible) < 100))
                probes = [q for q in queries if "FROM members LIMIT 101" in q]
                self.assertEqual(len(probes), 1)

                repeat, queries = self.traced(exchanges.feed_layouts, *feed)
                self.assertEqual(repeat, cold)
                self.assertFalse(any("FROM members LIMIT" in q or "author.kind AS author_kind" in q
                                     for q in queries))

                # An explicit page still needs the full projection. This warms
                # the separate large snapshot even when the feed skipped it.
                (page, projection, _), queries = self.traced(
                    exchanges.page, *args, self.root, None, 100, layout=True)
                self.assertEqual(page, [self.root] + list(reversed(visible[-99:])))
                self.assertEqual(list(projection[0]), visible)
                self.assertFalse(any("FROM members LIMIT" in q for q in queries))
                warm, queries = self.traced(exchanges.feed_layouts, *feed)
                self.assertEqual(warm, cold)
                self.assertFalse(any("FROM members LIMIT" in q or "author.kind AS author_kind" in q
                                     for q in queries))

    def test_feed_reads_99_and_100_visible_replies(self):
        self.check_feed_reads(100)

    def test_feed_reads_100_and_101_visible_replies(self):
        self.check_feed_reads(101)

    def test_unsend_returns_oversized_dossier_to_feed(self):
        ids = self.replies(100)
        feed = (self.store, self.db, "owner", self.topic, [self.root],
                [self.root, ids[-1], ids[-2]], {ids[0]}, 100)
        self.assertEqual(exchanges.feed_layouts(*feed), {})
        self.db.execute(
            "INSERT INTO message_removals(message_id,kind,by,at_ms,operation_id) "
            "VALUES (?,'unsent','agent-a',2,'remove')", (ids[-3],))
        self.store._advance_commit_seq(self.db)
        self.assertEqual(exchanges.feed_layouts(*feed)[self.root][0], list(reversed(ids[:-3])))

    def test_skipped_dossier_leaves_room_for_another_roots_extra_row(self):
        ids = self.replies(100)
        self.db.execute(
            "INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id,sent_ms) "
            "VALUES ('other','t1','owner','Other','[]','[]','[]','other',1)")
        other = self.replies(4, root="other", prefix="extra")
        preview = [self.root, ids[-1], ids[-2], "other", other[-1], other[-2]]
        attention = {ids[0], other[1]}
        for limit in (32, 100):
            layouts = exchanges.feed_layouts(self.store, self.db, "owner", self.topic,
                                             [self.root, "other"], preview, attention, limit)
            self.assertEqual(list(layouts), ["other"])
            self.assertEqual(layouts["other"][0], [other[1], other[0]])
