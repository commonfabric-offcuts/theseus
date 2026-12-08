from email import policy
from email.parser import BytesParser
from io import BytesIO, StringIO
import json
from pathlib import Path
import smtplib
import socketserver
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock


TOOLS = Path(__file__).resolve().parents[1] / 'tools'
sys.path.insert(0, str(TOOLS))
import mail_send_mcp as sender


ACCOUNT = 'fixture@gmail.com'
PASSWORD = '0123456789abcdef'
APPROVED = 'Name@example.test\nCopy@example.test\nHidden@example.test\n'


class Mailbox(socketserver.StreamRequestHandler):
    def handle(self):
        self.wfile.write(b'220 fixture ESMTP\r\n')
        recipients = []
        for line in self.rfile:
            command, _, words = line.rstrip(b'\r\n').partition(b' ')
            command = command.upper()
            if command == b'EHLO':
                self.wfile.write(b'250-fixture\r\n250 AUTH PLAIN\r\n')
            elif command == b'AUTH':
                self.wfile.write(b'235 authenticated\r\n')
            elif command == b'MAIL':
                self.server.envelopes.append(words)
                self.wfile.write(b'250 sender ok\r\n')
            elif command == b'RCPT':
                if words == self.server.reject:
                    self.wfile.write(b'550 recipient unavailable\r\n')
                else:
                    recipients.append(words)
                    self.wfile.write(b'250 recipient ok\r\n')
            elif command == b'DATA':
                self.wfile.write(b'354 send data\r\n')
                content = []
                for row in self.rfile:
                    if row == b'.\r\n':
                        break
                    content.append(row[1:] if row.startswith(b'..') else row)
                self.server.messages.append((recipients, b''.join(content)))
                if self.server.drop_receipt:
                    return
                self.wfile.write(b'250 queued\r\n')
            else:
                self.wfile.write(b'500 unknown command\r\n')


class MailSendTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.state = Path(directory.name)
        self.allowlist = self.state / 'approved-senders'
        self.allowlist.write_text(APPROVED)
        self.allowlist.chmod(0o600)
        secret = self.state / 'app-password'
        secret.write_text(PASSWORD)
        secret.chmod(0o600)
        self.arguments = {'to': ['name@EXAMPLE.TEST'], 'subject': 'Fixture message', 'body': 'Hello\n.secret'}

    def fake_smtp(self):
        server = socketserver.TCPServer(('127.0.0.1', 0), Mailbox)
        server.messages, server.envelopes, server.reject, server.drop_receipt = [], [], None, False
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)

        def connect(host, port, *, timeout, context):
            self.assertEqual((host, port), ('smtp.gmail.com', 465))
            self.assertTrue(context.check_hostname)
            self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
            return smtplib.SMTP(*server.server_address, timeout=timeout)

        return server, Mock(side_effect=connect)

    def send(self, factory, **changes):
        return sender.send_email({**self.arguments, **changes}, account=ACCOUNT, state_dir=self.state, smtp_factory=factory)

    def test_approved_to_cc_and_bcc_reach_smtp_with_canonical_spelling(self):
        server, connect = self.fake_smtp()
        receipt = self.send(connect, cc=['copy@example.test', 'NAME@example.test'], bcc=['hidden@example.test'])
        self.assertEqual(server.envelopes, [b'FROM:<fixture@gmail.com>'])
        (recipients, body), = server.messages
        self.assertEqual(recipients, [b'TO:<Name@example.test>', b'TO:<Copy@example.test>', b'TO:<Hidden@example.test>'])
        message = BytesParser(policy=policy.default).parsebytes(body)
        self.assertEqual(message['To'], 'Name@example.test')
        self.assertIsNone(message['Bcc'])
        self.assertNotIn(b'Hidden@example.test', body)
        self.assertEqual(message.get_content().splitlines(), ['Hello', '.secret'])
        self.assertEqual(receipt, {'recipient_count': 3, 'message_id': str(message['Message-ID'])})
        self.allowlist.write_text('Other@example.test\n')
        with self.assertRaisesRegex(sender.SendRefused, 'not on the approved list'):
            self.send(connect)
        connect.assert_called_once()

    def test_unapproved_address_in_any_field_refuses_before_smtp(self):
        server, connect = self.fake_smtp()
        for field in ('to', 'cc', 'bcc'):
            with self.subTest(field=field):
                with self.assertRaisesRegex(sender.SendRefused, r'Refused: outside@example\.test'):
                    self.send(connect, **{field: ['outside@example.test']})
        connect.assert_not_called()
        self.assertEqual(server.messages, [])

    def test_ambiguous_case_match_requires_an_exact_approved_spelling(self):
        self.allowlist.write_text('Name@example.test\nNAME@example.test\n')
        server, connect = self.fake_smtp()
        with self.assertRaisesRegex(sender.SendRefused, 'exact approved spelling'):
            self.send(connect, to=['name@example.test'])
        connect.assert_not_called()
        self.send(connect, to=['NAME@EXAMPLE.TEST'])
        self.assertEqual(server.messages[0][0], [b'TO:<NAME@example.test>'])

    def test_bad_addresses_and_subject_refuse_without_smtp(self):
        connect = Mock()
        for changes in ({'cc': 'copy@example.test'}, {'to': []}, {'to': ['Name <name@example.test>']},
                        {'bcc': ['name@example.test\r\nBcc: outside@example.test']},
                        {'subject': 'first\r\nBcc: outside@example.test'}):
            with self.subTest(changes=changes), self.assertRaises(sender.SendRefused):
                self.send(connect, **changes)
        connect.assert_not_called()

    def test_invalid_or_unsafe_approval_data_fails_closed(self):
        connect = Mock()
        for text in ('', 'Name@example.test\nmalformed\n'):
            self.allowlist.write_text(text)
            with self.assertRaisesRegex(sender.SendRefused, 'approved-senders list is unavailable'):
                self.send(connect)
        self.allowlist.write_text(APPROVED)
        self.allowlist.chmod(0o644)
        with self.assertRaisesRegex(sender.SendRefused, 'approved-senders list is unavailable'):
            self.send(connect)
        target = self.state / 'other-list'
        self.allowlist.rename(target)
        target.chmod(0o600)
        self.allowlist.symlink_to(target)
        with self.assertRaisesRegex(sender.SendRefused, 'approved-senders list is unavailable'):
            self.send(connect)
        connect.assert_not_called()

    def test_smtp_refusal_never_submits_to_a_partial_recipient_set(self):
        server, connect = self.fake_smtp()
        server.reject = b'TO:<Copy@example.test>'
        with self.assertRaisesRegex(sender.SendRefused, 'refused a recipient before submission'):
            self.send(connect, cc=['copy@example.test'])
        self.assertEqual(server.messages, [])

    def test_lost_smtp_receipt_is_unconfirmed_and_does_not_resend(self):
        server, connect = self.fake_smtp()
        server.drop_receipt = True
        with self.assertRaisesRegex(sender.SendRefused, 'acceptance is unconfirmed .*Check Sent'):
            self.send(connect)
        self.assertEqual(len(server.messages), 1)
        connect.assert_called_once()

    def mcp_requests(self):
        messages = [
            {'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-06-18', 'capabilities': {},
                                                         'clientInfo': {'name': 'fixture', 'version': '1'}}},
            {'method': 'notifications/initialized'},
            {'id': 2, 'method': 'tools/list'},
            {'method': 'tools/call', 'params': {'name': 'send_email', 'arguments': self.arguments}},
            {'id': 3, 'method': 'tools/call', 'params': {'name': 'send_email',
                        'arguments': {**self.arguments, 'cc': ['outside@example.test']}}},
        ]
        return ''.join(json.dumps({'jsonrpc': '2.0', **value}) + '\n' for value in messages)

    def test_isolated_stdio_offers_one_tool_and_privately_refuses(self):
        (self.state / 'app-password').unlink()
        argv = [sys.executable, '-I', '-B', str(TOOLS / 'mail_send_mcp.py'), '--account', ACCOUNT, '--state-dir', str(self.state)]
        completed = subprocess.run(argv, input=self.mcp_requests(), text=True, capture_output=True, timeout=10, check=True)
        initialized, tools, refused = map(json.loads, completed.stdout.splitlines())
        self.assertEqual(initialized['result']['protocolVersion'], '2025-06-18')
        self.assertEqual([tool['name'] for tool in tools['result']['tools']], ['send_email'])
        self.assertEqual(refused['id'], 3)
        self.assertTrue(refused['result']['isError'])
        self.assertIn('outside@example.test', refused['result']['content'][0]['text'])
        self.assertEqual(completed.stderr, '')

    def test_mcp_success_log_contains_only_count_and_message_id(self):
        server, connect = self.fake_smtp()
        request = {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call',
                   'params': {'name': 'send_email', 'arguments': self.arguments}}
        input_stream = BytesIO((self.mcp_requests() + json.dumps(request) + '\n').encode())
        output, log = StringIO(), StringIO()
        sender.serve(input_stream, output, log, lambda args: sender.send_email(
            args, account=ACCOUNT, state_dir=self.state, smtp_factory=connect))
        result = json.loads(output.getvalue().splitlines()[-1])
        self.assertFalse(result['result']['isError'])
        self.assertEqual(len(server.messages), 1)
        receipt = json.loads(log.getvalue())
        self.assertEqual(set(receipt), {'message_id', 'recipient_count'})
        self.assertEqual(receipt['recipient_count'], 1)
        self.assertNotIn(ACCOUNT, log.getvalue())
        self.assertNotIn(PASSWORD, log.getvalue())

    def test_closed_log_still_returns_the_accepted_send_receipt(self):
        request = {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call',
                   'params': {'name': 'send_email', 'arguments': self.arguments}}
        start = self.mcp_requests().splitlines()[:2]
        input_stream = BytesIO(('\n'.join([*start, json.dumps(request)]) + '\n').encode())
        closed_log = Mock()
        closed_log.write.side_effect = BrokenPipeError
        output = StringIO()
        send = Mock(return_value={'message_id': '<fixture@theseus.local>', 'recipient_count': 1})
        sender.serve(input_stream, output, closed_log, send)
        result = json.loads(output.getvalue().splitlines()[-1])
        self.assertFalse(result['result']['isError'])
        self.assertIn('<fixture@theseus.local>', result['result']['content'][0]['text'])
        send.assert_called_once_with(self.arguments)


if __name__ == '__main__':
    unittest.main()
