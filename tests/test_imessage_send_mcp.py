from __future__ import annotations

"""Exercise the actual queue and MCP transport. Every helper gets a fake runner."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch


TOOLS = Path(__file__).resolve().parents[1] / 'tools'
sys.path.insert(0, str(TOOLS))
import imessage_helper as helper
import imessage_send_mcp as sender
import imessage_spool as spool


PHONE, EMAIL = '+15550100101', 'Person@example.test'
TEXT = 'private fixture text " & return & "\nnext line — 📫'
PNG = b'\x89PNG\r\n\x1a\nprivate image'
JPEG = b'\xff\xd8\xff\xe0photo'
GIF = b'GIF89aimage'


class IMessageTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.state = self.root / 'private'
        self.requests = self.root / 'requests'
        self.receipts = self.root / 'receipts'
        for folder in self.state, self.requests, self.receipts:
            folder.mkdir(mode=0o700)
        self.allow = self.state / 'approved-recipients'
        self.allow.write_text(f'{PHONE}\n{EMAIL}\n')
        self.allow.chmod(0o600)
        self.request = {'id': 'fixture-123', 'recipients': [PHONE], 'text': TEXT}
        self.sent = []
        self.errors = io.StringIO()

    def file(self, name, data):
        path = self.root / name
        path.write_bytes(data)
        return str(path)

    def fake(self, command, **opts):
        self.assertEqual(command[:2], ['/usr/bin/osascript', '-'])
        self.assertEqual(opts, dict(input=helper.SCRIPT.encode(), stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL, check=True, timeout=60))
        self.assertNotIn(command[2], helper.SCRIPT)
        self.assertNotIn(command[3], helper.SCRIPT)
        self.assertLess(helper.SCRIPT.index('send messageText'), helper.SCRIPT.index('send imageToSend'))
        paths = list(map(Path, command[4:]))
        for path in paths:
            self.assertEqual(path.parent.parent, self.state / 'outbox')
            self.assertFalse(path.is_symlink())
        self.sent.append((command[2], command[3], [p.read_bytes() for p in paths]))

    def drain(self, runner=None):
        with redirect_stderr(self.errors):
            helper.drain(self.root, self.state, runner=runner or self.fake)

    def queue(self, **changes):
        key, request = spool.pack(dict(self.request, **changes))
        path = self.requests / (key + '.json')
        spool.publish(path, {'request': request, 'expires': time.time() + 55})
        return path

    def assert_receipt(self, status, request_id='fixture-123'):
        key = spool.key_for(request_id)
        expected = {'key': key, 'status': status}
        for directory in self.state, self.receipts:
            self.assertEqual(json.loads((directory / (key + '.json')).read_text()), expected)
        self.assertFalse((self.requests / (key + '.json')).exists())
        for value in [PHONE, EMAIL, TEXT, 'private image', str(self.root)]:
            self.assertNotIn(value, self.errors.getvalue())

    def test_stdio_to_helper_with_all_formats_and_canonical_recipients(self):
        images = [self.file('a.PNG', PNG), self.file('b.jpeg', JPEG), self.file('c.gif', GIF)]
        arguments = dict(self.request, attachments=images, recipients=[PHONE, EMAIL.lower()])
        frames = [
            {'method': 'initialize', 'id': 1, 'params': {'protocolVersion': '2025-06-18'}},
            {'method': 'notifications/initialized'},
            {'method': 'tools/list', 'id': 2},
            {'method': 'tools/call', 'id': 3, 'params': {'name': 'send_imessage', 'arguments': arguments}},
        ]
        wire = ''.join(json.dumps(dict(frame, jsonrpc='2.0')) + '\n' for frame in frames)
        with subprocess.Popen([sys.executable, '-I', str(TOOLS / 'imessage_send_mcp.py'), '--spool', str(self.root)],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as proc:
            try:
                proc.stdin.write(wire)
                proc.stdin.flush()
                deadline = time.monotonic() + 5
                while not list(self.requests.glob('*.json')) and time.monotonic() < deadline:
                    time.sleep(0.01)
                path, = self.requests.glob('*.json')
                self.assertEqual(path.stat().st_mode & 0o777, 0o640)
                for name in images:
                    self.assertNotIn(name, path.read_text())
                    Path(name).unlink()
                self.drain()
                output, errors = proc.communicate(timeout=5)
            finally:
                if proc.poll() is None:
                    proc.kill()
        self.assertEqual((proc.returncode, errors), (0, ''))
        init, catalog, call = [json.loads(line)['result'] for line in output.splitlines()]
        self.assertEqual(init['protocolVersion'], '2025-06-18')
        self.assertEqual(catalog['tools'], [sender.TOOL])
        self.assertFalse(call['isError'])
        self.assertIn('sent', call['content'][0]['text'])
        for value in [PHONE, EMAIL.lower(), 'private image', 'private fixture']:
            self.assertNotIn(value, output)
        self.assertEqual(self.sent, [(r, TEXT, [PNG, JPEG, GIF]) for r in (PHONE, EMAIL)])
        self.assert_receipt('sent')

    def test_macos_temp_aliases_do_not_allow_other_symlinks(self):
        # Recreate macOS system paths without writing to the machine's /tmp or /var.
        for name in ('tmp', 'var'):
            (self.state / name).mkdir()
            (self.root / name).symlink_to('private/' + name)
        (self.state / 'var/folders').mkdir()
        self.file('private/tmp/a.png', PNG)
        self.file('private/var/folders/b.jpg', JPEG)
        (self.state / 'tmp/link.png').symlink_to('a.png')
        (self.state / 'tmp/other').symlink_to('../var/folders')
        real_open = os.open

        def fixture_open(path, *args, **kwargs):
            return real_open(self.root if path == '/' else path, *args, **kwargs)

        with patch.object(sys, 'platform', 'darwin'), patch.object(os, 'open', fixture_open):
            self.assertEqual(spool.local_image('/tmp/a.png', 100), ('.png', PNG))
            self.assertEqual(spool.local_image('/var/folders/b.jpg', 100), ('.jpg', JPEG))
            for path in ['/tmp/link.png', '/tmp/other/b.jpg', '/tmp/../var/folders/b.jpg']:
                with self.subTest(path=path), self.assertRaises((spool.Refused, OSError)):
                    spool.local_image(path, 100)

    def test_extensionless_images_get_the_sniffed_type(self):
        for data, ext in [(PNG, '.png'), (JPEG, '.jpg'), (GIF, '.gif')]:
            self.assertEqual(spool.local_image(self.file('upload', data), 100), (ext, data))
        with self.assertRaises(spool.Refused):
            spool.local_image(self.file('upload', b'not an image'), 100)

    def test_queued_images_remain_private_until_pruned_even_after_partial_failure(self):
        image = self.file('a.png', PNG)
        for request_id, status in [('complete', 'sent'), ('interrupted', 'failed')]:
            self.queue(id=request_id, attachments=[image], recipients=[PHONE, EMAIL])
            runner = Mock(side_effect=[None, None if status == 'sent' else subprocess.TimeoutExpired('fake', 60)])
            self.drain(runner)
            self.assert_receipt(status, request_id)
            path = Path(runner.call_args.args[0][4])
            self.assertEqual(path.read_bytes(), PNG)
            self.assertEqual(path.parent, self.state / 'outbox' / spool.key_for(request_id))
            self.assertFalse(path.parent.stat().st_mode & 0o077)
            self.assertFalse(path.stat().st_mode & 0o077)
            with patch.object(helper.time, 'time', return_value=path.parent.stat().st_mtime + 899):
                self.drain()
            self.assertEqual(path.read_bytes(), PNG)
            with patch.object(helper.time, 'time', return_value=path.parent.stat().st_mtime + 901):
                self.drain()
            self.assertFalse(path.parent.exists())
            self.assert_receipt(status, request_id)

    def test_file_references_are_built_outside_messages(self):
        before, inside = helper.SCRIPT.split('tell application "Messages"')
        self.assertIn('POSIX file (item n of argv)', before)
        self.assertNotIn('POSIX file', inside)
        self.assertNotIn('as alias', helper.SCRIPT)

    def test_small_clock_step_is_tolerated_but_expired_or_distant_deadlines_fail(self):
        now = time.time()
        for name, offset, expected in [('skew', 60.001, 'sent'), ('expired', 0, 'failed'), ('future', 76, 'failed')]:
            path = self.queue(id=name)
            envelope = json.loads(path.read_bytes())
            path.write_text(json.dumps(dict(envelope, expires=now + offset)))
            with patch.object(helper.time, 'time', return_value=now):
                self.drain()
            self.assert_receipt(expected, name)
        self.assertEqual(self.sent, [(PHONE, TEXT, [])])

    def test_text_only_and_duplicate_id_recover_the_original_receipt(self):
        path = self.queue()
        original = path.read_bytes()
        self.drain()
        self.assertFalse((self.state / 'outbox').exists())
        self.assert_receipt('sent')
        self.assertEqual(sender.send_imessage(self.request, spool=self.root, timeout=0), 'sent')
        self.assertFalse(path.exists())
        (self.receipts / path.name).unlink()
        path.write_bytes(original)
        self.allow.unlink()
        self.drain()
        self.assertEqual(self.sent, [(PHONE, TEXT, [])])
        self.assert_receipt('sent')

    def test_recipient_denial_precedes_every_send_and_survives_approval_change(self):
        denied = 'other@example.test'
        path = self.queue(recipients=[PHONE, denied])
        self.drain()
        self.assert_receipt('refused')
        self.allow.write_text(denied + '\n')
        self.queue(recipients=[denied])
        self.drain()
        self.assert_receipt('refused')
        self.assertEqual(self.sent, [])
        self.assertNotIn(denied, self.errors.getvalue() + (self.receipts / path.name).read_text())

    def test_private_list_is_reread_and_must_be_regular_and_private(self):
        self.queue()
        self.drain()
        self.allow.chmod(0o644)
        self.queue(id='public')
        self.drain()
        self.assert_receipt('refused', 'public')
        self.allow.chmod(0o600)
        self.allow.rename(self.root / 'moved')
        self.allow.symlink_to(self.root / 'moved')
        self.queue(id='symlink')
        self.drain()
        self.assert_receipt('refused', 'symlink')
        self.allow.unlink()
        self.queue(id='missing')
        self.drain()
        self.assert_receipt('refused', 'missing')
        self.assertEqual(len(self.sent), 1)

    def test_bad_request_never_enters_queue(self):
        for changes in [{'id': '../x'}, {'id': 4}, {'text': ''}, {'text': '\x00'}, {'text': 'a' * 65537},
                        {'extra': 1}, {'recipients': []}, {'recipients': [None]}, {'recipients': [EMAIL, EMAIL.lower()]},
                        {'recipients': [PHONE + ', ' + EMAIL]}, {'recipients': [PHONE + '\n']}, {'attachments': None}]:
            with self.subTest(changes=changes.keys()):
                self.assertEqual(sender.send_imessage(dict(self.request, **changes), spool=self.root, timeout=0), 'refused')
        self.assertEqual(list(self.requests.iterdir()), [])

    def test_bad_local_files_are_refused_without_publishing_any_copy(self):
        good = self.file('good.png', PNG)
        link = self.root / 'link.png'
        link.symlink_to(good)
        folder = self.root / 'indirect'
        folder.symlink_to(self.root, target_is_directory=True)
        fifo = self.root / 'pipe.png'
        os.mkfifo(fifo)
        large = self.file('large.png', PNG)
        os.truncate(large, spool.FILE_LIMIT + 1)
        limit = self.file('allowed.png', PNG)
        os.truncate(limit, spool.FILE_LIMIT)
        for names in [['relative.png'], [str(link)], [str(folder / 'good.png')], [str(fifo)], [None],
                      [self.file('bad.png', b'private image')], [self.file('wrong.jpg', PNG)],
                      [self.file('bad.gif', b'GIFabc')], [self.file('bad.pdf', PNG)], [good] * 4,
                      [large], [limit, limit, good]]:
            with self.subTest(names=names):
                self.assertEqual(sender.send_imessage(dict(self.request, attachments=names),
                                                       spool=self.root, timeout=0), 'refused')
                self.assertEqual(list(self.requests.iterdir()), [])
        self.assertEqual(self.sent, [])

    def test_helper_rechecks_every_image_and_request_binding_before_sending(self):
        good = self.file('good.png', PNG)
        for name in ['type', 'forged-id', 'address', 'corrupt', 'count', 'path', 'many-bytes']:
            path = self.queue(id=name, attachments=[good, good])
            envelope = json.loads(path.read_bytes())
            request = envelope['request']
            images = request['attachments']
            if name == 'type':
                images[1]['suffix'] = '.jpg'
            elif name == 'forged-id':
                request['id'] = 'different'
            elif name == 'address':
                request['recipients'].append('wrong@example.test')
            elif name == 'corrupt':
                images[1]['data'] = '#123'
            elif name == 'count':
                images.extend(images)
            elif name == 'many-bytes':
                images[1]['data'] = 'A' * (4 * ((spool.FILE_LIMIT + 2) // 3) + 4)
            else:
                images[1] = str(self.allow)
            path.write_text(json.dumps(envelope))
            self.drain()
            self.assert_receipt('refused', name)
        self.assertEqual(self.sent, [])

    def test_interrupted_after_dispatch_never_calls_messages_again(self):
        path = self.queue()

        def crash(argv, **opts):
            self.fake(argv, **opts)
            raise KeyboardInterrupt()

        with self.assertRaises(KeyboardInterrupt):
            self.drain(crash)
        self.assertTrue(path.exists())
        self.assertFalse((self.receipts / path.name).exists())
        self.drain()
        self.assert_receipt('failed')
        self.assertEqual(len(self.sent), 1)

    def test_osascript_error_is_private_and_terminal(self):
        self.queue()
        runner = Mock(side_effect=subprocess.CalledProcessError(1, [PHONE, TEXT], stderr=b'private image'))
        self.drain(runner)
        self.queue()
        self.drain(runner)
        runner.assert_called_once()
        self.assert_receipt('failed')

    def test_overlapping_helpers_claim_once(self):
        self.queue()
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(helper.drain, self.root, self.state, runner=self.fake) for _ in range(2)]
            for future in futures:
                future.result(timeout=5)
        self.assertEqual(len(self.sent), 1)
        self.assert_receipt('sent')

    def test_no_receipt_at_sixty_seconds_never_retries_or_sends_late(self):
        clock = Mock()
        clock.time.return_value = time.time() - 61
        clock.monotonic.side_effect = [0, 59.98, 60]
        with patch.object(sender, 'time', clock), patch.object(sender, 'publish', wraps=spool.publish) as put:
            self.assertEqual(sender.send_imessage(self.request, spool=self.root), 'no receipt')
            put.assert_called_once()
            clock.sleep.assert_called_once()
            self.assertAlmostEqual(clock.sleep.call_args.args[0], 0.02)
        self.assertEqual(len(list(self.requests.iterdir())), 1)
        self.drain()
        self.assert_receipt('failed')
        self.assertEqual(self.sent, [])

    def test_timeout_or_duplicate_does_not_replace_an_inflight_request(self):
        path = self.queue()
        original = path.read_bytes()
        self.assertEqual(sender.send_imessage(dict(self.request, text='replacement'), spool=self.root,
                                               timeout=0), 'no receipt')
        self.assertEqual(path.read_bytes(), original)
        self.drain()
        self.assertEqual(self.sent, [(PHONE, TEXT, [])])

    def test_status_only_never_publishes_on_absent_corrupt_or_late_receipt(self):
        request_id = 'reply.0DCA7BD8-2222-4333-8888-AAAAAAAAAAAA.1'
        key = spool.key_for(request_id)
        path = self.receipts / (key + '.json')
        with patch.object(sender, 'publish', side_effect=AssertionError('status published')):
            self.assertEqual(sender.check_receipt(request_id, spool=self.root), 'no receipt')
            path.write_bytes(b'{')
            self.assertEqual(sender.check_receipt(request_id, spool=self.root), 'no receipt')
            for status in ('failed', 'sent', 'refused'):
                path.write_bytes(json.dumps(dict(key=key, status=status)).encode())
                self.assertEqual(sender.check_receipt(request_id, spool=self.root), status)
        self.assertEqual(list(self.requests.iterdir()), [])

    def test_prepared_reply_uses_pinned_image_bytes_and_rechecks_consent(self):
        image = self.file('picture.png', PNG)
        _, request = spool.pack(dict(self.request, attachments=[image]))
        Path(image).unlink()
        def paused():
            raise PermissionError()
        with self.assertRaises(PermissionError):
            sender.send_imessage(request, spool=self.root, packed=True, before_publish=paused)
        self.assertEqual(list(self.requests.iterdir()), [])
        with patch.object(sender.time, 'sleep', side_effect=lambda _: self.drain()):
            self.assertEqual(sender.send_imessage(request, spool=self.root, packed=True, timeout=5), 'sent')
        self.assertEqual(self.sent, [(PHONE, TEXT, [PNG])])

    def test_receipt_must_match_and_contain_no_extra_data(self):
        key = spool.key_for(self.request['id'])
        path = self.receipts / (key + '.json')
        for bad in [b'{', b'{"status":"sent","key":"another"}',
                    json.dumps(dict(key=key, status='sent', recipient=PHONE)).encode()]:
            path.write_bytes(bad)
            self.assertEqual(sender.send_imessage(self.request, spool=self.root, timeout=0), 'no receipt')
        self.assertEqual(list(self.requests.iterdir()), [])

    def test_file_and_combined_limits_apply_on_both_sides(self):
        image = self.file('limit.jpg', JPEG)
        os.truncate(image, 10_000_000)
        key, request = spool.pack(dict(self.request, attachments=[image, image]))
        self.assertEqual([len(data) for _, data in spool.unpack(request, key)], [10_000_000] * 2)
        extra = self.file('extra.GIF', b'GIF87amore')
        _, one = spool.pack(dict(self.request, attachments=[extra]))
        request['attachments'].extend(one['attachments'])
        with self.assertRaises(spool.Refused):
            spool.unpack(request, key)
        os.truncate(image, 10_000_001)
        with self.assertRaises(spool.Refused):
            spool.pack(dict(self.request, attachments=[image]))

    def test_receipt_publication_failure_recovers_without_a_second_dispatch(self):
        path = self.queue()
        self.receipts.rmdir()
        self.drain()
        self.assertTrue(path.exists())
        self.assertEqual(len(self.sent), 1)
        self.receipts.mkdir()
        self.drain()
        self.assert_receipt('sent')
        self.assertEqual(len(self.sent), 1)

    def test_helper_rejects_replaced_request_symlink_and_keeps_processing(self):
        path = self.queue()
        original = self.root / 'original'
        path.rename(original)
        path.symlink_to(original)
        self.queue(id='another')
        self.drain()
        self.assertTrue(original.exists())
        self.assert_receipt('refused')
        self.assert_receipt('sent', 'another')
        self.assertEqual(len(self.sent), 1)

    def test_jsonrpc_requires_initialization_and_never_echoes_private_failures(self):
        params = {'name': 'send_imessage', 'arguments': self.request}
        messages = [{'id': 1, 'method': 'tools/call', 'params': params},
                    {'id': 2, 'method': 'initialize', 'params': {'protocolVersion': 'unknown'}},
                    {'method': 'notifications/initialized'}, {'method': 'tools/call', 'params': params},
                    {'id': 3, 'method': 'tools/call', 'params': params},
                    {'id': 4, 'method': 'tools/call', 'params': {'name': 'unknown'}}]
        wire = ''.join(json.dumps(dict(m, jsonrpc='2.0')) + '\n' for m in messages)
        output, send = io.StringIO(), Mock(return_value='no receipt')
        sender.serve(io.BytesIO(wire.encode()), output, send)
        send.assert_called_once_with(self.request)
        responses = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual([r['id'] for r in responses], [1, 2, 3, 4])
        self.assertEqual(responses[0]['error']['code'], -32002)
        self.assertEqual(responses[3]['error']['code'], -32602)
        self.assertTrue(responses[2]['result']['isError'])
        self.assertIn('no receipt', output.getvalue())
        self.assertNotIn(PHONE, output.getvalue())


if __name__ == '__main__':
    unittest.main()
