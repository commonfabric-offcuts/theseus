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
import struct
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


    def test_fresh_command_rewinds_only_created_data_and_retires_token(self):
        with TemporaryDirectory() as scratch, started(scratch, "--paired") as (child, ready):
            token = re.search(rb'name="aim-next-session" content="([^"]+)"', request(ready["origin"], "/")[1])[1].decode()
            self.assertEqual(ready["builds"], {"today": ready["build"]})
            path = "/b/" + ready["build"] + "/app.mjs"
            status, body = request(ready["origin"], path + "?synthetic")
            self.assertEqual(status, 200)
            child.stdin.write("assets\n")
            child.stdin.flush()
            self.assertEqual(read_line(child)["resources"], [
                {"path": path, "bytes": len(body), "encoded": len(body), "stamp": ready["build"]}
            ])
            child.stdin.write("trail\n")
            child.stdin.flush()
            update = read_line(child)
            self.assertEqual(update["body"], ready["nextBody"])
            child.stdin.write("fresh\n")
            child.stdin.flush()
            again = read_line(child)
            self.assertEqual(again["instance"], ready["instance"])
            self.assertEqual(again["nextBody"], ready["nextBody"])
            child.stdin.write("assets\n")
            child.stdin.flush()
            self.assertEqual(read_line(child)["resources"], [])
            self.assertNotEqual(request(again["origin"], "/api/bootstrap", token)[0], 200)
            token = re.search(rb'name="aim-next-session" content="([^"]+)"', request(again["origin"], "/")[1])[1].decode()
            view = {"name": "topic_opening", "args": {"topic_id": "trail"}}
            status, data = request(again["origin"], "/api/view", token, view)
            self.assertEqual(status, 200)
            self.assertNotIn(update["id"].encode(), data)


class TopicSamples(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import importlib.util
        spec = importlib.util.spec_from_file_location("shapes", ROOT / "tools" / "clew_shapes.py")
        cls.shapes = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.shapes)

    def setUp(self):
        self.row = dict.fromkeys(self.shapes.FIELDS, 0)
        self.row.update(whole=1, chars=220, lines=7, longest_line=65, kind="agent", intent="none",
                        gap_s=None, table_rows=3, bold_runs=1, links=1)
        self.data = dict.fromkeys(self.shapes.HEADER, 0)
        self.data.update(messages=1, rows=[self.row])

    def test_numeric_only_sizes_intervals_and_structures(self):
        with TemporaryDirectory() as tmp:
            for name in self.shapes.NAMES.values():
                (Path(tmp) / (name + ".json")).write_text(json.dumps(self.data))
            topics = dict(self.shapes.samples(Path(tmp), False))
            self.assertEqual(len(topics["harbor"]), 11230)
            self.assertEqual(topics["harbor"][11229][0], 11229)
            self.assertEqual(len(topics["orchard"]), 2)
            table = self.shapes.markdown(topics["orchard"][0][1])
            self.assertEqual((len(table), len(table.splitlines())), (116623, 450))
            self.assertEqual(sum(line.startswith("|") for line in table.splitlines()), 434)
            message = self.shapes.markdown(topics["trail"][0][1])
            self.assertIn("| --- | --- |", message)
            self.assertIn("[map](#bay)", message)
            self.assertEqual((len(message), max(map(len, message.splitlines()))), (220, 65))
        for changes in ({"words": "unexpected"}, {"kind": "name"}, {"whole":0}, {"chars": True},
                        {"attachments": -1}, {"pictures":1}, {"thread": -1}, {"gap_s": -1}, {"capped": 1}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.shapes.check(dict(self.row, **changes), True)
        with self.assertRaises(ValueError):
            self.shapes.check(self.row, False)
        with TemporaryDirectory() as tmp:
            (Path(tmp) / "ordinary.json").symlink_to("does-not-exist")
            with self.assertRaises(OSError):
                self.shapes.load_sample(Path(tmp), "trail")

    def test_full_history_keeps_the_complete_newest_sample(self):
        with TemporaryDirectory() as tmp:
            rows = [dict(self.row, gap_s=i, thread=i) for i in range(900)]
            (Path(tmp) / "largest.json").write_text(json.dumps(dict(self.data, messages=900, rows=rows)))
            topic, batch = next(self.shapes.samples(Path(tmp), False))
            self.assertEqual((topic, len(batch)), ("harbor", 11230))
            self.assertEqual(batch[:430], [(0, row) for row in rows[:430]])
            self.assertEqual(batch[-900:], [(12, row) for row in rows])
            self.assertEqual(batch[-901][0], 11)

    def test_synthetic_media_dimensions_and_size(self):
        for width, height in [(270,900), (960,320)]:
            content = self.shapes.picture(8192, width, height)
            self.assertEqual(len(content), 8192)
            self.assertEqual(struct.unpack(">II", content[16:24]), (width, height))

    def test_core_readback_preserves_gaps_edits_and_makes_late_pictures(self):
        with TemporaryDirectory() as tmp:
            rows = [self.row]
            for _ in range(4):
                rows.append(dict(self.row, chars=255, gap_s=19, is_reply=1, quote_lines=1, lines=9, edited=1))
            root = Path(tmp)
            for name in self.shapes.NAMES.values():
                (root / (name + ".json")).write_text(json.dumps(dict(self.data, messages=len(rows), rows=rows)))
            with started(root, "--shapes", str(root), "--sample-only") as (_, ready):
                origin = ready["origin"]
                token = re.search(rb'name="aim-next-session" content="([^"]+)"', request(origin, "/")[1])[1].decode()
                def read(name, **args):
                    status, data = request(origin, "/api/view", token, {"name": name, "args": args})
                    self.assertEqual(status, 200)
                    return json.loads(data)
                items = read("topic_messages", topic_id="trail", cursor=0, limit=25)["items"]
                self.assertEqual(len(items), 5)
                self.assertEqual(items[-1]["sent_ms"] - items[0]["sent_ms"], 76000)
                self.assertTrue(items[-1]["edited_ms"])
                self.assertEqual(items[-1]["reply_to"], items[0]["id"])
                self.assertEqual(len(items[-1]["attachments"]), 2)
                self.assertTrue(all(a["name"].startswith("late-sample-") for a in items[-1]["attachments"]))
                body = read("source", kind="message", id=items[-1]["id"])["body"]
                self.assertEqual((len(body), len(body.splitlines())), (255, 9))


if __name__ == "__main__":
    unittest.main()
