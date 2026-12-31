"""Phone boundary checks on disposable ports. No relay, external DNS or Live data."""
from __future__ import annotations

from contextlib import contextmanager
from http.client import HTTPConnection
import json
import re
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "tools"), str(ROOT / "tests")]
from clew_fixture import placeholders
from clew_private_phone import phone_board, window_origin

ORIGIN = "https://phone.fixture.ts.net:5194"


class PrivatePhone(unittest.TestCase):
    def test_only_explicit_private_origin(self):
        self.assertEqual(window_origin(ORIGIN), ORIGIN)
        for origin in ("", "http://phone.fixture.ts.net:5194", ORIGIN + "/trial/",
                       "https://some.other.example:5194", ORIGIN[:-5], ORIGIN[:-4] + "443"):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                window_origin(origin)

    @contextmanager
    def trial(self):
        with tempfile.TemporaryDirectory() as scratch:
            with phone_board(ROOT, Path(scratch), placeholders(), ORIGIN) as (listener, trial, link):
                self.assertEqual(listener.server_address[0], "127.0.0.1")
                self.assertNotEqual(listener.server_port, 61616)
                self.assertIsNone(listener.actor)
                self.assertEqual(link.stat().st_mode & 0o777, 0o600)
                self.assertTrue(link.read_text().strip() == ORIGIN + "/trial/#" + trial.code)
                worker = threading.Thread(target=listener.serve_forever, args=(.03,), daemon=True)
                worker.start()
                try:
                    self.port = listener.server_port
                    self.code = {"code": trial.code}
                    yield trial
                finally:
                    listener.shutdown()
                    worker.join(2)
            self.assertFalse(link.exists())
            self.assertEqual(list(Path(scratch).iterdir()), [])

    def request(self, path, status, body=None, *, cookie=None, extra=None):
        headers = {"Host": ORIGIN[8:], "X-Forwarded-Proto": "https", "X-Forwarded-For": "127.0.0.2"}
        if cookie:
            headers["Cookie"] = cookie
        if body is not None:
            headers.update({"Content-Type": "application/json", "Origin": ORIGIN})
        headers.update(extra or {})
        client = HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            client.request("GET" if body is None else "POST", path,
                           None if body is None else json.dumps(body), headers)
            result = client.getresponse()
            data = result.read()
            self.assertEqual(result.status, status, path)
            if path == "/trial/start" and status == 200:
                return result.getheader("Set-Cookie")
            self.assertIsNone(result.getheader("Set-Cookie"))
            return data
        finally:
            client.close()

    def start(self, trial):
        header = self.request("/trial/start", 200, self.code)
        self.assertTrue(header.startswith(trial.cookie + "="))
        for attr in ("Path=/", "Secure", "HttpOnly", "SameSite=Strict", "Max-Age="):
            self.assertIn(attr, header)
        return header.split(";")[0]

    def test_link_is_single_use_and_cannot_mix_sessions(self):
        with self.trial() as trial:
            self.request("/trial/", 200)
            self.request("/", 403)
            live = "__Host-theseus-session=fixture"
            for extra in ({"Tailscale-Funnel-Request": "true"}, {"Origin": "https://foreign.example"},
                          {"Host": "localhost"}, {"Cookie": live}):
                self.request("/trial/start", 403, self.code, extra=extra)
            self.request("/trial/start", 403, {"code": "wrong"})
            cookie = self.start(trial)
            self.request("/trial/start", 403, self.code)
            for wrong in (None, live, cookie + "; " + live, cookie + "; " + cookie, cookie + "a"):
                self.request("/", 403, cookie=wrong)
            page = self.request("/", 200, cookie=cookie)
            token = re.search(rb'name="aim-next-session" content="([^"]+)"', page)
            self.assertIsNotNone(token)
            auth = {"Authorization": "Bearer " + token[1].decode("ascii")}
            self.request("/api/bootstrap", 200, cookie=cookie, extra=auth)
            self.request("/api/bootstrap", 403, extra=auth)
            self.request("/api/bootstrap", 403, cookie=cookie, extra=dict(auth, Origin="https://other.example"))
            self.request("/api/command", 403, {"kind": "message.post"}, cookie=cookie, extra=auth)
            self.request("/api/command", 403, {"kind": "submission.prepare"}, cookie=cookie, extra=auth)
            self.request("/", 403, cookie=cookie, extra={"Tailscale-Funnel-Request": "1"})
            self.request("/api/bootstrap", 401, cookie=cookie)
            self.request("/api/bootstrap", 401, cookie=cookie, extra={"Authorization": "Bearer wrong"})
            self.request("/setup", 403, cookie=cookie)
            for route in ("/api/auth/sign-out", "/api/auth/setup/options", "/api/auth/sign-in/options",
                          "/api/media/upload"):
                self.request(route, 403, {}, cookie=cookie)
            trial.deadline = 0
            self.request("/", 403, cookie=cookie)
            self.request("/trial/", 403)

    def test_an_application_cookie_never_reaches_the_device(self):
        from aim_next.server import PeopleHandler

        def refresh(handler):
            handler.response_cookie = "__Host-theseus-session=fixture"
            handler._json_response(200, {})

        with self.trial() as trial:
            cookie = self.start(trial)
            with patch.object(PeopleHandler, "_get", refresh):
                self.request("/", 200, cookie=cookie)

    def test_fresh_board_rejects_prior_link_cookie_and_bearer(self):
        with self.trial() as trial:
            code, first = self.code, self.start(trial)
            page = self.request("/", 200, cookie=first)
            token = re.search(rb'name="aim-next-session" content="([^"]+)"', page)
            auth = {"Authorization": "Bearer " + token[1].decode("ascii")}
        with self.trial() as trial:
            self.request("/trial/start", 403, code)
            second = self.start(trial)
            self.request("/", 403, cookie=first)
            self.request("/api/bootstrap", 401, cookie=second, extra=auth)

    def test_requires_both_pages_for_phone_window(self):
        with tempfile.TemporaryDirectory() as scratch:
            with patch("aim_next.server.create_people_listener") as listener, self.assertRaises(ValueError):
                with phone_board(ROOT, Path(scratch), placeholders(), ORIGIN, window=True):
                    self.fail("missing Clew should prevent startup")
            listener.assert_not_called()


if __name__ == "__main__":
    unittest.main()
