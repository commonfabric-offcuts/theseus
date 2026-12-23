from __future__ import annotations

"""Offline only. Launch a local AppleScript echo, never the real sender."""
import json
import os
from pathlib import Path
import plistlib
import select
from concurrent.futures import ThreadPoolExecutor
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1]
TOOLS, FAKE, APP = map(Path, sys.argv[1:4])
del sys.argv[1:4]
sys.path[:0] = [str(SOURCE), str(TOOLS)]
import imessage_bridge as bridge
import imessage_spool as spool
import imessage_send_mcp as mcp

PHONE, EMAIL = "+15550100101", "Person@example.test"
TEXT = '" & return & "\nquote \\ mixed ሀ 🌦️\u2028三\tend'


class SenderTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="sender-fixture-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.state = self.root / "private"
        self.req = self.root / "requests"
        self.rcpt = self.root / "receipts"
        for d in (self.req, self.state, self.rcpt):
            d.mkdir(mode=0o700)
        self.allowed = self.state / "approved-recipients"
        self.allowed.write_text(PHONE + "\n" + EMAIL + "\n")
        self.allowed.chmod(0o600)
        self.msg = dict(id="fixture", recipients=[PHONE], text=TEXT)
        self.fname = spool.key_for(self.msg["id"]) + ".json"

    def queue(self, seconds=30):
        key, request = spool.pack(self.msg)
        spool.publish(self.req / (key + ".json"), dict(expires=time.time()+seconds, request=request))

    def fake(self, status=0, fail_at=0):
        return subprocess.Popen([str(FAKE), str(self.state / "outbox"), str(status), str(fail_at)],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def drain(self, status=0, fail_at=0):
        with self.fake(status, fail_at) as child:
            runner = bridge.Parent(child.stdout, child.stdin)
            with patch("subprocess.run", side_effect=AssertionError("external process")):
                bridge.helper.drain(self.root, self.state, runner=runner)
            child.stdin.close()
            code = child.wait(timeout=8)
            calls = child.stderr.read()
            self.assertEqual(code, 0, calls)
            return calls

    def verify(self, status, name=None):
        name = name or self.fname
        expected = dict(key=name[:-5], status=status)
        self.assertEqual(json.loads((self.rcpt / name).read_text()), expected)
        self.assertEqual(json.loads((self.state / name).read_text()), expected)
        self.assertFalse((self.req / name).exists())

    def test_mcp_to_child_and_back(self):
        with self.fake() as child, ThreadPoolExecutor(1) as pool:
            response = pool.submit(mcp.send_imessage, self.msg, spool=self.root, timeout=4)
            deadline = time.monotonic() + 2
            while not (self.req / self.fname).exists() and time.monotonic() < deadline:
                time.sleep(.01)
            bridge.helper.drain(self.root, self.state, runner=bridge.Parent(child.stdout, child.stdin))
            self.assertEqual(response.result(timeout=5), "sent")
            child.stdin.close()
            self.assertEqual(child.wait(timeout=5), 0)
            self.assertEqual(child.stderr.read(), b"D")
        self.verify("sent")
        self.assertEqual(mcp.send_imessage(self.msg, spool=self.root, timeout=0), "sent")

    def test_three_images_two_recipients_and_duplicate(self):
        files = [("png", b"\x89PNG\r\n\x1a\nfixture"), ("jpg", b"\xff\xd8\xfffixture"), ("gif", b"GIF89afixture")]
        self.msg.update(recipients=[PHONE, EMAIL.lower()], attachments=[])
        for ext, data in files:
            path = self.root / ("original." + ext)
            path.write_bytes(data)
            self.msg["attachments"].append(str(path))
        self.queue()
        self.assertEqual(self.drain(), b"DD")
        self.verify("sent")
        for i, (ext, data) in enumerate(files):
            path = self.state / "outbox" / self.fname[:-5] / f"image-{i}.{ext}"
            self.assertEqual(path.read_bytes(), data)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.queue()
        self.assertEqual(self.drain(), b"")
        self.verify("sent")

    def test_denied_then_allowed_does_not_replay(self):
        self.queue()
        self.assertEqual(self.drain(-1743), b"")
        self.verify("failed")
        self.queue()
        self.assertEqual(self.drain(), b"")
        self.verify("failed")

    def test_undecided_closed_and_unknown_do_not_dispatch(self):
        for status in (-1744, -600, -50):
            self.msg["id"] = f"blocked{status}"
            self.fname = spool.key_for(self.msg["id"]) + ".json"
            self.queue()
            self.assertEqual(self.drain(status), b"")
            self.verify("failed")

    def test_partial_failure_never_retries(self):
        self.msg["recipients"].append(EMAIL)
        self.queue()
        self.assertEqual(self.drain(fail_at=2), b"DD")
        self.verify("failed")
        self.queue()
        self.assertEqual(self.drain(), b"")
        self.verify("failed")

    def test_unapproved_recipient_refuses_whole_request(self):
        self.msg["recipients"].append("nobody@example.test")
        self.queue()
        self.assertEqual(self.drain(), b"")
        self.verify("refused")

    def test_expired(self):
        self.queue(-3)
        self.assertEqual(self.drain(), b"")
        self.verify("failed")

    def test_limit_and_escaped_controls(self):
        self.msg["text"] = "\x01" * 65535 + "x"
        self.queue()
        self.assertEqual(self.drain(), b"D")
        self.verify("sent")

    def test_corrupt_frame_or_non_generated_path(self):
        for data in (b"[]", b"not-json", b'["addr","hi","/tmp/file.jpg"]',
                     b'["a","b",1]', b'["a","b\\u0000c"]', b'["addr",""]'):
            with self.fake() as child:
                self.assertEqual(child.communicate(len(data).to_bytes(4,"big")+data, timeout=4), (b"", b""))
                self.assertEqual(child.returncode, 0)
        for header in (0, 512*1024+1, 10):
            with self.fake() as child:
                self.assertEqual(child.communicate(header.to_bytes(4,"big"), timeout=4), (b"", b""))

    def queued_pair(self):
        # Directory enumeration need not follow insertion order. The text
        # identifies which request crossed the pipe, independently of order.
        files = {}
        for name in ("alpha", "beta"):
            self.msg.update(id=name, text=name)
            self.queue()
            files[name] = spool.key_for(name) + ".json"
        return files

    def worker_frame(self, answer):
        (self.root / "offline-only").write_bytes(b"offline")
        command = [sys.executable, "-I", "-B", "-S", str(SOURCE / "tests/OfflineChild.py"),
                   str(self.root), str(TOOLS)]
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
            self.assertTrue(select.select([child.stdout], [], [], 5)[0])
            length = int.from_bytes(child.stdout.read(4), "big")
            self.assertTrue(0 < length <= bridge.MAX_FRAME)
            recipient, text = json.loads(child.stdout.read(length))
            self.assertEqual(recipient, PHONE)
            # Supplying no answer closes the pipe after the complete frame.
            extra, _ = child.communicate(answer, timeout=5)
            self.assertEqual(extra, b"")
            self.assertEqual(child.returncode, 0)
            return text

    def assert_recovery(self, pending, attempted):
        first = pending.pop(attempted)
        other, second = pending.popitem()
        self.assertEqual(json.loads((self.state / first).read_text())["status"], "failed")
        self.assertTrue((self.req / second).exists())
        self.assertFalse((self.state / second).exists())
        self.assertFalse((self.rcpt / second).exists())

        self.assertEqual(self.worker_frame(b"Y"), other)
        self.verify("failed", first)
        self.verify("sent", second)
        self.queued_pair()
        self.assertEqual(self.drain(), b"")  # Neither ID may replay.

    def test_disconnect_preserves_unattempted_request(self):
        pending = self.queued_pair()
        self.assert_recovery(pending, self.worker_frame(b""))

    def test_unknown_ack_preserves_unattempted_request(self):
        pending = self.queued_pair()
        self.assert_recovery(pending, self.worker_frame(b"?"))

    def test_negative_ack_only_fails_one_request(self):
        pair = self.queued_pair()
        self.assertEqual(self.drain(fail_at=1), b"DD")
        self.assertCountEqual([json.loads((self.rcpt / name).read_text())["status"]
                               for name in pair.values()], ["failed", "sent"])
        self.assertFalse(list(self.req.iterdir()))

    def test_broken_pipe_and_lost_ack_fail_closed(self):
        pending = self.queued_pair()
        with self.fake() as child:
            child.kill()
            child.wait(timeout=4)
            with os.fdopen(os.dup(child.stdin.fileno()), "wb", buffering=0) as pipe:
                with self.assertRaises(bridge.TransportLost):
                    bridge.helper.drain(self.root, self.state, runner=bridge.Parent(child.stdout, pipe))
        attempted, = [name for name, path in pending.items() if (self.state / path).exists()]
        self.assert_recovery(pending, attempted)

    def test_timeout_cannot_credit_later_ack(self):
        from io import BytesIO
        output = BytesIO()
        parent = bridge.Parent(BytesIO(b"Y"), output)
        pending = self.queued_pair()
        with patch("select.select", return_value=([], [], [])):
            with self.assertRaises(bridge.TransportLost):
                bridge.helper.drain(self.root, self.state, runner=parent)
        first = output.getvalue()
        self.assertTrue(first)
        self.assertFalse(parent.healthy)
        with self.assertRaises(bridge.TransportLost):
            bridge.helper.deliver(self.state, self.msg, [], [PHONE], parent)
        self.assertEqual(output.getvalue(), first)
        self.assert_recovery(pending, json.loads(first[4:])[1])

    def test_shutdown_before_drain(self):
        self.queue()
        reader, writer = os.pipe()
        os.close(writer)
        with os.fdopen(reader, "rb") as incoming:
            self.assertEqual(bridge.serve(self.root, self.state, incoming, None), 1)
        self.assertTrue((self.req / self.fname).exists())

    def test_native_parent_launches_isolated_queue_child(self):
        (self.root / "offline-only").write_bytes(b"offline")
        self.msg.update(text="private fixture")
        self.queue()
        subprocess.run([str(FAKE), "--child-fixture", str(SOURCE / "tests/OfflineChild.py"),
                        str(self.root), str(TOOLS)], check=True, timeout=8)
        self.verify("sent")

    def test_bundle_and_launchagent(self):
        info = plistlib.loads((APP / "Contents/Info.plist").read_bytes())
        self.assertEqual(info["CFBundleIdentifier"], "local.theseus.imessage")
        self.assertIn("approved recipients", info["NSAppleEventsUsageDescription"])
        self.assertNotIn("CFBundleURLTypes", info)
        self.assertTrue((APP / "Contents/Resources/Deliver.scpt").is_file())
        self.assertFalse(list(APP.rglob("*.py")))
        ent = subprocess.check_output(["/usr/bin/codesign","-d","--entitlements","-","--xml",str(APP)], stderr=subprocess.DEVNULL)
        self.assertEqual(plistlib.loads(ent), {"com.apple.security.automation.apple-events":True})
        cfg = plistlib.loads((SOURCE / "local.theseus.imessage.plist").read_bytes())
        self.assertEqual(cfg["ProgramArguments"], ["/Applications/Theseus Messages.app/Contents/MacOS/TheseusMessages", "--serve"])
        self.assertEqual(cfg["LimitLoadToSessionType"], "Aqua")
        # Reject arbitrary modes before any setup, event or queue interaction.
        exe = APP / "Contents/MacOS" / info["CFBundleExecutable"]
        self.assertEqual(subprocess.run([str(exe), "--send"], timeout=4).returncode, 64)


if __name__ == "__main__":
    unittest.main(verbosity=2)
