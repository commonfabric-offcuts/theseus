"""Operator retries use one binding and one record, and never guess at a failure."""
from contextlib import closing
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from aim_next import admin, store
from aim_next.profile import Profile, write_profile
from aim_next.store import Store, StoreOpenError
from test_releases import record


def busy():
    return StoreOpenError("DATABASE_BUSY", "database is locked", retryable=True)


class RecordReleaseRetry(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.path = root / "instance.sqlite3"
        initialized = store.initialize(self.path, "test-instance", [{"id": "owner", "kind": "human"}],
                                       authority_path=root / "control" / "authority.json")
        self.profile = root / "operator.json"
        write_profile(self.profile, self.path, "test-instance", "owner", binding=initialized["binding"])
        self.payload = root / "release.json"
        self.payload.write_text(json.dumps(record(release=19)))
        self.now = 0
        self.sleeps = []

        def pause(seconds):
            self.assertGreater(seconds, 0)
            self.sleeps.append(seconds)
            self.now += seconds
            self.assertLessEqual(self.now, 60)

        for name, fn in (("monotonic", lambda: self.now), ("sleep", pause)):
            clock = patch.object(admin, name, fn, create=True)
            clock.start()
            self.addCleanup(clock.stop)

    def sql(self, statement):
        with closing(sqlite3.connect(self.path)) as db:
            return db.execute(statement).fetchall()

    def invoke(self, command="record-release"):
        out, err = io.StringIO(), io.StringIO()
        code = admin.main([command, "--profile", str(self.profile), "--record", str(self.payload)],
                          stdout=out, stderr=err)
        self.assertEqual(err.getvalue(), "")
        return code, json.loads(out.getvalue())

    def assert_counts(self, answer, attempts, busy_results, waits):
        self.assertEqual((answer["record_attempts"], answer["busy_results"], answer["retry_waits_ms"]),
                         (attempts, busy_results, waits))
        for count in [answer["record_attempts"], answer["busy_results"], *answer["retry_waits_ms"]]:
            self.assertIs(type(count), int)

    def test_clean_write_and_replay_each_report_one_attempt(self):
        for recorded in (True, False):
            code, answer = self.invoke()
            self.assertEqual((code, answer["ok"], answer["instance_id"], answer["recorded"]),
                             (0, True, "test-instance", recorded))
            self.assert_counts(answer, 1, 0, [])

    def check_held_lock(self, statement):
        pause = admin.sleep
        with closing(sqlite3.connect(self.path)) as holder:
            holder.execute(statement)

            def unlock(seconds):
                pause(seconds)
                holder.rollback()

            # Use a short SQLite timeout and release the lock at the first retry wait.
            with patch.object(store, "WRITE_BUSY_MS", 1), patch.object(admin, "sleep", unlock):
                code, answer = self.invoke()
        self.assertEqual((code, answer["recorded"]), (0, True))
        self.assertEqual(self.sleeps, [.25])
        self.assert_counts(answer, 2, 1, [250])
        code, replay = self.invoke()
        self.assertEqual((code, replay["recorded"]), (0, False))
        self.assert_counts(replay, 1, 0, [])

    def test_exclusive_lock_blocks_open(self):
        self.check_held_lock("BEGIN EXCLUSIVE")

    def test_immediate_lock_blocks_write(self):
        self.check_held_lock("BEGIN IMMEDIATE")

    def test_busy_open_keeps_the_original_actor_and_record_even_if_both_files_change(self):
        original = Profile.store
        attempts = []

        def opening(profile):
            attempts.append(profile)
            if len(attempts) == 1:
                self.profile.unlink()
                self.payload.write_text(json.dumps(record(release=20)))
                raise busy()
            return original(profile)

        with patch.object(Profile, "store", opening):
            code, answer = self.invoke()
        self.assertEqual(code, 0, answer)
        self.assertEqual(answer["release"]["release"], 19)
        self.assertTrue(answer["recorded"])
        self.assertEqual(len(set(attempts)), 1)
        self.assertEqual(len(self.sleeps), 1)
        self.assert_counts(answer, 2, 1, [250])

    def test_write_connection_and_transaction_contention_retry_the_saved_record(self):
        connect, write = store._connect, store.write_release
        opens, writes = [], []

        def opening(*args, **kwargs):
            if kwargs.get("write"):
                opens.append(True)
                if len(opens) == 1:
                    raise sqlite3.OperationalError("database is locked")
            return connect(*args, **kwargs)

        def writing(db, value, now_ms):
            writes.append(value)
            result = write(db, value, now_ms)
            if len(writes) == 1:
                raise sqlite3.OperationalError("database is busy")
            return result

        with patch.object(store, "_connect", opening), patch.object(store, "write_release", writing):
            code, answer = self.invoke()
        self.assertEqual(code, 0, answer)
        self.assertTrue(answer["recorded"], "the failed transaction was rolled back")
        self.assertEqual(writes, [record(release=19)] * 2)
        self.assertEqual(self.sql("SELECT number FROM releases"), [(19,)])
        self.assertEqual(len(self.sleeps), 2)
        self.assert_counts(answer, 3, 2, [250, 250])

    def test_busy_report_after_commit_replays_once_without_a_second_commit(self):
        original = Store._operator_write
        seq = []

        def committed(instance, *args, **kwargs):
            changed = original(instance, *args, **kwargs)
            seq.append(self.sql("SELECT value FROM metadata WHERE key='commit_seq'"))
            if len(seq) == 1:
                self.assertTrue(changed)
                raise busy()
            return changed

        with patch.object(Store, "_operator_write", committed):
            code, answer = self.invoke()
        self.assertEqual(code, 0, answer)
        self.assertFalse(answer["recorded"])
        self.assert_counts(answer, 2, 1, [250])
        self.assertEqual(seq, [seq[0], seq[0]])
        self.assertEqual(self.sql("SELECT number FROM releases"), [(19,)])

    def test_open_and_slow_write_share_one_deadline_including_the_final_sleep(self):
        original = Store.view

        def opening(instance, *args, **kwargs):
            if self.now == 0:
                self.now += 30
                return {"error": {"code": "DATABASE_BUSY", "retryable": True}}
            return original(instance, *args, **kwargs)

        def writing(*args):
            self.assertLess(self.now, 60)
            self.now += 29.625
            raise busy()

        with patch.object(Store, "view", opening), patch.object(Store, "_operator_write", writing):
            code, answer = self.invoke()
        self.assertEqual((code, answer["error"]["code"], answer["error"]["retryable"]), (75, "DATABASE_BUSY", True))
        self.assertEqual(self.sleeps, [.25, .125])
        self.assert_counts(answer, 2, 2, [250, 125])
        self.assertEqual(self.now, 60)

    def test_no_sleep_or_retry_after_an_attempt_exhausts_the_budget(self):
        def blocked(*args):
            self.assertEqual(self.now, 0)
            self.now += 61
            raise busy()

        with patch.object(Store, "_operator_write", blocked):
            code, answer = self.invoke()
        self.assertEqual((code, answer["error"]["code"]), (75, "DATABASE_BUSY"))
        self.assertEqual((self.now, self.sleeps), (61, []))
        self.assert_counts(answer, 1, 1, [])

    def test_continuous_busy_counts_every_attempt_and_wait_until_exhaustion(self):
        with patch.object(Profile, "store", side_effect=busy()) as opened:
            code, answer = self.invoke()
        self.assertEqual((code, answer["ok"], answer["error"]["code"]), (75, False, "DATABASE_BUSY"))
        self.assertEqual((opened.call_count, self.now), (240, 60))
        self.assert_counts(answer, 240, 240, [250] * 240)

    def test_invalid_record_is_refused_before_waiting_for_a_lock(self):
        self.payload.write_text(json.dumps(record(release=0)))
        with patch.object(Profile, "store", side_effect=busy()) as opened:
            code, answer = self.invoke()
        self.assertEqual((code, answer["error"]["code"]), (2, "INVALID_ARGUMENT"))
        self.assert_counts(answer, 0, 0, [])
        opened.assert_not_called()
        self.assertEqual(self.sleeps, [])

    def test_retry_rechecks_the_original_actor(self):
        def disable_actor(*args):
            with closing(sqlite3.connect(self.path)) as db:
                db.execute("UPDATE actors SET enabled=0 WHERE id='owner'")
                db.commit()
            raise busy()

        with patch.object(Store, "_operator_write", side_effect=disable_actor) as write:
            code, answer = self.invoke()
        self.assertEqual((code, answer["error"]["code"]), (2, "INVALID_ACTOR"))
        self.assert_counts(answer, 2, 1, [250])
        write.assert_called_once()
        self.assertEqual(len(self.sleeps), 1)
        self.assertEqual(self.sql("SELECT number FROM releases"), [])

    def test_other_errors_and_nonretryable_busy_stop_immediately(self):
        for error, status in ((StoreOpenError("AUTHORITY_BUSY", "held", retryable=True), 75),
                              (StoreOpenError("DATABASE_BUSY", "uncertain"), 2),
                              (StoreOpenError("INSTANCE_MISMATCH", "other instance"), 2)):
            with self.subTest(error=error), patch.object(Profile, "store", side_effect=error) as opened:
                code, answer = self.invoke()
                self.assertEqual((code, answer["error"]["code"]), (status, error.code))
                self.assert_counts(answer, 1, 0, [])
                opened.assert_called_once()
        with patch.object(store, "write_release", side_effect=sqlite3.OperationalError("no such table: busy_log")) as write:
            code, answer = self.invoke()
            self.assertEqual((code, answer["error"]["code"]), (1, "UNCONFIRMED"))
            self.assert_counts(answer, 1, 0, [])
            write.assert_called_once()
        self.assertEqual(self.sleeps, [])

    def test_conflicting_record_after_busy_is_a_refusal(self):
        self.payload.write_text(json.dumps(record(release=19, items=[3])))
        self.assertEqual(self.invoke()[0], 0)
        self.payload.write_text(json.dumps(record(release=19)))
        original = Store._operator_write

        def writing(instance, *args):
            if not self.sleeps:
                raise busy()
            return original(instance, *args)

        with patch.object(Store, "_operator_write", writing):
            code, answer = self.invoke()
        self.assertEqual((code, answer["error"]["code"]), (2, "RELEASE_EXISTS"))
        self.assert_counts(answer, 2, 1, [250])
        self.assertEqual(len(self.sleeps), 1)
        self.assertEqual(self.sql("SELECT items FROM releases"), [("[3]",)])

    def test_other_operator_commands_do_not_retry(self):
        with patch.object(Profile, "store", side_effect=busy()) as opened:
            code, answer = self.invoke("record-release-disk")
        self.assertEqual((code, answer["error"]["code"]), (75, "DATABASE_BUSY"))
        self.assertTrue({"record_attempts", "busy_results", "retry_waits_ms"}.isdisjoint(answer))
        opened.assert_called_once()
        self.assertEqual(self.sleeps, [])
