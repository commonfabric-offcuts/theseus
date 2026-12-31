from __future__ import annotations

from contextlib import ExitStack, contextmanager
import json
import os
import re
import select
import threading
import time
from http.server import BaseHTTPRequestHandler

from .contract import LIMITS, Refusal, StoreError
from .outside_agents import OUTSIDE_COMMANDS, OUTSIDE_VIEWS
from .server import AIMHTTPServer


DEFAULT_AGENTS_PORT = 5295
WATCH_SECONDS = 25.0
BURST = 30
REQUESTS_PER_SECOND = 2
CONNECTIONS = 16
WATCH_SLOTS = 4


class RequestLimits:
    def __init__(self):
        self.lock = threading.Lock()
        self.buckets = {}
        self.waiting = set()

    def admit(self, actor):
        now = time.monotonic()
        with self.lock:
            for old in [key for key, (_, updated) in self.buckets.items() if now - updated >= BURST]:
                del self.buckets[old]
            tokens, updated = self.buckets.get(actor, (BURST, now))
            tokens = min(BURST, tokens + (now - updated) * REQUESTS_PER_SECOND)
            if tokens < 1:
                raise Refusal("OUTSIDE_RATE_LIMIT", "This agent reached its request limit", recorded=False)
            self.buckets[actor] = tokens - 1, now

    @contextmanager
    def watch(self, actor):
        with self.lock:
            if actor in self.waiting or len(self.waiting) >= WATCH_SLOTS:
                raise Refusal("OUTSIDE_WATCH_BUSY", "No change feed slot is available", recorded=False)
            self.waiting.add(actor)
        try:
            yield
        finally:
            with self.lock:
                self.waiting.remove(actor)


class RequestBody:
    def __init__(self, stream, size):
        self.stream = stream
        self.remaining = size

    def read(self, size):
        part = self.stream.read(min(size, self.remaining))
        self.remaining -= len(part)
        return part


class OutsideHandler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def log_message(self, *_):
        # Never put bearer credentials or received words in HTTP logs.
        pass

    def _send(self, status, header, *, media=None):
        data = json.dumps(header, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(4 + len(data) + (media.descriptor["size_bytes"] if media else 0)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        if self.command == "HEAD":
            return
        self.wfile.write(len(data).to_bytes(4, "big") + data)
        if media is not None:
            while True:
                chunk = media.read(65536)
                if not chunk:
                    break
                self.wfile.write(chunk)

    def _refuse(self, status, code, message, retryable=False):
        self._send(status, {"refusal": {"code": code, "message": message, "retryable": retryable}})

    def _read_request(self):
        lengths = self.headers.get_all("Content-Length", [])
        if self.headers.get("Transfer-Encoding") or len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,10}", lengths[0]):
            raise Refusal("INVALID_REQUEST", "Use one bounded framed request", recorded=False)
        size = int(lengths[0])
        maximum = LIMITS["http_envelope_bytes"]
        if not 4 < size <= maximum + LIMITS["attachment_bytes"] + 4:
            raise Refusal("INVALID_REQUEST", "Request exceeds its frame bound", recorded=False)
        word = self.rfile.read(4)
        length = int.from_bytes(word, "big")
        if len(word) != 4 or not 0 < length <= min(size - 4, maximum):
            raise Refusal("INVALID_REQUEST", "Invalid request frame length", recorded=False)
        try:
            request = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeError, RecursionError) as error:
            raise Refusal("INVALID_REQUEST", "The framed header must be JSON", recorded=False) from error
        if not isinstance(request, dict) or not isinstance(request.get("method"), str):
            raise Refusal("INVALID_REQUEST", "Choose a supported operation", recorded=False)
        remaining = size - 4 - length
        if remaining and request["method"] != "publish":
            raise Refusal("INVALID_REQUEST", "Only attachment publication takes bytes", recorded=False)
        return request, RequestBody(self.rfile, remaining)

    def _wait(self, store, actor):
        feed = self.server.feed
        descriptor = feed.subscribe(page=False) if feed is not None else None
        if descriptor is None:
            raise Refusal("OUTSIDE_WATCH_BUSY", "No change feed slot is available", recorded=False)
        deadline = time.monotonic() + WATCH_SECONDS
        try:
            # Subscribe first so a delivery or revocation during the read
            # leaves the pipe readable as soon as the read finishes.
            while True:
                result = store.view(actor, "deliveries", {})
                if result.get("items") or "error" in result:
                    return result
                if feed.state()[1] is not None:
                    raise Refusal("OUTSIDE_WATCH_BUSY", "The change feed ended", recorded=False)
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return store.view(actor, "deliveries", {})
                readable, _, _ = select.select([descriptor, self.connection], [], [], remaining)
                if self.connection in readable:
                    # A wait has consumed its entire request. A socket event
                    # means the client left or tried to send another request.
                    raise ConnectionResetError("The watch request disconnected")
                if descriptor not in readable:
                    return store.view(actor, "deliveries", {})
                os.read(descriptor, 4096)
        finally:
            feed.unsubscribe(descriptor)

    def _dispatch(self, request, body):
        method = request["method"]
        bearer_headers = self.headers.get_all("Authorization", [])
        if len(bearer_headers) != 1 or not bearer_headers[0].startswith("Bearer "):
            raise Refusal("OUTSIDE_CREDENTIAL_REQUIRED", "Present an outside-agent bearer credential", recorded=False)
        if self.headers.get("Cookie") is not None or self.headers.get("Origin") is not None:
            raise Refusal("FORBIDDEN", "The outside-agent port accepts agent requests only", recorded=False)
        token = bearer_headers[0][len("Bearer "):]
        logins = self.headers.get_all("Tailscale-User-Login", [])
        if len(logins) > 1:
            raise Refusal("FORBIDDEN", "Use one tailnet caller identity", recorded=False)
        login = logins[0] if logins else None
        store = self.server.store_factory()
        if method == "exchange":
            if set(request) != {"method"}:
                raise Refusal("INVALID_REQUEST", "The exchange accepts only the onboarding credential", recorded=False)
            return store.exchange_outside_key(token, login, admit=self.server.limits.admit), None
        store, access = store.for_outside_key(token, login, admit=self.server.limits.admit)
        actor = access["actor_id"]
        if method == "binding" and set(request) == {"method"}:
            binding = {key: store.binding[key] for key in ("authority_id", "authority_epoch")}
            return {"v": 1, "binding": dict(binding, instance_id=store.instance_id, **access)}, None
        if method == "wait" and set(request) == {"method"}:
            with self.server.limits.watch(actor):
                return self._wait(store, actor), None
        if method == "view" and set(request) == {"method", "name", "args"}:
            if not isinstance(request["name"], str) or request["name"] not in OUTSIDE_VIEWS:
                raise Refusal("FORBIDDEN", "This view is unavailable on the outside-agent port", recorded=False)
            return store.view(actor, request["name"], request["args"]), None
        if method in ("command", "publish") and set(request) == {"method", "envelope"}:
            envelope = request["envelope"]
            kind = envelope.get("kind") if isinstance(envelope, dict) else None
            if not isinstance(kind, str) or kind not in OUTSIDE_COMMANDS or "for_actor" in envelope:
                raise Refusal("FORBIDDEN", "This command is unavailable on the outside-agent port", recorded=False)
            if method == "publish":
                if kind != "media.publish":
                    raise Refusal("FORBIDDEN", "This route is for attachment publication only", recorded=False)
                return store.publish_media(actor, envelope, body), None
            return store.command(actor, envelope), None
        if method == "open_media" and set(request) == {"method", "args"}:
            media = store.open_media(actor, request["args"])
            return dict(media.descriptor), media
        raise Refusal("FORBIDDEN", "This operation is unavailable on the outside-agent port", recorded=False)

    def do_POST(self):
        try:
            if self.path != "/api/agent":
                return self._refuse(403, "FORBIDDEN", "Use the dedicated outside-agent route")
            if self.headers.get_content_type() != "application/octet-stream":
                return self._refuse(400, "INVALID_REQUEST", "Use the binary frame content type")
            request, body = self._read_request()
            with ExitStack() as resources:
                method = request["method"]
                slots = self.server.media_slots.get(method)
                if slots is not None:
                    if not slots.acquire(blocking=False):
                        raise Refusal("OUTSIDE_MEDIA_BUSY", "No attachment slot is available", recorded=False)
                    resources.callback(slots.release)
                result, media = self._dispatch(request, body)
                if media is not None:
                    resources.enter_context(media)
                    self._send(200, {"result": result}, media=media)
                    return
                error = result.get("error")
                preserve_receipt = result.get("recorded") is True or result.get("status") == "retryable"
                if error and not preserve_receipt and (status := status_for(error["code"])) != 400:
                    return self._refuse(status, error["code"], error["message"], error.get("retryable", False))
                self._send(200, {"result": result})
        except Refusal as error:
            status = status_for(error.code)
            self._refuse(status, error.code, error.message, retryable=status == 503)
        except StoreError:
            self._refuse(503, "OUTSIDE_UNAVAILABLE", "The outside-agent service is temporarily unavailable",
                         retryable=True)
        except (ConnectionError, TimeoutError):
            self.close_connection = True

    def do_GET(self):
        try:
            self._refuse(403, "FORBIDDEN", "Use the dedicated outside-agent route")
        except (ConnectionError, TimeoutError):
            self.close_connection = True

    do_HEAD = do_OPTIONS = do_PUT = do_DELETE = do_PATCH = do_GET


def status_for(code):
    return {"OUTSIDE_CREDENTIAL_REQUIRED": 401, "INVALID_ACTOR": 401, "FORBIDDEN": 403, "OUTSIDE_RATE_LIMIT": 429,
            "OUTSIDE_WATCH_BUSY": 503, "OUTSIDE_MEDIA_BUSY": 503, "DATABASE_BUSY": 503}.get(code, 400)


def create_outside_listener(local, port=DEFAULT_AGENTS_PORT):
    if type(port) is not int or not 0 <= port <= 65535:
        raise ValueError("Choose an IPv4 loopback port from 0 through 65535 for outside agents")
    if port and (port == local.server_port or local.people_listener is not None
                 and port == local.people_listener.server_port):
        raise ValueError("The outside-agent port must be separate")
    listener = AIMHTTPServer(("127.0.0.1", port), OutsideHandler)
    listener.store_factory = local.store_factory
    listener.read_pool = local.read_pool
    listener.feed = local.live_feed
    listener.limits = RequestLimits()
    listener.media_slots = {method: threading.BoundedSemaphore(2) for method in ("publish", "open_media")}
    listener.connection_slots = threading.BoundedSemaphore(CONNECTIONS)
    listener.connection_owner = threading.local()
    local.outside_listener = listener
    return listener
