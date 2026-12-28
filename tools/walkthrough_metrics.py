"""Local-only measurement for one disposable browser walkthrough.

Time the SQLite API boundaries (including lazy cursor steps). Do not retain
SQL, parameters, payloads or text from the page. CPU is thread CPU and the
residual includes Python and other work outside the SQLite driver.
"""
from __future__ import annotations

from contextlib import contextmanager, ExitStack
from contextvars import ContextVar
from collections import Counter, defaultdict
import os
import time
from unittest.mock import patch

from aim_next import request_trace, server, store
from aim_next.validation import COMMANDS, VIEWS

_current = ContextVar("walkthrough_request", default=None)
KINDS = {"view": VIEWS, "command": COMMANDS}


def _timed(fn, *args, **kw):
    stats = _current.get()
    if stats is None or stats["inside"]:
        return fn(*args, **kw)
    stats["inside"] = True
    wall, cpu = time.perf_counter_ns(), time.thread_time_ns()
    try:
        return fn(*args, **kw)
    finally:
        stats["sql_cpu"] += time.thread_time_ns() - cpu
        stats["sql_wall"] += time.perf_counter_ns() - wall
        stats["inside"] = False


class Cursor:
    def __init__(self, original):
        self.original = original

    def __getattr__(self, name):
        return getattr(self.original, name)

    def __iter__(self):
        return self

    def __next__(self):
        return _timed(next, self.original)

    def fetchone(self):
        return _timed(self.original.fetchone)

    def fetchall(self):
        return _timed(self.original.fetchall)

    def fetchmany(self, *args):
        return _timed(self.original.fetchmany, *args)

    def execute(self, *args, **kw):
        _timed(self.original.execute, *args, **kw)
        return self

    def executemany(self, *args, **kw):
        _timed(self.original.executemany, *args, **kw)
        return self


def _count(_statement):
    record = _current.get()
    if record is not None:
        record["queries"] += 1


class Measured(request_trace.Connection):
    def __init__(self, *args, **kw):
        _timed(super().__init__, *args, **kw)

    def start_trace(self, *args):
        super().start_trace(*args)
        self.set_trace_callback(_count)

    def cursor(self, *args, **kw):
        return Cursor(super().cursor(*args, **kw))

    def execute(self, *args, **kw):
        return Cursor(_timed(super().execute, *args, **kw))

    def executemany(self, *args, **kw):
        return Cursor(_timed(super().executemany, *args, **kw))

    def commit(self):
        return _timed(super().commit)

    def rollback(self):
        return _timed(super().rollback)


def ms(nanos):
    return round(nanos / 1e6, 3)


@contextmanager
def capture(http, database):
    """Install instrumentation only in this child and only for its private DB."""
    rows = {}

    def instrument(original):
        def connect(path, *args, **kw):
            # Select tracing before a read can borrow a warm handle. Direct
            # opens also need timing, but never change a pool's chosen factory
            # or override the operation already selected by a view or command.
            if (path == database and _current.get() is not None
                    and request_trace.configuration.get() is None and not kw.get("pooled")):
                return request_trace.connect(original, "walkthrough.open", path, *args, **kw)
            return original(path, *args, **kw)
        return connect

    class Handler(server.Handler):
        def do_POST(self):
            seq = self.headers.get("X-Replay-Request", "")
            if not (seq.isdecimal() and len(seq) < 9 and self.path.partition("?")[0] in ("/api/view", "/api/command")):
                return super().do_POST()
            counters = Counter(inside=False)
            token = _current.set(counters)
            self.operation = None
            self.wire = 0
            self.refused = self.database_busy = self.server_busy = False
            cpu, wall = time.thread_time_ns(), time.perf_counter_ns()
            try:
                return super().do_POST()
            finally:
                elapsed, used = time.perf_counter_ns() - wall, time.thread_time_ns() - cpu
                _current.reset(token)
                if self.operation:
                    kind, name = self.operation
                    rows[int(seq)] = dict(kind=kind, name=name, response_bytes=self.wire, refused_count=int(self.refused),
                                          database_busy_count=int(self.database_busy), server_busy_count=int(self.server_busy),
                                          server_ms=ms(elapsed), admission_ms=self._action_timing.get("aim_admission", 0),
                                          sqlite_ms=ms(counters["sql_wall"]), sqlite_cpu_ms=ms(counters["sql_cpu"]),
                                          python_cpu_ms=ms(used - counters["sql_cpu"]), sql_count=counters["queries"])

        def _body(self, *args, **kw):
            value = super()._body(*args, **kw)
            kind = self.path.partition("?")[0].rsplit("/", 1)[-1]
            name = value.get("name" if kind == "view" else "kind")
            if kind in KINDS and isinstance(name, str) and name in KINDS[kind]:
                self.operation = (kind, name)
            return value

        def _json_response(self, status, value):
            self.refused = isinstance(value, dict) and (bool(value.get("error")) or value.get("status") == "refused")
            if self.refused and isinstance(value.get("error"), dict):
                self.database_busy = value["error"].get("code") == "DATABASE_BUSY"
                self.server_busy = value["error"].get("code") == "SERVER_BUSY"
            return super()._json_response(status, value)

        def _send(self, status, body, *args, **kw):
            self.wire = len(body)
            return super()._send(status, body, *args, **kw)

    with ExitStack() as stack:
        stack.enter_context(patch.object(store, "_read_connect", instrument(store._read_connect)))
        stack.enter_context(patch.object(store, "_connect", instrument(store._connect)))
        stack.enter_context(patch.object(http, "RequestHandlerClass", Handler))
        stack.enter_context(patch.object(request_trace, "Connection", Measured))
        stack.enter_context(patch.object(request_trace, "MAX_BYTES", 16 * 1024**2))
        stack.enter_context(patch.dict(os.environ, {request_trace.SETTING: f"{int(time.time())}:{database}"}))
        yield rows


def ranked(reads):
    groups = defaultdict(list)
    for row in reads:
        groups[row["kind"], row["name"]].append(row)
    ranking = []
    for (kind, name), group in groups.items():
        wall = sum(row["elapsed_ms"] for row in group)
        totals = {k: round(sum(r.get(k, 0) for r in group), 3) for k in (
            "response_bytes", "sql_count", "admission_ms", "sqlite_ms", "sqlite_cpu_ms", "python_cpu_ms",
            "server_busy_count", "database_busy_count", "aborted_count", "failed_count")}
        ranking.append(dict(kind=kind, name=name, count=len(group), total_ms=round(wall, 3),
                            mean_ms=round(wall / len(group), 3), **totals))
    return sorted(ranking, key=lambda row: -row["total_ms"])
