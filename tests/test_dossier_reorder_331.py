from __future__ import annotations

import sqlite3
from unittest.mock import patch

from aim_next import dossier_order
from aim_next.contract import Refusal
from aim_next.dossier_feed import open_order_span
from aim_next.store import _connect
from test_stacks import StackCase


class ReorderCase(StackCase):
    def order(self):
        items = self.store.view('owner', 'topic_open_dossiers', {'topic_id': 't1'})['items']
        ids = [item['root_id'] for item in items]
        positions = self.store.view('owner', 'stack_positions', {'topic_id': 't1', 'message_ids': ids})['items']
        by_id = {item['message_id']: item['stack_position'] for item in positions}
        return [dict(message_id=root, order=[by_id[root]['order_key'], by_id[root]['order_tie'],
                                            self.sql('SELECT seq FROM messages WHERE id=?', (root,))[0][0]],
                     place_revision=by_id[root]['place_revision']) for root in ids]

    def move(self, window, selection, direction='up', operation=None):
        expected = {row['message_id']: row['place_revision'] for row in window}
        selected = [{'message_id': root, 'revision': expected[root]} for root in selection]
        return self.command('stack.batch', {'act': 'stack.place', 'direction': direction, 'window': window,
                                             'targets': selected}, {'topic_id': 't1'}, op=operation)

    def undo(self, operation, op=None):
        return self.command('stack.batch_undo', {}, {'topic_id': 't1', 'operation_id': operation}, op=op)

    def identities(self):
        return [row['message_id'] for row in self.order()]

    def test_disjoint_selection_gathers_at_the_upper_or_lower_member_and_undo_restores_every_slot(self):
        a, b, c, d = [self.post(label) for label in 'ABCD']
        old = self.order()
        opening = self.opening['id']
        receipt = self.move(old, [a, c], operation='group-up')
        result = self.committed(receipt)
        self.assertEqual(self.identities(), [c, a, d, b, opening])
        self.assertEqual(len(receipt['affected']), 1)
        self.assertEqual({row['message_id'] for row in result['changes']}, {a, b, c, d})
        self.assertEqual(self.move(old, [a, c], operation='group-up'), receipt)
        undone = self.undo('group-up', op='undo-up')
        self.committed(undone)
        self.assertEqual(self.undo('group-up', op='undo-up'), undone)
        self.assertEqual(self.identities(), [d, c, b, a, opening])
        self.assertEqual([row['order'] for row in self.order()], [row['order'] for row in old])
        self.committed(self.move(self.order(), [d, b], 'down', 'group-down'))
        self.assertEqual(self.identities(), [c, a, d, b, opening])

    def test_equal_numeric_keys_use_the_saved_tie_and_restore_exact_ranks(self):
        a, b = self.post('A'), self.post('B')
        for root in (a, b):
            self.committed(self.act('stack.place', root, {'key': 16}))
        old = self.order()
        self.assertEqual(self.identities()[:2], [b, a])
        self.committed(self.move(old, [a], operation='same-key'))
        self.assertEqual(self.identities()[:2], [a, b])
        self.assertEqual([row['order'][0] for row in self.order()[:2]], [16, 16])
        self.committed(self.undo('same-key'))
        self.assertEqual([row['order'] for row in self.order()], [row['order'] for row in old])

    def test_reorder_and_undo_with_an_archived_starred_row(self):
        kept, plain = self.post("Kept dossier"), self.post("Dossier in the feed")
        reply = self.post("Star on a reply", reply_to=kept)
        self.committed(self.star(reply))
        through = self.source({"kind": "message", "id": reply})["seq"]
        self.committed(self.command("stack.aside", {"through": through}, {"message_id": kept},
                                    {"aside_revision": 0}))
        old = self.order()
        self.assertEqual(self.identities()[:2], [plain, kept])
        self.committed(self.move(old, [kept], operation="move-kept"))
        self.assertEqual(self.identities()[:2], [kept, plain])
        self.committed(self.undo("move-kept"))
        self.assertEqual(self.identities()[:2], [plain, kept])
        observed = self.order()
        self.committed(self.star(reply, on=False, revision=1))
        self.rejected(self.move(observed, [kept], operation="move-unstarred"), "REVISION_CONFLICT")

    def test_changed_neighbour_or_inserted_row_refuses_the_whole_move(self):
        a, b, c = [self.post(label) for label in 'ABC']
        old = self.order()
        original = next(row['order'][0] for row in old if row['message_id'] == c)
        self.committed(self.act('stack.place', c, {'key': 100}))
        self.committed(self.act('stack.place', c, {'key': original}, revision=1))
        before = self.order()
        self.rejected(self.move(old, [b]), 'REVISION_CONFLICT')
        self.assertEqual(self.order(), before)

        middle = (before[0]['order'][0] + before[1]['order'][0]) / 2
        extra = self.post('New intervening dossier')
        self.committed(self.act('stack.place', extra, {'key': middle}))
        actual = self.order()
        self.rejected(self.move(before, [b]), 'REVISION_CONFLICT')
        self.assertEqual(self.order(), actual)

    def test_a_mid_write_failure_rolls_back_and_a_new_placement_fences_undo(self):
        a, b, c = [self.post(label) for label in 'ABC']
        old = self.order()
        put = dossier_order.put
        calls = []

        def fail_second(*args, **kwargs):
            calls.append(args[3])
            if len(calls) == 2:
                raise Refusal('FIXTURE_INTERRUPTED', 'Second write interrupted by fixture')
            return put(*args, **kwargs)

        with patch.object(dossier_order, 'put', side_effect=fail_second):
            self.rejected(self.move(old, [b]), 'FIXTURE_INTERRUPTED')
        self.assertEqual(len(calls), 2)
        self.assertEqual(self.order(), old)

        self.committed(self.move(old, [b], operation='move'))
        self.committed(self.act('stack.place', c, {'key': 7}, revision=1))
        before = self.order()
        self.rejected(self.undo('move'), 'BATCH_REFUSED')
        self.assertEqual(self.order(), before)

    def test_a_wide_rank_range_stops_at_the_candidate_budget_before_sorting(self):
        def add_history(start, count):
            with sqlite3.connect(str(self.path)) as db:
                columns = [row[1] for row in db.execute("PRAGMA table_info(messages)") if row[1] != "seq"]
                names = ",".join(columns)
                source = db.execute("SELECT " + names + " FROM messages LIMIT 1").fetchone()
                records = []
                for index in range(start, start + count):
                    ident = "wide-order-%d" % index
                    row = dict(zip(columns, source), id=ident, operation_id=ident)
                    records.append([row[name] for name in columns])
                db.executemany("INSERT INTO messages(" + names + ") VALUES (" +
                               ",".join("?" for _ in columns) + ")", records)

        def verify_refusal():
            db, _ = _connect(self.path)
            steps = [0]

            def count():
                steps[0] += 1
                return 0

            db.set_progress_handler(count, 1)
            try:
                with self.assertRaises(Refusal) as caught:
                    open_order_span(db, "owner", "t1", (10000, 10000, 10000), (0, 0, 0), 10)
                self.assertEqual(caught.exception.code, "ORDER_WINDOW_LIMIT")
                return steps[0]
            finally:
                db.close()

        add_history(0, 50)
        initial = verify_refusal()
        add_history(50, 1500)
        self.assertLessEqual(verify_refusal(), initial + 50)

    def test_another_readers_whispers_do_not_consume_the_order_window_budget(self):
        self.participation('agent-b', True)
        first = self.post('Known older dossier')
        hidden = []
        for index in range(4):
            hidden.append(self.post('Private note %s' % index, actor='owner', addressees=['agent-a'], whisper=True))
        last = self.post('Known newer dossier')
        db, _ = _connect(self.path)
        try:
            def key_at(root):
                rank = dossier_order.rank(db, 'agent-b', 't1', root)
                seq = db.execute('SELECT seq FROM messages WHERE id=?', (root,)).fetchone()[0]
                return rank['key'], rank['tie'], seq

            self.assertGreater(key_at(last)[0] - key_at(first)[0], len(hidden))
            rows = open_order_span(db, 'agent-b', 't1', key_at(last), key_at(first), 2)
            self.assertEqual([row['id'] for row in rows], [last, first])
        finally:
            db.close()

    def test_large_json_integer_order_bound_returns_a_refusal_receipt(self):
        self.post('Older route')
        self.post('Latest route')
        window = self.order()
        window[0]['order'][0] = 10**20
        receipt = self.move(window, [window[1]['message_id']])
        self.rejected(receipt, 'ORDER_WINDOW_LIMIT')
        self.assertTrue(receipt['recorded'])
