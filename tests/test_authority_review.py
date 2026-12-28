from __future__ import annotations

from contextlib import closing
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import unittest
from unittest import mock

from aim_next import Store, StoreError, initialize
from aim_next import store as store_module
from aim_next import authority as authority_module
import reader_fixture
import test_authority as fixture


class AuthorityReviewCase(fixture.AuthorityCase):
    def another_workspace(self, operation):
        return self.store.command("owner", {"v": 1, "instance_id": "authority-test", "operation_id": operation,
            "kind": "workspace.create", "target": {}, "expected": {"authority": self.pin}, "args": {"id": "w2", "title": "Second"}})

    def test_replacement_between_validation_and_open_never_records_in_the_copy(self):
        self.create()
        original_connect = store_module._connect
        for surface in ("command", "view", "constructor"):
            with self.subTest(surface=surface):
                replacement, original = self.root / (surface + "-copy.sqlite3"), self.root / (surface + "-original.sqlite3")
                shutil.copy2(self.path, replacement)
                before = self.path.read_bytes()
                swapped = []
                def swapped_connect(path, *args, **kwargs):
                    if not swapped:
                        os.replace(str(self.path), str(original))
                        os.replace(str(replacement), str(self.path))
                        swapped.append(True)
                    return original_connect(path, *args, **kwargs)
                try:
                    with mock.patch.object(store_module, "_connect", swapped_connect):
                        if surface == "constructor":
                            with self.assertRaises(StoreError) as caught:
                                Store(self.path, "authority-test", expected_binding=self.binding)
                            self.assertEqual(caught.exception.code, "AUTHORITY_CHANGED")
                        else:
                            result = self.another_workspace("in-copy") if surface == "command" else self.store.view("owner", "operation", {"operation_id": "once"})
                            self.assertIn("error", result, result)
                            self.assertEqual(result["error"]["code"], "AUTHORITY_CHANGED")
                            if surface == "command":
                                self.assertFalse(result["recorded"])
                    self.assertTrue(swapped)
                    self.assertEqual(original.read_bytes(), before)
                    self.assertEqual(self.path.read_bytes(), before)
                finally:
                    if swapped:
                        os.replace(str(self.path), str(replacement))
                        os.replace(str(original), str(self.path))
        self.assertEqual(self.sql("SELECT id FROM operations"), [("once",)])

    def test_opened_copy_cannot_take_a_write_after_path_is_restored(self):
        self.create()
        replacement, original = self.root / "opened-copy.sqlite3", self.root / "opened-original.sqlite3"
        shutil.copy2(self.path, replacement)
        before = self.path.read_bytes()
        connect = store_module._connect
        def aba_connect(path, *args, **kwargs):
            os.replace(str(self.path), str(original))
            os.replace(str(replacement), str(self.path))
            try:
                connection = connect(path, *args, **kwargs)
            finally:
                os.replace(str(self.path), str(replacement))
                os.replace(str(original), str(self.path))
            return connection
        with mock.patch.object(store_module, "_connect", aba_connect):
            try:
                result = self.another_workspace("in-open-copy")
            except StoreError:
                result = {"recorded": False}
        self.assertFalse(result["recorded"], result)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(replacement.read_bytes(), before)

    def test_writer_rechecks_database_at_sqlite_open_before_touching_a_journal(self):
        self.create()
        connect = sqlite3.connect
        handles, statements = [], []

        def change_during_open(*args, **kwargs):
            db = connect(*args, **kwargs)
            handles.append(db)
            db.set_trace_callback(statements.append)
            self.path.chmod(0o644)
            return db

        try:
            with mock.patch.object(store_module.sqlite3, "connect", change_during_open):
                result = self.another_workspace("changed-at-open")
        finally:
            self.path.chmod(0o600)
        self.assertEqual(len(handles), 1)
        self.assertEqual(statements, [])
        self.assertEqual(result["error"]["code"], "AUTHORITY_CHANGED")
        self.assertFalse(result["recorded"])
        with self.assertRaises(sqlite3.ProgrammingError):
            handles[0].execute("SELECT 1")
        self.assertEqual(self.sql("SELECT id FROM operations"), [("once",)])

    def test_runner_database_check_requires_both_guard_descriptors(self):
        guard = self.store.runner_guard("fixture")
        with guard:
            guard.verify_database(self.path)
            with mock.patch.object(guard, "_runner_fd", None):
                with self.assertRaises(StoreError) as caught:
                    guard.verify_database(self.path)
                self.assertEqual(caught.exception.code, "INVALID_BINDING")

    def test_database_mode_changed_during_setup_is_refused_before_connection_handoff(self):
        connect = sqlite3.connect
        handles = []

        def change_in_setup(*args, **kwargs):
            db = connect(*args, **kwargs)
            handles.append(db)
            db.set_trace_callback(lambda sql: self.path.chmod(0o644))
            return db

        with self.store._authority.shared() as fence:
            try:
                with mock.patch.object(store_module.sqlite3, "connect", change_in_setup):
                    with self.assertRaises(StoreError) as caught:
                        store_module._connect(self.path, fence=fence)
            finally:
                self.path.chmod(0o600)
            self.assertEqual(caught.exception.code, "AUTHORITY_CHANGED")
            with self.assertRaises(sqlite3.ProgrammingError):
                handles[0].execute("SELECT 1")

    def test_runner_inode_is_checked_on_enter_verify_and_pass_fds(self):
        runner_lock = Path(str(self.anchor) + ".runner.lock")
        with self.store.runner_guard("first") as guard:
            parked = runner_lock.with_name("parked-runner-lock")
            os.replace(str(runner_lock), str(parked))
            runner_lock.touch(mode=0o600)
            for operation in (lambda: self.store.runner_guard("second").__enter__(), guard.verify, lambda: guard.pass_fds):
                with self.subTest(operation=operation):
                    with self.assertRaises(StoreError) as caught:
                        operation()
                    self.assertEqual(caught.exception.code, "AUTHORITY_CHANGED")

    def test_guard_revalidates_anchor_before_verify_and_passing_descriptors(self):
        with self.store.runner_guard("held") as guard:
            record = json.loads(self.anchor.read_text())
            record["epoch"] = "changed-after-acquisition"
            self.anchor.write_text(json.dumps(record))
            for operation in (guard.verify, lambda: guard.pass_fds):
                with self.subTest(operation=operation):
                    with self.assertRaises(StoreError) as caught:
                        operation()
                    self.assertEqual(caught.exception.code, "AUTHORITY_CHANGED")

    def test_held_authority_descriptor_must_still_name_the_current_lock_path(self):
        with self.store.runner_guard("held") as guard:
            lock = Path(str(self.anchor) + ".lock")
            os.replace(str(lock), str(self.root / "old-authority-lock"))
            lock.touch(mode=0o600)
            with self.assertRaises(StoreError) as caught:
                guard.verify()
            self.assertEqual(caught.exception.code, "AUTHORITY_CHANGED")

    def test_database_mode_and_owner_are_checked_before_use(self):
        self.path.chmod(0o644)
        result = self.create()
        self.assertFalse(result["recorded"])
        self.assertEqual(result["error"]["code"], "AUTHORITY_CHANGED")
        self.path.chmod(0o600)
        real_stat = authority_module.os.stat
        def another_owner(path, *args, **kwargs):
            result = real_stat(path, *args, **kwargs)
            if str(path) == str(self.path):
                parts = list(result)
                parts[4] = os.getuid() + 1
                return os.stat_result(parts)
            return result
        with mock.patch.object(authority_module.os, "stat", another_owner):
            result = self.create()
        self.assertFalse(result["recorded"])
        self.assertEqual(result["error"]["code"], "AUTHORITY_CHANGED")
        self.assertEqual(self.sql("SELECT count(*) FROM operations"), [(0,)])

    def test_anchor_state_instance_and_parser_are_fail_closed(self):
        record = json.loads(self.anchor.read_text())
        for field, value in (("state", "staged"), ("instance_id", "other"), ("authority_id", "other-authority"),
                             ("db_path", str(self.root / "other.sqlite3")), ("unknown_extra", "ignored"), ("recovery", float("nan"))):
            with self.subTest(field=field):
                self.anchor.write_text(json.dumps(dict(record, **{field: value})))
                result = self.create(op="bad-anchor")
                self.assertFalse(result["recorded"])
                self.assertEqual(result["error"]["code"], "AUTHORITY_CHANGED")
        self.assertEqual(self.sql("SELECT count(*) FROM operations"), [(0,)])

    def test_failed_initialization_never_publishes_active_anchor(self):
        path, anchor = self.root / "failed.sqlite3", self.root / "new-control" / "authority.json"
        with mock.patch.object(store_module, "_connect", side_effect=sqlite3.OperationalError("forced isolated failure")):
            with self.assertRaises(StoreError):
                initialize(path, "failed", [{"id": "owner", "kind": "human"}], authority_path=anchor)
        self.assertTrue(path.exists())
        self.assertFalse(anchor.exists())

    def test_second_enter_is_invalid_without_losing_the_first_guard(self):
        with self.store.runner_guard("first") as guard:
            descriptors = guard.pass_fds
            with self.assertRaises(StoreError) as caught:
                guard.__enter__()
            self.assertEqual(caught.exception.code, "INVALID_BINDING")
            self.assertEqual(guard.pass_fds, descriptors)
            with self.assertRaises(StoreError):
                self.store.runner_guard("second").__enter__()

    def test_contended_runner_is_retryable_and_nonblocking_in_an_owned_process(self):
        program = r'''
import faulthandler,json,sys
from aim_next import Store,StoreError
faulthandler.dump_traceback_later(1,exit=True)
store=Store(sys.argv[1],"authority-test",expected_binding=json.loads(sys.argv[2]))
try:
    with store.runner_guard("contender"): raise AssertionError("entered")
except StoreError as error:
    assert error.code == "blocked_by_guard", error
    assert error.retryable, error
finally:
    faulthandler.cancel_dump_traceback_later()
'''
        with self.store.runner_guard("holder"):
            result = subprocess.run([sys.executable, "-c", program, str(self.path), json.dumps(self.binding)],
                env=dict(os.environ, PYTHONPATH=str(Path(__file__).resolve().parents[1])), capture_output=True, text=True, timeout=3)
        self.assertEqual(result.returncode, 0, result.stderr)


for _name in list(fixture.AuthorityCase.__dict__):
    if _name.startswith("test_") and _name not in AuthorityReviewCase.__dict__:
        setattr(AuthorityReviewCase, _name, None)


class ExposureAuthorityCase(reader_fixture.ReaderCase):
    def test_view_cannot_record_message_exposure_on_an_opened_copy(self):
        message = self.committed(self.command("message.post", {
            "body": "Hand these words to the agent", "addressees": ["agent-a"], "intent": "tell",
        }, target={"topic_id": "t1"}))["message_id"]
        args = {"source_ref": {"kind": "message", "id": message}}
        original = self.path.with_name("original.sqlite3")
        replacement = self.path.with_name("replacement.sqlite3")
        with closing(sqlite3.connect(str(self.path))) as db:
            self.assertEqual(db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0], 0)
        shutil.copy2(self.path, replacement)
        connect = store_module._connect

        def temporary_copy(path, *args, **kwargs):
            os.replace(self.path, original)
            os.replace(replacement, self.path)
            try:
                return connect(path, *args, **kwargs)
            finally:
                os.replace(self.path, replacement)
                os.replace(original, self.path)

        with mock.patch.object(store_module, "_connect", temporary_copy):
            result = self.store.view("agent-a", "source", args)
        self.assertEqual(result["error"]["code"], "AUTHORITY_CHANGED")
        self.assertEqual(replacement.read_bytes(), self.path.read_bytes())
        query = "SELECT actor_id FROM message_exposures WHERE message_id=?"
        self.assertEqual(self.sql(query, (message,)), [])
        self.assertNotIn("error", self.store.view("agent-a", "source", args))
        self.assertEqual(self.sql(query, (message,)), [("agent-a",)])
        self.assertEqual(self.sql("SELECT by FROM message_first_exposures WHERE message_id=?", (message,)), [("agent-a",)])


if __name__ == "__main__":
    unittest.main()
