from __future__ import annotations

"""Item 731: real publication, personal placement, More, stars and reload."""
import unittest

from aim_next.store import Store
import test_stack_aside as fixtures
from tests.historical_fixture import restore_frozen_layout


class DossierOrderCase(fixtures.AsideCase):
    def order(self, ids, actor='owner'):
        page = self.store.view(actor, 'topic_messages', {'topic_id': 't1', 'limit': 100})
        positions = {item['stack_position']['root_id']: item['stack_position'] for item in page['items']}
        # Legacy ordering is included so this checks the existing failure before implementation.
        def key(mid):
            pos = positions[mid]
            run = [item for item in page['items'] if item['stack_position']['root_id'] == mid]
            old = max(item['seq'] for item in run if item['id'] == mid or item['author_id'] != actor)
            return pos.get('order_key', pos['placed'] if pos['placed'] is not None else old)
        return sorted(ids, key=key, reverse=True)

    def test_item_415_replies_from_others_raise_existing_and_archived_dossiers(self):
        b, a = self.post('B'), self.post('A')
        ids = [a, b]
        self.assertEqual(self.order(ids), [a, b])
        reply = self.post('Exact incoming reply to B', reply_to=b)
        self.assertEqual(self.order(ids), [b, a])
        self.store = Store(self.path, 'test-instance', expected_binding=self.binding)
        self.assertEqual(self.order(ids), [b, a])
        positions = {mid: self.position(mid) for mid in ids}
        own = self.command('stack.place', {'key': positions[a]['order_key'] - 1000}, target={'message_id': b}, expected={'place_revision': 0})
        self.committed(own)
        self.assertEqual(self.order(ids), [a, b])
        self.assertEqual(self.order(ids, 'agent-b'), [b, a], 'personal rank never leaks')
        c = self.post('C new dossier')
        self.assertEqual(self.order([c] + ids), [c, a, b], 'new dossier enters above saved places')
        self.committed(self.aside(b, self.latest()))
        self.assertTrue(self.position(b)['below'])
        self.post('Own reply keeps it below', actor='owner', reply_to=reply)
        self.assertTrue(self.position(b)['below'])
        self.assertEqual(self.order([c] + ids), [c, a, b])
        self.post('Wake B', reply_to=reply, addressees=['owner'], intent='tell')
        self.assertFalse(self.position(b)['below'])
        self.assertEqual(self.order([c] + ids), [b, c, a], 'return is at the top, despite old placement')
        self.post('Someone else moves A up', actor='agent-b', reply_to=a)
        self.post('Own reply leaves B in place', actor='owner', reply_to=b)
        self.assertEqual(self.order([c] + ids), [a, b, c])
        self.post('Another visible reply raises B again', actor='agent-b', reply_to=b)
        self.assertEqual(self.order([c] + ids), [b, a, c])
        self.store = Store(self.path, 'test-instance', expected_binding=self.binding)
        self.assertEqual(self.order([c] + ids), [b, a, c])

    def test_item_731_star_hold_and_return_undo_key_and_retry(self):
        b, a, c = self.post('B'), self.post('A'), self.post('C')
        before = self.position(a)
        self.committed(self.aside(a, self.latest()))
        self.committed(self.command('stack.aside', {'through': None, 'key': before['order_key']}, target={'message_id': a}, expected={'aside_revision': 1}))
        self.assertEqual(self.order([a,b,c]), [c,a,b], 'Undo restores the exact previous position')
        self.committed(self.aside(a, self.latest(), revision=2))
        pre_star_key = self.position(a)['order_key']
        starred = self.command('message.star', {'starred': True}, target={'message_id': a}, expected={'star_revision': 0}, op='731-star-once')
        self.committed(starred)
        self.assertEqual(starred, self.command('message.star', {'starred': True}, target={'message_id': a}, expected={'star_revision': 0}, op='731-star-once'))
        self.assertEqual(self.position(a)['order_key'], pre_star_key)
        self.assertEqual(self.position(a)['aside_revision'], 3)
        self.assertTrue(self.position(a)['below'])
        self.assertEqual(self.position(a)['starred'], [a])
        self.post('A directed reply returns the starred dossier', reply_to=a, addressees=['owner'], intent='tell')
        self.assertFalse(self.position(a)['below'])
        self.assertEqual(self.order([a,b,c]), [a,c,b])

    def test_item_731_migration_preserves_each_readers_actual_existing_order(self):
        from aim_next.migrations import STEPS, freeze_dossier_order, migrate, MigrationError
        before_order = next(step[0] for step in STEPS if freeze_dossier_order in step[2])
        b, a = self.post('B'), self.post('A')
        self.post('B was the newest active dossier at upgrade', reply_to=b)
        self.committed(self.command('stack.place', {'key': 9000}, target={'message_id': a}, expected={'place_revision': 0}))
        messages, acts = self.sql('SELECT * FROM messages'), self.sql('SELECT * FROM message_acts')
        restore_frozen_layout(self.path, before_order)
        result = migrate(self.path, 'test-instance', self.binding)
        self.assertTrue(result['migrated'])
        self.store = Store(self.path, 'test-instance', expected_binding=self.binding)
        self.assertEqual(self.order([a,b]), [a,b], 'saved personal order survives migration')
        self.assertEqual(self.order([a,b], 'agent-b'), [b,a], 'the other reader keeps their actual activity order at upgrade')
        self.post('A reply after upgrade', reply_to=a)
        self.assertEqual(self.order([a,b], 'agent-b'), [a,b])
        self.assertEqual(self.sql('SELECT * FROM messages')[:len(messages)], messages)
        self.assertEqual(self.sql('SELECT * FROM message_acts'), acts)
        with self.assertRaises(MigrationError) as refusal:
            migrate(self.path, 'test-instance', self.binding, before_order)
        self.assertEqual(refusal.exception.code, 'RECORDS_WOULD_BE_LOST')

    def test_item_731_reads_are_pure_and_reply_only_page_has_the_root_order(self):
        b, a = self.post('B'), self.post('A')
        reply = self.post('B branch', reply_to=b)
        before = self.records()
        page = self.store.view('owner', 'topic_messages', {'topic_id': 't1', 'direction':'before', 'limit': 1})
        self.assertEqual(page['items'][0]['id'], reply)
        self.assertEqual(page['items'][0]['stack_position']['order_key'], self.position(b)['order_key'])
        self.assertEqual(page['items'][0]['stack_position']['root_id'], b)
        self.assertEqual(before, self.records(), 'reading positions never creates an order')

    def test_item_731_private_reply_does_not_return_an_outside_readers_dossier(self):
        b, a = self.post('B'), self.post('A')
        self.committed(self.aside(b, self.latest(), actor='agent-b'))
        before = self.position(b, 'agent-b')
        self.post('A whisper inside B', actor='owner', reply_to=b, whisper=True, addressees=['agent-a'])
        self.assertEqual(self.position(b, 'agent-b'), before, 'the outside reader learns no private activity or key')
        self.assertTrue(self.position(b, 'agent-b')['below'])
        self.assertEqual(self.order([a,b], 'agent-b'), [a,b])

    def test_item_731_a_person_can_move_back_to_the_same_place_act_after_return(self):
        b, a = self.post('B'), self.post('A')
        key = self.position(a)['order_key'] - 1
        self.committed(self.command('stack.place', {'key':key}, target={'message_id': b}, expected={'place_revision':0}))
        self.committed(self.aside(b, self.latest()))
        self.post('Wake', reply_to=b, addressees=['owner'], intent='tell')
        self.assertEqual(self.order([a,b]), [b,a])
        self.committed(self.command('stack.place', {'key':key}, target={'message_id': b}, expected={'place_revision':1}))
        self.assertEqual(self.order([a,b]), [a,b], 'a new own move is not swallowed by an old place act with the same value')

    def test_item_731_manual_bring_back_stays_at_the_bottom(self):
        first, second = self.post(), self.post()
        self.committed(self.aside(second, self.latest()))
        self.committed(self.aside(second, revision=1))
        self.assertEqual(self.order([first, second]), [first, second])

    def test_item_1187_explicit_return_preserves_the_current_rank_and_fences_moves(self):
        neighbor, root = self.post("Neighbor"), self.post("Close this dossier")
        target = {"message_id": root}
        original = self.position(root)["order_key"]
        self.committed(self.command("stack.aside", {"through": self.latest(), "keep": True},
                                    target=target, expected={"aside_revision": 0}))
        saved_rank = self.position(neighbor)["order_key"] - 1
        self.committed(self.command("stack.place", {"key": saved_rank}, target=target,
                                    expected={"place_revision": 0}))
        dock = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})
        closed = next(row for row in dock["items"] if row["root_id"] == root)
        self.assertTrue(closed["kept"])
        self.assertEqual(closed["placement"]["order_key"], saved_rank)

        self.rejected(self.command("stack.aside", {"through": None, "key": original},
                                   target=target, expected={"aside_revision": 1}), "REVISION_CONFLICT")
        self.rejected(self.command("stack.aside", {"through": None, "key": original},
                                   target=target, expected={"aside_revision": 1, "place_revision": 1}),
                      "REVISION_CONFLICT")
        for revision, key in ((1, saved_rank - 1), (2, saved_rank)):
            self.committed(self.command("stack.place", {"key": key}, target=target,
                                        expected={"place_revision": revision}))
        self.rejected(self.command("stack.aside", {"through": None, "key": saved_rank},
                                   target=target, expected={"aside_revision": 1, "place_revision": 1}),
                      "REVISION_CONFLICT")
        self.assertTrue(self.position(root)["below"])
        self.committed(self.command("stack.aside", {"through": None, "key": saved_rank},
                                    target=target, expected={"aside_revision": 1, "place_revision": 3}))
        self.assertFalse(self.position(root)["below"])
        self.assertEqual(self.position(root)["order_key"], saved_rank)
        self.assertEqual(self.order([neighbor, root]), [neighbor, root])
        self.assertEqual(closed["placement"]["place_revision"], 1)

    def test_item_415_archive_undo_cannot_overwrite_a_concurrent_reply(self):
        for before_archive in (True, False):
            with self.subTest(before_archive=before_archive):
                root, newer = self.post(), self.post()
                before, through = self.position(root), self.latest()
                if before_archive:
                    self.post('Reply before the archive reaches Core', reply_to=root, addressees=['owner'], intent='tell')
                self.committed(self.aside(root, through))
                if not before_archive:
                    self.post('Reply while the other tab offers Undo', reply_to=root, addressees=['owner'], intent='tell')
                raised = self.position(root)
                self.rejected(self.command('stack.aside', {'through': None, 'key': before['order_key']},
                                           target={'message_id': root}, expected={'aside_revision': 1}), 'REVISION_CONFLICT')
                self.assertEqual(self.position(root), raised)
                self.assertEqual(self.order([root, newer]), [root, newer])

    def test_item_415_archive_undo_accepts_a_fresh_boundary_after_an_unseen_reply_is_unsent(self):
        root = self.post('The original note', actor='owner')
        through = self.latest()
        self.participation('other-reader', True)
        reply = self.post('A reply that nobody else has opened', actor='other-reader', reply_to=root)
        self.committed(self.command('message.unsend', target={'message_id': reply}, actor='other-reader'))
        position = self.position(root)
        self.assertGreater(position['order_tie'], through)
        self.committed(self.aside(root, through))
        self.assertTrue(self.position(root)['below'])
        undo = self.command('stack.aside', {'through': None, 'key': position['order_key']},
                            target={'message_id': root}, expected={'aside_revision': 1})
        self.committed(undo)
        self.assertFalse(self.position(root)['below'])
        self.assertEqual(self.position(root)['order_key'], position['order_key'])

    def test_item_415_unread_agent_edit_restores_the_archived_dossier_at_the_top(self):
        older = self.post('A field note', addressees=['owner'], intent='tell')
        newer = self.post('Newer note')
        self.committed(self.command('topic.read_through', {'seq': self.latest()}, target={'topic_id': 't1'}))
        self.committed(self.aside(older, self.latest()))
        self.assertEqual(self.order([older, newer]), [newer, older])
        edit = self.command('message.edit', {'body': 'A corrected field note'}, target={'message_id': older},
                            expected={'message_revision': 1}, actor='agent-a')
        self.assertGreater(self.committed(edit)['unread_again'], 0)
        self.assertFalse(self.position(older)['below'])
        self.assertEqual(self.order([older, newer]), [older, newer])

    def test_item_415_unloaded_starred_dossier_moves_into_both_paged_reads_once(self):
        old, middle, newest = self.post(), self.post(), self.post()
        self.committed(self.aside(old, self.latest()))
        self.committed(self.command('message.star', {'starred': True}, target={'message_id': old},
                                    expected={'star_revision': 0}))

        def page(view, **args):
            return self.store.view('owner', view, {'topic_id': 't1', 'limit': 1, **args})

        self.assertEqual(page('topic_open_dossiers')['items'][0]['root_id'], newest)
        self.post('A reply for the reader', reply_to=old, addressees=['owner'], intent='tell')
        orders = []
        for view, rows in (('topic_open_dossiers', 'items'), ('topic_dossiers', 'dossiers')):
            current, order = page(view), []
            while True:
                order.append(current[rows][0]['root_id'])
                if current['next_cursor'] is None:
                    break
                current = page(view, cursor=current['next_cursor'])
            self.assertEqual(order[:3], [old, newest, middle])
            self.assertEqual(order.count(old), 1)
            orders.append(order)
        self.assertEqual(*orders)
        self.assertEqual(self.position(old)['starred'], [old])


if __name__ == '__main__':
    unittest.main()
