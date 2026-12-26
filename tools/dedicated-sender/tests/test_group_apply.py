from __future__ import annotations

"""Invented files, an in-memory Core and no privileged launches or sends."""

import fcntl
import hashlib
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(HERE), str(Path(sys.argv.pop(1)) if len(sys.argv) > 1 else HERE.parent)]
import apply_groups as launcher
import group_policy as worker
import imessage_helper as sender
from imessage_spool import Refused

DIRECT = 'Owner@example.invalid'
HOST = 501
CLI = '/synthetic/tools/imessage_replies.py'
PROFILE = '/synthetic/operator.json'


def save(path, value, mode=0o600):
    path.write_text(json.dumps(value, separators=(',', ':'), sort_keys=True))
    path.chmod(mode)


def sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


class Interrupted(Exception):
    pass


class Apply(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.state = self.home / '.theseus-messages'
        self.policy = self.home / '.theseus-replies' / 'policy.json'
        self.candidates = self.home / 'candidates'
        for folder in (self.state, self.policy.parent, self.candidates):
            folder.mkdir(mode=0o700)
        self.candidates.chmod(0o2750)
        self.gid = self.candidates.stat().st_gid
        self.direct = self.state / 'approved-recipients'
        self.direct.write_text(DIRECT + '\n')
        self.direct.chmod(0o600)
        self.consent = dict(enabled=True, account='fixture', chat='iMessage;-;' + DIRECT,
                            handle=DIRECT, generation=3, host_uid=HOST, alias='direct', lapse='skip')
        save(self.policy, dict(self.consent, groups=[]))
        self.registry = self.state / 'approved-groups.json'
        self.rows = {}
        self.settled = []
        self.host = SimpleNamespace(pw_name='host')
        self.reader = SimpleNamespace(pw_name='reader')

    def propose(self, name, other='+15550100001', *, replaces=None, handles=None):
        guid = 'iMessage;+;' + name
        handles = sorted(handles or [DIRECT, other])
        key = sha('\n'.join([guid] + handles))
        alias = 'g-' + key[:12]
        obj = dict(v=1, guid=guid, identifier=name, display_name='fixture', first_seen_ms=1,
                   digest=key, members=handles)
        save(self.candidates / (key + '.json'), obj, 0o640)
        members = {'m-' + sha(h)[:12]: dict(label='masked', person='owner' if h == DIRECT else None)
                   for h in handles}
        self.rows[alias] = dict(obj, alias=alias, state='approved', seq=1, by='owner', at_ms=2,
                                greet=True, replaces=replaces, applied_ms=None, error=None, members=members)
        del self.rows[alias]['identifier']
        return alias

    def path(self, alias):
        return self.candidates / (self.rows[alias]['digest'] + '.json')

    def groups(self):
        raw = self.policy.read_bytes()
        policy = json.loads(raw)
        self.assertEqual(raw, worker.encode(policy))
        values = policy.pop('groups')
        self.assertEqual(policy, self.consent)
        self.assertEqual(self.direct.read_text(), DIRECT + '\n')
        self.assertEqual(values, sorted(values, key=lambda item: item['alias']))
        return {item['alias']: item for item in values}

    def apply_pending(self, records):
        return worker.apply(self.home, self.candidates, HOST, self.gid, records)

    def apply(self, row):
        result = self.apply_pending([row])
        self.assertEqual(result['alias'], row['alias'])
        return result['result']

    def fake(self, account, gid, args, data=b''):
        self.assertEqual(gid, self.gid)
        if account is self.reader:
            self.assertEqual(args, [str(launcher.PROGRAM), '--worker', 'host'])
            return self.apply_pending(json.loads(data))
        self.assertIs(account, self.host)
        self.assertEqual(args[:4], [CLI, '--profile', PROFILE, 'chats'])
        if args[4:] == ['pending']:
            return [r.copy() for r in self.rows.values() if r['state'] in ('approved', 'stopping')]
        verb, alias, seq, result, *extra = args[4:]
        self.assertEqual(verb, 'settle')
        record = self.rows[alias]
        if int(seq) != record['seq']:
            return {'settled': False}
        self.assertIn(record['state'], ('approved', 'stopping'))
        if result == 'applied':
            self.assertEqual(extra, [str(self.groups()[alias]['since_ms'])])
            record['applied_ms'] = int(extra[0])
            if record['replaces']:
                self.rows[record['replaces']]['state'] = 'stopped'
        else:
            self.assertEqual(extra, [])
        record.update(state=result, seq=int(seq) + 1)
        self.settled.append((alias, result))
        return {'settled': True}

    def run_helper(self):
        with patch.object(launcher, 'invoke', self.fake):
            launcher.once(self.host, self.reader, self.gid, CLI, PROFILE)

    def test_two_approvals_before_scan_and_stop_then_reapprove(self):
        first = self.propose('one')
        second = self.propose('two', '+15550100002')
        with patch.object(worker.time, 'time_ns', side_effect=[101000000, 109000000]):
            self.run_helper()
            self.run_helper()
        groups = self.groups()
        self.assertEqual({k: v['since_ms'] for k, v in groups.items()}, {first: 101, second: 109})
        self.assertEqual(set(json.loads(self.registry.read_text())), {first, second})
        self.assertEqual(sender.approved_group(self.state, first), ['+15550100001', DIRECT])
        self.assertRaises(Refused, sender.approved, self.state, ['+15550100001'])
        self.rows[first].update(state='stopping', seq=3)
        self.path(first).unlink()
        self.run_helper()
        self.assertEqual(self.groups(), {second: groups[second]})
        self.assertEqual(set(json.loads(self.registry.read_text())), {second})
        self.assertEqual(self.rows[first]['state'], 'stopped')
        self.propose('one')
        with patch.object(worker.time, 'time_ns', return_value=150000000):
            self.run_helper()
        self.assertEqual(self.groups()[first]['since_ms'], 150)
        self.assertEqual(self.groups()[second], groups[second])

    def test_replacement_replay_without_candidate_twice(self):
        keep = self.propose('other', '+15550100004')
        self.run_helper()
        unrelated = self.groups()[keep]
        for i in range(2):
            name = 'changed' + str(i)
            old = self.propose(name)
            self.run_helper()
            new = self.propose(name, '+15550100003', replaces=old)
            with patch.object(worker, 'finish', side_effect=Interrupted), self.assertRaises(Interrupted):
                self.run_helper()
            committed = self.groups()
            self.assertNotIn(old, committed)
            self.assertIn(new, committed)
            self.assertEqual(self.rows[old]['state'], 'applied')
            self.assertEqual(self.rows[new]['state'], 'approved')
            for alias in (old, new):
                self.assertRaises(Refused, sender.approved_group, self.state, alias)
            self.assertEqual(sender.approved_group(self.state, keep), ['+15550100004', DIRECT])
            self.path(new).unlink()
            with patch.object(worker, 'candidate', side_effect=AssertionError('already committed')):
                self.run_helper()
                self.run_helper()
            self.assertEqual(self.groups(), committed)
            self.assertEqual(committed[keep], unrelated)
            self.assertEqual(set(json.loads(self.registry.read_text())), set(committed))
            self.assertEqual((self.rows[old]['state'], self.rows[new]['state']), ('stopped', 'applied'))
            self.assertEqual(self.settled.count((new, 'applied')), 1)
            self.assertEqual(self.rows[new]['applied_ms'], committed[new]['since_ms'])

    def test_interrupted_swap_requires_original_approval_before_dispatch(self):
        keep = self.propose('unrelated', '+15550100004')
        old = self.propose('same')
        self.run_helper()
        new = self.propose('same', '+15550100003', replaces=old)
        with patch.object(worker, 'finish', side_effect=Interrupted), self.assertRaises(Interrupted):
            self.run_helper()
        self.path(new).unlink()
        committed = self.groups()
        marker = self.state / sender.CHANGE
        original = self.rows[new]
        before = marker.read_bytes(), self.registry.read_bytes(), list(self.settled)
        changed = dict(original['members'])
        changed[worker.member(DIRECT)] = dict(person='different', label='masked')
        for fields in ({'by': 'different'}, {'by': 'different', 'members': changed},
                       {'digest': original['digest'][:12] + '0' * 52}, {'members': {}},
                       {'guid': 'iMessage;+;wrong'}, {'replaces': None}, {'replaces': keep},
                       {'state': 'stopping'}, {'at_ms': 3}):
            self.rows[new] = dict(original, **fields)
            with self.assertRaises(Refused):
                self.run_helper()
            self.assertEqual((marker.read_bytes(), self.registry.read_bytes(), self.settled), before)
            self.assertEqual(self.groups(), committed)
            for alias in (old, new):
                self.assertRaises(Refused, sender.approved_group, self.state, alias)
            self.assertEqual(sender.approved_group(self.state, keep), ['+15550100004', DIRECT])
        # A fresh sequence can still settle the same verified approval.
        self.rows[new] = dict(original, seq=2)
        self.run_helper()
        self.run_helper()
        self.assertFalse(marker.exists())
        self.assertEqual(self.groups(), committed)
        self.assertEqual(self.rows[new]['applied_ms'], committed[new]['since_ms'])
        self.assertEqual(self.rows[old]['state'], 'stopped')
        self.assertEqual(self.settled.count((new, 'applied')), 1)
        self.assertEqual(sender.approved_group(self.state, new), ['+15550100003', DIRECT])

    def test_replay_checks_policy_after_sender_cleanup(self):
        old = self.propose('replaced')
        self.run_helper()
        new = self.propose('replaced', '+15550100003', replaces=old)
        unlink = os.unlink

        def interrupt_marker_removal(name, **kwargs):
            if name == sender.CHANGE:
                raise Interrupted()
            unlink(name, **kwargs)

        with patch.object(worker.os, 'unlink', interrupt_marker_removal), self.assertRaises(Interrupted):
            self.run_helper()
        self.assertEqual(set(json.loads(self.registry.read_text())), {new})
        self.path(new).unlink()
        original = self.policy.read_bytes()
        changed = json.loads(original)
        changed['groups'][0]['since_ms'] += 1
        save(self.policy, changed)
        self.assertRaises(Refused, self.run_helper)
        self.assertEqual(self.rows[new]['state'], 'approved')
        self.assertEqual(self.rows[old]['state'], 'applied')
        self.assertRaises(Refused, sender.approved_group, self.state, new)
        self.policy.write_bytes(original)
        self.run_helper()
        self.run_helper()
        self.assertEqual(self.rows[new]['applied_ms'], self.groups()[new]['since_ms'])
        self.assertEqual(self.rows[old]['state'], 'stopped')
        self.assertEqual(self.settled.count((new, 'applied')), 1)
        self.assertEqual(sender.approved_group(self.state, new), ['+15550100003', DIRECT])

    def test_unrelated_record_cannot_release_interrupted_stop(self):
        alias = self.propose('stop')
        self.run_helper()
        self.rows[alias].update(state='stopping', seq=3)
        with patch.object(worker, 'finish', side_effect=Interrupted), self.assertRaises(Interrupted):
            self.run_helper()
        other = self.propose('unrelated')
        self.assertRaises(Refused, self.apply, self.rows[other])
        self.assertRaises(Refused, sender.approved_group, self.state, alias)
        self.assertEqual(self.groups(), {})
        self.assertEqual(set(json.loads(self.registry.read_text())), {alias})
        self.run_helper()
        self.assertEqual(set(self.groups()), {other})
        self.assertEqual(self.rows[alias]['state'], 'stopped')

    def test_interrupted_add_rolls_back_when_candidate_disappears(self):
        alias = self.propose('lost')
        with patch.object(worker, 'replace_policy', side_effect=Interrupted), self.assertRaises(Interrupted):
            self.run_helper()
        self.assertIn(alias, json.loads(self.registry.read_text()))
        self.assertRaises(Refused, sender.approved_group, self.state, alias)
        self.path(alias).unlink()
        self.run_helper()
        self.run_helper()
        self.assertEqual(self.groups(), {})
        self.assertEqual(json.loads(self.registry.read_text()), {})
        self.assertEqual(self.settled, [(alias, 'failed:candidate_gone')])

    def interrupted_stops(self):
        first = self.propose('first')
        second = self.propose('second', '+15550100002')
        self.run_helper()
        for alias, seq in ((first, 3), (second, 7)):
            self.rows[alias].update(state='stopping', seq=seq, at_ms=201)
            self.path(alias).unlink()
        with patch.object(worker, 'finish', side_effect=Interrupted), self.assertRaises(Interrupted):
            self.run_helper()
        self.assertEqual(set(self.groups()), {second})
        self.assertEqual(set(json.loads(self.registry.read_text())), {first, second})
        self.assertRaises(Refused, sender.approved_group, self.state, first)
        self.settled.clear()
        return first, second

    def check_stop_recovery(self, first, second):
        self.run_helper()
        self.run_helper()
        self.assertEqual(self.settled, [(first, 'stopped'), (second, 'stopped')])
        self.assertEqual([self.rows[k]['state'] for k in (first, second)], ['stopped', 'stopped'])
        self.assertEqual(self.groups(), {})
        self.assertEqual(json.loads(self.registry.read_text()), {})
        self.assertFalse((self.state / sender.CHANGE).exists())

    def test_equal_time_stops_original_order(self):
        self.check_stop_recovery(*self.interrupted_stops())

    def test_equal_time_stops_reversed_order(self):
        first, second = self.interrupted_stops()
        self.rows = {second: self.rows[second], first: self.rows[first]}
        self.check_stop_recovery(first, second)

    def test_reordered_stop_rejects_missing_or_mismatched_approval(self):
        first, second = self.interrupted_stops()
        saved = self.rows.pop(first)
        marker = self.state / sender.CHANGE
        unchanged = (marker.read_bytes(), self.policy.read_bytes(), self.registry.read_bytes())
        for fields in (None, {'by': 'other'}, {'digest': saved['digest'][:12] + '0' * 52}):
            if fields:
                self.rows[first] = dict(saved, **fields)
            self.assertRaises(Refused, self.run_helper)
            self.assertEqual((marker.read_bytes(), self.policy.read_bytes(), self.registry.read_bytes()),
                             unchanged)
            self.assertFalse(self.settled)
        self.rows[first] = dict(saved, seq=9)
        self.check_stop_recovery(first, second)

    def test_three_equal_time_stops_all_positions(self):
        for position in range(3):
            with self.subTest(position=position):
                aliases = [self.propose(f'chat{position}-{n}') for n in range(3)]
                self.run_helper()
                for n, alias in enumerate(aliases):
                    self.rows[alias].update(state='stopping', seq=3+n, at_ms=201)
                with patch.object(worker, 'finish', side_effect=Interrupted), self.assertRaises(Interrupted):
                    self.run_helper()
                first, *others = aliases
                order = others.copy()
                order.insert(position, first)
                self.rows = {k: self.rows[k] for k in order}
                self.settled.clear()
                self.run_helper()
                self.run_helper()
                self.assertEqual(self.settled, [(k, 'stopped') for k in aliases])
                self.assertEqual(self.groups(), {})
                self.assertEqual(json.loads(self.registry.read_text()), {})

    def test_reordered_replacement_keeps_original_start_before_next_approval(self):
        old = self.propose('swap')
        self.run_helper()
        new = self.propose('swap', '+15550100006', replaces=old)
        other = self.propose('later')
        with patch.object(worker, 'finish', side_effect=Interrupted), self.assertRaises(Interrupted):
            self.run_helper()
        since = self.groups()[new]['since_ms']
        self.path(new).unlink()
        self.rows = {k: self.rows[k] for k in (other, old, new)}
        self.run_helper()
        self.run_helper()
        self.assertEqual(self.settled, [(old, 'applied'), (new, 'applied'), (other, 'applied')])
        self.assertEqual(self.rows[new]['applied_ms'], since)
        self.assertEqual(self.rows[old]['state'], 'stopped')
        self.assertEqual(set(self.groups()), {new, other})
        self.assertEqual(set(json.loads(self.registry.read_text())), {new, other})

    def test_launcher_only_settles_unique_pending_aliases(self):
        alias = self.propose('one')
        row = self.rows[alias]
        def pending(*args):
            self.assertEqual(args, ('pending',))
            return [row]
        for result in (dict(alias='g-000000000000', result='failed:not_enrolled'),
                       dict(alias=alias, seq=2, result='failed:not_enrolled'),
                       dict(alias=alias, result='stopped')):
            self.assertRaises(ValueError, launcher.run_pass, pending, lambda rows: result)
        self.assertRaises(ValueError, launcher.run_pass, lambda *args: [row, row], self.fail)

    def test_reader_refuses_more_than_one_match(self):
        first, second = self.interrupted_stops()
        rows = [self.rows[second], self.rows[first], self.rows[first]]
        self.assertRaises(Refused, self.apply_pending, rows)
        self.assertTrue((self.state / sender.CHANGE).exists())
        self.assertFalse(self.settled)

    def test_interrupted_stop_finishes_registry(self):
        alias = self.propose('stop')
        self.run_helper()
        self.rows[alias].update(state='stopping', seq=3)
        self.path(alias).unlink()
        with patch.object(worker, 'finish', side_effect=Interrupted), self.assertRaises(Interrupted):
            self.run_helper()
        self.assertEqual(self.groups(), {})
        self.assertIn(alias, json.loads(self.registry.read_text()))
        self.run_helper()
        self.run_helper()
        self.assertEqual(json.loads(self.registry.read_text()), {})
        self.assertEqual(self.settled, [(alias, 'applied'), (alias, 'stopped')])

    def test_interrupted_add_retries_without_touching_other_consent(self):
        self.consent.update(lapse='catch-up', future_field='preserve this value')
        save(self.policy, dict(self.consent, groups=[]))
        alias = self.propose('retry')
        with patch.object(worker, 'replace_policy', side_effect=Interrupted), self.assertRaises(Interrupted):
            self.run_helper()
        self.run_helper()
        self.run_helper()
        self.assertEqual(self.settled, [(alias, 'applied')])
        self.assertEqual(set(self.groups()), {alias})
        self.assertEqual(sender.approved_group(self.state, alias), ['+15550100001', DIRECT])

    def test_stale_settle_rereads_and_does_not_refresh_time(self):
        alias = self.propose('stale')
        real = self.apply_pending
        def stale_once(records):
            outcome = real(records)
            if records[0]['seq'] == 1:
                self.path(alias).unlink()
                self.rows[alias]['seq'] += 1
            return outcome
        with patch.object(self, 'apply_pending', side_effect=stale_once) as calls, \
                patch.object(worker.time, 'time_ns', side_effect=[93000000]):
            self.run_helper()
        self.assertEqual(calls.call_count, 2)
        self.assertEqual(self.settled, [(alias, 'applied')])
        self.assertEqual(self.rows[alias]['applied_ms'], 93)

    def test_actor_candidate_and_policy_refusals(self):
        alias = self.propose('guard')
        row = self.rows[alias]
        for fields in ({'by': 'other'}, {'by': None}, {'members': {}}, {'by': ''}):
            self.assertEqual(self.apply(dict(row, **fields)), 'failed:not_enrolled')
        path = self.path(alias)
        original = json.loads(path.read_text())
        for fields in ({'digest': '0' * 64}, {'guid': 'any;+;other'}, {'members': [DIRECT, DIRECT]},
                       {'identifier': '../\n'}, {'v': True}):
            save(path, dict(original, **fields), 0o640)
            self.assertEqual(self.apply(row), 'failed:digest_mismatch')
        path.unlink()
        self.assertEqual(self.apply(row), 'failed:candidate_gone')
        oversized = self.propose('three', handles=[DIRECT, '+123', '+124'])
        self.assertEqual(self.apply(self.rows[oversized]), 'failed:too_many_members')
        absent = self.propose('absent', handles=[DIRECT.lower(), '+123'])
        self.assertEqual(self.apply(dict(self.rows[absent], members=row['members'])), 'failed:not_enrolled')
        self.assertEqual(self.groups(), {})
        save(self.policy, self.consent)
        self.assertEqual(self.apply(row), 'failed:reader_not_ready')
        self.assertFalse(self.registry.exists())

    def test_collisions_and_unrelated_replacement_leave_files_alone(self):
        keep = self.propose('keep')
        self.run_helper()
        alias = self.propose('other', replaces=keep)
        self.assertEqual(self.apply(self.rows[alias]), 'failed:digest_mismatch')
        groups = self.groups()
        registry = json.loads(self.registry.read_text())
        registry[alias] = ['+11234', DIRECT]
        save(self.registry, registry)
        self.assertEqual(self.apply(dict(self.rows[alias], replaces=None)), 'failed:digest_mismatch')
        altered = dict(self.rows[keep], digest=self.rows[keep]['digest'][:12] + '0' * 52)
        self.assertRaises(Refused, self.apply, altered)
        self.assertEqual(self.groups(), groups)
        self.assertEqual(json.loads(self.registry.read_text()), registry)

    def test_policy_write_error_cannot_revoke_replaced_chat(self):
        old = self.propose('chat')
        self.run_helper()
        new = self.propose('chat', '+12222', replaces=old)
        with patch.object(worker, 'replace_policy', side_effect=OSError):
            self.run_helper()
        self.assertEqual(set(self.groups()), {old})
        self.assertEqual(set(json.loads(self.registry.read_text())), {old})
        self.assertEqual(self.rows[old]['state'], 'applied')
        self.assertEqual(self.rows[new]['state'], 'failed:write_failed')

    def test_reader_protocol_under_both_pass_locks(self):
        alias = self.propose('locks')
        events, rename, sync = [], os.replace, os.fsync
        def locked_replace(src, dst, **kwargs):
            if dst == 'policy.json':
                self.assertRegex(src, r'^\.writing-[A-F0-9]{8}(-[A-F0-9]{4}){3}-[A-F0-9]{12}$')
                info = (self.policy.parent / src).stat()
                self.assertEqual((info.st_uid, stat.S_IMODE(info.st_mode)), (os.geteuid(), 0o600))
                for folder in (self.state, self.policy.parent):
                    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
                    try:
                        self.assertRaises(BlockingIOError, fcntl.flock, fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    finally:
                        os.close(fd)
                self.assertIn(alias, json.loads(self.registry.read_text()))
                events.append(('rename', info.st_ino))
            return rename(src, dst, **kwargs)
        def synced(fd):
            events.append(('sync', os.fstat(fd).st_ino))
            sync(fd)
        with patch.object(os, 'replace', locked_replace), patch.object(os, 'fsync', synced):
            self.run_helper()
        inode = self.policy.stat().st_ino
        i = events.index(('rename', inode))
        self.assertEqual(events[i-1:i+2], [('sync', inode), ('rename', inode),
                                          ('sync', self.policy.parent.stat().st_ino)])

    def test_unsafe_files_do_not_grant_access(self):
        alias = self.propose('unsafe')
        path = self.path(alias)
        path.chmod(0o644)
        self.assertEqual(self.apply(self.rows[alias]), 'failed:digest_mismatch')
        path.chmod(0o640)
        path.rename(self.home / 'target')
        path.symlink_to(self.home / 'target')
        self.assertRaises(OSError, self.apply, self.rows[alias])
        self.assertFalse(self.registry.exists())
        self.assertEqual(self.groups(), {})

    def test_private_registry_keeps_handle_bytes_and_rejects_wrong_member_approval(self):
        alias = self.propose('case', 'Another@example.invalid')
        row = self.rows[alias]
        members = dict(row['members'])
        members.pop('m-' + sha('Another@example.invalid')[:12])
        members['m-' + sha('unapproved@example.invalid')[:12]] = dict(person=None, label='masked')
        self.assertEqual(self.apply(dict(row, members=members)), 'failed:digest_mismatch')
        self.run_helper()
        self.assertEqual(sender.approved_group(self.state, alias), ['Another@example.invalid', DIRECT])
        self.direct.write_text(DIRECT.lower() + '\n')
        self.assertEqual(sender.approved_group(self.state, alias), ['Another@example.invalid', DIRECT])

    def test_launcher_rejects_checkout_and_root_child(self):
        with patch.object(launcher.subprocess, 'Popen', side_effect=AssertionError('process started')):
            self.assertRaises(ValueError, launcher.main, ['--once', 'host', CLI, PROFILE])
            self.assertRaises(ValueError, launcher.invoke, SimpleNamespace(pw_uid=0), 42, [CLI])


    def test_uncertain_policy_rename_and_lost_settle_response(self):
        alias = self.propose('uncertain')
        rename = worker.replace_policy
        def after_commit(*args):
            rename(*args)
            raise OSError()
        with patch.object(worker, 'replace_policy', after_commit), self.assertRaises(OSError):
            self.run_helper()
        self.assertFalse(self.settled)
        self.path(alias).unlink()
        original = self.groups()
        def lost_result(*args):
            reply = self.fake(*args)
            if isinstance(reply, dict) and reply.get('settled'):
                raise Interrupted()
            return reply
        with patch.object(launcher, 'invoke', lost_result), self.assertRaises(Interrupted):
            launcher.once(self.host, self.reader, self.gid, CLI, PROFILE)
        self.run_helper()
        self.assertEqual(self.groups(), original)
        self.assertEqual(self.settled, [(alias, 'applied')])

    def interrupt_before_settle(self):
        fake = self.fake

        def interrupted(account, gid, args, data=b''):
            if account is self.host and args[4] == 'settle':
                raise Interrupted()
            return fake(account, gid, args, data)

        with patch.object(self, 'fake', side_effect=interrupted), self.assertRaises(Interrupted):
            self.run_helper()
        self.assertFalse((self.state / sender.CHANGE).exists())

    def test_host_interruption_after_swap_does_not_fail_a_committed_approval(self):
        old = self.propose('swap')
        self.run_helper()
        new = self.propose('swap', '+15550100006', replaces=old)
        self.interrupt_before_settle()
        self.path(new).unlink()
        committed = self.groups()
        registry = self.registry.read_bytes()
        self.assertEqual(set(json.loads(registry)), {new})
        self.assertEqual(set(committed), {new})
        row = self.rows[new]
        # Even when the target alias changed, a failure cannot restore the
        # predecessor that the policy already dropped.
        self.assertRaises(Refused, self.apply, dict(row, alias='g-000000000000'))
        for fields in ({'by': 'other'}, {'members': {}}, {'guid': 'iMessage;+;wrong'},
                       {'digest': row['digest'][:12] + '0' * 52}):
            self.rows[new] = dict(row, **fields)
            self.assertRaises(Refused, self.run_helper)
            self.assertEqual(self.settled, [(old, 'applied')])
            self.assertEqual((self.rows[old]['state'], self.rows[new]['state']), ('applied', 'approved'))
            self.assertEqual(self.groups(), committed)
            self.assertEqual(self.registry.read_bytes(), registry)
        self.rows[new] = row
        self.run_helper()
        self.run_helper()
        self.assertEqual(self.settled, [(old, 'applied'), (new, 'applied')])
        self.assertEqual(self.rows[old]['state'], 'stopped')
        self.assertEqual(self.rows[new]['applied_ms'], committed[new]['since_ms'])

    def test_unreadable_policy_after_worker_return_keeps_core_pending(self):
        alias = self.propose('ready')
        self.interrupt_before_settle()
        policy = self.policy.read_bytes()
        save(self.policy, self.consent)
        self.assertRaises(Refused, self.run_helper)
        self.assertFalse(self.settled)
        self.policy.write_bytes(policy)
        self.run_helper()
        self.assertEqual(self.settled, [(alias, 'applied')])

    def test_host_interruption_after_stop_does_not_fail_a_committed_removal(self):
        alias = self.propose('stop')
        self.run_helper()
        self.rows[alias].update(state='stopping', seq=3)
        self.interrupt_before_settle()
        self.rows[alias]['by'] = 'other'
        self.assertRaises(Refused, self.run_helper)
        self.assertEqual(self.settled, [(alias, 'applied')])
        self.assertEqual(self.groups(), {})
        self.assertEqual(json.loads(self.registry.read_text()), {})
        self.rows[alias]['by'] = 'owner'
        self.run_helper()
        self.run_helper()
        self.assertEqual(self.settled, [(alias, 'applied'), (alias, 'stopped')])

    def test_reconcile_committed_files_without_a_marker_and_recheck_person(self):
        alias = self.propose('reconcile')
        self.apply(self.rows[alias])
        self.path(alias).unlink()
        self.registry.unlink()
        self.assertRaises(Refused, self.apply, dict(self.rows[alias], by='other'))
        self.assertFalse(self.registry.exists())
        self.run_helper()
        self.assertEqual(sender.approved_group(self.state, alias), ['+15550100001', DIRECT])
        self.assertEqual(self.settled, [(alias, 'applied')])

    def test_pipe_contract_without_switching_accounts(self):
        # Exercise the real bounded pipes, intercept credential changes and
        # run only a synthetic echo as the current, unprivileged test login.
        self.assertNotEqual(os.getuid(), 0)
        user = SimpleNamespace(pw_uid=501, pw_gid=20, pw_dir=str(self.home))
        popen = launcher.subprocess.Popen
        def echo(command, **kwargs):
            self.assertEqual(command, ['/usr/bin/python3', '-I', '-B', '-S', CLI])
            self.assertEqual(kwargs.pop('user'), 501)
            self.assertEqual(kwargs.pop('group'), 20)
            self.assertEqual(kwargs.pop('extra_groups'), [42])
            return popen(command[:-1] + ['-c', 'import sys; print(sys.stdin.read())'], **kwargs)
        with patch.object(launcher.subprocess, 'Popen', echo):
            body = ['fixture' * 10000]
            self.assertEqual(launcher.invoke(user, 42, [CLI], json.dumps(body).encode()), body)
            with self.assertRaises(ValueError):
                launcher.invoke(user, 42, [CLI], b'invalid')

    def test_failed_approval_and_stale_reply_must_use_exact_wire_types(self):
        alias = self.propose('invalid')
        self.path(alias).unlink()
        self.run_helper()
        self.assertEqual(self.settled, [(alias, 'failed:candidate_gone')])
        row = dict(self.rows[alias], state='approved')
        def malformed(*args):
            return [row] if args == ('pending',) else {'settled': 1}
        with self.assertRaises(ValueError):
            launcher.run_pass(malformed, lambda rows: dict(alias=alias, result='failed:reader_not_ready'))


if __name__ == '__main__':
    unittest.main(verbosity=2)
