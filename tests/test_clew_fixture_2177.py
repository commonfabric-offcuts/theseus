from __future__ import annotations

"""Exercise the same command, page and HTTP boundary used by the paired run."""

from contextlib import contextmanager, closing
from http.client import HTTPConnection
import json
from pathlib import Path
import re
import selectors
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[1]


def read_line(process):
    with selectors.DefaultSelector() as ready:
        ready.register(process.stdout, selectors.EVENT_READ)
        if not ready.select(45):
            raise AssertionError("No answer from the private board")
    return json.loads(process.stdout.readline())


@contextmanager
def started(parent, *options):
    with subprocess.Popen([sys.executable, "-IB", "tools/clew_fixture.py", "--scratch", str(parent), *options],
                          cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as child:
        try:
            yield child, read_line(child)
        finally:
            child.stdin.close()
            if child.wait(timeout=15):
                raise AssertionError("The isolated fixture exited with an error")


def request(origin, path, token=None, payload=None):
    url = urlsplit(origin)
    headers = {"Origin": origin, "Content-Type": "application/json", "X-AIM-Read-Class": "foreground"}
    if token:
        headers["Authorization"] = "Bearer " + token
    with closing(HTTPConnection(url.hostname, url.port, timeout=8)) as connection:
        body = None if payload is None else json.dumps(payload)
        connection.request("GET" if payload is None else "POST", path, body, headers)
        answer = connection.getresponse()
        assert "Set-Cookie" not in answer.headers
        return answer.status, answer.read()


class IsolatedBoard(unittest.TestCase):
    def test_real_three_topic_server_and_disposable_origin(self):
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            sentinel = root / "old"
            sentinel.write_text("untouched")
            past = None
            for _ in range(2):
                with started(root) as (child, ready):
                    origin = ready["origin"]
                    self.assertRegex(origin, r"^http://127\.0\.0\.1:\d+$")
                    self.assertNotEqual(urlsplit(origin).port, 61616)
                    self.assertNotIn("token", ready)
                    self.assertTrue(ready["instance"].startswith("synthetic-"))
                    private, = root.glob("clew-*")
                    self.assertEqual(private.stat().st_mode & 0o077, 0)
                    self.assertTrue((private / "board.sqlite3").is_file())
                    self.assertTrue((private / "control" / "authority.json").is_file())
                    status, index = request(origin, "/")
                    self.assertEqual(status, 200)
                    token = re.search(rb'name="aim-next-session" content="([^"]+)"', index)[1].decode()
                    self.assertNotEqual(token, "__AIM_SESSION_TOKEN__")
                    if past:
                        self.assertNotEqual(ready["instance"], past[0])
                        self.assertNotEqual(request(origin, "/api/bootstrap", past[1])[0], 200)
                    past = ready["instance"], token
                    status, result = request(origin, "/api/bootstrap", token)
                    self.assertEqual(status, 200)
                    boot = json.loads(result)
                    self.assertEqual(boot["instance_id"], ready["instance"])
                    self.assertEqual(boot["transport"]["live"]["path"], "/api/live")
                    self.assertEqual(set(ready["topics"]), {"harbor", "orchard", "trail"})
                    for key in ready["topics"]:
                        view = {"name": "topic_opening", "args": {"topic_id": key}}
                        status, result = request(origin, "/api/view", token, view)
                        self.assertEqual(status, 200)
                        opening = json.loads(result)
                        self.assertEqual(opening["topic_id"], key)
                        self.assertTrue(opening["feed"]["items"])
                        self.assertTrue(opening["editor"])
                        child.stdin.write(key + "\n")
                        child.stdin.flush()
                        update = read_line(child)
                        self.assertEqual(update["topic"], key)
                        after = json.loads(request(origin, "/api/view", token, view)[1])
                        self.assertGreater(after["commit_seq"], opening["commit_seq"])
                        self.assertIn(update["id"], json.dumps(after["feed"]))
                self.assertEqual(list(root.iterdir()), [sentinel])
                self.assertEqual(sentinel.read_text(), "untouched")


if __name__ == "__main__":
    unittest.main()
