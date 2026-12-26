from __future__ import annotations

"""Operator retries use one binding and one record, and never guess at a failure."""
from contextlib import closing
import io
import json
from pathlib import Path
import sqlite3
from unittest.mock import patch

from aim_next import admin, store
from aim_next.profile import Profile, write_profile
from aim_next.store import Store, StoreOpenError
from test_pipeline_steering import PipelineCase
from test_releases import A, C, record


def busy():
    return StoreOpenError("DATABASE_BUSY", "database is locked", retryable=True)


class RetryChecks:
    def setUp(self):
        super().setUp()
        root = Path(self.temp.name).resolve()
        self.profile = root / "operator.json"
        write_profile(self.profile, self.path.resolve(), "test-instance", "owner", binding=self.binding)
        self.payload = root / "release.json"
        self.payload.write_text(json.dumps(self.value))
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

    def invoke(self):
        out, err = io.StringIO(), io.StringIO()
        code = admin.main([self.verb, "--profile", str(self.profile), "--record", str(self.payload)],
                          stdout=out, stderr=err)
        self.assertEqual(err.getvalue(), "")
        return code, json.loads(out.getvalue())

    def assert_counts(self, answer, attempts, busy_results, waits):
        if self.verb == "record-release-disk":
            self.assertTrue({"record_attempts", "busy_results", "retry_waits_ms"}.isdisjoint(answer))
            return
        self.assertEqual((answer["record_attempts"], answer["busy_results"], answer["retry_waits_ms"]),
                         (attempts, busy_results, waits))
        for count in [answer["record_attempts"], answer["busy_results"], *answer["retry_waits_ms"]]:
            self.assertIs(type(count), int)

    def test_busy_open_keeps_the_original_actor_and_record_even_if_both_files_change(self):
        original = Profile.store
        attempts = []

        def opening(profile):
            attempts.append(profile)
            if len(attempts) == 1:
                self.profile.unlink()
                self.payload.write_text(json.dumps(dict(self.value, release=20)))
                raise busy()
            return original(profile)

        with patch.object(Profile, "store", opening):
            code, answer = self.invoke()
        self.assertEqual(code, 0, answer)
        self.assertEqual(answer[self.result_key]["release"], 19)
        self.assertTrue(answer["recorded"])
        self.assertEqual(len(attempts), 2)
        self.assertIs(attempts[0], attempts[1])
        self.assertEqual(len(self.sleeps), 1)
        self.assert_counts(answer, 2, 1, [250])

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
        self.assertEqual(answer[self.result_key]["release"], 19)
        self.assertEqual(self.sql(self.rows), [(19,)])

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
        self.assertEqual(self.sql(self.rows), [])

    def test_other_errors_and_nonretryable_busy_stop_immediately(self):
        for error, status in ((StoreOpenError("AUTHORITY_BUSY", "held", retryable=True), 75),
                              (StoreOpenError("DATABASE_BUSY", "uncertain"), 2),
                              (StoreOpenError("BINDING_MISMATCH", "other binding"), 2),
                              (StoreOpenError("INSTANCE_MISMATCH", "other instance"), 2)):
            with self.subTest(error=error), patch.object(Profile, "store", side_effect=error) as opened:
                code, answer = self.invoke()
                self.assertEqual((code, answer["error"]["code"]), (status, error.code))
                self.assert_counts(answer, 1, 0, [])
                opened.assert_called_once()
        with patch.object(store, self.writer, side_effect=sqlite3.OperationalError("no such table: busy_log")) as write:
            code, answer = self.invoke()
            self.assertEqual((code, answer["error"]["code"]), (1, "UNCONFIRMED"))
            self.assert_counts(answer, 1, 0, [])
            write.assert_called_once()
        self.assertEqual(self.sleeps, [])


class RecordReleaseRetry(RetryChecks, PipelineCase):
    verb = "record-release"
    result_key = "release"
    writer = "write_release"
    rows = "SELECT number FROM releases"
    value = record(release=19)

    def test_clean_write_and_replay_each_report_one_attempt(self):
        for recorded in (True, False):
            code, answer = self.invoke()
            self.assertEqual((code, answer["ok"], answer["instance_id"], answer["recorded"]),
                             (0, True, "test-instance", recorded))
            self.assert_counts(answer, 1, 0, [])

    def check_held_lock(self, statement):
        pause = admin.sleep
        with closing(sqlite3.connect(self.path)) as holder:
            if statement == "BEGIN EXCLUSIVE":
                holder.execute("PRAGMA locking_mode=EXCLUSIVE")
            holder.execute(statement)

            def unlock(seconds):
                pause(seconds)
                holder.close()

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

    def test_continuous_busy_counts_every_attempt_and_wait_until_exhaustion(self):
        with patch.object(Profile, "store", side_effect=busy()) as opened:
            code, answer = self.invoke()
        self.assertEqual((code, answer["ok"], answer["error"]["code"]), (75, False, "DATABASE_BUSY"))
        self.assertEqual((opened.call_count, self.now), (240, 60))
        self.assert_counts(answer, 240, 240, [250] * 240)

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

    def test_invalid_record_is_refused_before_waiting_for_a_lock(self):
        self.payload.write_text(json.dumps(record(release=0)))
        with patch.object(Profile, "store", side_effect=busy()) as opened:
            code, answer = self.invoke()
        self.assertEqual((code, answer["error"]["code"]), (2, "INVALID_ARGUMENT"))
        self.assert_counts(answer, 0, 0, [])
        opened.assert_not_called()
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
            out, err = io.StringIO(), io.StringIO()
            code = admin.main(["passkey-list", "--profile", str(self.profile), "--person", "owner"],
                              stdout=out, stderr=err)
            answer = json.loads(out.getvalue())
        self.assertEqual((code, answer["error"]["code"]), (75, "DATABASE_BUSY"))
        self.assertTrue({"record_attempts", "busy_results", "retry_waits_ms"}.isdisjoint(answer))
        opened.assert_called_once()
        self.assertEqual(self.sleeps, [])


class RecordReleaseDiskRetry(RetryChecks, PipelineCase):
    verb = "record-release-disk"
    result_key = "disk-freed"
    writer = "write_disk_freed"
    rows = "SELECT json_extract(value, '$.release') FROM metadata WHERE key LIKE 'release.disk-freed:%'"
    value = {"workspace_id": "w1", "release": 19, "commit": A, "before_bytes": 500, "after_bytes": 300}

    def setUp(self):
        super().setUp()
        self.committed(self.on(ships_in_releases=True))
        self.store.record_release(record(release=19))

    def test_write_rolls_back_and_retries_the_same_reading_then_replays_twice(self):
        original = store.write_disk_freed
        attempts = []

        def writing(db, reading, now_ms):
            attempts.append(reading)
            result = original(db, reading, now_ms)
            if len(attempts) == 1:
                self.payload.write_text(json.dumps(dict(self.value, after_bytes=600)))
                raise sqlite3.OperationalError("database is locked")
            return result

        with patch.object(store, "write_disk_freed", writing):
            code, answer = self.invoke()
        self.assertEqual(code, 0, answer)
        self.assertTrue(answer["recorded"])
        self.assertEqual(answer["disk-freed"]["bytes"], -200)
        self.assertEqual(attempts, [self.value, self.value])
        self.assertIs(attempts[0], attempts[1])
        self.assertEqual(self.sleeps, [.25])
        self.payload.write_text(json.dumps(self.value))
        seq = self.sql("SELECT value FROM metadata WHERE key='commit_seq'")
        for _ in range(2):
            self.assertEqual(self.invoke(), (0, dict(answer, recorded=False)))
            self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='commit_seq'"), seq)
        self.assertEqual(self.sql(self.rows), [(19,)])

    def test_malformed_disk_reading_is_refused_before_open(self):
        for invalid in (None, [], {}, dict(self.value, extra=0), dict(self.value, workspace_id=""),
                        dict(self.value, workspace_id=1), dict(self.value, commit="bad"),
                        dict(self.value, release=True), dict(self.value, release=0),
                        dict(self.value, release=2 ** 31 + 1), dict(self.value, before_bytes=False),
                        dict(self.value, after_bytes=-1), dict(self.value, before_bytes=2 ** 53),
                        dict(self.value, after_bytes=1.5)):
            self.payload.write_text(json.dumps(invalid))
            with self.subTest(invalid=invalid), patch.object(Profile, "store", side_effect=busy()) as opened:
                code, answer = self.invoke()
                self.assertEqual((code, answer["error"]["code"]), (2, "INVALID_ARGUMENT"))
                opened.assert_not_called()
        self.assertEqual(self.sleeps, [])

    def test_disk_conflict_and_unknown_release_do_not_retry(self):
        self.assertEqual(self.invoke()[0], 0)
        for change, expected in (({"commit": C}, "RELEASE_UNKNOWN"), ({"after_bytes": 1}, "RELEASE_DISK_EXISTS"),
                                 ({"workspace_id": "other"}, "PIPELINE_OFF")):
            self.payload.write_text(json.dumps(dict(self.value, **change)))
            with self.subTest(change=change):
                code, answer = self.invoke()
                self.assertEqual((code, answer["error"]["code"]), (2, expected))
        self.assertEqual(self.sleeps, [])
