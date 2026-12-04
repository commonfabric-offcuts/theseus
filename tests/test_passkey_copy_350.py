from __future__ import annotations

from io import StringIO
import json
from pathlib import Path
import shutil
import unittest
from unittest.mock import patch

from aim_next import Store, admin, instance_copy, migrations
from aim_next.contract import Refusal
from aim_next.passkey_records import PASSKEY_RECORDS_UP
from aim_next.recovery_io import RecoveryError
from aim_next.store import SCHEMA_VERSION
import test_passkey_recovery_349 as people
import test_recovery_activation as fixtures


class PasskeyCopyCase(unittest.TestCase):
    setUp = people.PasskeyRecoveryCase.setUp
    api = people.PasskeyRecoveryCase.api
    create = people.PasskeyRecoveryCase.create
    sql = people.PasskeyRecoveryCase.sql
    backup = people.PasskeyRecoveryCase.backup
    seed_access = people.PasskeyRecoveryCase.seed_access
    ready_media = fixtures.RecoveryActivationCase.ready_media

    def test_dev_copy_is_independent_and_fenced_before_its_authority_opens(self):
        token = self.seed_access()
        private_blob = self.ready_media()
        receipt = self.backup()
        target = self.root / "dev-copy"
        out, err = StringIO(), StringIO()
        args = ["dev-copy", "--bundle", receipt["bundle_path"], "--bundle-digest", receipt["bundle_digest"],
                "--destination", str(target)]
        self.assertEqual(admin.main(args, stdout=out, stderr=err), 0, out.getvalue() + err.getvalue())
        result = json.loads(out.getvalue())
        self.assertEqual(result["people_fence"], {"sessions_ended": 1, "passkeys_suspended": 1,
                                                 "links_dropped": 1, "challenges_dropped": 2})
        self.assertNotIn(token, out.getvalue())
        self.assertNotIn("fixture-owner", out.getvalue())
        self.assertNotIn("original-credential", out.getvalue())
        copied = Store(result["db_path"], result["instance_id"], expected_binding=result["binding"])
        self.assertNotEqual(copied.binding["authority_id"], self.store.binding["authority_id"])
        self.assertNotEqual(copied.binding["authority_epoch"], self.store.binding["authority_epoch"])
        with self.assertRaises(Refusal):
            copied.read_person_session(token)
        self.assertEqual(self.store.read_person_session(token, touch=False)["person_id"], "fixture-owner")
        self.assertEqual(self.sql(copied.path, "SELECT end_reason FROM person_sessions ORDER BY id"),
                         [("database-copy",), ("signed-out",)])
        self.assertEqual(self.sql(copied.path, "SELECT count(*) FROM person_passkeys WHERE suspended_ms IS NULL"), [(0,)])
        self.assertEqual(self.sql(copied.path, "SELECT count(*) FROM person_setup_links"), [(0,)])
        self.assertEqual(self.sql(copied.path, "SELECT count(*) FROM person_challenges"), [(0,)])
        copied_blob = Path(str(copied.path) + '.media') / private_blob.name
        self.assertEqual(copied_blob.read_bytes(), private_blob.read_bytes())
        self.assertNotEqual(copied_blob.stat().st_ino, private_blob.stat().st_ino)
        self.api().inspect(receipt["bundle_path"], expected_digest=receipt["bundle_digest"])

    def test_copy_only_accepts_the_verified_digest_and_a_new_directory(self):
        receipt = self.backup()
        target = self.root / "dev-copy"
        with self.assertRaises(RecoveryError):
            instance_copy.create_dev_copy(receipt["bundle_path"], "0" * 64, str(target))
        self.assertFalse(target.exists())
        target.mkdir(mode=0o700)
        sentinel = target / "existing"
        sentinel.write_bytes(b"keep")
        with self.assertRaises(FileExistsError):
            instance_copy.create_dev_copy(receipt["bundle_path"], receipt["bundle_digest"], str(target))
        self.assertEqual(list(target.iterdir()), [sentinel])

    def test_rebind_refuses_an_active_database_and_accepts_a_legacy_rehearsal_copy(self):
        new_authority = self.root / "other-control" / "authority.json"
        with self.assertRaises(RecoveryError):
            instance_copy.bind_copied_database(str(self.path), self.store.instance_id, str(new_authority))
        self.assertFalse(new_authority.exists())
        before = next(step[0] for step in migrations.STEPS if step[2] is PASSKEY_RECORDS_UP)
        migrations.migrate(self.path, self.store.instance_id, self.store.binding, before)
        legacy = self.root / "legacy.sqlite3"
        shutil.copyfile(self.path, legacy)
        legacy.chmod(0o600)
        result = instance_copy.bind_copied_database(str(legacy), self.store.instance_id, str(new_authority))
        self.assertEqual(set(result["people_fence"].values()), {0})
        report = migrations.migrate(legacy, self.store.instance_id, result["binding"], SCHEMA_VERSION)
        self.assertEqual(report["from_version"], before)
        self.assertEqual(report["schema_version"], SCHEMA_VERSION)

    def test_current_schema_without_people_tables_never_publishes_a_copy(self):
        for table in ('person_challenges', 'person_setup_links', 'person_sessions', 'person_passkeys'):
            self.sql(self.path, 'DROP TABLE ' + table)
        receipt = self.backup()
        target = self.root / 'incomplete-copy'
        with self.assertRaises(RecoveryError) as refusal:
            instance_copy.create_dev_copy(receipt['bundle_path'], receipt['bundle_digest'], str(target))
        self.assertEqual(refusal.exception.code, 'CANDIDATE_INVALID')
        self.assertFalse((target / 'control' / 'authority.json').exists())

    def test_failed_authority_flush_leaves_only_a_fenced_copy(self):
        token = self.seed_access()
        receipt = self.backup()
        target = self.root / 'interrupted-copy'
        anchor = target / 'control' / 'authority.json'
        flush = instance_copy.io.flush_path

        def failed_anchor_flush(path, *args):
            if path == anchor:
                raise OSError('fixture anchor flush interruption')
            return flush(path, *args)

        with patch.object(instance_copy.io, 'flush_path', side_effect=failed_anchor_flush):
            with self.assertRaisesRegex(OSError, 'fixture anchor flush interruption'):
                instance_copy.create_dev_copy(receipt['bundle_path'], receipt['bundle_digest'], str(target))
        published = json.loads(anchor.read_text())
        binding = {'authority_path': str(anchor), 'authority_id': published['authority_id'],
                   'authority_epoch': published['epoch']}
        copied = Store(target / 'data.sqlite3', self.store.instance_id, expected_binding=binding)
        with self.assertRaises(Refusal):
            copied.read_person_session(token)
        for query in ('SELECT count(*) FROM person_sessions WHERE ended_ms IS NULL',
                      'SELECT count(*) FROM person_passkeys WHERE suspended_ms IS NULL',
                      'SELECT count(*) FROM person_setup_links', 'SELECT count(*) FROM person_challenges'):
            self.assertEqual(self.sql(copied.path, query), [(0,)])
        self.assertEqual(self.store.read_person_session(token, touch=False)['person_id'], 'fixture-owner')
