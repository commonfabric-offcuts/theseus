from __future__ import annotations

"""One-shot CLI lock waits on disposable databases."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, closing, contextmanager
import io
import json
from pathlib import Path
import sqlite3
import threading
import time
from unittest.mock import patch

from aim_next import admin, cli, media_removal, store
from aim_next.profile import write_profile
from test_agent_verbs import AgentVerbCase, FakeWatch


@contextmanager
def exclusive(path, seconds=None):
    # Start the hold synchronously. Only the timer touches this connection
    # until it has been joined, even if the reader times out early.
    with closing(sqlite3.connect(path, isolation_level=None, check_same_thread=False)) as writer:
        # BEGIN EXCLUSIVE alone leaves WAL readers free to use the last snapshot.
        # Release an exclusive locking mode by closing its connection.
        writer.execute("PRAGMA locking_mode=EXCLUSIVE")
        writer.execute("BEGIN EXCLUSIVE")
        if seconds is None:
            yield
            return
        timer = threading.Timer(seconds, writer.close)
        timer.start()
        try:
            yield
        finally:
            timer.cancel()
            timer.join()


@contextmanager
def connection_waits():
    connect = store._connect
    waits = []

    def observed(*args, **kwargs):
        db, runtime = connect(*args, **kwargs)
        waits.append((kwargs.get("write", False), runtime["busy_timeout"]))
        return db, runtime

    with patch.object(store, "_connect", observed):
        yield waits


class CLIReadWait(AgentVerbCase):
    def operator_profile(self):
        profile = Path(self.temp.name).resolve() / "operator.json"
        write_profile(profile, self.path.resolve(), "test-instance", "owner", binding=self.binding)
        return profile

    def operator_list(self, profile):
        output = io.StringIO()
        code = admin.main(["passkey-list", "--profile", str(profile), "--person", "owner"], stdout=output)
        return code, json.loads(output.getvalue())

    def test_every_connection_including_validation_and_follow_up_reads(self):
        for args in (("binding",), ("releases", "--limit", "1"), ("inbox",), ("read", "t1")):
            with self.subTest(args=args), connection_waits() as waits:
                code, out, err = self.run_cli(*args)
                self.assertEqual(code, 0, (out, err))
                self.assertTrue(waits)
                self.assertEqual({ms for _, ms in waits}, {5000}, waits)
        with self.subTest(args="view"), connection_waits() as waits:
            code, result, _ = self.invoke("view", {"name": "capabilities", "args": {}})
            self.assertEqual(code, 0, result)
            self.assertEqual(result["runtime"]["busy_timeout"], 5000)
            self.assertEqual({ms for _, ms in waits}, {5000}, waits)

    def test_admin_wait_covers_validation_and_the_operator_read(self):
        profile = self.operator_profile()
        with connection_waits() as waits, exclusive(self.path, 1):
            code, result = self.operator_list(profile)
            self.assertEqual(code, 0, result)
            self.assertEqual(result["passkeys"], [])
            self.assertEqual({ms for _, ms in waits}, {5000}, waits)

    @contextmanager
    def block_direct_read(self, owner, name):
        read = getattr(owner, name)

        def blocked(*args, **kwargs):
            with exclusive(self.path):
                return read(*args, **kwargs)

        with patch.object(owner, name, blocked), patch.object(store, "WRITE_BUSY_MS", 50):
            yield

    def test_direct_reads_timing_out_report_busy_without_a_traceback(self):
        profile = self.operator_profile()
        with self.block_direct_read(store.Store, "_passkey_read"):
            code, result = self.operator_list(profile)
        self.assertEqual((code, result["error"]["code"]), (75, "DATABASE_BUSY"))

        record = profile.with_name("plan.json")
        record.write_text(json.dumps({"media_ids": ["test-media"]}))
        output = io.StringIO()
        with self.block_direct_read(media_removal, "plan"):
            code = admin.main(["remove-attachments", "--plan", "--profile", str(profile),
                               "--record", str(record)], stdout=output)
        self.assertEqual((code, json.loads(output.getvalue())["error"]["code"]), (75, "DATABASE_BUSY"))

        destination = profile.with_name("attachment.txt")
        with self.block_direct_read(store.Store, "open_media"):
            code, out, _ = self.run_cli("--json", "attachment", "test-media", "--message",
                                        self.opening["id"], "--out", str(destination))
        self.assertEqual((code, json.loads(out)["error"]["code"]), (75, "DATABASE_BUSY"))
        self.assertFalse(destination.exists())

    def test_concurrent_service_read_and_explicit_wait_are_unchanged(self):
        select = cli._selected_profile
        observed = []

        def selecting(options):
            with ThreadPoolExecutor(max_workers=1) as pool:
                result = pool.submit(self.store.view, "owner", "capabilities", {}).result()
            observed.append(result["runtime"]["busy_timeout"])
            db, runtime = store._connect(self.path, 17)
            db.close()
            observed.append(runtime["busy_timeout"])
            return select(options)

        with patch.object(cli, "_selected_profile", selecting):
            self.assertEqual(self.run_cli("binding")[0], 0)
        self.assertEqual(observed, [250, 17])

    def test_short_watch_and_service_reads_and_first_exposure_write(self):
        self.assertEqual(self.run_cli("binding")[0], 0)
        with patch.object(cli, "NativeWatch", return_value=FakeWatch(dict(dirty=False, stop=True))), \
                connection_waits() as waits:
            self.assertEqual(self.run_cli("watch", "--once", actor="agent-b")[0], 0)
            self.assertIn((False, 250), waits)
            self.assertTrue(all(ms == (5000 if write else 250) for write, ms in waits), waits)
        with connection_waits() as waits:
            self.store.runner_status()
            self.store.view("owner", "capabilities", {})
            self.assertEqual(waits, [(False, 250), (False, 250)])
        switch = store._write_wait
        observed = []

        def record(db):
            before = db.execute("PRAGMA busy_timeout").fetchone()[0]
            switch(db)
            observed.append((before, db.execute("PRAGMA busy_timeout").fetchone()[0]))

        with patch.object(store, "_write_wait", record):
            for _ in range(2):
                answer = self.store.view("agent-a", "topic_messages", {"topic_id": "t1"})
                self.assertNotIn("error", answer)
        self.assertEqual(observed, [(250, 5000)])

    def _held_releases(self, holds, seconds=1):
        # Read connections in order: profile open, capabilities, activity open,
        # agent open, releases. Activity also has a separate write connection.
        original = store._connect
        reads = 0
        held = []

        def connect(*args, **kwargs):
            nonlocal reads
            if not kwargs.get("write"):
                reads += 1
                if reads in holds:
                    stack.enter_context(exclusive(self.path, seconds))
                    held.append(reads)
            return original(*args, **kwargs)

        start = time.monotonic()
        with ExitStack() as stack, patch.object(store, "_connect", connect):
            result = self.run_cli("--json", "releases", "--limit", "1")
        elapsed = time.monotonic() - start
        print(f"1802 releases reads={held} hold={seconds} elapsed={elapsed:.3f} exit={result[0]}")
        self.assertEqual(held, holds)
        return result, elapsed

    def test_one_second_at_each_open_and_view_and_two_holds_in_succession(self):
        for holds in ([1], [2], [3], [4], [5], [1, 5]):
            with self.subTest(holds=holds):
                (code, out, err), elapsed = self._held_releases(holds)
                self.assertEqual((code, err), (0, ""), out)
                self.assertIn("items", json.loads(out))
                self.assertGreaterEqual(elapsed, len(holds) - 0.05)

    def test_persistent_lock_at_dispatch_is_retryable_and_scope_ends_on_failure(self):
        (code, out, err), elapsed = self._held_releases([5], seconds=None)
        self.assertEqual(code, 75, (out, err))
        error = json.loads(out)["error"]
        self.assertEqual((error["code"], error["retryable"]), ("DATABASE_BUSY", True))
        self.assertGreaterEqual(elapsed, 4.8)
        self.assertLess(elapsed, 9)
        self.assertEqual(self.store.view("owner", "capabilities", {})["runtime"]["busy_timeout"], 250)
