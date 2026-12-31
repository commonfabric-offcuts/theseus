from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
import http.client
import json
import os
import select
import socket
import sqlite3
import struct
import threading
import time
from unittest.mock import patch

from aim_next import request_trace, server, Store
from aim_next.profile import Profile
import reader_fixture
from test_http_read_admission import eventually


class ForegroundTrace(reader_fixture.ReaderCase):
    def setUp(self):
        super().setUp()
        message = self.committed(self.command("message.post", {
            "body": "private words", "addressees": ["agent-a"], "intent": "tell",
        }, target={"topic_id": "t1"}))["message_id"]
        self.source_args = {"source_ref": {"kind": "message", "id": message}}
        profile = Profile("test-instance", "agent-a", self.path, **self.binding)
        web = self.path.parent / "web"
        web.mkdir()
        self.http = server.create_server(server.ProfileStores(profile), "test-instance", "agent-a", web, token="test")
        self.addCleanup(self.http.server_close)
        worker = threading.Thread(target=self.http.serve_forever, args=(0.01,), daemon=True)
        worker.start()
        self.addCleanup(worker.join, 2)
        self.addCleanup(self.http.shutdown)
        self.now = 0
        self.admission = self.http.read_admission
        self.admission.clock = lambda: self.now
        start = int(time.time())
        self.trace = self.path.with_name(f"{self.path.name}.request-trace-{start}.jsonl")
        setting = patch.dict(os.environ, {request_trace.SETTING: f"{start}:{self.path}"})
        setting.start()
        self.addCleanup(setting.stop)

    def request(self, name, args=None, lane="foreground", status=200, error=None):
        with closing(http.client.HTTPConnection(*self.http.server_address, timeout=8)) as client:
            headers = {"Authorization": "Bearer test", "Origin": self.http.origin,
                       "Content-Type": "application/json", "X-AIM-Read-Class": lane}
            if name == "bootstrap":
                client.request("GET", "/api/bootstrap", headers=headers)
            else:
                client.request("POST", "/api/view", json.dumps({"name": name, "args": args or {}}), headers)
            response = client.getresponse()
            body = json.load(response)
            self.assertEqual(response.status, status, body)
            self.assertNotIn("holder", str(response.headers))
            if error is not None:
                self.assertEqual(body["error"]["code"], error)
            elif status == 200:
                self.assertNotIn("error", body)
            return body

    @staticmethod
    def row(kind, holder=None, queued=0, overlap=0, own=0):
        return dict(operation="foreground_admission", request_kind=kind, holder_kind=holder,
                    queue_wait_ms=queued, holder_write_wait_overlap_ms=overlap, write_lock_wait_ms=own)

    def test_private_opt_in_only_bounded_kinds_and_durations(self):
        with patch.dict(os.environ, {request_trace.SETTING: ""}):
            self.request("workspaces")
        with patch.dict(os.environ, {request_trace.SETTING: f"{int(time.time())}:/different"}):
            self.request("workspaces")
        self.assertFalse(self.trace.exists())
        self.request("workspaces")
        self.request("actors", lane="background")
        self.request("bootstrap")
        self.request("private-unknown", {"message_id": "m-secret", "topic_id": "t-private"}, error="UNKNOWN_VIEW")
        rows = [json.loads(line) for line in self.trace.read_text().splitlines()]
        self.assertEqual([r for r in rows if r["operation"] == "foreground_admission"],
                         [self.row("workspaces"), self.row("bootstrap"), self.row("other")])
        self.assertEqual(self.trace.stat().st_mode & 0o777, 0o600)

    @contextmanager
    def contention(self):
        # Real first-exposure read under an independent SQLite writer. Only
        # the admission clock is synthetic. Capture concurrent appends before
        # the trace sink can drop a sample on a nonblocking file lock.
        started = threading.Event()
        start = request_trace.Connection.start_trace
        rows = []

        def trace(db, *args):
            start(db, *args)
            db.set_trace_callback(lambda sql: started.set() if sql == "BEGIN IMMEDIATE" else None)

        def record(destination, row):
            if row["operation"] == "foreground_admission":
                rows.append(row)

        with patch.object(request_trace.Connection, "start_trace", trace), patch.object(request_trace, "_append", record), \
                ThreadPoolExecutor(max_workers=6) as pool, closing(sqlite3.connect(self.path)) as writer:
            writer.execute("BEGIN IMMEDIATE")
            holder = pool.submit(self.request, "source", self.source_args)
            self.assertTrue(started.wait(3), "the read reached BEGIN IMMEDIATE")
            yield pool, writer, rows
            writer.rollback()
            holder.result(timeout=5)

    def queued(self, count):
        eventually(lambda: self.admission.snapshot()["foreground"]["waiting"] == count)

    def joined(self, count=1):
        def waiting():
            with self.http.shared_reads.lock:
                return any(len(s.joined) >= count for s in self.http.shared_reads.waiting.values())
        eventually(waiting)

    def test_own_write_and_per_caller_overlap_across_two_holders(self):
        reading, resume = threading.Event(), threading.Event()
        view = Store.view

        def pause(store, actor, name, args, **kwargs):
            if name == "workspaces":
                reading.set()
                self.assertTrue(resume.wait(4))
            return view(store, actor, name, args, **kwargs)

        with patch.object(Store, "view", pause), self.contention() as (pool, writer, rows):
            self.now = 0.125
            first = pool.submit(self.request, "workspaces")
            self.queued(1)
            self.now = 0.375
            joined = pool.submit(self.request, "workspaces")
            self.joined()
            self.now = 0.625
            second = pool.submit(self.request, "actors")
            self.queued(2)
            self.now = 1
            writer.rollback()
            try:
                self.assertTrue(reading.wait(3))
                self.now = 1.25
                late = pool.submit(self.request, "actors")
                self.joined()
                self.now = 2
            finally:
                resume.set()
            self.assertEqual(first.result(), joined.result())
            self.assertEqual(second.result(), late.result())
        self.assertCountEqual(rows, [
            self.row("source", own=1000),
            self.row("workspaces", "source", 875, 875),
            self.row("workspaces", "source", 625, 625),
            self.row("actors", "source", 1375, 375),
            self.row("actors", "workspaces", 750, 0),
        ])

    def test_expiry_stops_overlap_and_passes_read_to_its_later_caller(self):
        with self.contention() as (pool, writer, rows):
            self.now = 0.25
            expired = pool.submit(self.request, "actors", status=503)
            self.queued(1)
            self.now = 2
            later = pool.submit(self.request, "actors")
            self.joined()
            self.now = 5.5
            self.assertEqual(expired.result(timeout=2)["error"]["code"], "SERVER_BUSY")
            self.queued(1)
            self.now = 6
            writer.rollback()
            later.result(timeout=3)
        self.assertCountEqual(rows, [
            self.row("source", own=6000),
            self.row("actors", "source", 5000, 5000),
            self.row("actors", "source", 4000, 4000),
        ])

    def test_withdrawn_runner_stops_counting_while_joiner_keeps_the_request_alive(self):
        observed = threading.Event()
        callers = []

        def disconnected(handler):
            if not callers:
                callers.append(handler)
            if handler is callers[0] and self.now >= 0.5:
                observed.set()
                return True
            return False

        with self.contention() as (pool, writer, rows), patch.object(server.Handler, "_read_disconnected", disconnected):
            self.now = 0.125
            runner = pool.submit(self.request, "workspaces")
            self.queued(1)
            self.now = 0.25
            joined = pool.submit(self.request, "workspaces")
            self.joined()
            self.now = 0.5
            self.assertTrue(observed.wait(2))
            with self.admission.lock:
                self.now = 1
            writer.rollback()
            self.assertEqual(runner.result(), joined.result())
        self.assertCountEqual(rows, [
            self.row("source", own=1000),
            self.row("workspaces", "source", 375, 375),
            self.row("workspaces", "source", 750, 750),
        ])

    def test_failed_begin_records_its_wait_without_changing_the_busy_answer(self):
        start = request_trace.Connection.start_trace

        def trace(db, *args):
            start(db, *args)

            def step(sql):
                if sql == "BEGIN IMMEDIATE":
                    self.now = 0.25
            db.set_trace_callback(step)

        with closing(sqlite3.connect(self.path)) as writer, patch("aim_next.store.WRITE_BUSY_MS", 0), \
                patch.object(request_trace.Connection, "start_trace", trace):
            writer.execute("BEGIN IMMEDIATE")
            self.request("source", self.source_args, error="DATABASE_BUSY")
        self.request("workspaces")
        rows = [json.loads(line) for line in self.trace.read_text().splitlines()]
        self.assertEqual([r for r in rows if r["operation"] == "foreground_admission"],
                         [self.row("source", own=250), self.row("workspaces")])

    def test_only_the_acquisition_counts_inside_a_longer_read(self):
        # Let the waiter queue before the holder tries to write. Advance the
        # clock inside SQLite, then again while the holder still has its slot.
        reading, resume = threading.Event(), threading.Event()
        start, view = request_trace.Connection.start_trace, Store.view

        def trace(db, *args):
            start(db, *args)

            def step(sql):
                if sql == "BEGIN IMMEDIATE":
                    self.now = 0.75
            db.set_trace_callback(step)

        def pause(store, actor, name, args, **kwargs):
            if name != "source":
                return view(store, actor, name, args, **kwargs)
            reading.set()
            self.assertTrue(resume.wait(4))
            answer = view(store, actor, name, args, **kwargs)
            self.now = 1
            return answer

        rows = []
        with patch.object(request_trace, "_append", lambda _, row: rows.append(row)), \
                patch.object(Store, "view", pause), patch.object(request_trace.Connection, "start_trace", trace), \
                ThreadPoolExecutor(max_workers=2) as pool:
            source = pool.submit(self.request, "source", self.source_args)
            try:
                self.assertTrue(reading.wait(3))
                self.now = 0.125
                waiter = pool.submit(self.request, "workspaces")
                self.queued(1)
                self.now = 0.5
            finally:
                resume.set()
            source.result()
            waiter.result()
        self.assertCountEqual([r for r in rows if r["operation"] == "foreground_admission"],
                              [self.row("source", own=250), self.row("workspaces", "source", 875, 250)])

    def test_tracing_preserves_shared_arrival_before_admission_mutex(self):
        # Delay the first entry into admission by 125 ms. By the time the
        # socket check returns, only a restarted five-second window would fit.
        fixture = self

        class DelayedLock:
            def __enter__(self):
                fixture.now = max(fixture.now, 0.125)

            def __exit__(self, *args):
                pass

        def connected():
            self.now = 5.0625
            return False

        with patch.object(self.admission, "lock", DelayedLock()), \
                patch.object(server.Handler, "_read_disconnected", staticmethod(connected)):
            with patch.dict(os.environ, {request_trace.SETTING: ""}):
                self.request("actors", status=503, error="SERVER_BUSY")
            self.now = 0
            self.request("actors", status=503, error="SERVER_BUSY")
        self.assertTrue(self.trace.exists())
        rows = [json.loads(line) for line in self.trace.read_text().splitlines()]
        self.assertEqual([r for r in rows if r["operation"] == "foreground_admission"],
                         [self.row("actors", queued=5000)])

    def test_bootstrap_starts_at_acquire_after_a_delay(self):
        acquire = self.admission.acquire

        def delayed(*args, **kwargs):
            self.now = 0.125
            return acquire(*args, **kwargs)

        with self.contention() as (pool, writer, rows), patch.object(self.admission, "acquire", delayed):
            caller = pool.submit(self.request, "bootstrap")
            self.queued(1)
            self.now = 0.375
            writer.rollback()
            caller.result()
        self.assertCountEqual(rows, [self.row("source", own=375), self.row("bootstrap", "source", 250, 250)])

    def test_traced_caller_joining_untraced_runner_still_reports_grant(self):
        with self.contention() as (pool, writer, rows):
            with patch.dict(os.environ, {request_trace.SETTING: ""}):
                self.now = 0.125
                runner = pool.submit(self.request, "actors")
                self.queued(1)
            self.now = 0.25
            joined = pool.submit(self.request, "actors")
            self.joined()
            self.now = 1
            writer.rollback()
            self.assertEqual(runner.result(), joined.result())
        self.assertCountEqual(rows, [self.row("source", own=1000), self.row("actors", "source", 750, 750)])

    def test_arrival_keeps_the_holder_at_the_clock_sample_during_turnover(self):
        # Suspend the arriving thread just before or just after its clock
        # sample. The original deadline must survive either interleaving.
        self.assertTrue(hasattr(request_trace, "ForegroundRead"))
        for instant, expected in [(0.25, "source"), (0.625, None), (0.875, "workspaces")]:
            with self.subTest(instant=instant):
                lane = server.ReadAdmission(clock=lambda: self.now)
                self.now = 0

                def grant(kind):
                    work = request_trace.ForegroundWork(kind, lane.clock)
                    caller = request_trace.ForegroundRead(self.trace, work, None, None, None)
                    return lane.acquire("foreground", 10, observation=caller)

                first = grant("source")
                clock = lane.clock

                def sample():
                    lane.clock = clock
                    self.now = 0.5
                    lane.release(first)
                    self.now = 0.75
                    grant("workspaces")
                    return instant

                lane.clock = sample
                arrived, slot = lane.arrival("foreground")
                holder = slot.holder_at(arrived)
                self.assertEqual(arrived, instant)
                self.assertEqual(holder.kind if holder else None, expected)

    def test_arrival_during_unpublished_grant_or_release(self):
        # The writer holds the admission mutex and has timed its change.
        # Sample a caller before the corresponding slot link is visible.
        self.assertTrue(hasattr(request_trace, "ForegroundSlot"))
        for granting in (True, False):
            with self.subTest(granting=granting):
                self.now = 0
                lane = server.ReadAdmission(clock=lambda: self.now)
                source = request_trace.ForegroundWork("source", lane.clock)
                runner = request_trace.ForegroundRead(self.trace, source, None, None, None)
                if not granting:
                    active = lane.acquire("foreground", 10, observation=runner)
                replace = lane.foreground.replace
                pending = []

                def sample(at, work):
                    self.now = 0.125
                    arrived, slot = lane.arrival("foreground")
                    reader = request_trace.ForegroundWork("actors", lane.clock)
                    pending.append(request_trace.ForegroundRead(self.trace, reader, slot, arrived, None))
                    return replace(at, work)

                with patch.object(lane.foreground, "replace", sample):
                    if granting:
                        active = lane.acquire("foreground", 10, observation=runner)
                    else:
                        lane.release(active)
                if granting:
                    self.now = 0.25
                    with source.waiting_for_write():
                        self.now = 0.75
                    lane.release(active)
                caller, = pending
                self.now = 0.75
                rows = []
                with patch.object(request_trace, "_append", lambda dest, row: rows.append(row)), caller.observe():
                    lane.release(lane.acquire("foreground", 10, arrived=caller.arrived, observation=caller))
                expected = self.row("actors", "source", 625, 500) if granting else self.row("actors")
                self.assertEqual(rows, [expected])

    def delayed_idle_grant(self, expiries):
        # With a 93.75 ms window, callers arriving at 125 and 156.25 ms
        # expire by the grant at 250 ms. The last arrival still has time.
        if expiries:
            self.admission.lanes["foreground"]["queue_timeout_ms"] = 93.75
        arrived, resume = threading.Event(), threading.Event()
        acquire = self.admission.acquire

        def delayed(*args, **kwargs):
            arrived.set()
            self.assertTrue(resume.wait(3))
            return acquire(*args, **kwargs)

        rows = []
        with patch.object(self.admission, "acquire", delayed), \
                patch.object(request_trace, "_append", lambda _, row: rows.append(row)), \
                ThreadPoolExecutor(max_workers=3) as pool:
            self.now = 0.125
            runner = pool.submit(self.request, "actors", status=503 if expiries else 200)
            try:
                self.assertTrue(arrived.wait(3))
                if expiries == 2:
                    self.now = 0.15625
                    middle = pool.submit(self.request, "actors", status=503)
                    self.joined()
                self.now = 0.1875
                joined = pool.submit(self.request, "actors")
                self.joined(2 if expiries == 2 else 1)
                self.now = 0.25
            finally:
                resume.set()
            result = joined.result()
            if expiries:
                self.assertEqual(runner.result()["error"]["code"], "SERVER_BUSY")
                if expiries == 2:
                    self.assertEqual(middle.result()["error"]["code"], "SERVER_BUSY")
            else:
                self.assertEqual(runner.result(), result)
        return [r for r in rows if r["operation"] == "foreground_admission"]

    def test_shared_callers_count_to_the_same_grant_even_when_the_slot_is_idle(self):
        self.assertCountEqual(self.delayed_idle_grant(0),
                              [self.row("actors", queued=125), self.row("actors", queued=62.5)])

    def test_sole_successor_keeps_its_wait_after_runner_expiry(self):
        self.assertCountEqual(self.delayed_idle_grant(1),
                              [self.row("actors", queued=93.75), self.row("actors", queued=62.5)])

    def test_sole_successor_keeps_its_wait_after_two_expiries(self):
        self.assertCountEqual(self.delayed_idle_grant(2), [
            self.row("actors", queued=93.75), self.row("actors", queued=93.75), self.row("actors", queued=62.5)])

    def test_joiner_reset_stops_its_clock_while_the_runner_stays_connected(self):
        self.assertTrue(hasattr(request_trace, "ForegroundRead"))
        seen = threading.Event()
        check = request_trace.ForegroundRead.observe_disconnect

        def observe(caller, disconnected):
            gone = check(caller, disconnected)
            if gone:
                seen.set()
            return gone

        with self.contention() as (pool, writer, rows), \
                patch.object(request_trace.ForegroundRead, "observe_disconnect", observe):
            self.now = 0.125
            runner = pool.submit(self.request, "actors")
            self.queued(1)
            self.now = 0.25
            with closing(http.client.HTTPConnection(*self.http.server_address, timeout=3)) as client:
                client.request("POST", "/api/view", json.dumps({"name": "actors", "args": {}}),
                               {"Authorization": "Bearer test", "Origin": self.http.origin,
                                "Content-Type": "application/json", "X-AIM-Read-Class": "foreground"})
                self.joined()
                self.now = 0.5
                client.sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
            self.assertTrue(seen.wait(2), "a connected runner obscured the joiner's reset")
            self.queued(1)
            self.now = 1
            writer.rollback()
            runner.result(timeout=3)
            eventually(lambda: len(rows) == 3)
        self.assertCountEqual(rows, [self.row("source", own=1000), self.row("actors", "source", 875, 875),
                                     self.row("actors", "source", 250, 250)])

    def test_joiner_probe_preserves_socket_error_and_ignores_half_close(self):
        self.assertTrue(hasattr(server.Handler, "_read_reset_pending"))
        handler = object.__new__(server.Handler)
        for reset in (False, True):
            with self.subTest(reset=reset), closing(socket.socket()) as listener:
                listener.bind(("127.0.0.1", 0))
                listener.listen()
                with closing(socket.create_connection(listener.getsockname())) as client, \
                        closing(listener.accept()[0]) as handler.connection:
                    if reset:
                        client.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
                        client.close()
                    else:
                        client.shutdown(socket.SHUT_WR)
                    self.assertTrue(select.select([handler.connection], [], [], 2)[0])
                    self.assertEqual(handler._read_reset_pending(), reset)
                    self.assertEqual(handler._read_disconnected(), reset)
