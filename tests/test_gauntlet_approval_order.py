from __future__ import annotations

"""A single judged change waits only for ordinary work approved no later than itself.

Actual Git and the executable read-only CLI stub of test_gauntlet_admission_987; no account or network.
"""
import unittest

from tools import deploy
from tools import gauntlet_admission
from tools import train
import test_gauntlet_admission_987 as base987
import test_judged_train_1087 as bundle1087

OWN = 1000
TODAY = ('Approved, unshipped work is waiting: %s. Land ordinary heads first (classify unknown freezes), '
         'then carry and rerun the judged head on live; nothing else waits on its gauntlet.')


class ApprovalOrder(base987.Admission987):
    def own(self, approved=OWN):
        piece = self.piece(987, True)
        piece['freeze'].update(base_commit=self.base, head_commit=self.head)
        if approved is not None:
            piece['approval'] = {'at_ms': approved, 'seq': 5}
        return piece

    def waiter(self, number, approved, sequence=None):
        piece = self.piece(number)
        if approved is not None:
            piece['approval'] = {'at_ms': approved, 'seq': sequence or number}
        return piece

    def publish(self, pieces):
        self.pages({0: self.page(pieces, [n for p in pieces for n in p['items']])})

    def refused(self, candidate=None):
        effects = []
        with self.assertRaises(deploy.Refused) as actual:
            deploy.admit(self.config, candidate or self.head)
            effects.append('merge')
        self.assertEqual(effects, [])
        return str(actual.exception)

    def change(self, parent, path, words, subject):
        """One explicit file on a detached parent; the untracked CLI stub is never added."""
        self.git('checkout', '--detach', parent)
        (self.repo / path).parent.mkdir(parents=True, exist_ok=True)
        (self.repo / path).write_text(words)
        self.git('add', path)
        self.git('commit', '-qm', subject)
        return self.git('rev-parse', 'HEAD')

    def merge(self, first, second, subject):
        self.git('checkout', '--detach', first)
        self.git('merge', '--no-ff', '-qm', subject, second)
        return self.git('rev-parse', 'HEAD')

    def moved_live(self):
        """Live advances by an ordinary change; the carry is live merged into the approved head."""
        live = self.change(self.base, 'unrelated', 'live moved', 'Live moved')
        carry = self.merge(self.head, live, 'Carry of the approved head onto live')
        self.git('checkout', '--detach', live)
        return live, carry

    PASSED = [{'piece_id': 'p-42', 'items': [42], 'approved_at_ms': OWN + 1, 'after_judged_approval_ms': OWN}]

    def test_approval_order_later_waiter_passes_and_is_listed(self):
        self.publish([self.own(), self.waiter(42, OWN + 1)])
        answer = deploy.admit(self.config, self.head)
        self.assertTrue(answer['judged'])
        self.assertEqual((answer['items'], answer['blocked'], answer['producer']), ([987], [], None))
        self.assertEqual(answer['passed_waiters'], [
            {'piece_id': 'p-42', 'items': [42], 'approved_at_ms': OWN + 1, 'after_judged_approval_ms': OWN}])

    def test_approval_order_earlier_waiter_refuses_with_the_present_text(self):
        self.publish([self.own(), self.waiter(42, OWN - 1)])
        self.assertEqual(self.refused(), TODAY % 'p-42 (items 42)')

    def test_approval_order_mixed_waiters_refuse_naming_only_the_earlier(self):
        self.publish([self.own(), self.waiter(42, OWN - 1), self.waiter(43, OWN + 1)])
        words = self.refused()
        self.assertEqual(words, TODAY % 'p-42 (items 42)')
        self.assertNotIn('p-43', words)

    def test_approval_order_mixed_refusal_reaches_the_recorder(self):
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        from tools.landing import admission_preflight, landing_path_reading as recorder

        proposed = self.proposed_merge(self.base, self.head, 987)
        self.publish([self.own(), self.waiter(41, OWN - 1), self.waiter(42, OWN + 1)])
        report = admission_preflight.preflight(deploy, self.config, self.repo, proposed, [987])
        self.assertEqual(report['status'], 'refused')
        self.assertEqual(report['refusal'], TODAY % 'p-41 (items 41)')
        self.assertEqual([row['piece_id'] for row in report['observed_waiters']], ['p-41', 'p-42'])

        # Let the real recorder consume the failed preflight through its JSON boundary.
        # Stop at the command write and inspect both the arguments and the saved report.
        result = SimpleNamespace(returncode=1, stdout=recorder._json_bytes(report))
        original = recorder._run

        def run(command):
            return original(command) if command[0] == 'git' else result

        writer = Mock(settings={'live': str(self.repo), 'guard': 'installed'}, coordinator=self.root)
        writer.path_state.return_value = {'observation': {'pipeline': 1}}
        with patch.object(recorder, '_run', run):
            recorder.Recorder._record(writer, None, 'p-987', proposed, self.repo, [987])
        args = writer._write.call_args.args[3]
        self.assertEqual((args['path'], args['refusal']), ('uncertain', report['refusal']))
        self.assertEqual(args['blocking_waiters'], [41])
        self.assertEqual(writer._write.call_args.kwargs['guard_report'], result.stdout)
        self.assertEqual(report['passed_waiters'], self.PASSED)

    def test_approval_order_no_passes_across_pipeline_revisions(self):
        from unittest.mock import patch
        from tools.landing import admission_preflight, landing_path_reading

        proposed = self.proposed_merge(self.base, self.head, 987)
        for early in ([], [self.waiter(41, OWN - 1)]):
            with self.subTest(mixed=bool(early)):
                pieces = [self.own(), self.waiter(42, OWN + 1)] + early
                updated = [self.own(), self.waiter(42, OWN - 1)]
                with patch.object(gauntlet_admission, 'approved', side_effect=[
                        (pieces, {987, 41, 42}, 1), (updated, {987, 42}, 2)]):
                    report = admission_preflight.preflight(deploy, self.config, self.repo, proposed, [987])
                self.assertEqual(report['status'], 'refused')
                self.assertEqual(report['pipeline_revision'], 2)
                self.assertFalse(report.get('passed_waiters'))
                self.assertEqual(landing_path_reading.reading(report, self.base, proposed, {})['blocking_waiters'], [42])

    def test_approval_order_retry_classifies_only_the_fresh_waiters(self):
        from tools.landing import admission_preflight, landing_path_reading

        proposed = self.proposed_merge(self.base, self.head, 987)
        stale = self.page([self.own(), self.waiter(42, OWN - 1)], [987, 42], cursor=100)
        moved = dict(self.page(), relevant_versions={'pipeline': 2})
        fresh = self.page([self.own(), self.waiter(41, OWN - 1), self.waiter(42, OWN + 1)], [987, 41, 42])
        fresh['relevant_versions']['pipeline'] = 3
        self.pages([stale, moved, fresh])
        report = admission_preflight.preflight(deploy, self.config, self.repo, proposed, [987])
        self.assertEqual(report['status'], 'refused')
        self.assertEqual(report['refusal'], TODAY % 'p-41 (items 41)')
        self.assertEqual(report['pipeline_revision'], 3)
        self.assertEqual(report['passed_waiters'], self.PASSED)
        self.assertEqual(landing_path_reading.reading(report, self.base, proposed, {})['blocking_waiters'], [41])
        self.assertEqual((self.root / 'cursors').read_text().splitlines(), ['0', '100', '0'])

    def test_approval_order_equal_time_refuses(self):
        self.publish([self.own(), self.waiter(42, OWN)])
        self.assertEqual(self.refused(), TODAY % 'p-42 (items 42)')

    def test_approval_order_unclassified_later_waiter_still_refuses(self):
        waiter = self.waiter(42, OWN + 1)
        waiter['freeze'] = None
        self.publish([self.own(), waiter])
        self.assertEqual(self.refused(), TODAY % 'p-42 (items 42, classification missing)')

    def test_approval_order_waiter_without_canonical_approval_still_refuses(self):
        self.publish([self.own(), self.waiter(42, None)])
        self.assertEqual(self.refused(), TODAY % 'p-42 (items 42)')

    def release_page(self, pieces, approved, release):
        page = self.page(pieces, approved, release_piece=release)
        page['facts']['next_release'] = {'release': release['release_number'], 'piece_id': release['id'],
                                         'items': release['items'], 'stage': release['stage']}
        return page

    def test_approval_order_open_ordinary_release_still_refuses(self):
        # Core only records a train for a judged Combine.
        release = {'kind': 'release', 'id': 'r-7', 'items': [50], 'release_number': 7, 'version': 3,
                   'stage': {'stage_id': 'checks'}, 'train_sources': None, 'train_candidate': None,
                   'freeze': {'judged': False, 'base_commit': 'a' * 40, 'head_commit': 'b' * 40, 'files': ['web/a'],
                              'piece_revision': 2, 'by': 'scratch-builder', 'at_ms': OWN + 5,
                              'source_piece_id': 'p-50', 'source_piece_version': 4},
                   'approval': {'at_ms': OWN + 9, 'seq': 9}}
        self.pages({0: self.release_page([self.own()], [987], release)})
        self.assertEqual(self.refused(), TODAY % 'r-7 (items 50)')

        # A claimed train without sources is malformed and must also refuse.
        release.update(train_sources=[], train_candidate='c' * 40)
        self.pages({0: self.release_page([self.own()], [987], release)})
        self.assertIn('missing or unapproved items', self.refused())

    def test_approval_order_unreadable_own_approval_refuses_as_today(self):
        missing, early, unclassified = self.own(None), self.own(), self.own()
        early['freeze']['at_ms'] = OWN + 1          # the approval predates the frozen source
        unclassified['freeze'] = None
        for name, pieces in [('no approval', [missing]), ('approval predates freeze', [early]),
                             ('own freeze missing', [unclassified]), ('own piece absent', [])]:
            with self.subTest(name=name):
                self.pages({0: self.page(pieces + [self.waiter(42, OWN + 1)], [987, 42] if pieces else [42])})
                self.assertEqual(self.refused(), TODAY % 'p-42 (items 42)')

    def test_approval_order_reads_the_own_approval_inside_its_open_release(self):
        source = self.own()
        release = {'kind': 'release', 'id': 'r-8', 'items': [987], 'release_number': 8, 'version': 3,
                   'stage': {'stage_id': 'checks'}, 'train_sources': [source], 'train_candidate': self.head,
                   'freeze': dict(source['freeze'], source_piece_id='p-987', source_piece_version=4)}
        self.pages({0: self.release_page([self.waiter(42, OWN + 1), self.waiter(43, OWN - 1)], [42, 43], release)})
        self.assertEqual(self.refused(), TODAY % 'p-43 (items 43)')
        self.pages({0: self.release_page([self.waiter(42, OWN + 1)], [42], release)})
        answer = deploy.admit(self.config, self.head)
        self.assertEqual(answer['passed_waiters'], [
            {'piece_id': 'p-42', 'items': [42], 'approved_at_ms': OWN + 1, 'after_judged_approval_ms': OWN}])

    def test_approval_order_single_release_requires_the_same_owner_and_freeze(self):
        source = self.own()
        # Leaving Wait advanced the current source version after the snapshot.
        outer = dict(source['freeze'], source_piece_id=source['id'], source_piece_version=source['version'] + 1)
        release = {'kind': 'release', 'id': 'r-8', 'items': [987], 'release_number': 8, 'version': 3,
                   'stage': {'stage_id': 'checks'}, 'train_sources': [source], 'train_candidate': self.head}

        def publish(**changes):
            release['freeze'] = dict(outer, **changes)
            self.pages({0: self.release_page([self.waiter(42, OWN + 1)], [42], release)})

        publish()
        self.assertEqual(deploy.admit(self.config, self.head)['passed_waiters'], self.PASSED)
        self.assertEqual(self.admitted(self.with_producer(conclusion='failure'))['passed_waiters'], self.PASSED)
        for key, value in [('source_piece_id', 'p-other'), ('source_piece_version', source['version'] - 1),
                           ('head_commit', self.ordinary), ('base_commit', self.ordinary), ('piece_revision', 3),
                           ('files', ['tools/train.py']), ('by', 'other'), ('at_ms', OWN - 1)]:
            with self.subTest(field=key):
                publish(**{key: value})
                self.assertEqual(self.refused(), TODAY % 'p-42 (items 42)')
                self.assertEqual(self.producer_refusal(self.with_producer(conclusion='failure')), self.RED)
                self.assertIn('release freeze differs', self.producer_refusal(self.with_producer()))

    def test_approval_order_protected_preflight_cannot_pass_an_existing_waiter(self):
        from tools.landing import admission_preflight, landing_path_reading

        # The same proposed merge can be read as a plain or a protected preflight.
        files = {'aim_next/store.py': 'SCHEMA_VERSION = "83"\n', '.github/workflows/checks.yml': 'name: Checks\n',
                 '.github/check-baseline.json': '{}\n', '.github/check-weights.json': '{}\n'}
        for name, contents in files.items():
            path = self.repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(contents)
        self.git('add', *files)
        self.git('commit', '-qm', 'Predicted predecessor')
        live = self.git('rev-parse', 'HEAD')
        carry = self.merge(self.head, live, 'Carry the approved source')
        proposed = self.proposed_merge(live, carry, 987)
        self.config.release_branch = train.DEV_RELEASE_BRANCH
        freeze = dict(predecessor=live, predecessor_tree=self.git('rev-parse', 'HEAD^{tree}'), freeze_lookahead=True)

        def read(**options):
            return admission_preflight.preflight(deploy, self.config, self.repo, proposed, [987], **options)

        self.publish([self.own()])
        frozen = read(**freeze)
        self.assertIsNone(frozen['refusal'], frozen)
        verify = dict(frozen_lookahead=frozen['freeze'])
        self.assertTrue(read(**verify)['freeze_matches'])
        self.publish([self.own(), self.waiter(42, OWN + 1)])
        for options in (freeze, verify):
            with self.subTest(mode=next(iter(options))):
                refused = read(**options)
                self.assertEqual(refused['status'], 'refused')
                self.assertIn('Protected lookahead', refused['refusal'])
                self.assertEqual(refused['observed_waiters'][0]['piece_id'], 'p-42')
                self.assertNotIn('freeze_input', refused)
                self.assertNotIn('freeze_matches', refused)
        plain = read()
        self.assertEqual(plain['status'], 'ready for early checks')
        self.assertEqual(plain['observed_waiters'][0]['piece_id'], 'p-42')
        self.assertEqual(plain['passed_waiters'], self.PASSED)
        self.assertEqual(landing_path_reading.reading(plain, live, proposed, {})['blocking_waiters'], [])
        # Only a matching piece and item are cleared. Older reports retain every observed blocker.
        plain['observed_waiters'].append({'piece_id': 'p-43', 'items': [43]})
        self.assertEqual(landing_path_reading.reading(plain, live, proposed, {})['blocking_waiters'], [43])
        del plain['passed_waiters']
        self.assertEqual(landing_path_reading.reading(plain, live, proposed, {})['blocking_waiters'], [42, 43])

        self.publish([self.own(), self.waiter(41, OWN - 1), self.waiter(42, OWN + 1)])
        for options in (freeze, verify):
            refused = read(**options)
            self.assertEqual(refused['status'], 'refused')
            self.assertFalse(refused.get('passed_waiters'))
            self.assertEqual(landing_path_reading.reading(refused, live, proposed, {})['blocking_waiters'], [41, 42])
            self.assertNotIn('freeze_input', refused)
            self.assertNotIn('freeze_matches', refused)

    # Binding of the candidate to the approved frozen source (review of the first draft, item 2167).

    def test_approval_order_other_head_with_the_same_trailer_refuses(self):
        other = self.change(self.base, 'tools/deploy.py', '# a different guarded change', 'Other\n\nPipeline: 987')
        self.git('checkout', '--detach', self.base)
        self.publish([self.own(), self.waiter(42, OWN + 1)])
        self.assertEqual(self.refused(other), TODAY % 'p-42 (items 42)')

    def test_approval_order_unreviewed_commit_on_the_approved_head_refuses(self):
        child = self.change(self.head, 'tools/deploy.py', '# changed after approval', 'More\n\nPipeline: 987')
        self.git('checkout', '--detach', self.base)
        self.publish([self.own(), self.waiter(42, OWN + 1)])
        self.assertEqual(self.refused(child), TODAY % 'p-42 (items 42)')

    def test_approval_order_item_outside_approved_waiting_refuses(self):
        self.pages({0: self.page([self.own(), self.waiter(42, OWN + 1)], [42])})
        self.assertEqual(self.refused(), TODAY % 'p-42 (items 42)')

    def test_approval_order_stale_train_candidate_refuses(self):
        source = self.own()
        release = {'kind': 'release', 'id': 'r-8', 'items': [987], 'release_number': 8, 'version': 3,
                   'stage': {'stage_id': 'checks'}, 'train_sources': [source], 'train_candidate': self.ordinary,
                   'freeze': dict(source['freeze'], source_piece_id='p-987', source_piece_version=4)}
        self.pages({0: self.release_page([self.waiter(42, OWN + 1)], [42], release)})
        self.assertEqual(self.refused(), TODAY % 'p-42 (items 42)')
        release['train_candidate'] = None
        self.pages({0: self.release_page([self.waiter(42, OWN + 1)], [42], release)})
        self.assertEqual(self.refused(), TODAY % 'p-42 (items 42)')

    def test_approval_order_frozen_files_that_differ_from_the_source_refuse(self):
        own = self.own()
        own['freeze']['files'] = ['tools/train.py']
        self.publish([own, self.waiter(42, OWN + 1)])
        self.assertEqual(self.refused(), TODAY % 'p-42 (items 42)')

    def test_approval_order_legitimate_carry_keeps_the_original_approval_time(self):
        live, carry = self.moved_live()
        self.publish([self.own(), self.waiter(42, OWN + 1)])
        self.assertEqual(deploy.admit(self.config, carry)['passed_waiters'], self.PASSED)
        merged = self.proposed_merge(live, carry, 987)
        self.assertEqual(self.git('rev-list', '--parents', '-n', '1', merged).split()[1:], [live, carry])
        answer = deploy.admit(self.config, merged)
        self.assertEqual((answer['head_commit'], answer['base_commit']), (merged, live))
        self.assertEqual(answer['passed_waiters'], self.PASSED)
        # The open release recorded for that carry reads the same approval at the second floor.
        source = self.own()
        release = {'kind': 'release', 'id': 'r-8', 'items': [987], 'release_number': 8, 'version': 3,
                   'stage': {'stage_id': 'checks'}, 'train_sources': [source], 'train_candidate': carry,
                   'freeze': dict(source['freeze'], source_piece_id='p-987', source_piece_version=4)}
        self.pages({0: self.release_page([self.waiter(42, OWN + 1)], [42], release)})
        self.assertEqual(deploy.admit(self.config, merged)['passed_waiters'], self.PASSED)

    def test_approval_order_carry_keeps_refusing_an_earlier_waiter(self):
        live, carry = self.moved_live()
        self.publish([self.own(), self.waiter(42, OWN - 1), self.waiter(43, OWN + 1)])
        self.assertEqual(self.refused(carry), TODAY % 'p-42 (items 42)')

    def test_approval_order_merge_with_the_wrong_parents_refuses(self):
        live, carry = self.moved_live()
        self.publish([self.own(), self.waiter(42, OWN + 1)])
        # Live first and the approved head second is not the landing's carry, and its tree is not the head's.
        reversed_merge = self.merge(live, self.head, 'Approved head merged into live\n\nPipeline: 987')
        ahead = self.change(live, 'ahead', 'not live', 'A commit live does not have')
        not_live = self.merge(self.head, ahead, 'Carry onto something other than live')
        other = self.change(self.base, 'tools/deploy.py', '# a different guarded change', 'Other\n\nPipeline: 987')
        foreign = self.merge(other, live, 'Carry of a different head')
        self.git('checkout', '--detach', live)
        for name, candidate in [('live first', reversed_merge), ('second parent is not live', not_live),
                                ('carry of another head', foreign)]:
            with self.subTest(name=name):
                self.assertEqual(self.refused(candidate), TODAY % 'p-42 (items 42)')
        self.assertEqual(deploy.admit(self.config, carry)['passed_waiters'], self.PASSED)

    # v3 (Release 1270, Dec 30): the landing preflight supplies the real producer. On release/first-01 its
    # Verdict was authentic but red, 47 later approvals were waiting, and v2 refused before the rule was reached.
    # The producer is still authenticated in full; only an explicit Dev failure is waived, and only when
    # approval order alone clears every blocker of a single judged change.
    PRODUCER = {'run': 101, 'check': 201, 'pr': 7}
    RED = 'The exact producer attempt has no successful protected Verdict'
    PRODUCER_READS = ['/actions/runs/101', '/actions/workflows/301', '/pulls/7']

    def with_producer(self, head=None, base=None, branch=train.DEV_RELEASE_BRANCH, **verdict):
        """The scratch producer and Verdict of test_judged_train_1087, with the Verdict row changed."""
        self.config.repository, self.config.release_branch = bundle1087.REPOSITORY, branch
        remote = bundle1087.Remote(head or self.head, base or self.base, branch=branch)
        remote.row('/check-runs/201').update(verdict)
        return remote

    def admitted(self, remote, candidate=None, **more):
        return gauntlet_admission.admit(self.config, candidate or self.head, deploy.run, producer=self.PRODUCER,
                                        github=remote, **more)

    def producer_refusal(self, remote, candidate=None, **more):
        with self.assertRaises(gauntlet_admission.Refused) as actual:
            self.admitted(remote, candidate, **more)
        return str(actual.exception)

    def read(self, remote, paths):
        return all('repos/' + bundle1087.REPOSITORY + path in remote.asked for path in paths)

    def test_approval_order_a_red_verdict_does_not_hold_a_judged_change_for_later_work(self):
        self.publish([self.own(), self.waiter(42, OWN + 1)])
        remote = self.with_producer(conclusion='failure')
        answer = self.admitted(remote)
        self.assertTrue(answer['judged'])
        self.assertEqual((answer['items'], answer['blocked'], answer['producer'], answer['sources']), ([987], [], None, []))
        self.assertEqual(answer['passed_waiters'], self.PASSED)
        self.assertTrue(self.read(remote, self.PRODUCER_READS + ['/check-runs/201', '/actions/runs/102']),
                        'the producer and its Verdict are still read and authenticated')

    def test_approval_order_many_later_waiters_and_a_red_verdict_are_admitted_as_one_list(self):
        later = [self.waiter(100 + n, OWN + 1 + n) for n in range(47)]
        self.publish([self.own()] + later)
        answer = self.admitted(self.with_producer(conclusion='failure'))
        self.assertEqual(len(answer['passed_waiters']), 47)
        self.assertEqual({row['after_judged_approval_ms'] for row in answer['passed_waiters']}, {OWN})
        self.assertEqual((answer['blocked'], answer['producer']), ([], None))

    def test_approval_order_a_red_verdict_still_refuses_when_an_earlier_waiter_remains(self):
        self.publish([self.own(), self.waiter(42, OWN - 1), self.waiter(43, OWN + 1)])
        self.assertEqual(self.producer_refusal(self.with_producer(conclusion='failure')), self.RED)

    def test_approval_order_a_red_verdict_still_refuses_when_the_own_source_is_not_bound(self):
        # The candidate is another head with the same trailer: the Git binding fails, so nothing is waived.
        other = self.change(self.base, 'tools/train.py', '# another guarded source\n', 'Other head\n\nPipeline: 987')
        self.git('checkout', '--detach', self.base)
        self.publish([self.own(), self.waiter(42, OWN + 1)])
        self.assertEqual(self.producer_refusal(self.with_producer(other, conclusion='failure'), other), self.RED)

    def test_approval_order_a_red_verdict_must_still_be_the_authentic_one_for_this_head_and_attempt(self):
        for name, change, reason in [
                ('another head', {'head_sha': 'd' * 40}, self.RED),
                ('another attempt', {'external_id': '101-2'}, self.RED),
                ('not completed', {'status': 'in_progress'}, 'The check is not an authenticated protected Verdict'),
                ('another app', {'app': {'id': 1, 'slug': 'someone-else'}}, 'The check is not an authenticated protected Verdict'),
                ('no PR binding', {'pull_requests': []}, 'The producer/Verdict PR binding is missing or stale')]:
            with self.subTest(name=name):
                self.publish([self.own(), self.waiter(42, OWN + 1)])
                self.assertEqual(self.producer_refusal(self.with_producer(conclusion='failure', **change)), reason)

    def test_approval_order_a_foreign_or_unfinished_producer_still_refuses_with_only_later_work_waiting(self):
        for name, path, change in [('foreign workflow', '/actions/runs/101', {'path': 'foreign.yml'}),
                                   ('cancelled', '/actions/runs/101', {'conclusion': 'cancelled'}),
                                   ('PR on another base', '/pulls/7', {'base': {'sha': 'e' * 40, 'ref': train.DEV_RELEASE_BRANCH,
                                                                       'repo': {'full_name': bundle1087.REPOSITORY}}})]:
            for colour in ('success', 'failure'):
                with self.subTest(name=name, verdict=colour):
                    self.publish([self.own(), self.waiter(42, OWN + 1)])
                    remote = self.with_producer(conclusion=colour)
                    remote.row(path).update(change)
                    self.assertIn('producer', self.producer_refusal(remote))

    def test_approval_order_a_red_verdict_for_a_different_tree_still_refuses(self):
        # The producer ran on the approved head; the candidate is the legitimate carry, whose tree differs.
        live, carry = self.moved_live()
        self.publish([self.own(), self.waiter(42, OWN + 1)])
        remote = self.with_producer(self.head, live, conclusion='failure')
        self.assertEqual(self.producer_refusal(remote, carry), 'The candidate tree differs from the authenticated judged source')

    def test_approval_order_a_red_verdict_on_the_carry_admits_the_carry_and_its_merge_onto_live(self):
        # Release 1270's commits: the producer ran on the carry; the landing candidate is that carry merged onto live.
        live, carry = self.moved_live()
        merged = self.proposed_merge(live, carry, 987)
        self.publish([self.own(), self.waiter(42, OWN + 1)])
        for name, candidate in [('the carry', carry), ('its merge onto live', merged)]:
            with self.subTest(name=name):
                answer = self.admitted(self.with_producer(carry, live, conclusion='failure'), candidate)
                self.assertEqual((answer['head_commit'], answer['base_commit'], answer['blocked'], answer['producer']),
                                 (candidate, live, [], None))
                self.assertEqual(answer['passed_waiters'], self.PASSED)

    def test_approval_order_a_green_producer_is_kept_and_later_work_before_its_start_passes_by_approval_order(self):
        # v2 behaviour, unchanged: the producer began at START, after both approvals, so it passes no waiter itself.
        self.publish([self.own(), self.waiter(42, OWN + 1)])
        answer = self.admitted(self.with_producer())
        self.assertEqual((answer['producer']['run'], answer['producer']['verdict_conclusion']), (101, 'success'))
        self.assertEqual([source['piece_id'] for source in answer['sources']], ['p-987'])
        self.assertEqual(answer['passed_waiters'], self.PASSED)

    # The Dev release branch (release/first-01) classifies every retained Verdict before choosing the path.
    JUDGMENT = {'producer_runs': [101], 'verdict_checks': [201], 'audit': 'm-scratch'}

    def on_dev(self, candidate=None, **verdict):
        self.config.repository, self.config.release_branch = bundle1087.REPOSITORY, train.DEV_RELEASE_BRANCH
        remote = bundle1087.Remote(candidate or self.head, self.base, branch=train.DEV_RELEASE_BRANCH)
        remote.row('/check-runs/201').update(verdict)
        return remote

    def test_approval_order_on_the_dev_branch_a_red_verdict_and_only_later_work_is_admitted(self):
        # Release 1270's shape: Checks failed, the Verdict refused the base branch, the controller itself succeeded.
        self.publish([self.own(), self.waiter(42, OWN + 1)])
        remote = self.on_dev(conclusion='failure')
        remote.row('/actions/runs/101')['conclusion'] = 'failure'
        answer = self.admitted(remote, judgment=self.JUDGMENT)
        self.assertEqual((answer['items'], answer['blocked'], answer['producer'], answer['sources']), ([987], [], None, []))
        self.assertEqual(answer['passed_waiters'], self.PASSED)
        self.assertTrue(self.read(remote, self.PRODUCER_READS + ['/check-runs/201', '/actions/runs/102', '/actions/workflows/302']))

    def test_approval_order_source_approved_after_producer_start_refuses_even_on_failure(self):
        self.publish([self.own(bundle1087.START + 1), self.waiter(42, bundle1087.START + 2)])
        for conclusion in ('success', 'failure'):
            with self.subTest(conclusion=conclusion):
                remote = self.on_dev(conclusion=conclusion)
                self.assertEqual(self.producer_refusal(remote, judgment=self.JUDGMENT),
                                 'The judged bundle contains a source approved after its producer began')

    def test_approval_order_only_explicit_failure_can_waive_dev_success(self):
        self.publish([self.own(), self.waiter(42, OWN + 1)])
        for conclusion in ('cancelled', None, 'neutral', 'skipped', 'timed_out'):
            with self.subTest(conclusion=conclusion):
                remote = self.on_dev(conclusion=conclusion)
                self.assertEqual(self.producer_refusal(remote, judgment=self.JUDGMENT), self.RED)

    def test_approval_order_failed_verdict_outside_dev_still_refuses(self):
        self.publish([self.own(), self.waiter(42, OWN + 1)])
        remote = self.with_producer(branch=bundle1087.BRANCH, conclusion='failure')
        self.assertEqual(self.producer_refusal(remote), self.RED)

    def test_approval_order_on_the_dev_branch_an_unauthenticated_verdict_still_refuses(self):
        self.publish([self.own(), self.waiter(42, OWN + 1)])
        remote = self.on_dev(conclusion='failure', app={'id': 1, 'slug': 'someone-else'})
        self.assertEqual(self.producer_refusal(remote, judgment=self.JUDGMENT),
                         'The check is not an authenticated protected Verdict')

    def test_approval_order_on_the_dev_branch_an_earlier_waiter_meets_the_red_verdict_and_refuses(self):
        self.publish([self.own(), self.waiter(42, OWN - 1), self.waiter(43, OWN + 1)])
        self.assertEqual(self.producer_refusal(self.on_dev(conclusion='failure'), judgment=self.JUDGMENT), self.RED)

    def test_approval_order_on_the_dev_branch_a_green_verdict_and_an_earlier_waiter_refuse_naming_only_the_earlier(self):
        self.publish([self.own(), self.waiter(42, OWN - 1), self.waiter(43, OWN + 1)])
        self.assertEqual(self.producer_refusal(self.on_dev(), judgment=self.JUDGMENT), TODAY % 'p-42 (items 42)')


class BundleUnchanged(bundle1087.Admission1087):
    def test_approval_order_does_not_apply_to_a_judged_bundle(self):
        # Both own sources were approved at 100 and 200; the waiter after them but not after the producer began.
        waiter = self.source(42, self.ordinary, bundle1087.START - 5, 3, False)
        self.publish(self.sources + [waiter])
        with self.assertRaisesRegex(bundle1087.admission.Refused, r'p-42 \(items 42\)'):
            self.admit()

    def test_approval_order_a_red_verdict_still_refuses_a_judged_bundle_with_only_later_work_waiting(self):
        waiter = self.source(42, self.ordinary, bundle1087.START + 5, 3, False)
        self.publish(self.sources + [waiter])
        self.remote.row('/check-runs/201')['conclusion'] = 'failure'
        with self.assertRaises(gauntlet_admission.Refused) as actual:
            self.admit()
        self.assertEqual(str(actual.exception), 'The exact producer attempt has no successful protected Verdict')

    def test_approval_order_keeps_the_producer_reason_shape_for_a_bundle(self):
        waiter = self.source(42, self.ordinary, bundle1087.START + 1, 3, False)
        self.publish(self.sources + [waiter])
        self.assertEqual(self.admit()['passed_waiters'], [
            {'piece_id': 'p-42', 'items': [42], 'approved_at_ms': bundle1087.START + 1}])


def load_tests(loader, tests, pattern):
    return unittest.TestSuite(case(name) for case in (ApprovalOrder, BundleUnchanged)
                              for name in loader.getTestCaseNames(case) if name.startswith('test_approval_order_'))


if __name__ == '__main__':
    unittest.main()
