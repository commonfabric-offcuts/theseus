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
        for field, value in (("_snapshots", OrderedDict()), ("_large_snapshot", None)):
            isolated = patch.object(exchanges, field, value)
            isolated.start()
            self.addCleanup(isolated.stop)

    def replies(self, count):
        # A private reply between public ones puts two readers on opposite
        # sides of the page boundary, with the same preview and attention IDs.
        ids = ["reply-%d" % n for n in range(count)]
        # Reply 2 is a child of reply 0, so traversal order differs from seq.
        parents = [self.root] * count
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

    def test_member_listing_seeks_messages_by_id(self):
        self.replies(5)
        queries = []
        self.db.set_trace_callback(queries.append)
        try:
            exchanges._dossier(self.store, self.db, "owner", self.topic, self.root)
        finally:
            self.db.set_trace_callback(None)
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
