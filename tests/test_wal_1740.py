from __future__ import annotations

from contextlib import closing
from io import StringIO
from pathlib import Path
import json
import os
import tempfile
import unittest
import uuid
from unittest.mock import patch

from aim_next import Store, StoreError, admin, initialize, journal, recovery, sqlite_runtime, store
from aim_next import recovery_io as io
from aim_next.authority import Authority, AuthorityError
from aim_next.migrations import migrate
from aim_next.profile import write_profile
import sqlite3


fixed = unittest.skipUnless(journal.preferred() == 'wal', 'needs SQLite with the WAL reset fix')


class JournalTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.home = Path(scratch.name).resolve()
        self.path = self.home / 'source' / 'data.sqlite3'
        self.instance = 'journal-check'
        self.binding = initialize(self.path, self.instance, [dict(id='person', kind='human')],
                                  authority_path=self.home / 'control' / 'authority.json')['binding']

    def change(self, mode):
        return migrate(self.path, self.instance, self.binding, journal_mode=mode)

    def facts(self):
        with closing(sqlite3.connect(self.path)) as db:
            return db.execute('PRAGMA journal_mode').fetchone()[0], dict(db.execute('SELECT * FROM metadata'))

    @patch.object(sqlite_runtime, "BINARY", Path("verified-binding"))
    def test_wal_reset_fix_includes_only_supported_backports(self):
        for version in ((3, 44, 5), (3, 50, 6), (3, 51, 0), (3, 51, 2)):
            with patch.object(sqlite3, 'sqlite_version_info', version):
                self.assertEqual(journal.preferred(), 'delete')
        for version in ((3, 44, 6), (3, 50, 7), (3, 51, 3), (3, 53, 4)):
            with patch.object(sqlite3, 'sqlite_version_info', version):
                self.assertEqual(journal.preferred(), 'wal')

    @patch.object(sqlite_runtime, "BINARY", None)
    @patch.object(sqlite3, "sqlite_version_info", (3, 55, 0))
    def test_unmanaged_current_sqlite_keeps_new_and_migrated_databases_in_delete(self):
        path = self.home / "plain" / "data.sqlite3"
        binding = initialize(path, self.instance, [dict(id="person", kind="human")],
                             authority_path=self.home / "plain-control" / "authority.json")["binding"]
        with closing(sqlite3.connect(path)) as db:
            self.assertEqual(db.execute("PRAGMA journal_mode").fetchone(), ("delete",))
        profile = self.home / "plain.json"
        write_profile(profile, str(path), self.instance, "person", binding=binding)
        args = ["migrate", "--db", str(path), "--instance", self.instance, "--binding", str(profile)]
        for _ in range(2):
            out = StringIO()
            self.assertEqual(admin.main(args, stdout=out), 0, out.getvalue())
            self.assertEqual(json.loads(out.getvalue())["journal_mode"], "delete")
        with self.assertRaisesRegex(AuthorityError, "SQLite"):
            migrate(path, self.instance, binding, journal_mode="wal")
        out = StringIO()
        self.assertEqual(admin.main(args + ["--journal-mode", "wal"], stdout=out), 2)
        error = json.loads(out.getvalue())["error"]
        self.assertEqual(error["code"], "SQLITE_UNSUPPORTED")
        self.assertIn("managed SQLite", error["message"])
        with closing(sqlite3.connect(path)) as db:
            self.assertEqual(db.execute("PRAGMA journal_mode").fetchone(), ("delete",))

    def test_unfixed_sqlite_must_refuse_wal_before_changing_the_file(self):
        self.change('delete')
        before = self.facts()
        with patch.object(sqlite3, 'sqlite_version_info', (3, 51, 0)):
            with self.assertRaisesRegex(AuthorityError, 'SQLite'):
                self.change('wal')
        self.assertEqual(self.facts(), before)

    @fixed
    def test_only_live_backup_reads_either_side_of_a_stopped_change(self):
        for mode in ('delete', 'wal'):
            self.change(mode)
            with io.connection(self.path, policy='live', require_delete=False) as source:
                self.assertEqual(source.execute('PRAGMA journal_mode').fetchone(), (mode,))
                with self.assertRaises(sqlite3.OperationalError):
                    source.execute('DELETE FROM metadata')
            with self.assertRaises(io.RecoveryError):
                with io.connection(self.path, require_delete=False):
                    self.fail('the backup exception must not apply to sealed bundles')
            if mode == 'delete':
                with self.assertRaises(io.RecoveryError):
                    with io.connection(self.path, policy='live'):
                        self.fail('other live reads still require the serving mode')
            self.assertEqual(self.facts()[0], mode)

    def test_bundle_verification_never_ignores_a_journal(self):
        bundle = self.home / 'backup'
        result = recovery.backup(self.path, self.instance, expected_binding=self.binding, bundle_path=str(bundle))
        for suffix in ('-wal', '-journal', '-shm'):
            sidecar = bundle / ('data.sqlite3' + suffix)
            sidecar.write_bytes(b'not part of the verified snapshot')
            try:
                with self.assertRaises(io.RecoveryError) as refused:
                    recovery.inspect(str(bundle), expected_digest=result['bundle_digest'])
                self.assertEqual(refused.exception.code, 'BUNDLE_INVALID')
            finally:
                sidecar.unlink(missing_ok=True)

    @fixed
    def test_deploy_command_upgrades_same_schema_twice_and_does_not_silently_switch_on_store_open(self):
        profile = self.home / 'private.json'
        write_profile(profile, str(self.path), self.instance, 'person', binding=self.binding)
        args = ['migrate', '--db', str(self.path), '--instance', self.instance, '--binding', str(profile)]
        def run(extra):
            out, error = StringIO(), StringIO()
            self.assertEqual(admin.main(args + extra, stdout=out, stderr=error), 0, error.getvalue())
            return json.loads(out.getvalue())

        original = self.facts()
        self.assertEqual(run(['--journal-mode', 'delete'])['journal_mode'], 'delete')
        with self.assertRaises(StoreError):
            Store(self.path, self.instance, expected_binding=self.binding)
        self.assertEqual(self.facts(), ('delete', original[1]))
        for _ in range(2):
            with patch.object(Authority, 'runner_guard', autospec=True, side_effect=Authority.runner_guard) as guard:
                result = run([])
            self.assertEqual(guard.call_count, 1)
            self.assertFalse(result['migrated'])
            self.assertEqual(result['journal_mode'], 'wal')
            self.assertEqual(self.facts(), original)
            Store(self.path, self.instance, expected_binding=self.binding)

    @fixed
    def test_lost_runner_close_after_selection_is_unconfirmed_and_same_process_retry_succeeds(self):
        profile = self.home / 'private.json'
        write_profile(profile, str(self.path), self.instance, 'person', binding=self.binding)
        original = self.facts()
        self.change('delete')
        self.assertEqual(self.facts(), ('delete', original[1]))
        args = ['migrate', '--db', str(self.path), '--instance', self.instance, '--binding', str(profile),
                '--journal-mode', 'wal']
        runner = os.stat(str(self.binding['authority_path']) + '.runner.lock')
        close = os.close
        lost = []
        def lose_result(fd):
            match = os.path.samestat(os.fstat(fd), runner)
            close(fd)
            if match:
                lost.append(fd)
                raise OSError('lost runner close result')
        out = StringIO()
        with patch.object(os, 'close', side_effect=lose_result):
            self.assertEqual(admin.main(args, stdout=out, stderr=StringIO()), 1, out.getvalue())
        self.assertEqual(len(lost), 1)
        self.assertEqual(json.loads(out.getvalue())['error']['code'], 'UNCONFIRMED')
        self.assertEqual(self.facts(), original)
        retry = StringIO()
        self.assertEqual(admin.main(args, stdout=retry, stderr=StringIO()), 0, retry.getvalue())
        result = json.loads(retry.getvalue())
        self.assertFalse(result['migrated'])
        self.assertEqual(result['journal_mode'], 'wal')
        self.assertEqual(self.facts(), original)

    @fixed
    def test_cli_migration_keeps_typed_retryable_refusals_and_one_guard(self):
        profile = self.home / 'private.json'
        write_profile(profile, str(self.path), self.instance, 'person', binding=self.binding)
        self.change('delete')
        args = ['migrate', '--db', str(self.path), '--instance', self.instance, '--binding', str(profile)]
        before = self.facts()
        out = StringIO()
        def blocked(db, mode):
            self.assertFalse(db.in_transaction)
            with self.assertRaises(AuthorityError) as held:
                with Authority(self.path, self.instance, self.binding).shared():
                    self.fail('ordinary access admitted before the journal switch')
            self.assertEqual(held.exception.code, 'AUTHORITY_BUSY')
            raise sqlite3.OperationalError('database is locked')
        with patch.object(journal, 'select', side_effect=blocked):
            self.assertEqual(admin.main(args, stdout=out, stderr=StringIO()), 75, out.getvalue())
        error = json.loads(out.getvalue())['error']
        self.assertEqual(error['code'], 'JOURNAL_UNCONFIRMED')
        self.assertTrue(error['retryable'])
        self.assertEqual(self.facts(), before)

    @fixed
    def test_candidate_rejects_a_checkpoint_blocked_by_another_reader(self):
        reader = None
        statements = []
        try:
            with self.assertRaises(io.RecoveryError) as refused:
                with io.connection(self.path, write=True) as writer:
                    writer.set_trace_callback(statements.append)
                    reader = sqlite3.connect(self.path, isolation_level=None)
                    reader.execute('BEGIN')
                    reader.execute('SELECT * FROM metadata').fetchall()
                    writer.execute('PRAGMA busy_timeout=0')
                    writer.execute("INSERT INTO actors VALUES ('unmerged','agent','Unmerged',1)")
                    self.assertGreater(Path(str(self.path) + '-wal').stat().st_size, 0)
            self.assertEqual(refused.exception.code, 'CANDIDATE_INVALID')
            self.assertIn('PRAGMA wal_checkpoint(TRUNCATE)', statements)
        finally:
            if reader is not None:
                reader.close()

    @fixed
    def test_stopped_transition_repeat_and_rollback_do_not_change_schema_or_history(self):
        self.assertEqual(self.facts()[0], 'wal')
        self.change('delete')
        before = self.facts()
        self.assertEqual(before[0], 'delete')
        with Authority(self.path, self.instance, self.binding).runner_guard('active'):
            with self.assertRaises(AuthorityError):
                self.change('wal')
        with Authority(self.path, self.instance, self.binding).shared():
            with self.assertRaises(AuthorityError):
                self.change('wal')
        wrong = dict(self.binding, authority_epoch='old')
        with self.assertRaises(AuthorityError):
            migrate(self.path, self.instance, wrong, journal_mode='wal')
        self.assertEqual(self.facts(), before)
        for _ in range(2):
            self.assertEqual(self.change('wal')['journal_mode'], 'wal')
            self.assertEqual(self.facts(), ('wal', before[1]))
            for write, wait in ((False, 250), (True, 5000)):
                db, actual = store._connect(self.path, write=write)
                db.close()
                self.assertEqual(actual, dict(journal_mode='wal', synchronous=3, fullfsync=1,
                                              foreign_keys=1, busy_timeout=wait))
        with patch.object(sqlite3, 'sqlite_version_info', (3, 51, 0)):
            with self.assertRaises(StoreError):
                store._connect(self.path)
        self.change('delete')
        self.assertEqual(self.facts(), before)

    @fixed
    def test_committed_wal_rows_survive_both_backup_paths_and_closed_read_only_bundle(self):
        for bounded in (True, False):
            active = Store(self.path, self.instance, expected_binding=self.binding)
            name = 'online' if bounded else 'stopped'
            bundle = self.home / name
            with closing(sqlite3.connect(self.path, isolation_level=None)) as pin:
                pin.execute('BEGIN')
                previous = dict(pin.execute('SELECT * FROM metadata'))
                active.register_actor(name, 'agent', name)
                self.assertEqual(dict(pin.execute('SELECT * FROM metadata')), previous)
                self.assertGreater(Path(str(self.path) + '-wal').stat().st_size, 0)
                result = recovery.backup(self.path, self.instance, expected_binding=self.binding,
                                         bundle_path=str(bundle), bounded_copy=bounded)
            self.assertEqual({p.name for p in bundle.iterdir()}, {'manifest.json', 'media', 'data.sqlite3'})
            manifest = recovery.inspect(str(bundle), expected_digest=result['bundle_digest'])
            self.assertEqual(manifest['metadata']['commit_id'], self.facts()[1]['commit_id'])
            bundle.chmod(0o500)
            try:
                with io.connection(bundle / 'data.sqlite3', code='BUNDLE_INVALID') as db:
                    self.assertEqual(db.execute('SELECT id FROM actors WHERE id=?', (name,)).fetchone(), (name,))
            finally:
                bundle.chmod(0o700)

            request = dict(authority_path=self.binding['authority_path'], authority_id=self.binding['authority_id'],
                           instance_id=self.instance, expected_epoch=self.binding['authority_epoch'],
                           activation_id=str(uuid.uuid4()), mode='normal', bundle_path=result['bundle_path'],
                           bundle_digest=result['bundle_digest'], candidate_path=str(self.home / (name + '-restore') / 'data.sqlite3'))
            restored = recovery.activate(request)
            self.assertTrue(restored['durability_confirmed'])
            current = restored['binding']
            self.path = Path(current['db_path'])
            self.binding = {k: current[k] for k in self.binding}
            self.assertEqual(self.facts()[0], 'wal')
            with closing(store._connect(self.path)[0]) as db:
                self.assertEqual(db.execute('SELECT id FROM actors WHERE id=?', (name,)).fetchone()[0], name)
                self.assertEqual(db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')


@fixed
class StagedJournalTests(unittest.TestCase):
    def check_refusal(self, origin, anchor, store, candidate, publish, destination_anchor=None):
        original = io.read_record(anchor)
        before = io.read_metadata(origin)
        sealed = io.hash_file(candidate)
        self.assertFalse(migrate(origin, store.instance_id, store.binding, journal_mode='wal')['migrated'])
        for _ in range(2):
            with self.assertRaises(io.RecoveryError) as caught:
                publish()
            self.assertEqual(caught.exception.code, 'CANDIDATE_INVALID')
            self.assertEqual(io.read_record(anchor), original)
            if destination_anchor is not None:
                self.assertFalse(destination_anchor.exists())
            Store(origin, store.instance_id, expected_binding=store.binding)
            self.assertEqual(io.read_metadata(origin, policy='live'), before)
            self.assertEqual(io.hash_file(candidate), sealed)
            for suffix in ('-wal', '-shm', '-journal'):
                self.assertFalse(Path(str(candidate) + suffix).exists())

    def test_recovery_checks_staged_mode_before_replacing_the_anchor(self):
        from test_recovery_activation import RecoveryActivationCase
        case = RecoveryActivationCase()
        self.addCleanup(case.doCleanups)
        with patch.object(journal, 'preferred', return_value='delete'):
            case.setUp()
            request = case.request()
            case.prepared(request)
        self.check_refusal(case.path, case.anchor, case.store, Path(request['candidate_path']),
                           lambda: recovery.activate(request))

    def test_relocation_checks_staged_mode_before_retiring_the_source(self):
        from aim_next import relocation_cutover
        from test_authority_cutover import CutoverCase
        case = CutoverCase()
        self.addCleanup(case.doCleanups)
        with patch.object(journal, 'preferred', return_value='delete'):
            case.setUp()
            source = case.fx
            candidate, anchor, _ = source.targets()
        self.check_refusal(source.db, source.anchor, source.store, candidate,
                           lambda: relocation_cutover.publish_relocation(case.request), anchor)
