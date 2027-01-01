from __future__ import annotations

import base64
import gzip
import hashlib
import hmac
import html
import io
import json
import mimetypes
import os
import secrets
import re
import select
import socket
import sys
import threading
import time
from contextlib import closing, nullcontext
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qsl, quote, unquote, urlsplit

from .authority import AuthorityError
from .store import Store
from .contract import LIMITS, Refusal, StoreError
from .database_contention import ReadWaits, WINDOW_SECONDS, publish_read_refusals, refresh_after_ms
from .effects_watch import WatchError
from . import invite, read_connections, request_trace, topic_open_timing
from .live import LiveFeed, person_snapshot
from .live_attention import LiveAttention
from .media import INLINE_TYPES, PDF_TYPE
from .passkey_helper import HealthProbe
from .passkey_sign_in import PasskeySignIn, SESSION_MAX_AGE, SESSION_MAX_IDLE
from .people_http import (AUTH_FIELDS, AUTH_REQUEST_BYTES, CeremonyLimits, PersonRequest,
                          bearer, cookie_token, return_path, session_cookie)
from .validation import PEOPLE_COMMANDS, PEOPLE_VIEWS, VIEWS
from .stale_asks import serving_clock
from . import web_build
from .delegation import OPERATOR_WRITER


JSON_GZIP_MIN_BYTES = 1024
MEDIA_CHUNK = 65536
MEDIA_HEADER_BYTES = 8192
MEDIA_RATE = 256 * 1024
PDF_PREVIEW_PATH = "/api/media/pdf-preview"
PDF_FORM_BYTES = 4096
HTML_SANDBOX_CSP = ("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
                    "connect-src 'none'; frame-src about:; form-action 'none'; base-uri 'none'; "
                    "sandbox allow-scripts; frame-ancestors 'self'")
COMMAND_FIELDS = {"v", "instance_id", "operation_id", "kind", "target", "expected", "args"}


class RequestError(Exception):
    def __init__(self, status: int, code: str, message: str):
        self.status, self.code, self.message = status, code, message


class ReadTicket:
    def __init__(self, number, read_class, arrived, deadline, disconnected, event, observation, view_name):
        self.view_name = view_name
        self.observation = observation
        self.granted_at = None
        self.number, self.read_class, self.deadline = number, read_class, deadline
        self.arrived = arrived
        self.disconnected, self.event = disconnected, event
        self.state = "new"


BACKGROUND_MAX_WAITERS = 16
# Version 1 clients (web/freshness.mjs) disable live refresh unless bootstrap
# advertises exactly two background waiters. Extra queue space is server-only.
V1_BACKGROUND_MAX_WAITERS = 2


class ReadAdmission:
    """Two fixed lanes; a grant belongs to its ticket until callback AND close finish."""
    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.event_factory = threading.Event
        self.lock = threading.Lock()
        self.number = 0
        self.observer = None  # Private fixture observation only; no retained request log.
        self.waits = ReadWaits()
        self.foreground = request_trace.ForegroundSlot()
        self.lanes = {
            "foreground": {"max_waiters": 8, "queue_timeout_ms": 5000, "active": None, "queue": []},
            "background": {"max_waiters": BACKGROUND_MAX_WAITERS, "queue_timeout_ms": 500,
                           "active": None, "queue": []},
        }

    def capability(self):
        return dict({"version": 1, "header": "X-AIM-Read-Class"}, **{
            name: {"slots": 1,
                   "max_waiters": V1_BACKGROUND_MAX_WAITERS if name == "background" else lane["max_waiters"],
                   "queue_timeout_ms": lane["queue_timeout_ms"]}
            for name, lane in self.lanes.items()})

    def _snapshot(self):
        return {name: {"active": int(lane["active"] is not None), "waiting": len(lane["queue"])}
                for name, lane in self.lanes.items()}

    def snapshot(self):
        with self.lock:
            return self._snapshot()

    def contention(self):
        with self.lock:
            return self.waits.snapshot(self.clock())

    def refusal_buckets(self):
        with self.lock:
            return self.waits.refusals(self.clock())

    def _emit(self, kind, ticket):
        if self.observer is not None:
            self.observer({"event": kind, "request_id": ticket.number,
                           "read_class": ticket.read_class, "state": ticket.state,
                           "at": self.clock(), "lanes": self._snapshot()})

    def arrival(self, read_class):
        # A shared caller must not wait for the mutex or restart its queue
        # window. A grant or release may have its timestamp but still be
        # publishing its link, so keep the slot until we cross the mutex.
        slot = self.foreground
        arrived = self.clock()
        return arrived, slot if read_class == "foreground" else None

    def queue_deadline(self, read_class, request_deadline, arrived):
        return min(request_deadline, arrived + self.lanes[read_class]["queue_timeout_ms"] / 1000.0)

    def _settle(self, ticket, state):
        if state == "granted" and ticket.read_class == "foreground":
            # A traced caller can join a runner queued before tracing began.
            # A different thread may grant it long before that runner wakes.
            ticket.granted_at = self.clock()
        observation = ticket.observation
        if observation is not None:
            if state == "granted":
                self.foreground = self.foreground.replace(ticket.granted_at, observation.work)
                observation.ended = ticket.granted_at
                observation.immediate = ticket.state == "new" and observation.holder is None
            elif state == "released":
                self.foreground = self.foreground.replace(self.clock(), None)
            else:
                observation.ended = self.clock()
        if state in ("full", "expired"):
            self.waits.record(self.clock(), ticket.arrived, (ticket.read_class, ticket.view_name))
        elif state == "granted" and ticket.state == "waiting":
            self.waits.record(self.clock(), ticket.arrived)
        ticket.state = state
        self._emit(state, ticket)
        ticket.event.set()

    def _grant(self, lane, ticket):
        lane["active"] = ticket
        self._settle(ticket, "granted")

    def _refuse(self, ticket):
        if ticket.state == "withdrawn":
            raise ConnectionResetError("Queued read disconnected")
        raise RequestError(503, "SERVER_BUSY", "This read could not enter its bounded lane.")

    def _advance(self, lane, polling=None):
        # Expiry, withdrawal and grants share this lock. No timed-out waiter can
        # be granted later, and a granted waiter cannot lose ownership on waking.
        # Arrivals and releases sweep the entire queue. While the slot is
        # occupied, each background timer need only check its own connection
        # and deadline, avoiding 16 full scans under the shared lock per tick.
        if polling is not None and polling.read_class == "background" and lane["active"] is not None:
            candidates = (polling,)
        else:
            candidates = list(lane["queue"])
        for ticket in candidates:
            state = ("withdrawn" if ticket.disconnected() else
                     "expired" if self.clock() >= ticket.deadline else None)
            if state:
                lane["queue"].remove(ticket)
                self._settle(ticket, state)
            elif lane["active"] is None and ticket.read_class == "background":
                # Grant the first eligible waiter before a later socket probe
                # can take it past its deadline. Still sweep the rest.
                self._grant(lane, lane["queue"].pop(0))
        # Foreground keeps its original scan-then-grant order.
        if lane["active"] is None and lane["queue"]:
            self._grant(lane, lane["queue"].pop(0))

    def acquire(self, read_class, request_deadline, disconnected=lambda: False, arrived=None, observation=None,
                view_name="other"):
        """arrived (on this clock) starts the queue window; it defaults to now."""
        with self.lock:
            lane = self.lanes[read_class]
            if arrived is None:
                arrived, slot = self.arrival(read_class)
                if observation is not None:
                    # Bootstrap starts its window here, with no shared read.
                    observation.arrived, observation.slot = arrived, slot
            deadline = self.queue_deadline(read_class, request_deadline, arrived)
            if observation is not None:
                observation.deadline = deadline
                observation.resolve_holder()
            self.number += 1
            ticket = ReadTicket(self.number, read_class, arrived, deadline,
                                disconnected, self.event_factory(), observation, view_name)
            self._advance(lane)
            if disconnected():
                self._settle(ticket, "withdrawn")
            elif self.clock() >= ticket.deadline:
                self._settle(ticket, "expired")
            elif lane["active"] is None:
                self._grant(lane, ticket)
            elif len(lane["queue"]) >= lane["max_waiters"]:
                self._settle(ticket, "full")
            else:
                ticket.state = "waiting"
                lane["queue"].append(ticket)
                self._emit("queued", ticket)
        while True:
            with self.lock:
                # A grant already owns the permit, even after its queue deadline.
                if ticket.state == "granted":
                    return ticket
                if ticket.state != "waiting":
                    self._refuse(ticket)
                self._advance(lane, polling=ticket)
                if ticket.state == "granted":
                    return ticket
                if ticket.state != "waiting":
                    self._refuse(ticket)
                remaining = ticket.deadline - self.clock()
            # The ticket's own event wakes the head promptly. Periodic observation
            # permits withdrawal on an observed socket reset without a monitor thread.
            ticket.event.wait(min(0.05, max(0.0, remaining)))

    def release(self, ticket):
        with self.lock:
            lane = self.lanes[ticket.read_class]
            if lane["active"] is not ticket or ticket.state != "granted":
                raise RuntimeError("Read permit is not owned by this ticket")
            lane["active"] = None
            self._settle(ticket, "released")
            self._advance(lane)


class SharedRead:
    """One waiting read: the request that runs it (runner) and those that joined it."""
    def __init__(self, runner, disconnected, arrived):
        self.done = threading.Event()
        self.runner, self.arrived = runner, arrived
        self.disconnected = (disconnected,)
        self.joined = []
        self.result = self.error = None
        self.began = False
        self.granted_at = None
        self.next = None

    def join(self, request, disconnected, arrived):
        self.disconnected += (disconnected,)
        self.joined.append((request, disconnected, arrived))

    def successor(self):
        """The read handed to the request that joined and arrived first, or None.

        It keeps that request's arrival, so its window counts from when it
        arrived, and every other request that joined goes with it: each arrived
        no earlier. A request with no arrival comes after those with one."""
        if not self.joined:
            return None
        order = sorted(self.joined, key=lambda one: (one[2] is None, one[2] or 0.0))
        request, disconnected, arrived = order[0]
        handed = SharedRead(request, disconnected, arrived)
        for other in order[1:]:
            handed.join(*other)
        return handed


class SharedReads:
    """Identical reads waiting for their lane share one read.

    The server reads for one actor, so the same view with the same arguments
    and read class answers the same for every page that asks. When a commit is
    announced, each open page asks for the same few views at once; sharing
    keeps that to one waiting place per view, however many pages are open,
    instead of one per page, which the lanes' bounded queues would refuse.

    A request joins a read only while that read still waits for its lane, so
    the answer it gets was read after it arrived. A read that has begun is
    never joined: it may not show a commit the request was asked for. The
    shared read is withdrawn only when every request in it has gone.

    Each request keeps its own queue window, counted from its arrival, so it
    joins only a read that was asked for no later than itself. If the lane
    refuses a shared read before it begins, it refused it for the requests it
    had weighed: the first one's window ran out, or every one had gone. The
    read then passes to the request that joined it and has waited longest,
    within that request's own window, and the others stay joined to it, so a
    refusal never opens one read per request.
    """
    def __init__(self):
        self.lock = threading.Lock()
        self.waiting = {}

    def read(self, key, run, disconnected, arrived=None, observation=None, reset_pending=None):
        """run(begun, disconnected) reads, calling begun(granted_at) once its lane is granted.

        arrived orders requests on the admission clock; None joins any read."""
        request = object()
        with self.lock:
            shared = self.waiting.get(key)
            if shared is not None and (arrived is None or shared.arrived is None or shared.arrived <= arrived):
                shared.join(request, disconnected, arrived)
            else:
                # A read asked for later than this request may wait past its
                # window; later requests join this one instead.
                shared = self.waiting[key] = SharedRead(request, disconnected, arrived)
        was_joiner = shared.runner is not request
        while shared.runner is not request:
            # Admission stops checking at the first connected caller. A
            # traced joiner can observe its own reset while waiting without
            # consuming a socket error or voting to cancel the shared read.
            if observation is not None and reset_pending is not None:
                while not shared.began and observation.withdrawn is None:
                    if shared.done.wait(0.05):
                        break
                    observation.observe_disconnect(reset_pending)
            shared.done.wait()
            if shared.began:
                # A joiner never acquires a ticket. The runner released its
                # permit under the admission lock before signalling done.
                if observation is not None:
                    observation.resolve_holder()
                    observation.ended = shared.granted_at
                if shared.error is not None:
                    raise shared.error
                return shared.result
            # Refused before it began: the read was handed on before done was set.
            shared = shared.next

        def begun(granted_at=None):
            with self.lock:
                shared.began = True
                shared.granted_at = granted_at
                if observation is not None and (was_joiner or shared.joined):
                    # A promoted caller already waited for a previous runner,
                    # even if it now gets an idle slot with no other joiners.
                    observation.immediate = False
                if self.waiting.get(key) is shared:
                    del self.waiting[key]
        try:
            shared.result = run(begun, lambda: all(gone() for gone in shared.disconnected))
            return shared.result
        except BaseException as error:
            shared.error = error
            raise
        finally:
            with self.lock:
                if not shared.began:
                    shared.next = shared.successor()
                if self.waiting.get(key) is shared:
                    if shared.next is None:
                        del self.waiting[key]
                    else:
                        self.waiting[key] = shared.next
            shared.done.set()


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key")
        result[key] = value
    return result


def _invalid_constant(value):
    raise ValueError("Non-finite JSON number")


class DeadlineInput(io.RawIOBase):
    """A drip cannot renew the total time allowed for receiving a request."""
    def __init__(self, connection, deadline):
        self.connection, self.deadline = connection, deadline

    def readable(self):
        return True

    def readinto(self, buffer):
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise socket.timeout("Request input deadline expired")
        self.connection.settimeout(remaining)
        return self.connection.recv_into(buffer)


class UploadInput:
    """An exact HTTP frame; Core cannot read into a following request."""
    def __init__(self, handler, length):
        self.handler, self.length = handler, length

    def read(self, size):
        if type(size) is not int or not 1 <= size <= MEDIA_CHUNK:
            raise ValueError("Media reads must be bounded")
        remaining = self.length - self.handler.body_consumed
        if remaining <= 0:
            return b""
        if time.monotonic() >= self.handler.deadline:
            raise socket.timeout("Upload deadline expired")
        data = self.handler.rfile.read1(min(size, remaining))
        self.handler.body_consumed += len(data)
        return data


class BusyAnswers:
    """Bounded per-second buckets for this process's preceding minute."""
    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.lock = threading.Lock()
        self.seconds = {}

    def _prune(self, second):
        self.seconds = {stamp: count for stamp, count in self.seconds.items()
                        if second - WINDOW_SECONDS < stamp <= second}

    def count(self, *, add=False):
        with self.lock:
            now = int(self.clock())
            self._prune(now)
            if add:
                self.seconds[now] = self.seconds.get(now, 0) + 1
            return sum(self.seconds.values())

    def snapshot(self):
        with self.lock:
            now = self.clock()
            self._prune(int(now))
            return sum(self.seconds.values()), refresh_after_ms(now, self.seconds)


def _warm_index(build):
    try:
        # Build.index serializes the first render with any racing document request.
        _ = build.index
    except Exception as error:
        # A failed render leaves the cache empty for the next request to retry.
        _stderr({"event": "index_warmup_failed", "error": type(error).__name__})


class AIMHTTPServer(ThreadingHTTPServer):
    request_queue_size = 128
    live_feed = None
    people_listener = None
    outside_listener = None
    passkey_health = None
    owns_passkey_health = False
    owns_read_pool = False
    daemon_threads = False
    block_on_close = True
    allow_reuse_address = True
    refusal_db_path = None
    last_refusal_buckets = None
    next_refusal_sample = 0
    serving_started_ms = None
    owns_index = False

    def start_index_warmup(self):
        if not self.owns_index:
            return
        try:
            threading.Thread(target=_warm_index, args=(self.build,), name="index-warmup", daemon=True).start()
        except RuntimeError as error:
            _stderr({"event": "index_warmup_failed", "error": type(error).__name__})

    def serve_forever(self, poll_interval=0.5, *, warm_index=False):
        # API-only servers need no page. The launcher opts in after readiness.
        self.serving_started_ms = int(time.time() * 1000)
        try:
            if warm_index:
                self.start_index_warmup()
            return super().serve_forever(poll_interval)
        finally:
            self.serving_started_ms = None

    def service_actions(self):
        if self.live_feed is not None:
            self.live_feed.pages.rollover()
        if self.refusal_db_path is None:
            return
        now = time.monotonic()
        if now < self.next_refusal_sample:
            return
        self.next_refusal_sample = now + 1
        buckets = self.read_admission.refusal_buckets()
        if buckets != self.last_refusal_buckets and publish_read_refusals(self.refusal_db_path, buckets):
            self.last_refusal_buckets = buckets

    def process_request(self, request, client_address):
        if not self.connection_slots.acquire(blocking=False):
            try:
                self.refuse_connection(request)
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.connection_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        # The handler may return this permit while waiting for a kept socket.
        # Thread-local ownership lets every exit release only what it owns.
        self.connection_owner.held = True
        try:
            with self.read_pool.serving():
                super().process_request_thread(request, client_address)
        finally:
            self.release_connection_slot()
            del self.connection_owner.held

    def release_connection_slot(self):
        if self.connection_owner.held:
            self.connection_owner.held = False
            self.connection_slots.release()

    def refuse_connection(self, request):
        # Refuse this attempt, without assigning a verdict to its operation.
        body = b'{"recorded":false,"error":{"code":"SERVER_BUSY","retryable":true}}'
        try:
            request.settimeout(1)
            request.sendall(b"HTTP/1.0 503 Service Unavailable\r\nConnection: close\r\n"
                            b"Content-Type: application/json\r\nContent-Length: "
                            + str(len(body)).encode("ascii") + b"\r\n\r\n" + body)
        except OSError:
            pass

    def server_close(self):
        # Live streams end before their threads are joined.
        if self.people_listener is not None:
            self.people_listener.server_close()
        if self.live_feed is not None:
            self.live_feed.stop()
        if self.outside_listener is not None:
            self.outside_listener.server_close()
        if self.owns_passkey_health:
            self.passkey_health.stop()
        super().server_close()
        if self.owns_read_pool:
            self.read_pool.close()


class ProfileStores:
    """Production factory. Injected store factories keep their own view dispatch."""

    def __init__(self, profile):
        self.profile = profile

    def __call__(self):
        return self.profile.store()

    def capabilities(self, actor, person):
        session = (person.cookie, person.person_id) if person is not None else None
        return Store.read_capabilities(self.profile, actor, session=session)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    default_request_version = "HTTP/1.0"
    server_version = "AIMNext"
    sys_version = ""

    def setup(self):
        super().setup()
        self.rfile.close()
        self.rfile = io.BufferedReader(DeadlineInput(self.connection, 0.0))

    def _begin_request(self):
        self.response_cookie = None
        self.person_request = None
        self.request_started = time.monotonic()
        self.deadline = self.request_started + self.server.request_timeout
        self.rfile.raw.deadline = self.deadline
        self.connection.settimeout(self.server.request_timeout)
        self.body_consumed = 0
        self.binary_headers_started = False

    def log_message(self, format, *args):
        # Request paths, bodies and authentication never enter an access log.
        pass

    def handle(self):
        self.close_connection = True
        while True:
            self._begin_request()
            self.handle_one_request()
            if self.close_connection or not self._kept_request_ready():
                self.close_connection = True
                return

    def _kept_request_ready(self):
        idle = self.server.idle_connection_slots
        if not idle.acquire(blocking=False):
            return False
        try:
            self.server.release_connection_slot()
            # peek also sees requests already buffered by the previous read.
            # Only waiting for the next byte gets the shorter idle cutoff.
            self.rfile.raw.deadline = time.monotonic() + self.server.keep_alive_timeout
            if not self.rfile.peek(1):
                return False
            if not self.server.connection_slots.acquire(blocking=False):
                self.server.refuse_connection(self.connection)
                return False
            self.server.connection_owner.held = True
            return True
        except (OSError, ValueError):
            return False
        finally:
            idle.release()

    def _send(self, status: int, body: bytes, content_type: str, *, static=False, immutable=False,
              gzip_variant=False, encoded=False, csp=None):
        try:
            if static:
                self._set_static_write_timeout()
            self._headers(status, content_type, len(body), static=static, immutable=immutable,
                          gzip_variant=gzip_variant, encoded=encoded, csp=csp)
            if static:
                self._set_static_write_timeout()
            self.wfile.write(body)
        except OSError:
            # A partial body must never absorb another response's bytes.
            self.close_connection = True

    def _set_static_write_timeout(self):
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise socket.timeout("Static response deadline expired")
        self.connection.settimeout(remaining)

    def _headers(self, status: int, content_type: str, length=None, *, static=False, immutable=False,
                 gzip_variant=False, encoded=False, csp=None):
        # Only unambiguously empty requests to public assets reuse a connection.
        # Parser refusals may precede headers; duplicate fields still count.
        headers = getattr(self, 'headers', None)
        lengths = headers.get_all('Content-Length', []) if headers is not None else []
        transfer = headers.get_all('Transfer-Encoding', []) if headers is not None else []
        values = headers.get_all('Connection', []) if headers is not None else []
        connection = {part.strip().lower() for value in values for part in value.split(',')}
        empty = lengths in ([], ['0']) and not transfer
        keep = static and empty and self.request_version == 'HTTP/1.1' and 'close' not in connection
        self.close_connection = not keep
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        if gzip_variant:
            self.send_header("Vary", "Accept-Encoding")
        if encoded:
            self.send_header("Content-Encoding", "gzip")
        if length is not None:
            self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "public, max-age=31536000, immutable" if immutable else "no-store")
        timing = getattr(self, "_action_timing", {})
        if timing and not static:
            self.send_header("Server-Timing", ", ".join("%s;dur=%.3f" % (name, max(0, min(duration, 3600000))) for name, duration in timing.items()))
            if status == 200 and getattr(self, "_opening_cache", None):
                self.send_header("X-AIM-Opening-Cache", self._opening_cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Connection", "keep-alive" if keep else "close")
        if keep:
            self.send_header("Keep-Alive", "timeout=%g" % self.server.keep_alive_timeout)
        self.send_header("Content-Security-Policy", csp or self.server.csp)
        if self.response_cookie is not None:
            self.send_header('Set-Cookie', self.response_cookie)
        self.end_headers()

    def _json_response(self, status: int, value: Any):
        body = json.dumps(value, ensure_ascii=False, allow_nan=False,
                          separators=(",", ":")).encode("utf-8")
        if isinstance(value, dict) and isinstance(value.get("error"), dict) and value["error"].get("code") == "DATABASE_BUSY":
            self.server.busy_answers.count(add=True)
        # Core has already bounded the decoded view. Negotiate only the wire
        # representation, separately for each client of a shared read.
        variant = self.response_cookie is None and len(body) >= JSON_GZIP_MIN_BYTES
        encoded = False
        headers = getattr(self, "headers", None)  # Parser errors can precede headers.
        if variant and headers is not None and web_build.accepts_gzip(headers.get_all("Accept-Encoding", [])):
            packed = gzip.compress(body, compresslevel=1, mtime=0)
            if len(packed) < len(body):
                body = packed
                encoded = True
        self._send(status, body, "application/json; charset=utf-8", gzip_variant=variant, encoded=encoded)

    def _error(self, status: int, code: str, message: str):
        self._json_response(status, {"recorded": False, "error": {
            "code": code, "message": message, "retryable": status in (408, 429, 503)}})
        self._discard_refused_upload()

    def send_error(self, code, message=None, explain=None):
        # Stdlib parser/method errors have the same unconfirmed JSON boundary.
        self._error(code, "HTTP_%d" % int(code), "This HTTP request was refused.")

    def _discard_refused_upload(self, maximum=64 * 1024 * 1024, timeout=None):
        # Deliver the refusal before consuming any more bytes. Read in constant
        # space up to 64 MiB and the ORIGINAL input deadline. Larger or slower
        # attempts can still end as transport uncertainty, never a stored result.
        try:
            self.connection.shutdown(socket.SHUT_WR)
            if not hasattr(self, "headers") or self.headers.get("Transfer-Encoding"):
                return
            lengths = self.headers.get_all("Content-Length", [])
            if len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,20}", lengths[0]):
                return
            remaining = min(max(0, int(lengths[0]) - self.body_consumed), maximum)
            deadline = self.deadline if timeout is None else min(self.deadline, time.monotonic() + timeout)
            self.rfile.raw.deadline = deadline
            while remaining and time.monotonic() < deadline:
                data = self.rfile.read(min(65536, remaining))
                if not data:
                    break
                remaining -= len(data)
        except (OSError, ValueError):
            pass

    def _host(self):
        hosts = self.headers.get_all("Host", [])
        if len(hosts) != 1 or hosts[0] not in self.server.origins_by_authority:
            raise RequestError(403, "HOST_REFUSED", "Use an explicitly configured instance address.")
        origin = self.server.origins_by_authority[hosts[0]]
        forwarded = any(name in self.headers for name in ("X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto"))
        funnel = "Tailscale-Funnel-Request" in self.headers
        if self.server.actor is not None and (forwarded or funnel):
            raise RequestError(403, "HOST_REFUSED", "Use the local instance address directly.")
        return origin

    def _require_session(self, authorization):
        if not hmac.compare_digest(authorization.encode("utf-8"),
                                   ("Bearer " + self.server.session_token).encode("utf-8")):
            raise RequestError(401, "SESSION_REQUIRED", "Open this instance to establish a session.")

    def _authorize(self, write=False):
        origin = self._host()
        authorizations = self.headers.get_all("Authorization", [])
        if len(authorizations) != 1:
            raise RequestError(401, "SESSION_REQUIRED", "Use exactly one instance session.")
        self._require_session(authorizations[0])
        origins = self.headers.get_all("Origin", [])
        if (write or origins) and origins != [origin]:
            raise RequestError(403, "ORIGIN_REFUSED", "This request is not from the instance.")

    @property
    def request_actor(self):
        return self.server.actor if self.person_request is None else self.person_request.person_id

    def _scope_store(self, store, *, read=False):
        if self.person_request is None:
            return store
        person = self.person_request
        if read:
            # Arrival already checked the cookie and its bearer. The view
            # transaction still checks the session before delivering data.
            return store._scope_person_session(person.cookie, person.person_id)
        scoped, facts = store.for_person_session(person.cookie)
        if (facts['person_id'], facts['session_id']) != (person.person_id, person.session_id):
            raise RequestError(401, 'PERSON_SESSION_REQUIRED', 'Sign in with a passkey.')
        return scoped

    def _session_answer(self, result):
        # A session can end after request authentication and before Core's transaction.
        # Preserve any recorded receipt; an unrecorded refusal uses the same renewal path.
        if self.person_request is not None and isinstance(result, dict) and result.get('recorded') is not True:
            error = result.get('error')
            if isinstance(error, dict) and error.get('code') == 'PERSON_SESSION_REQUIRED':
                raise RequestError(401, 'PERSON_SESSION_REQUIRED', 'Sign in with a passkey.')
        return result

    def _people_admin_store(self, store):
        origin = (self.server.people_listener.origin if self.server.people_listener is not None
                  else self.server.origin if self.person_request is not None else None)
        return store._scope_people_operator(self.server.operator_actor, origin)

    def _body(self, limit=None):
        if self.headers.get("Transfer-Encoding"):
            raise RequestError(400, "INVALID_BODY", "A bounded JSON body is required.")
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) != 1:
            raise RequestError(400, "INVALID_BODY", "One content length is required.")
        if not re.fullmatch(r"[0-9]{1,20}", lengths[0]):
            raise RequestError(400, "INVALID_BODY", "Invalid content length.")
        length = int(lengths[0])
        maximum = self.server.max_json_bytes if limit is None else min(limit, self.server.max_json_bytes)
        if length > maximum:
            raise RequestError(413, "ENVELOPE_TOO_LARGE", "The request exceeds this instance's limit.")
        if self.headers.get_content_type() != "application/json":
            raise RequestError(415, "JSON_REQUIRED", "Use application/json.")
        try:
            raw = self.rfile.read(length)
            self.body_consumed = len(raw)
            if len(raw) != length:
                raise ValueError("Incomplete body")
            value = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_object,
                               parse_constant=_invalid_constant)
            if not isinstance(value, dict):
                raise ValueError("Object required")
            return value
        except (ValueError, UnicodeError, RecursionError):
            raise RequestError(400, "INVALID_JSON", "A valid JSON object is required.")
        except socket.timeout:
            raise RequestError(408, "INCOMPLETE_BODY", "The request body did not finish.")

    def _read_class(self):
        values = self.headers.get_all("X-AIM-Read-Class", [])
        if not values:
            return "foreground"
        if len(values) != 1 or values[0] not in ("foreground", "background"):
            raise RequestError(400, "INVALID_READ_CLASS", "Use one foreground or background read class.")
        return values[0]

    def _read_disconnected(self):
        # A TCP read EOF alone is only a half-close: the peer may still read our
        # response. Observe a reset/error, otherwise let the original queue bound
        # expire. Never equate client cancellation with release of an active read.
        try:
            if self.connection.fileno() < 0 or self.connection.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR):
                return True
            readable, _, _ = select.select([self.connection], [], [], 0)
            if readable:
                self.connection.recv(1, socket.MSG_PEEK | socket.MSG_DONTWAIT)
        except BlockingIOError:
            return False
        except OSError:
            return True
        return False

    def _read_reset_pending(self):
        # Unlike SO_ERROR or recv, this trace-only check must leave the
        # socket error pending for admission. Darwin reports POLLHUP for
        # both a reset and a harmless half-close. Only the former has an
        # error in the read filter's EOF event.
        try:
            sock = self.connection
            if sock.fileno() < 0:
                return True
            poll = select.poll()
            poll.register(sock, select.POLLIN)
            for _, flags in poll.poll(0):
                if flags & select.POLLERR:
                    return True
                if flags & select.POLLHUP and hasattr(select, "kqueue"):
                    watch = select.kevent(sock, filter=select.KQ_FILTER_READ, flags=select.KQ_EV_ADD)
                    with closing(select.kqueue()) as events:
                        return any(e.flags & select.KQ_EV_EOF and e.fflags for e in events.control([watch], 1, 0))
        except (OSError, ValueError):
            pass  # A failed probe is not evidence of withdrawal.
        return False

    def _read_store(self, view, kind, read_class, *, capabilities, key=None, arrived=None, slot=None):
        admission = self.server.read_admission
        factory = self.server.store_factory
        # Admission precedes Core validation. Only the bootstrap endpoint supplies its own label.
        if key is not None and kind not in VIEWS:
            kind = "other"
        observation = None
        if admission is not None and read_class == "foreground" and isinstance(factory, ProfileStores):
            destination = request_trace.foreground_destination(getattr(factory.profile, "db_path", None))
            if destination is not None:
                work = request_trace.ForegroundWork(kind, admission.clock)
                deadline = None if arrived is None else admission.queue_deadline(read_class, self.deadline, arrived)
                observation = request_trace.ForegroundRead(destination, work, slot, arrived, deadline)
        if observation is None:
            disconnected = self._read_disconnected
        else:
            def disconnected():
                return observation.observe_disconnect(self._read_disconnected)

        def run(begun, gone):
            return self._store_call(view, capabilities=capabilities, begun=begun, disconnected=gone,
                                    arrived=arrived, read_class=read_class, observation=observation, view_name=kind)

        with observation.observe() if observation is not None else nullcontext():
            if key is None:
                return run(None, disconnected)
            return self.server.shared_reads.read(key, run, disconnected, arrived, observation,
                                                 self._read_reset_pending)

    def _store_call(self, callback: Callable, command=False, lane=None, begun=None,
                    disconnected=None, arrived=None, slot_wait=None, read_class=None, capabilities=False,
                    observation=None, view_name="other"):
        admission = None if command else self.server.read_admission
        ticket = None
        slots = lane or (self.server.command_slots if command else self.server.read_slots)
        if not command and read_class is None:
            read_class = self._read_class()
        admitted_at = time.monotonic()
        timing = getattr(self, "_action_timing", None)
        try:
            if admission is not None:
                ticket = admission.acquire(read_class, self.deadline, disconnected or self._read_disconnected,
                                           arrived, observation, view_name)
            else:
                if slot_wait is None:
                    acquired = slots.acquire(blocking=False)
                else:
                    deadline = min(self.deadline, admitted_at + slot_wait)
                    remaining = deadline - time.monotonic()
                    acquired = remaining > 0 and slots.acquire(timeout=remaining)
                    # The semaphore can grant a slot while a timed-out
                    # waiter is reacquiring its condition lock.
                    if acquired and time.monotonic() >= deadline:
                        slots.release()
                        acquired = False
                if not acquired:
                    raise RequestError(503, "SERVER_BUSY", "This request lane is busy; retain its operation.")
        finally:
            if timing is not None:
                timing["aim_admission"] = (time.monotonic() - admitted_at) * 1000
        store_at = time.monotonic()
        if begun is not None:
            begun(ticket.granted_at if ticket is not None else None)
        store = None
        try:
            factory = self.server.store_factory
            if capabilities and isinstance(factory, ProfileStores):
                return self._session_answer(factory.capabilities(self.request_actor, self.person_request))
            store = factory()
            if command:
                from .query_links import link_origins
                with link_origins(self.server.link_origins):
                    return self._session_answer(callback(self._scope_store(store)))
            return self._session_answer(callback(self._scope_store(store, read=not command)))
        finally:
            try:
                if store is not None:
                    close = getattr(store, "close", None)
                    if callable(close):
                        close()
            finally:
                if timing is not None:
                    timing["aim_store"] = (time.monotonic() - store_at) * 1000
                if ticket is not None:
                    admission.release(ticket)
                else:
                    slots.release()

    def _clew_request(self):
        # Fixed diagnostic label only. It grants no access or priority.
        return self.server.clew_build is not None and self.headers.get_all("X-AIM-Page", []) == ["clew"]

    def _run(self, action):
        self._action_timing = {}
        self._opening_cache = None
        try:
            # Scope the label before dispatch, including any fast path for capabilities.
            # Each handler keeps its own context. Only the one running a shared read
            # opens the traced connection, so the label never enters the sharing key.
            cause = nullcontext()
            if urlsplit(self.path).path in ("/api/view", "/api/bootstrap"):
                cause = request_trace.read_cause(self.headers.get_all("X-AIM-Read-Cause", []),
                                                 clew=self._clew_request())
            with serving_clock(self.server.serving_started_ms), cause:
                action()
        except RequestError as error:
            if self.binary_headers_started:
                self.close_connection = True
            else:
                self._error(error.status, error.code, error.message)
        except Refusal as error:
            if self.binary_headers_started:
                self.close_connection = True
            else:
                status = {"FORBIDDEN": 403, "INVALID_ARGUMENT": 400, "PERSON_SESSION_REQUIRED": 401}.get(error.code, 409)
                self._error(status, error.code, error.message)
        except AuthorityError as error:
            # This attempt did not reach its bound authority. Keep the original
            # operation identity: an earlier attempt may already be recorded.
            if self.binary_headers_started:
                self.close_connection = True
            else:
                self._error(503 if error.retryable else 409, error.code, error.message)
        except (BrokenPipeError, ConnectionResetError, socket.timeout):
            self.close_connection = True
        except Exception:
            # A failure on this attempt cannot settle a possibly committed act.
            if self.binary_headers_started:
                self.close_connection = True
            else:
                self._error(500, "REQUEST_UNCONFIRMED", "The request could not be confirmed; reconcile its operation.")

    def do_POST(self):
        self._run(self._post)

    def _post(self):
        path = urlsplit(self.path).path
        if path == PDF_PREVIEW_PATH:
            return self._preview_pdf()
        self._authorize(write=True)
        if path == "/api/media/upload":
            return self._upload_media()
        if path == "/api/media/read":
            return self._read_media()
        if path not in ("/api/command", "/api/view"):
            raise RequestError(404, "NOT_FOUND", "No such endpoint.")
        value = self._body()
        if path == "/api/command":
            operator_fields = COMMAND_FIELDS | {"for_actor", "for_workspace"}
            if set(value) != COMMAND_FIELDS and (set(value) != operator_fields or self.request_actor != OPERATOR_WRITER):
                raise RequestError(400, "INVALID_ENVELOPE", "Use the shared command envelope without an actor override.")
            # Read-through and diagnostic uploads each have their own command lane.
            lane = slot_wait = None
            if value["kind"] == "topic.read_through":
                lane = self.server.read_through_slots
            elif value["kind"] == "performance.record":
                lane = self.server.timing_upload_slots
                slot_wait = 2.0
            # An invitation writes the agent's sign-in file once Core has recorded it (invite.py).
            act = ((lambda store: invite.invite(store, self.request_actor, value, self.server.sign_in_folder))
                   if value["kind"] == invite.KIND else (lambda store: store.command(self.request_actor, value)))
            # Older tabs persist the entire response as a receipt. Only the
            # editor that separates the transient page can request one.
            if (value["kind"] == "message.send" and "for_actor" not in value
                    and self.headers.get_all("X-AIM-Send-Placement") == ["1"]):
                act = lambda store: store.command(self.request_actor, value, place_sent=True)
            if (value["kind"] == "draft.save" and "for_actor" not in value
                    and self.headers.get_all("X-AIM-Draft-Echo") == ["1"]):
                act = lambda store: store.command(self.request_actor, value, draft_echo=True)
            if value["kind"] in ("stack.aside", "message.choose"):
                feed = getattr(self.server, "live_feed", None)
                if feed is not None and feed.ended is None and feed.health_due is not None:
                    act = lambda store: store.command(self.request_actor, value, defer_wiki_notice=True)
            if isinstance(value["kind"], str) and value["kind"] in PEOPLE_COMMANDS:
                act = lambda store: self._people_admin_store(store).command(self.request_actor, value)
            result = self._store_call(act, command=True, lane=lane, slot_wait=slot_wait)
        else:
            if set(value) != {"name", "args"} or not isinstance(value["name"], str) or not isinstance(value["args"], dict):
                raise RequestError(400, "INVALID_VIEW", "A view name and argument object are required.")
            # Canonical JSON is the key: the same view and arguments in any key order.
            session = self.person_request.session_id if self.person_request else None
            read_class = self._read_class()
            if value["name"] == "people":
                read_class = "background"
            key = (self.request_actor, session, read_class, json.dumps(value, sort_keys=True, separators=(",", ":")))
            admission = self.server.read_admission
            # Keep the original pre-sharing timestamp, even when tracing is on.
            arrived, slot = admission.arrival(read_class) if admission is not None else (None, None)

            def view(store):
                if value["name"] == "topic_opening":
                    with topic_open_timing.observe_caches() as passes:
                        answer = store.view(self.request_actor, value["name"], value["args"])
                    if 1 <= len(passes) <= 2 and isinstance(answer, dict) and "error" not in answer:
                        self._opening_cache = " ".join(f"{p.front}/{p.exchange}" for p in passes)
                    return answer
                if value["name"] == "health":
                    return store.view(self.request_actor, "health", value["args"], probe_passkey_helper=False)
                if value["name"] in PEOPLE_VIEWS:
                    store = self._people_admin_store(store)
                return store.view(self.request_actor, value["name"], value["args"])

            result = self._read_store(view, value["name"], read_class,
                                      capabilities=value["name"] == "capabilities" and not value["args"],
                                      key=key, arrived=arrived, slot=slot)
            if value["name"] == "health" and isinstance(result, dict) and "error" not in result:
                # The one line Core cannot know: this server, which answered the read.
                busy, busy_refresh = self.server.busy_answers.snapshot()
                result = dict(result, server={"started_ms": self.server.started_ms, "pid": os.getpid(),
                                              "live_feed": self.server.live_feed is not None,
                                              "database_busy_last_minute": busy})
                probe = self.server.passkey_health
                if probe is not None:
                    sample, refresh_ms = probe.read()
                    result["server"]["passkey_refresh_in_ms"] = refresh_ms
                    if sample is not None:
                        result["passkey_helper"] = sample
                if admission is not None:
                    waits = admission.contention()
                    writer = result.get("longest_database_write") or {}
                    refresh = (delay for delay in (busy_refresh, waits.pop("refresh_in_ms"), writer.get("refresh_in_ms"))
                               if delay is not None)
                    result["server"].update(read_contention=waits, contention_refresh_in_ms=min(refresh, default=None))
        self._json_response(200, result)

    def _upload_framing(self):
        lengths = self.headers.get_all("Content-Length", [])
        if (self.headers.get_all("Transfer-Encoding", []) or len(lengths) != 1
                or not re.fullmatch(r"[0-9]{1,20}", lengths[0])):
            raise RequestError(400, "INVALID_BODY", "One bounded content length is required.")
        length = int(lengths[0])
        if length > LIMITS["media_file_bytes"]:
            raise RequestError(413, "MEDIA_TOO_LARGE", "Media exceeds this instance's per-file limit.")
        if self.headers.get_all("Content-Type", []) != ["application/octet-stream"]:
            raise RequestError(415, "BINARY_REQUIRED", "Use application/octet-stream.")
        headers = self.headers.get_all("X-AIM-Command", [])
        try:
            if len(headers) != 1 or len(headers[0].encode("ascii")) > MEDIA_HEADER_BYTES:
                raise ValueError("One bounded command header is required")
            value = json.loads(headers[0], object_pairs_hook=_unique_object,
                               parse_constant=_invalid_constant)
            if not isinstance(value, dict) or set(value) != COMMAND_FIELDS or value["kind"] != "media.publish":
                raise ValueError("Media publication envelope required")
        except (ValueError, UnicodeError, RecursionError):
            raise RequestError(400, "INVALID_ENVELOPE", "Use one bounded ASCII JSON media.publish command header.")
        # Update the actual buffered input's raw reader, without discarding any
        # bytes already read alongside the headers. This is not a renewed clock.
        self.deadline = self.request_started + self.server.request_timeout + length / MEDIA_RATE
        self.rfile.raw.deadline = self.deadline
        return length, value

    def _media_call(self, slot, callback):
        if not slot.acquire(blocking=False):
            raise RequestError(503, "SERVER_BUSY", "This media lane is busy; retain its operation.")
        store = None
        try:
            store = self.server.store_factory()
            return self._session_answer(callback(self._scope_store(store)))
        finally:
            try:
                if store is not None:
                    close = getattr(store, "close", None)
                    if callable(close):
                        close()
            finally:
                slot.release()

    def _upload_media(self):
        length, value = self._upload_framing()
        result = self._media_call(self.server.upload_slots,
            lambda store: store.publish_media(self.request_actor, value, UploadInput(self, length)))
        # The slot ends before receipt output or draining an unused retry body.
        self._json_response(200, result)
        if self.body_consumed < length:
            self._discard_refused_upload()

    def _preview_pdf(self):
        # A native navigation cannot supply an Authorization header. Accept
        # the same session proof in a bounded form on this read-only route.
        if self.headers.get_all("Origin", []) != [self._host()]:
            raise RequestError(403, "ORIGIN_REFUSED", "This request is not from the instance.")
        lengths = self.headers.get_all("Content-Length", [])
        if (self.headers.get_all("Transfer-Encoding", []) or len(lengths) != 1
                or not re.fullmatch(r"[0-9]{1,20}", lengths[0])):
            raise RequestError(400, "INVALID_BODY", "One bounded content length is required.")
        length = int(lengths[0])
        if length > PDF_FORM_BYTES:
            raise RequestError(413, "ENVELOPE_TOO_LARGE", "The PDF preview form is too large.")
        if (len(self.headers.get_all("Content-Type", [])) != 1
                or self.headers.get_content_type() != "application/x-www-form-urlencoded"):
            raise RequestError(415, "FORM_REQUIRED", "Use the Files PDF preview form.")
        try:
            raw = self.rfile.read(length)
            self.body_consumed = len(raw)
            pairs = parse_qsl(raw.decode("ascii"), strict_parsing=True, errors="strict", max_num_fields=6)
            fields = dict(pairs)
            common = {"token", "instance_id", "media_id", "sha256"}
            if len(raw) != length or len(fields) != len(pairs):
                raise ValueError("Invalid PDF form fields")
            if set(fields) == common | {"message_id"}:
                source = {"kind": "message", "id": fields["message_id"]}
            elif set(fields) == common | {"page_id", "page_revision"} and re.fullmatch(r"[1-9][0-9]{0,15}", fields["page_revision"]):
                source = {"kind": "memory", "id": fields["page_id"], "revision": int(fields["page_revision"])}
            else:
                raise ValueError("Invalid PDF form fields")
        except (ValueError, UnicodeError):
            raise RequestError(400, "INVALID_BODY", "A valid Files PDF preview form is required.")
        except socket.timeout:
            raise RequestError(408, "INCOMPLETE_BODY", "The request body did not finish.")
        self._require_session("Bearer " + fields["token"])
        if fields["instance_id"] != self.server.instance_id or not re.fullmatch(r"[a-f0-9]{64}", fields["sha256"]):
            raise RequestError(409, "MEDIA_UNCONFIRMED", "The PDF no longer matches this instance or attachment.")
        return self._read_media({"media_id": fields["media_id"], "source_ref": source},
                                pdf_sha256=fields["sha256"])

    def _read_media(self, args=None, *, pdf_sha256=None):
        if args is None:
            args = self._body()
        def output(store):
            with store.open_media(self.request_actor, args) as resource:
                self._send_media(resource, pdf_sha256=pdf_sha256)
        return self._media_call(self.server.media_read_slots, output)

    def _send_media(self, resource, *, pdf_sha256=None):
        descriptor = dict(resource.descriptor)
        try:
            encoded = json.dumps(descriptor, ensure_ascii=True, allow_nan=False,
                                 separators=(",", ":"))
            size = descriptor["size_bytes"]
            content_type = descriptor["content_type"]
            name = descriptor["name"]
            if (len(encoded.encode("ascii")) > MEDIA_HEADER_BYTES or type(size) is not int
                    or not 0 <= size <= LIMITS["media_file_bytes"]
                    or not isinstance(name, str) or not isinstance(content_type, str)
                    or not re.fullmatch(r"[A-Za-z0-9!#$&^_.+\-]+/[A-Za-z0-9!#$&^_.+\-]+", content_type)):
                raise ValueError("Invalid descriptor")
        except (KeyError, ValueError, TypeError, UnicodeError):
            raise RequestError(500, "MEDIA_UNCONFIRMED", "Verified media metadata could not be represented.")
        pdf = content_type == PDF_TYPE and resource.is_pdf()
        if pdf_sha256 is not None and (not pdf or pdf_sha256 != descriptor.get("sha256")):
            raise RequestError(415, "PDF_PREVIEW_REFUSED", "This attachment could not be verified for PDF preview.")
        inline = pdf or descriptor.get("inline") is True and content_type in INLINE_TYPES
        disposition = "inline" if inline else "attachment"
        filename = quote(name, safe="", encoding="utf-8", errors="strict")
        deadline = time.monotonic() + self.server.request_timeout + size / MEDIA_RATE

        def remaining_timeout():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise socket.timeout("Media output deadline expired")
            self.connection.settimeout(remaining)

        self.close_connection = True
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(size))
        self.send_header("X-AIM-Media", encoded)
        self.send_header("Content-Disposition", disposition + "; filename*=UTF-8''" + filename)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'none'; sandbox; frame-ancestors 'none'; base-uri 'none'")
        self.send_header("Connection", "close")
        remaining_timeout()
        self.binary_headers_started = True
        self.end_headers()
        remaining = size
        while remaining:
            chunk = resource.read(min(MEDIA_CHUNK, remaining))
            if not isinstance(chunk, bytes) or not chunk or len(chunk) > min(MEDIA_CHUNK, remaining):
                raise ValueError("Verified media resource violated its size bound")
            remaining_timeout()
            self.wfile.write(chunk)
            remaining -= len(chunk)

    def do_GET(self):
        self._run(self._get)

    def _get(self):
        self._host()
        path = urlsplit(self.path).path
        if path == "/interactive-html":
            # Public and content-free: no session interpolation or Store call.
            script = self.server.build.files.get("interactive-html-bootstrap.js")
            if script is None:
                raise RequestError(404, "NOT_FOUND", "No such public asset.")
            body = (b'<!doctype html><meta charset="utf-8"><title>Interactive HTML</title>'
                    b'<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}</style>'
                    b'<body><script>' + script + b'</script>')
            self.close_connection = True
            self.send_response(200)
            for name, value in (("Content-Type", "text/html; charset=utf-8"),
                                ("Content-Length", str(len(body))), ("Cache-Control", "no-store"),
                                ("X-Content-Type-Options", "nosniff"), ("Referrer-Policy", "no-referrer"),
                                # The local ReportingObserver needs a named report group;
                                # no Reporting-Endpoints URL is exposed or contacted.
                                ("Connection-Allowlist", "(); report-to=html-sandbox"), ("X-DNS-Prefetch-Control", "off"),
                                ("Connection", "close"), ("Content-Security-Policy", HTML_SANDBOX_CSP)):
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(body)
            return
        if path == "/api/bootstrap":
            self._authorize()
            capabilities = self._read_store(lambda store: store.view(self.request_actor, "capabilities", {}),
                                            "bootstrap", self._read_class(), capabilities=True)
            error = capabilities.get("error")
            if isinstance(error, dict) and error.get("code") in (
                    "AUTHORITY_BUSY", "AUTHORITY_CHANGED", "INVALID_BINDING"):
                raise AuthorityError(error["code"], error["message"],
                                     retryable=error.get("retryable") is True)
            if (capabilities.get("instance_id") != self.server.instance_id
                    or not isinstance(capabilities.get("limits"), dict)
                    or capabilities.get("error")):
                raise RequestError(503, "CAPABILITIES_UNAVAILABLE", "The instance binding could not be confirmed.")
            authority = capabilities.get("authority")
            if (not isinstance(authority, dict)
                    or set(authority) != {"authority_id", "authority_epoch", "continuity"}
                    or any(not isinstance(authority[key], str) or not authority[key]
                           for key in ("authority_id", "authority_epoch"))
                    or authority["continuity"] not in ("initial", "complete", "incomplete", "unknown")):
                raise RequestError(503, "CAPABILITIES_UNAVAILABLE", "The instance authority facts could not be confirmed.")
            # Whether the reader is a person or an agent: the page folds a message
            # between others only for a person, for whom alone it is never unread.
            if capabilities.get("actor_kind") not in ("human", "agent"):
                raise RequestError(503, "CAPABILITIES_UNAVAILABLE", "Whether the reader is a person or an agent could not be confirmed.")
            result = {"instance_id": self.server.instance_id, "actor": self.request_actor, "actor_kind": capabilities["actor_kind"],
                      "limits": capabilities["limits"], "authority": authority, "build": self.server.build.stamp}
            if self._clew_request():
                result["clew_build"] = self.server.clew_build.stamp
            if isinstance(capabilities.get("outline_version"), str):
                result["outline_version"] = capabilities["outline_version"]
            if "prose" in capabilities:
                result["prose"] = capabilities["prose"]
            if "dossier_settings" in capabilities:
                result["dossier_settings"] = capabilities["dossier_settings"]
            if "steady_dossier_order" in capabilities:
                result["steady_dossier_order"] = capabilities["steady_dossier_order"]
            if "dossier_rail_view" in capabilities:
                result["dossier_rail_view"] = capabilities["dossier_rail_view"]
            if capabilities["actor_kind"] == "human" and self.request_actor == self.server.operator_actor:
                result["people_admin"] = True
            if capabilities.get("operator_delegation") is True:
                result["operator_delegation"] = True
            if isinstance(capabilities.get("read_formats"), dict):
                result["read_formats"] = capabilities["read_formats"]
            # Where the page's attention starts: a delivery naming the reader
            # with a larger number arrived after the page opened.
            attention = capabilities.get("attention")
            if isinstance(attention, dict) and type(attention.get("after")) is int:
                result["attention"] = {"after": attention["after"]}
            # The origin a copied link names, so a link copied on the Mac opens
            # on a phone too (docs/links.md, "A message's link").
            if self.server.people_listener is not None:
                result["links"] = {"origin": self.server.people_listener.origin}
            elif self.person_request is not None:
                result["links"] = {"origin": self.server.origin}
                result['person'] = {'name': capabilities['actor_name']}
            if self.person_request is not None:
                # Identifies the same login across a server restart, where the
                # bearer rotates. This value grants no access.
                result["outline_session"] = hashlib.sha256(
                    b"theseus outline session v1\0" + self.person_request.session_id.encode("ascii")).hexdigest()
            if self.server.read_admission is not None:
                result["transport"] = {"read_admission": self.server.read_admission.capability()}
            # Offered only while the feed runs: an ended feed would only say so.
            if self.server.live_feed is not None:
                seq, ended = self.server.live_feed.state()
                if ended is None:
                    offer = {"version": 2, "path": "/api/live", "protocol": LIVE_PROTOCOL}
                    if seq is not None:
                        offer["seq"] = seq
                    result.setdefault("transport", {})["live"] = offer
            self._json_response(200, result)
            return
        if path == "/api/live":
            self._live()
            return
        if path in ("/api/command", "/api/view", "/api/media/upload", "/api/media/read", PDF_PREVIEW_PATH):
            raise RequestError(405, "METHOD_REFUSED", "Use POST with the shared API contract.")
        # The build this server serves (aim_next/web_build.py): a page moving in
        # place reads it first, and loads afresh when it is not its own.
        if path == "/api/build":
            self._json_response(200, {"build": self.server.build.stamp})
            return
        if path.startswith("/api/"):
            raise RequestError(404, "NOT_FOUND", "No such endpoint.")
        self._public_file(unquote(path), page_bearer=self.server.session_token)

    def _public_build(self, path):
        # The short address is only for the document. Every Clew asset
        # must name that build explicitly, including the sign-in bundle.
        clew = self.server.clew_build
        if clew is not None:
            if path in ('/clew', '/clew/'):
                return clew, '/'
            if path.startswith(web_build.PREFIX + clew.stamp + '/'):
                return clew, path
        return self.server.build, path

    def _document_csp(self, build):
        # Keep the listener's configured policy when serving its original page.
        return _page_csp(build) if build is self.server.clew_build else self.server.csp

    def _public_file(self, name, *, page_bearer=None):
        build, name = self._public_build(name)
        query = urlsplit(self.path).query
        page = name.lstrip("/") in ("", "index.html")
        placeholder = b"__AIM_SESSION_TOKEN__"
        session_check = (page and self.headers.get("X-AIM-Session-Check") in ("active", "passive")
                         and placeholder in build.files.get("index.html", b""))
        if session_check:
            # Open pages need the session, not the cold page's module preloads.
            # Both listeners choose the bearer before calling this method.
            body = b'<!doctype html><meta name="aim-next-session" content="__AIM_SESSION_TOKEN__">'
        else:
            body = build.asset(name, query)
        if body is None:
            raise RequestError(404, "NOT_FOUND", "No such public asset.")
        if page:
            if page_bearer is None:
                raise RequestError(401, 'PERSON_SESSION_REQUIRED', 'Sign in with a passkey.')
            body = body.replace(placeholder, html.escape(page_bearer, quote=True).encode())
            # Only the template is shared. Never cache a listener's or person's bearer.
            encoded = not session_check and web_build.accepts_gzip(self.headers.get_all("Accept-Encoding", []))
            if encoded:
                body = gzip.compress(body, compresslevel=5, mtime=0)
            return self._send(200, body, 'text/html; charset=utf-8', gzip_variant=not session_check,
                              encoded=encoded, csp=self._document_csp(build))
        packed = build.gzip_asset(name, query)
        encoded = packed is not None and web_build.accepts_gzip(self.headers.get_all("Accept-Encoding", []))
        self._send(200, packed if encoded else body, mimetypes.guess_type(name)[0] or "application/octet-stream",
                   static=True, immutable=build.immutable(name),
                   gzip_variant=packed is not None, encoded=encoded)

    def _live_handshake(self):
        """Accept a WebSocket for the live feed, or refuse it with the usual JSON error.

        A browser cannot set Authorization on a WebSocket, so the session token
        travels as a second offered subprotocol, bearer.TOKEN, beside
        theseus-live.v1; the answer names only theseus-live.v1. The page's own
        Origin is required, as it is for every write.
        """
        origin = self._host()
        if self.headers.get_all("Origin", []) != [origin]:
            raise RequestError(403, "ORIGIN_REFUSED", "This request is not from the instance.")
        offered = [name.strip() for value in self.headers.get_all("Sec-WebSocket-Protocol", []) for name in value.split(",")]
        tokens = [name[len("bearer."):] for name in offered if name.startswith("bearer.")]
        if LIVE_PROTOCOL not in offered or len(tokens) != 1:
            code = 'PERSON_SESSION_REQUIRED' if self.server.actor is None else 'SESSION_REQUIRED'
            raise RequestError(401, code, 'Open this instance to establish a session.')
        self._require_session('Bearer ' + tokens[0])
        keys = self.headers.get_all("Sec-WebSocket-Key", [])
        try:
            key_bytes = base64.b64decode(keys[0], validate=True) if len(keys) == 1 else b""
        except ValueError:
            key_bytes = b""
        upgrade = [value.strip().lower() for value in ",".join(self.headers.get_all("Connection", [])).split(",")]
        if (self.headers.get("Upgrade", "").lower() != "websocket" or "upgrade" not in upgrade
                or self.headers.get_all("Sec-WebSocket-Version", []) != ["13"] or len(key_bytes) != 16):
            raise RequestError(400, "WEBSOCKET_REQUIRED", "Live updates are a WebSocket at this address.")
        return base64.b64encode(hashlib.sha1((keys[0] + WEBSOCKET_GUID).encode("ascii")).digest()).decode("ascii")

    def _live(self):
        """One WebSocket text message per new commit number, until the feed ends or the client leaves.

        The first message is the current number. Each carries what is red at
        that commit, {"seq": N, "health": {"red": [...], "seq": N}}, when Core
        kept it with that commit (docs/health.md); a page that does not know
        the field ignores it. A last message {"end": reason}
        says the feed stopped, followed by a close; a client treats any close
        the same way, reads the views it shows, and reconnects. The stream is a
        WebSocket because a browser keeps those apart from its few HTTP
        connections per host, so open pages never queue their reads behind
        their streams. Writes never block: at most one frame is in flight; a
        later number replaces one not yet started, and a later ping replaces
        one not yet answered (RFC 6455 5.5.3), so a client that pings without
        reading holds one answer, not one per ping. A client that is not
        reading when the feed ends is simply closed.
        """
        # The session and Origin come first: a caller without them learns
        # nothing, not even whether this instance has a feed.
        accept = self._live_handshake()
        feed = self.server.live_feed
        if feed is None:
            raise RequestError(503, "LIVE_UNAVAILABLE", "This instance has no live updates; read the views instead.")
        stream = feed.subscribe()
        if stream is None:
            raise RequestError(503, "SERVER_BUSY", "Every live stream slot is taken.")
        person_store = None
        reader = LiveAttention(self.person_request.person_id) if self.person_request is not None else None
        try:
            self.close_connection = True
            self.binary_headers_started = True
            self.wfile.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                              "Sec-WebSocket-Accept: %s\r\nSec-WebSocket-Protocol: %s\r\n\r\n" % (accept, LIVE_PROTOCOL)).encode("ascii"))
            self.wfile.flush()
            self.connection.setblocking(False)
            sent, pending, ping, received = None, b"", None, b""
            commit_wake = False
            expires = self.person_request.expires_ms if self.person_request is not None else None
            while True:
                seq, light, outcomes, browser_versions, attention, ended = feed.commit_snapshot()
                wait = None
                retrying = False
                if self.person_request is not None:
                    if ended:
                        return
                    # Revalidate even on a wake with no new commit. A quiet
                    # browser stream does not count as activity for idle expiry.
                    try:
                        if person_store is None:
                            person_store = self.server.store_factory()
                        def read_session():
                            return person_snapshot(person_store, self.person_request, reader)

                        # Initial reads, control frames, write retries and quiet
                        # expiry checks always revalidate this stream directly.
                        if commit_wake and seq is not None and sent is not None and seq > sent:
                            snapshot = feed.session_snapshot(seq, self.person_request, reader, read_session)
                        else:
                            snapshot = read_session()
                        seq, light, outcomes, browser_versions, attention, expires = snapshot
                    except (Refusal, OSError):
                        return
                    except StoreError as error:
                        remaining = (expires - time.time() * 1000) / 1000
                        if not getattr(error, 'retryable', False) or remaining <= 0:
                            return
                        # A busy authority has supplied no new permission to send.
                        retrying, wait = True, min(.1, remaining)
                    else:
                        wait = min(30, max(0, (expires - int(time.time() * 1000)) / 1000))
                if not retrying:
                    if not pending and ping is not None:
                        pending, ping = _ws_frame(ping, 10), None
                    elif not pending and seq != sent:
                        message = {"seq": seq, "outcomes": outcomes}
                        if attention is not None:
                            message['attention'] = attention
                        if light is not None:
                            # Explicit null distinguishes a complete observation
                            # with no notice from an older feed missing the field.
                            message['health'] = {"release": None, **light}
                        if browser_versions is not None:
                            message['browser_versions'] = browser_versions
                        pending, sent = _ws_frame(json.dumps(message, separators=(",", ":")).encode("ascii")), seq
                    if ended:
                        pending += _ws_frame(json.dumps({"end": ended}, separators=(",", ":")).encode("ascii")) + _ws_frame(b"\x03\xe8", 8)
                    if pending:
                        try:
                            pending = pending[self.connection.send(pending):]
                        except BlockingIOError:
                            pass
                        except OSError:
                            return
                    if ended:
                        return
                writes = [self.connection] if pending and not retrying else []
                readable, _, _ = select.select([self.connection, stream], writes, [], wait)
                if self.connection in readable:
                    try:
                        data = self.connection.recv(4096)
                    except BlockingIOError:
                        data = None
                    except OSError:
                        return
                    if data == b"":
                        return
                    received += data or b""
                    # The client sends nothing but control frames: a ping is
                    # answered, and a close, data or an unreadable frame ends it.
                    while True:
                        frame = _ws_read(received)
                        if frame is None:
                            break
                        opcode, payload, received = frame
                        if opcode == 9:
                            ping = payload
                        elif opcode != 10:
                            if opcode == 8 and not retrying:
                                try:
                                    self.connection.send(_ws_frame(payload[:2], 8))
                                except OSError:
                                    pass
                            return
                    if len(received) > 4096:
                        return
                commit_wake = stream in readable and self.connection not in readable and not pending and not retrying
                if stream in readable:
                    os.read(stream, 4096)
        finally:
            try:
                close = getattr(person_store, 'close', None)
                if callable(close):
                    close()
            finally:
                feed.unsubscribe(stream)

    def do_OPTIONS(self):
        self._error(405, "METHOD_REFUSED", "Cross-origin API access is not enabled.")

    do_PUT = do_OPTIONS
    do_DELETE = do_OPTIONS
    do_PATCH = do_OPTIONS
    do_HEAD = do_OPTIONS


LIVE_PROTOCOL = "theseus-live.v1"
WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


def _ws_frame(payload, opcode=1):
    """One unmasked, final WebSocket frame from the server."""
    size = len(payload)
    if size < 126:
        head = bytes([0x80 | opcode, size])
    elif size < 65536:
        head = bytes([0x80 | opcode, 126]) + size.to_bytes(2, "big")
    else:
        head = bytes([0x80 | opcode, 127]) + size.to_bytes(8, "big")
    return head + payload


def _ws_read(data):
    """(opcode, payload, rest) for the first whole frame from a client, or None while it is incomplete.

    A client frame must be final, masked, small and have no reserved bit set,
    since no extension is agreed; anything else reads as a close."""
    if len(data) < 2:
        return None
    opcode, masked, size = data[0] & 0x0F, data[1] & 0x80, data[1] & 0x7F
    if not masked or size > 125 or data[0] & 0xF0 != 0x80:
        return 8, b"", b""
    if len(data) < 6 + size:
        return None
    mask = data[2:6]
    return opcode, bytes(byte ^ mask[index % 4] for index, byte in enumerate(data[6:6 + size])), data[6 + size:]


def tailnet_authority(origin):
    """Validate one explicit HTTPS address, never an inferred forwarded host."""
    if origin is None:
        return None
    label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    match = re.fullmatch(r"https://((?:" + label + r"\.)+ts\.net)(?::([1-9][0-9]{0,4}))?",
                         origin) if isinstance(origin, str) else None
    if not match or len(match[1]) > 253 or (match[2] and (int(match[2]) > 65535 or int(match[2]) == 443)):
        raise ValueError("Use one canonical HTTPS .ts.net origin, without a path or credentials")
    return origin[len("https://"):]


def runner_gone(store_factory, emit):
    """What the live feed calls when the runner process it watched ends: tell Core at once, say what Core answered, and return whether it did."""
    from .runner import RunnerError
    from .contract import StoreError

    def gone(pid):
        try:
            record, answered = store_factory().record_runner_exit(pid, None), True
        except (AuthorityError, StoreError, RunnerError) as error:
            # Could not record is not "did not hold the role": say which.
            code = getattr(error, "code", None)
            record, answered = {"status": "unrecorded", "code": code if isinstance(code, str) else type(error).__name__}, False
        emit({"event": "runner_gone", "pid": pid, "record": record})
        return answered
    return gone


def health_due(store_factory, emit, serving_since):
    """What the live feed calls when Core's next health moment comes with no act first (a lease that
    ended unrenewed, a stop that lasted): have Core settle what is red at once, say what Core
    answered, and return its status, or None when Core could not be told."""
    from .runner import RunnerError
    from .contract import StoreError

    def due(due_ms):
        started_ms = serving_since()
        if started_ms is None:
            return None
        try:
            with serving_clock(started_ms):
                record = store_factory().settle_health_due(due_ms)
            status = record["status"]
        except (AuthorityError, StoreError, RunnerError) as error:
            code = getattr(error, "code", None)
            record, status = {"status": "unsettled", "code": code if isinstance(code, str) else type(error).__name__}, None
        if status != "early":
            emit({"event": "health_due", "due_ms": due_ms, "record": record})
        return status
    return due


def _stderr(event):
    print(json.dumps(event, separators=(",", ":")), file=sys.stderr, flush=True)


def _page_csp(build):
    script_src = " ".join(["'self'"] + ["'%s'" % digest for digest in build.script_hashes])
    return ("default-src 'self'; script-src %s; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http: https:; "
            "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'" % script_src)


def create_server(store_factory, instance_id, actor, web_root, *, host="127.0.0.1", port=0,
                  token=None, max_json_bytes=2 * 1024 * 1024, max_reads=2,
                  live=None, sign_in_folder=None, operator_name=None):
    if host != "127.0.0.1":
        raise ValueError("The first instance binds explicit IPv4 loopback only")
    if not instance_id or not actor:
        raise ValueError("An explicit instance and established actor are required")
    if max_reads < 1 or max_json_bytes < 1:
        raise ValueError("Positive request bounds are required")
    server = AIMHTTPServer((host, port), Handler)
    server.read_pool = read_connections.Pool()
    server.owns_read_pool = True
    server.started_ms = int(time.time() * 1000)
    server.busy_answers = BusyAnswers()
    server.store_factory = store_factory
    server.instance_id = instance_id
    server.actor = actor
    server.operator_actor = actor
    server.operator_name = next(iter((operator_name or '').split()), '')
    # The page's files, read once: the server serves this build until it stops (aim_next/web_build.py).
    server.build = web_build.load(web_root)
    # The people listener shares this build. The outside-agent listener has no page.
    server.owns_index = "index.html" in server.build.files
    server.clew_build = web_build.load_clew(web_root)
    server.csp = _page_csp(server.build)
    # Where an invited agent's sign-in file is written: beside the server's own profile (serve.py), or None to invite no one.
    server.sign_in_folder = None if sign_in_folder is None else Path(sign_in_folder)
    server.session_token = token or secrets.token_urlsafe(32)
    server.max_json_bytes = max_json_bytes
    server.request_timeout = 10.0
    server.read_slots = threading.BoundedSemaphore(max_reads)
    server.read_admission = ReadAdmission() if max_reads == 2 else None
    server.shared_reads = SharedReads()
    server.command_slots = threading.BoundedSemaphore(2)
    server.read_through_slots = threading.BoundedSemaphore(1)
    server.timing_upload_slots = threading.BoundedSemaphore(1)
    server.upload_slots = threading.BoundedSemaphore(2)
    server.media_read_slots = threading.BoundedSemaphore(2)
    server.connection_slots = threading.BoundedSemaphore(64)
    server.connection_owner = threading.local()
    server.idle_connection_slots = threading.BoundedSemaphore(16)
    server.keep_alive_timeout = 2.0
    server.authority = "%s:%s" % server.server_address
    server.origin = "http://" + server.authority
    server.link_origins = (server.origin,)
    server.origins_by_authority = {server.authority: server.origin}
    if live is not None:
        server.passkey_health = HealthProbe(live[0])
        server.owns_passkey_health = True
        if server.read_admission is not None:
            server.refusal_db_path = live[0]
        # live is (database path, companion paths). Without a native watch the
        # instance still serves; the browser reads on its own schedule. The
        # feed reads the commit number on its own thread, so a writer's lock
        # at start delays its first message and never disables it.
        try:
            server.live_feed = LiveFeed(*live, runner_gone=runner_gone(store_factory, _stderr),
                                        health_due=health_due(store_factory, _stderr, lambda: server.serving_started_ms),
                                        actor=actor)
        except (WatchError, OSError):
            server.live_feed = None
    return server


class PeopleHandler(Handler):
    def _discard_refused_upload(self):
        # Public or unauthenticated requests do not have an upload receipt to preserve.
        if getattr(self, 'person_request', None) is not None and urlsplit(self.path).path == '/api/media/upload':
            return super()._discard_refused_upload()
        return super()._discard_refused_upload(AUTH_REQUEST_BYTES, .25)

    def _check_people_origin(self, write=False):
        origin = self._host()
        if "Tailscale-Funnel-Request" in self.headers:
            raise RequestError(403, "FUNNEL_REFUSED", "This listener is only available within the tailnet.")
        origins = self.headers.get_all("Origin", [])
        if (write or origins) and origins != [origin]:
            raise RequestError(403, "ORIGIN_REFUSED", "This request is not from the instance.")

    def _authenticate_person(self, supplied=None, *, required=True, touch=True):
        cookie = cookie_token(self.headers)
        if cookie is not None:
            ident = cookie.partition('.')[0]
            expected = 'Bearer ' + bearer(self.server.people_bearer_key, ident)
            if not required or (isinstance(supplied, str) and hmac.compare_digest(supplied.encode(), expected.encode())):
                try:
                    facts = self._store_call(lambda store: store.read_person_session(cookie, touch=touch),
                                             command=True, lane=self.server.session_read_slots, slot_wait=2.0)
                except Refusal as error:
                    if required or error.code != 'PERSON_SESSION_REQUIRED':
                        raise
                else:
                    if facts['session_id'] == ident:
                        expires = min(facts['expires_ms'], facts['last_used_ms'] + SESSION_MAX_IDLE)
                        return PersonRequest(facts['person_id'], ident, cookie, expires)
        if required:
            raise RequestError(401, 'PERSON_SESSION_REQUIRED', 'Sign in with a passkey.')

    def _auth_endpoint(self, path):
        if not self.server.ceremony_limits.take(path):
            raise RequestError(429, 'PASSKEY_RATE_LIMITED', 'Wait a minute and try again.')
        slot = self.server.ceremony_slot
        if not slot.acquire(blocking=False):
            raise RequestError(503, 'SERVER_BUSY', 'Another passkey request is still running.')
        try:
            return self._run_ceremony(path)
        finally:
            slot.release()

    def _run_ceremony(self, path):
        body = self._body(AUTH_REQUEST_BYTES)
        fields = AUTH_FIELDS[path]
        if set(body) != fields and not (path.endswith('/sign-in/verify') and set(body) == fields - {'return'}):
            raise RequestError(400, 'INVALID_ARGUMENT', 'Send the fields for this passkey operation.')
        if path == '/api/auth/setup/options':
            result = self._store_call(lambda store: store.begin_passkey_setup(body['setup_token'], self.server.origin), command=True)
        elif path == '/api/auth/setup/verify':
            result = self._store_call(lambda store: store.finish_passkey_setup(
                body['setup_token'], body['challenge_id'], self.server.origin, body['credential']), command=True)
        elif path == '/api/auth/sign-in/options':
            result = self._store_call(self.server.passkey_sign_in.begin, command=True)
        else:
            session = self._store_call(lambda store: self.server.passkey_sign_in.finish(
                store, body['challenge_ticket'], body['credential']), command=True)
            self.response_cookie = session_cookie(session['session_token'], SESSION_MAX_AGE // 1000)
            result = {'location': return_path(body.get('return'))}
        self._json_response(200, result)

    def _auth_page(self, view, *, build=None):
        build = build or self.server.build
        name = view + '.html'
        body = build.files.get(name)
        if body is None:
            title = b'Make a passkey' if view == 'passkey-setup' else b'Sign in with a passkey'
            body = (b'<!doctype html><html lang="en"><meta charset="utf-8">'
                    b'<meta name="viewport" content="width=device-width, initial-scale=1">'
                    b'<meta name="color-scheme" content="light dark"><title>Theseus</title>'
                    b'<main><h1>' + title + b'</h1></main></html>')
        owner = self.server.operator_name
        values = {'__THESEUS_OPERATOR__': owner or 'the person running Theseus',
                  '__THESEUS_MAC__': f'{owner}’s Mac' if owner else 'the host Mac',
                  '__THESEUS_BUILD__': build.stamp}
        for key, value in values.items():
            body = body.replace(key.encode(), html.escape(value, quote=True).encode())
        self._send(200, body, 'text/html; charset=utf-8', csp=self._document_csp(build))

    def _require_session(self, authorization):
        path = urlsplit(self.path).path
        passive = path == '/api/live' or (self.command == 'GET' and path == '/api/bootstrap'
                                         and self.headers.get('X-AIM-Session-Check') == 'passive')
        self.person_request = self._authenticate_person(authorization, touch=not passive)

    def _authorize(self, write=False):
        self._check_people_origin(write=write)
        authorizations = self.headers.get_all('Authorization', [])
        if len(authorizations) != 1:
            raise RequestError(401, 'PERSON_SESSION_REQUIRED', 'Sign in with a passkey.')
        self._require_session(authorizations[0])

    def _get(self):
        path = unquote(urlsplit(self.path).path)
        self._check_people_origin(write=path == '/api/live')
        build, name = self._public_build(path)
        if name in ('/', '/index.html'):
            person = self._authenticate_person(required=False,
                                               touch=self.headers.get('X-AIM-Session-Check') != 'passive')
            if person is None:
                return self._auth_page('passkey-sign-in', build=build)
            return self._public_file(path, page_bearer=bearer(self.server.people_bearer_key, person.session_id))
        if path == '/setup':
            return self._auth_page('passkey-setup')
        # Unknown content URLs are public asset misses, even without a session.
        if path.startswith(web_build.CONTENT_PREFIX):
            return self._public_file(path)
        name = build.asset_name(name, urlsplit(self.path).query)
        if name is not None and Path(name).suffix in web_build.PUBLIC:
            return self._public_file(path)
        if path == '/api/live':
            return self._live()
        if path == '/api/bootstrap':
            return super()._get()
        if path in ('/api/build', '/interactive-html'):
            self.person_request = self._authenticate_person(required=False)
            if self.person_request is not None:
                return super()._get()
            raise RequestError(401, 'PERSON_SESSION_REQUIRED', 'Sign in with a passkey.')
        self._authorize()
        return super()._get()

    def _post(self):
        self._check_people_origin(write=True)
        path = urlsplit(self.path).path
        if path in AUTH_FIELDS:
            return self._auth_endpoint(path)
        if path == '/api/auth/sign-out':
            self._authorize(write=True)
            if self._body(AUTH_REQUEST_BYTES):
                raise RequestError(400, 'INVALID_ARGUMENT', 'Sign out of this session with an empty object.')
            receipt = self._store_call(lambda store: store.sign_out_person(self.person_request.cookie), command=True)
            self.response_cookie = session_cookie('', 0)
            return self._json_response(200, receipt)
        return super()._post()


def create_people_listener(local, people_port, origin):
    authority = tailnet_authority(origin)
    if authority is None or type(people_port) is not int or not 0 < people_port <= 65535 or people_port == local.server_port:
        raise ValueError('Choose a separate people port and configured HTTPS tailnet origin')
    people = AIMHTTPServer(("127.0.0.1", people_port), PeopleHandler)
    people.origin = origin
    local.link_origins = people.link_origins = (local.origin, origin)
    people.authority = authority
    people.origins_by_authority = {authority: origin}
    people.actor = people.session_token = None
    people.passkey_sign_in = PasskeySignIn(origin)
    people.people_bearer_key = secrets.token_bytes(32)
    people.ceremony_limits = CeremonyLimits()
    people.ceremony_slot = threading.BoundedSemaphore(1)
    session_slots = 4
    people.session_read_slots = threading.BoundedSemaphore(session_slots)
    # Sign-in checks can overlap both foreground and background views.
    # Retain their peak together without changing either admission limit.
    local.read_pool.idle_limit = session_slots + 2
    people.shared_reads = SharedReads()
    for name in ("started_ms", "busy_answers", "read_pool", "store_factory", "instance_id", "build", "clew_build", "csp",
                 "max_json_bytes", "request_timeout", "read_slots", "read_admission", "command_slots", "read_through_slots",
                 "timing_upload_slots", "upload_slots",
                 "media_read_slots", "connection_slots", "connection_owner", "idle_connection_slots", "keep_alive_timeout"):
        setattr(people, name, getattr(local, name))
    people.sign_in_folder = local.sign_in_folder
    people.operator_name = local.operator_name
    people.operator_actor = local.operator_actor
    people.live_feed = local.live_feed
    people.passkey_health = local.passkey_health
    local.people_listener = people
    return people
