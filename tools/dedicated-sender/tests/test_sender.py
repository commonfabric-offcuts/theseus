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
import register_group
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
        key, request = spool.pack(self.msg, allow_group=True)
        spool.publish(self.req / (key + ".json"), dict(expires=time.time()+seconds, request=request))

    def fake(self, status=0, fail_at=0, *, outbox=None):
        return subprocess.Popen([str(FAKE), str(outbox or self.state / "outbox"), str(status), str(fail_at)],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def drain(self, status=0, fail_at=0, *, outbox=None):
        with self.fake(status, fail_at, outbox=outbox) as child:
            runner = bridge.Parent(child.stdout, child.stdin)
            with patch("subprocess.run", side_effect=AssertionError("external process")):
                bridge.helper.drain(self.root, self.state, runner=runner, outbox=outbox)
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

    def test_numbered_replies_recover_a_lost_receipt_without_another_dispatch(self):
        prefix = "reply.0DCA7BD8-2222-4333-8888-AAAAAAAAAAAA."
        for n, body in enumerate(("👀", "Result", "More detail"), 1):
            self.msg.update(id=prefix + str(n), text=body)
            name = spool.key_for(self.msg["id"]) + ".json"
            self.queue()
            self.assertEqual(self.drain(), b"D")
            self.verify("sent", name)
            (self.rcpt / name).unlink()
            self.assertEqual(mcp.check_receipt(self.msg["id"], spool=self.root), "no receipt")
            self.assertEqual(list(self.req.iterdir()), [])
            # Simulate recovery by the dedicated helper with its private record.
            self.queue()
            self.assertEqual(self.drain(), b"")
            self.assertEqual(mcp.check_receipt(self.msg["id"], spool=self.root), "sent")

    def test_register_private_pair_once(self):
        path = self.state / "approved-groups.json"
        def register(numbers, confirm="old-well"):
            answers = iter([numbers, confirm])
            register_group.register(self.state, "old-well", lambda _: next(answers), lambda _: None)
        for selection in ["1 1", "1 3", "1 2 1", "a b", "0 2", "-1 1", "1 01"]:
            self.assertRaises(spool.Refused, register, selection)
        self.assertRaises(spool.Refused, register, "1 2", "no")
        self.assertFalse(path.exists())
        register("2 1")
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertRaises(spool.Refused, register, "1 2")
        self.assertEqual(bridge.helper.approved_group(self.state, "old-well"), [EMAIL, PHONE])

    def test_register_distinct_groups_without_overwriting(self):
        for alias, pair in (("one", "1 2"), ("two", "2 1")):
            answers = iter([pair, alias])
            register_group.register(self.state, alias, lambda _: next(answers), lambda _: None)
        self.assertEqual(json.loads((self.state / "approved-groups.json").read_text()),
                         {"one": [PHONE, EMAIL], "two": [EMAIL, PHONE]})

    def test_group_does_not_grant_direct_access_or_depend_on_it(self):
        self.register_group()
        self.allowed.write_text(PHONE + "\n")
        self.queue()
        self.assertEqual(self.drain(), b"G")
        self.verify("sent")
        self.msg = dict(id="direct", recipients=[EMAIL], text=TEXT)
        self.queue()
        self.assertEqual(self.drain(), b"")
        self.verify("refused", spool.key_for("direct") + ".json")

    def test_mcp_group_pipeline(self):
        self.register_group()
        with ThreadPoolExecutor(1) as pool:
            response = pool.submit(mcp.send_imessage, self.msg, spool=self.root, timeout=4)
            deadline = time.monotonic() + 2
            while not (self.req / self.fname).exists() and time.monotonic() < deadline:
                time.sleep(.01)
            self.assertEqual(self.drain(), b"G")
            self.assertEqual(response.result(timeout=5), "sent")
            self.assertEqual(mcp.send_imessage(self.msg, spool=self.root, timeout=0), "sent")
            self.assertEqual(self.drain(), b"")
        self.verify("sent")

    def register_group(self):
        self.groups = self.state / "approved-groups.json"
        self.groups.write_text(json.dumps({"fixture-pair": [EMAIL, PHONE]}))
        self.groups.chmod(0o600)
        del self.msg["recipients"]
        self.msg["group"] = "fixture-pair"

    def test_one_group_frame_with_picture_and_no_replay(self):
        self.register_group()
        image = self.root / "one.png"
        image.write_bytes(b"\x89PNG\r\n\x1a\nfixture")
        self.msg["attachments"] = [str(image)]
        self.queue()
        self.assertNotIn(PHONE, (self.req / self.fname).read_text())
        self.assertEqual(self.drain(), b"G")
        self.verify("sent")
        self.queue()
        self.assertEqual(self.drain(), b"")
        self.verify("sent")

    def test_group_receipt_failure_is_terminal(self):
        self.register_group()
        self.queue()
        self.assertEqual(self.drain(fail_at=1), b"G")
        self.verify("failed")
        self.queue()
        self.assertEqual(self.drain(), b"")
        self.verify("failed")

    def test_group_denied_permission(self):
        self.register_group()
        self.queue()
        self.assertEqual(self.drain(status=-1743), b"")
        self.verify("failed")

    def test_no_group_with_legacy_runner(self):
        self.register_group()
        self.queue()
        def legacy_runner(*args, **kwargs):
            raise AssertionError("no legacy send")
        bridge.helper.drain(self.root, self.state, runner=legacy_runner)
        self.verify("refused")

    def test_group_with_legacy_spool_refuses_and_drains_individual(self):
        self.register_group()
        self.queue()
        key, individual = spool.pack(dict(id="next-individual", recipients=[PHONE], text=TEXT))
        individual_name = key + ".json"
        spool.publish(self.req / individual_name, dict(expires=time.time() + 30, request=individual))

        unpack = spool.unpack

        def legacy_unpack(request, key):
            return unpack(request, key)

        with patch.object(spool, "GROUP", None), patch.object(bridge.helper, "unpack", legacy_unpack):
            self.assertEqual(self.drain(), b"D")
        self.verify("refused")
        self.verify("sent", individual_name)

    def test_group_wire_requires_explicit_codec_opt_in(self):
        self.register_group()
        with self.assertRaises(spool.Refused):
            spool.fields(self.msg)
        with self.assertRaises(spool.Refused):
            spool.pack(self.msg)

        key, request = spool.pack(self.msg, allow_group=True)
        with self.assertRaises(spool.Refused):
            spool.unpack(request, key)
        self.assertEqual(spool.unpack(request, key, allow_group=True), [])

    def test_group_only_from_private_pair(self):
        self.register_group()
        valid = self.groups.read_text()
        bad = [None, "[]", "{}", '{"fixture-pair":null}', '{"fixture-pair":555}',
               json.dumps({"fixture-pair": [EMAIL]}),
               json.dumps({"fixture-pair": [PHONE, EMAIL, PHONE]}),
               json.dumps({"fixture-pair": [EMAIL.lower(), EMAIL]}),
               json.dumps({"fixture-pair": [EMAIL, "invalid"]}),
               json.dumps({"fixture-pair": [PHONE, 1]}),
               '{"fixture-pair":[],' + valid[1:], "nonprivate"]
        for i, raw in enumerate(bad):
            with self.subTest(case=i):
                self.msg["id"] = "group-invalid-" + str(i)
                self.fname = spool.key_for(self.msg["id"]) + ".json"
                self.queue()
                if raw is None:
                    self.groups.unlink()
                else:
                    self.groups.write_text(valid if raw == "nonprivate" else raw)
                    self.groups.chmod(0o644 if raw == "nonprivate" else 0o600)
                self.assertEqual(self.drain(), b"")
                self.verify("refused")

    def test_group_wire_is_explicit_and_exclusive(self):
        props = mcp.TOOL["inputSchema"]["properties"]
        self.assertIn("group", props)
        self.assertNotIn("recipients", mcp.TOOL["inputSchema"]["required"])
        self.register_group()
        for alias in ["", "Mixed Case", "../foo", "x" * 49, True, 1, [], None, "ok\n"]:
            self.assertRaises(spool.Refused, spool.pack, dict(self.msg, group=alias), allow_group=True)
        self.assertRaises(spool.Refused, spool.pack, dict(self.msg, recipients=[PHONE, EMAIL]), allow_group=True)
        self.assertRaises(spool.Refused, spool.pack, dict(id="missing", text=TEXT), allow_group=True)

    def test_denied_then_allowed_does_not_replay(self):
        self.queue()
        self.assertEqual(self.drain(-1743), b"")
        self.verify("failed")
        self.queue()
        self.assertEqual(self.drain(), b"")
        self.verify("failed")

    def test_native_and_worker_choose_same_system_temp_ignoring_environment(self):
        with patch.dict(os.environ, {"TMPDIR": str(self.root), "HOME": str(self.root)}):
            native = subprocess.check_output([str(FAKE), "--outbox-fixture"], text=True).strip()
            self.assertEqual(Path(native), bridge.image_outbox())
            self.assertEqual(Path(native).parent, Path(os.confstr(65537)).resolve(strict=True))
            self.assertEqual(Path(native).name, "local.theseus.imessage.outbox")
            self.assertFalse(Path(native).is_relative_to(self.root))
        # No production outbox is created or touched in this test.

    def test_absent_or_shared_system_temp_is_never_used(self):
        for value in ("", None, "relative", "/tmp", "/private/tmp", str(self.root)):
            with patch.object(bridge.os, "confstr", return_value=value):
                with self.assertRaises(OSError):
                    bridge.image_outbox()

    def test_private_staging_and_retention_after_partial_dispatch(self):
        tmp = self.root / "local.theseus.imessage.outbox"
        source = self.root / "original.png"
        source.write_bytes(b"\x89PNG\r\n\x1a\nimage fixture")
        self.msg.update(attachments=[str(source)], recipients=[PHONE, EMAIL])
        self.queue()
        self.assertEqual(self.drain(fail_at=2, outbox=tmp), b"DD")
        self.verify("failed")
        folder = tmp / self.fname[:-5]
        staged = folder / "image-0.png"
        self.assertEqual(staged.read_bytes(), source.read_bytes())
        self.assertEqual([p.stat().st_mode & 0o777 for p in (tmp, folder, staged)], [0o700, 0o700, 0o600])
        self.assertFalse((self.state / "outbox").exists())
        legacy = self.state / "outbox" / ("a" * 64)
        legacy.parent.mkdir(mode=0o700)
        legacy.mkdir(mode=0o700)
        stamp = folder.stat().st_mtime
        os.utime(legacy, (stamp, stamp))
        self.queue()
        with patch.object(bridge.helper.time, "time", return_value=stamp + 899):
            self.assertEqual(self.drain(outbox=tmp), b"")
            self.assertTrue(staged.exists() and legacy.exists())
        with patch.object(bridge.helper.time, "time", return_value=stamp + 901):
            self.assertEqual(self.drain(outbox=tmp), b"")
        self.assertFalse(folder.exists())
        self.assertFalse(legacy.exists())
        self.assertTrue(source.exists())
        self.verify("failed")

    def test_untrusted_staging_directory_stops_before_caption(self):
        tmp = self.root / "outbox-link"
        target = self.root / "outside"
        target.mkdir(mode=0o700)
        tmp.symlink_to(target)
        source = self.root / "original.png"
        source.write_bytes(b"\x89PNG\r\n\x1a\nfixture")
        self.msg.update(attachments=[str(source)])
        self.queue()

        def native_check(path):
            return subprocess.run([str(FAKE), "--check-directory", str(path)], timeout=4).returncode

        def assert_blocked():
            with self.subTest(component="app"):
                self.assertEqual(native_check(tmp), 1)
            with self.assertRaises(spool.Refused):
                self.drain(outbox=tmp)
            self.assertTrue((self.req / self.fname).exists())
            self.assertFalse((self.state / self.fname).exists())
            self.assertFalse((self.rcpt / self.fname).exists())

        self.assertEqual(native_check(target), 0)
        assert_blocked()
        self.assertEqual(list(target.iterdir()), [])
        tmp.unlink()
        tmp.mkdir(mode=0o700)
        for mode in (0o755, 0o500, 0o1700):
            with self.subTest(mode=oct(mode)):
                tmp.chmod(mode)
                assert_blocked()

    def test_native_rejects_previous_or_arbitrary_outbox(self):
        approved = self.root / "local.theseus.imessage.outbox"
        for bad in [self.state / "outbox", self.root / "other"]:
            data = json.dumps([PHONE, TEXT, str(bad / self.fname[:-5] / "image-0.png")]).encode()
            with self.fake(outbox=approved) as child:
                self.assertEqual(child.communicate(len(data).to_bytes(4,"big")+data, timeout=4), (b"", b""))
                self.assertEqual(child.returncode, 0)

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
        self.verify("failed", first)
        self.verify("sent", second)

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
            self.assertEqual(bridge.serve(self.root, self.state, incoming, None,
                                          outbox=self.root / "local.theseus.imessage.outbox"), 1)
        self.assertTrue((self.req / self.fname).exists())

    def test_real_child_passes_only_private_staged_image_to_parent(self):
        # Capture one frame locally. Neither an Apple Event nor a real contact is involved.
        (self.root / "offline-only").write_bytes(b"offline")
        original = self.root / "source.png"
        original.write_bytes(b"\x89PNG\r\n\x1a\nprivate sample")
        self.msg["attachments"] = [str(original)]
        self.queue()
        command = [sys.executable, "-I", "-B", "-S", str(SOURCE / "tests/OfflineChild.py"),
                   str(self.root), str(TOOLS)]
        staged = self.root / "local.theseus.imessage.outbox" / self.fname[:-5] / "image-0.png"
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
            self.assertTrue(select.select([child.stdout], [], [], 5)[0])
            length = int.from_bytes(child.stdout.read(4), "big")
            self.assertTrue(0 < length <= bridge.MAX_FRAME)
            self.assertEqual(json.loads(child.stdout.read(length)), [PHONE, TEXT, str(staged)])
            self.assertEqual(staged.read_bytes(), original.read_bytes())
            self.assertFalse((self.state / "outbox").exists())
            extra, _ = child.communicate(b"Y", timeout=5)
            self.assertEqual(extra, b"")
            self.assertEqual(child.returncode, 0)
        self.verify("sent")
        self.assertTrue(staged.exists())
        self.queue()
        self.assertEqual(self.drain(outbox=staged.parent.parent), b"")
        self.verify("sent")

    def test_native_parent_launches_isolated_queue_child(self):
        (self.root / "offline-only").write_bytes(b"offline")
        source = self.root / "original.png"
        source.write_bytes(b"\x89PNG\r\n\x1a\nprivate sample")
        self.msg.update(text="private fixture", attachments=[str(source)])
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
