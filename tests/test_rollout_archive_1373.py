from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import threading
import time
import unittest
from unittest import mock
import uuid

from aim_next import route_pins
import test_hosted_recovery_1104 as recovery


class Rollouts(unittest.TestCase):
    for name in ('StoreCase', 'setUp', 'guard', 'token', 'claim', 'everyone', 'create_topic',
                 'command', 'sql', 'prepare', 'workspace', 'save_draft', 'turn', 'recovery'):
        locals()[name] = getattr(recovery.RecoveryCase, name)

    def replace(self, *, age=86400001):
        self.recovery()
        for i in range(3):
            self.turn('turn-%d' % i)
        key = self.recovery()['intent']['id']
        self.recovery('creating', intent_id=key)
        self.current = str(uuid.uuid4())
        self.recovery('created', intent_id=key, thread_id=self.current)
        self.recovery('persisted', intent_id=key)
        self.recovery('activate', intent_id=key)
        if age:
            self.now += age
            self.t = self.token(self.g)
        self.old = self.dest['thread_id']

    def page(self):
        return self.store.hosted_rollout_page(self.g, self.t, '')['candidates']

    def pin_elsewhere(self):
        binding = self.store._recovery_binding('agent-b')
        pin = dict(v=1, binding=binding, destination=dict(self.dest, kind=route_pins.QUEUE_KIND))
        self.sql('INSERT INTO metadata(key,value) VALUES(?,?)', (route_pins._key(binding), json.dumps(pin)))

    def test_only_committed_replacement_and_no_other_pin(self):
        self.assertFalse(self.page())
        self.replace()
        self.assertEqual([item['thread'] for item in self.page()], [self.old])
        self.pin_elsewhere()
        self.assertFalse(self.page())

    def test_young_replacement_expired_lease_and_incomplete_proof_retain_rollout(self):
        self.replace(age=0)
        self.assertFalse(self.page())
        self.now += 86400001
        self.assertEqual(self.store.hosted_rollout_page(self.g, self.t, '')['status'], 'lost')
        self.t = self.token(self.g)
        self.assertTrue(self.page())
        self.sql("DELETE FROM metadata WHERE key LIKE 'hosted_recovery_intent.v1:%'")
        self.assertFalse(self.page())

    def test_open_turn_or_managed_seat_preserves_history(self):
        self.replace()
        self.sql("INSERT INTO hosted_turns(attempt_id,recipient_id,thread_id,turn_id,mode,client_id,"
                 "announced_seq,handed_ms) VALUES ('other','agent-b',?,'open','start','client',1,1)", (self.old,))
        self.assertFalse(self.page())
        self.sql("UPDATE hosted_turns SET final_status='completed' WHERE turn_id='open'")
        self.assertTrue(self.page())
        self.sql("INSERT INTO hosted_seats(id,workspace_id,agent_id,inviter_id,owner_id,role,state,"
                 "stage,version,created_ms,thread_id) VALUES ('s','w1','agent-b','owner','owner',"
                 "'builder','refused','persist',1,1,?)", (self.old,))
        self.assertFalse(self.page())

    def test_unresolved_recovery_or_bad_pin_prevents_retirement(self):
        self.replace()
        key = 'hosted_recovery.v1:agent-a'
        state = json.loads(self.sql("SELECT value FROM metadata WHERE key=?", (key,))[0][0])
        for pending in [dict(probe=dict(thread_id=self.old)),
                        dict(intent=dict(phase='prepared', old=state['receipt']['new'], new=self.dest))]:
            self.sql('UPDATE metadata SET value=? WHERE key=?', (json.dumps(dict(state, **pending)), key))
            self.assertFalse(self.page())
        self.sql('UPDATE metadata SET value=? WHERE key=?', (json.dumps(state), key))
        self.assertTrue(self.page())
        self.sql("INSERT INTO metadata(key,value) VALUES('route_pin.v1:bad','{}')")
        self.assertFalse(self.page())

    def rollout(self, thread, recent=False):
        folder = self.home / 'sessions/2026/11/08'
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / ('rollout-2026-11-08T13-48-21-%s.jsonl' % thread)
        path.write_bytes(json.dumps(dict(type='session_meta', payload=dict(id=thread))).encode()
                         + b'\n' + b'{}\n' * 400000)
        if not recent:
            os.utime(path, (time.time()-90000,) * 2)
        return path.resolve(strict=True)

    def start(self, protected=(), *, wait=True):
        from aim_next import rollout_archive
        self.root = self.path.parent.resolve(strict=True) / 'ssd'
        self.root.mkdir(exist_ok=True)
        self.host = mock.Mock(threads=dict.fromkeys([self.current, *protected]))
        self.archive = rollout_archive.Archive(self.root)
        mounted = mock.patch.object(rollout_archive, 'mounted', return_value=True)
        self.mounted = mounted.start()
        self.addCleanup(mounted.stop)
        opened = mock.patch.object(rollout_archive.host_work, 'has_open_files', return_value=False)
        self.opened = opened.start()
        self.addCleanup(opened.stop)
        self.tick(wait=wait)

    def tick(self, *, wait=True):
        def core(method, *args):
            return getattr(self.store, method)(self.g, self.t, *args)
        self.archive.tick(time.monotonic(), core, self.host)
        if wait and self.archive.worker:
            self.archive.worker.join(10)
            self.assertFalse(self.archive.worker.is_alive())

    def test_verified_archive_logged_only_after_final_fence(self):
        self.replace()
        old = self.rollout(self.old)
        current = self.rollout(self.current)
        unknown = self.rollout(str(uuid.uuid4()))
        body, info = old.read_bytes(), old.stat()
        self.start()
        self.opened.assert_called_once_with(old)
        self.assertTrue(old.exists())
        archive, = self.root.rglob('*.jsonl')
        self.assertEqual(archive.read_bytes(), body)
        self.tick()
        self.assertFalse(old.exists())
        self.assertTrue(current.exists() and unknown.exists())
        self.host.log.write.assert_called_once_with('rollout_archived', thread=self.old,
            source=str(old), archive=str(archive), sha256=hashlib.sha256(body).hexdigest(),
            bytes=len(body), bytes_reclaimed=info.st_blocks * 512)

    def test_new_pin_after_copy_keeps_original(self):
        self.replace()
        old = self.rollout(self.old)
        self.start()
        self.assertTrue(list(self.root.rglob('*.jsonl')))
        self.pin_elsewhere()
        self.tick()
        self.assertTrue(old.exists())
        self.host.log.write.assert_not_called()

    def test_assessment_owns_a_replaced_thread_even_if_attached_during_copy(self):
        self.replace()
        old = self.rollout(self.old)
        self.start()
        self.assertTrue(list(self.root.rglob('*.jsonl')))
        self.sql('INSERT INTO metadata(key,value) VALUES(?,?)',
                 ('assessment_thread.v1:' + self.old, 'assessment-1'))
        self.tick()
        self.assertTrue(old.exists())
        self.host.log.write.assert_not_called()
        self.start()
        self.opened.assert_not_called()

    def assessment(self):
        source = self.sql("SELECT id FROM messages WHERE topic_id='t1' LIMIT 1")[0][0]
        requested = self.command('assessment.request', dict(assessor_id='agent-a', team=['agent-b'],
            assignment='Check the synthetic work', source_message_ids=[source], operator_id='owner'),
            {'topic_id': 't1'})
        self.assertEqual(requested['status'], 'committed', requested)
        return requested['result']['assessment_id']

    def attach(self, identity, thread):
        return self.command('assessment.attach', dict(thread_id=thread, runtime_digest='a' * 64),
                            {'assessment_id': identity}, actor='agent-a')

    def test_assessment_attaching_inside_last_volume_check_keeps_its_rollout(self):
        self.replace()
        identity = self.assessment()
        old = self.rollout(self.old)
        self.start()
        def attach_before_decision(root):
            self.assertEqual(self.attach(identity, self.old)['status'], 'committed')
            return True
        self.mounted.side_effect = attach_before_decision
        self.tick()
        self.assertTrue(old.exists())
        self.assertFalse(self.page())
        self.host.log.write.assert_not_called()

    def test_lease_expiring_inside_last_volume_check_keeps_original(self):
        self.replace()
        old = self.rollout(self.old)
        self.start()
        def expire_during_check(root):
            self.now += 130000
            return True
        self.mounted.side_effect = expire_during_check
        self.tick()
        self.assertTrue(old.exists())
        self.assertEqual(self.store.hosted_rollout_page(self.g, self.t, '')['status'], 'lost')
        self.host.log.write.assert_not_called()

    def test_retirement_wins_before_unlink_and_restarts_after_interruption(self):
        self.replace()
        identity = self.assessment()
        old = self.rollout(self.old)
        self.start()
        attempted = []
        def interrupt(path):
            self.assertEqual(path, old)
            attempted.append(self.attach(identity, self.old))
            raise OSError('simulated interruption before removal')
        with mock.patch.object(Path, 'unlink', interrupt):
            self.tick()
        self.assertEqual(len(attempted), 1)
        self.assertEqual(attempted[0]['status'], 'rejected', attempted[0])
        self.assertEqual(attempted[0]['error']['code'], 'ASSESSMENT_THREAD_REUSED')
        self.assertTrue(old.exists())
        self.host.log.write.assert_not_called()
        self.start()
        self.tick()
        self.assertFalse(old.exists())
        self.assertEqual(self.attach(identity, self.old)['error']['code'], 'ASSESSMENT_THREAD_REUSED')
        self.assertEqual(self.attach(identity, str(uuid.uuid4()))['status'], 'committed')

    def test_expired_grant_requires_new_lease_and_verification(self):
        self.replace()
        old = self.rollout(self.old)
        self.start()
        reserve = self.store.reserve_hosted_rollout
        def expire_after_commit(*args):
            decision = reserve(*args)
            self.now = decision['lease_until_ms']
            return decision
        with mock.patch.object(self.store, 'reserve_hosted_rollout', side_effect=expire_after_commit):
            self.tick()
        self.assertTrue(old.exists())
        self.host.log.write.assert_not_called()
        self.t = self.token(self.g)
        self.start()
        self.tick()
        self.assertFalse(old.exists())

    def test_changed_files_after_reservation_cannot_reuse_old_digest(self):
        self.replace()
        old = self.rollout(self.old)
        self.start()
        saved, = self.root.rglob('*.jsonl')
        reserve = self.store.reserve_hosted_rollout
        def change_after_commit(*args):
            decision = reserve(*args)
            self.assertEqual(decision['status'], 'reserved')
            for path in (old, saved):
                with path.open('ab') as stream:
                    stream.write(b'{}\n')
                os.utime(path, (time.time()-90000,) * 2)
            return decision
        with mock.patch.object(self.store, 'reserve_hosted_rollout', side_effect=change_after_commit):
            self.tick()
        self.assertTrue(old.exists())
        self.start()
        self.tick()
        self.assertTrue(old.exists())
        self.host.log.write.assert_not_called()

    def test_loop_shutdown_cancels_stream_and_cleans_private_temp(self):
        from aim_next import effects_runner, rollout_archive
        self.replace()
        old = self.rollout(self.old)
        copying = threading.Event()
        digest = rollout_archive._digest
        def pause(stream, output=None, **kwargs):
            if output is not None:
                copying.set()
                getattr(self.archive, 'stopping', threading.Event()).wait(5)
            return digest(stream, output, **kwargs)
        profile = mock.Mock(instance_id='test-instance', db_path=self.path)
        watch = mock.Mock(stopped=True)
        watch.wait.return_value = {'dirty': False}
        loop = effects_runner.EffectsLoop(profile, self.store, self.g, watch, {}, selected_executable='fixture')
        with mock.patch.object(rollout_archive, '_digest', side_effect=pause):
            self.start(wait=False)
            loop.rollout_archive = self.archive
            self.assertTrue(copying.wait(5))
            self.assertEqual(loop.run()['status'], 'stopped')
            self.assertFalse(self.archive.worker.is_alive())
            self.assertTrue(self.archive.stopping.is_set())
        self.assertTrue(old.exists())
        self.assertFalse([entry for entry in self.root.rglob('*') if entry.is_file()])
        self.host.log.write.assert_not_called()

    def test_shutdown_just_after_link_leaves_one_reusable_verified_file(self):
        self.replace()
        old = self.rollout(self.old)
        published = threading.Event()
        link = os.link
        def pause(source, target):
            link(source, target)
            published.set()
            self.archive.stopping.wait(5)
        with mock.patch.object(os, 'link', side_effect=pause):
            self.start(wait=False)
            self.assertTrue(published.wait(5))
            self.archive.close()
            self.assertFalse(self.archive.worker.is_alive())
        saved, = [entry for entry in self.root.rglob('*') if entry.is_file()]
        self.assertEqual(saved.stat().st_nlink, 1)
        self.assertEqual(saved.read_bytes(), old.read_bytes())
        self.assertTrue(old.exists())
        self.start()
        self.tick()
        self.assertFalse(old.exists())

    def test_shutdown_before_retirement_revalidates_existing_archive_on_machine_tick(self):
        from aim_next import effects_runner, rollout_archive
        self.replace()
        old = self.rollout(self.old)
        self.start()
        saved, = self.root.rglob('*.jsonl')
        inode = saved.stat().st_ino
        profile = mock.Mock(instance_id='test-instance', db_path=self.path)
        sample = dict(disk_free_bytes=52000000000, disk_floor_bytes=50000000000,
                      power_source='ac', battery_percent=75, disk_deferred=True)
        loop = effects_runner.EffectsLoop(profile, self.store, self.g, mock.Mock(stopped=False), {},
                                         selected_executable='fixture', machine_sampler=lambda: sample)
        loop.token = self.t
        loop.host = self.host
        loop.rollout_archive = rollout_archive.Archive(self.root)
        loop._machine_tick(0)
        self.assertIsNone(loop.rollout_archive.worker)
        sample['disk_deferred'] = False
        loop._machine_tick(60)
        loop.rollout_archive.worker.join(10)
        self.assertTrue(old.exists())
        loop._machine_tick(120)
        self.assertFalse(old.exists())
        self.assertEqual(saved.stat().st_ino, inode)
        self.host.log.write.assert_called_once()

    def test_no_implicit_instance_or_fallback_when_drive_absent(self):
        from aim_next import rollout_archive
        self.replace()
        old = self.rollout(self.old)
        config = self.path.parent / 'landing.json'
        root = Path('/Volumes/fixture-offline-1373/private')
        with mock.patch.dict(os.environ, {'THESEUS_LANDING_CONFIG': str(config)}, clear=True):
            config.write_text(json.dumps(dict(archive_root=str(root))))
            self.assertIsNone(rollout_archive.configured(self.path.parent))
            config.write_text(json.dumps(dict(instance=str(self.path.parent), archive_root=str(root))))
            self.assertIsNone(rollout_archive.configured(self.home))
            alias = self.path.parent / 'instance-alias'
            alias.symlink_to(self.path.parent, target_is_directory=True)
            self.assertIsNotNone(rollout_archive.configured(alias))
            os.environ['THESEUS_INSTANCE'] = str(self.home)
            self.assertIsNone(rollout_archive.configured(self.path.parent))
            del os.environ['THESEUS_INSTANCE']
            self.archive = rollout_archive.configured(self.path.parent)
        self.host = mock.Mock(threads={self.current: None})
        with mock.patch.object(os.path, 'ismount', return_value=False) as check, \
                mock.patch.object(rollout_archive, '_rollouts') as scan:
            self.tick()
            check.assert_called_once_with(root.parent)
            scan.assert_not_called()
        self.assertTrue(old.exists())
        self.host.log.write.assert_not_called()

    def test_verification_failure_and_wrong_session_metadata_do_not_retire(self):
        from aim_next import rollout_archive
        self.replace()
        old = self.rollout(self.old)
        digest = rollout_archive._digest
        def bad_readback(stream, output=None, **kwargs):
            return digest(stream, output, **kwargs) if output is not None else 'wrong'
        with mock.patch.object(rollout_archive, '_digest', side_effect=bad_readback) as reads:
            self.start()
            self.assertEqual(reads.call_count, 2)
            self.tick()
        self.assertTrue(old.exists())
        self.host.log.write.assert_not_called()
        old.write_bytes(old.read_bytes().replace(self.old.encode(), self.current.encode()))
        os.utime(old, (time.time()-90000,) * 2)
        with mock.patch.object(rollout_archive, '_digest') as digest:
            self.start()
            self.tick()
            digest.assert_not_called()
        self.assertTrue(old.exists())

    def test_symlink_or_second_link_to_active_file_preserves_it(self):
        self.replace()
        old = self.rollout(self.old)
        current = self.rollout(self.current)
        old.unlink()
        old.symlink_to(current)
        self.start()
        self.opened.assert_not_called()
        self.assertTrue(old.is_symlink())
        old.unlink()
        os.link(current, old)
        self.start()
        self.opened.assert_not_called()
        self.assertEqual(current.stat().st_nlink, 2)
        self.assertFalse(list(self.root.iterdir()))

    def test_mounted_drive_is_required_even_after_copy(self):
        self.replace()
        old = self.rollout(self.old)
        self.start()
        self.mounted.return_value = False
        self.tick()
        self.assertTrue(old.exists())
        self.host.log.write.assert_not_called()

    def test_recent_and_in_memory_threads_not_opened(self):
        self.replace()
        old = self.rollout(self.old, recent=True)
        self.start()
        self.opened.assert_not_called()
        os.utime(old, (time.time()-90000,) * 2)
        self.start([self.old])
        self.opened.assert_not_called()
        self.assertFalse(list(self.root.iterdir()))
        self.assertTrue(old.exists())

    def test_changed_source_and_conflicting_retry_preserve_both_copies(self):
        self.replace()
        old = self.rollout(self.old)
        self.start()
        archive, = self.root.rglob('*.jsonl')
        original = archive.read_bytes()
        with old.open('ab') as out:
            out.write(b'changed')
        os.utime(old, (time.time()-90000,) * 2)
        self.tick()
        self.start()
        self.tick()
        self.assertEqual(archive.read_bytes(), original)
        self.assertEqual(old.read_bytes(), original + b'changed')

    def test_corrupt_destination_never_retires_source(self):
        self.replace()
        old = self.rollout(self.old)
        self.start()
        archive, = self.root.rglob('*.jsonl')
        archive.write_bytes(b'X' * old.stat().st_size)
        self.tick()
        self.assertTrue(old.exists())
        self.host.log.write.assert_not_called()
