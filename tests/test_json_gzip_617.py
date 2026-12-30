from __future__ import annotations

import gzip
import http.client
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from aim_next.server import Handler, create_server
from test_http import FakeStore


class JsonGzipTests(unittest.TestCase):
    def setUp(self):
        web = tempfile.TemporaryDirectory()
        self.addCleanup(web.cleanup)
        self.store = FakeStore()
        self.server = create_server(lambda: self.store, "new-test", "reader", Path(web.name),
                                    token="test-session")
        thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": .01})
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def read(self, value, *encodings):
        self.store.view = lambda actor, name, args: value
        payload = b'{"name":"topic_messages","args":{}}'
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=5)
        try:
            # HTTPConnection.request would insert identity even in the absent case.
            connection.putrequest("POST", "/api/view", skip_accept_encoding=True)
            connection.putheader("Origin", self.server.origin)
            connection.putheader("Authorization", "Bearer test-session")
            connection.putheader("Content-Type", "application/json")
            connection.putheader("Content-Length", str(len(payload)))
            for field in encodings:
                connection.putheader("Accept-Encoding", field)
            connection.endheaders(payload)
            response = connection.getresponse()
            body = response.read()
            self.assertEqual(response.status, 200)
            self.assertEqual(response.getheader("Content-Type"), "application/json; charset=utf-8")
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            self.assertEqual(response.getheader("Connection"), "close")
            self.assertEqual(response.getheader("Content-Length"), str(len(body)))
            return response.headers, body
        finally:
            connection.close()

    def test_each_request_negotiates_the_same_utf8_bytes(self):
        value = {"items": [{"body": "Résumé 🌱 " * 500}]}
        raw = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()
        for _ in range(2):
            for fields in [("gzip",), ("br", "GZip;q=0.5"), ("*;q=0.4",)]:
                with self.subTest(fields=fields):
                    headers, body = self.read(value, *fields)
                    self.assertEqual(headers.get("Vary"), "Accept-Encoding")
                    self.assertEqual(headers.get("Content-Encoding"), "gzip")
                    self.assertLess(len(body), len(raw))
                    self.assertEqual(gzip.decompress(body), raw)
            for fields in [(), ("gzip;q=0",), ("*", "gzip;q=0"), ("identity;q=1, gzip;q=0.1",)]:
                with self.subTest(fields=fields), patch.object(gzip, "compress") as compress:
                    headers, body = self.read(value, *fields)
                    compress.assert_not_called()
                    self.assertEqual(headers.get("Vary"), "Accept-Encoding")
                    self.assertNotIn("Content-Encoding", headers)
                    self.assertEqual(body, raw)

    def test_floor_counts_utf8_bytes_and_expansion_uses_identity(self):
        small = {"body": "é" * 506}  # 1,023 bytes with the JSON wrapper.
        large = {"body": small["body"] + "x"}
        for _ in range(2):
            with patch.object(gzip, "compress") as compress:
                headers, body = self.read(small, "gzip")
                compress.assert_not_called()
                self.assertNotIn("Content-Encoding", headers)
                self.assertEqual(len(body), 1023)
            headers, body = self.read(large, "gzip")
            self.assertEqual(headers.get("Content-Encoding"), "gzip")
            raw = gzip.decompress(body)
            self.assertEqual(len(raw), 1024)
            self.assertEqual(json.loads(raw), large)
            for size in (1024, 1025):
                with patch.object(gzip, "compress", return_value=b"x" * size) as compress:
                    headers, body = self.read(large, "gzip")
                    compress.assert_called_once()
                    self.assertNotIn("Content-Encoding", headers)
                    self.assertEqual(body, raw)

    def test_cookie_responses_skip_compression_even_above_the_floor(self):
        class WithCookie(Handler):
            def _post(self):
                self.response_cookie = "fixture=updated"
                super()._post()

        self.server.RequestHandlerClass = WithCookie
        value = {"location": "/" + "path/" * 600}
        for _ in range(2):
            with patch.object(gzip, "compress") as compress:
                headers, body = self.read(value, "gzip")
                compress.assert_not_called()
                self.assertNotIn("Content-Encoding", headers)
                self.assertEqual(headers["Set-Cookie"], "fixture=updated")
                self.assertEqual(json.loads(body), value)
