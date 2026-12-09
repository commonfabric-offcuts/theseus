from __future__ import annotations

import base64
from email import policy
from email.message import EmailMessage
import fcntl
import hashlib
import imaplib
import json
from pathlib import Path
import plistlib
import quopri
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'tools'))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import mail_watcher as watcher
from aim_next import mail_watcher_health
from aim_next.profile import write_profile
from aim_next.store import Store, StoreError, initialize


APPROVAL = ({'test@example.test', 'forwarder@gmail.com'}, 'fixture-policy')
GMAIL_DMARC = 'mx.google.com; dmarc=pass header.from=example.test'
FIXTURE_REQUEST = {'subject': 'Fixture mail', 'note': 'Hello from an isolated fixture.\n~~~'}


def email_with_attachment(sender='Example <test@example.test>', authentication=(GMAIL_DMARC,)):
    message = EmailMessage()
    message['From'] = sender
    for result in authentication:
        message['Authentication-Results'] = result
    message['Subject'] = 'Fixture mail'
    message['Date'] = 'Sun, 6 Dec 2026 12:00:00 +0000'
    message.set_content('Hello from an isolated fixture.\n~~~\n')
    message.add_attachment(b'attachment', maintype='application', subtype='octet-stream', filename='sample.pdf')
    return message.as_bytes()


class TestInbox:
    def __init__(self):
        self.validity = 7
        self.mail = {uid: email_with_attachment() for uid in range(1, 21)}
        self.fetched = []

    def uid_validity(self):
        return self.validity

    def uids(self, after=None):
        return [uid for uid in self.mail if after is None or uid > after]

    def fetch_message(self, uid):
        self.fetched.append(uid)
        return self.mail[uid]


class MailWatcherTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.state = Path(directory.name) / 'cursor.json'
        self.inbox = TestInbox()
        self.delivered = {}
        self.delivery_metadata = {}
        self.uploaded = {}
        self.sent_attachments = {}

    def upload(self, operation, files):
        self.assertEqual(self.uploaded.setdefault(operation, files), files)
        return [{'id': 'media-' + hashlib.sha256(f'{operation}:{index}'.encode()).hexdigest()[:32]}
                for index, _ in enumerate(files)]

    def publish(self, operation, body, mail_delivery=None, *, attachments=None):
        previous = self.delivered.setdefault(operation, body)
        self.assertEqual(previous, body)
        previous_metadata = self.delivery_metadata.setdefault(operation, mail_delivery)
        self.assertEqual(previous_metadata, mail_delivery)
        self.assertEqual(self.sent_attachments.setdefault(operation, attachments), attachments)

    def catch_up(self, publish=None, approval=APPROVAL):
        if not isinstance(publish, Mock):
            publish = Mock(side_effect=publish or self.publish)
        publish.attachments.side_effect = self.upload
        state, prefix = watcher.catch_up(self.inbox, self.state, 'fixture', publish)
        watcher.deliver_new(self.inbox, self.state, state, prefix, publish, approval)

    def test_only_approved_authenticated_mail_reaches_the_preview_renderer(self):
        self.catch_up()
        failing = 'mx.google.com; spf=fail; dkim=fail; dmarc=fail header.from=example.test'
        forward = 'mx.google.com; spf=pass (Gmail reported pass) smtp.mailfrom=forwarder+caf_=inbox=example.test@gmail.com'
        cases = (
            ('test@example.test', (GMAIL_DMARC,), True),
            ('someone@elsewhere.test', (forward,), True),
            ('someone@elsewhere.test', (forward.replace('spf=pass', 'dkim=pass'),), True),
            ('test@example.test', (failing,), False),
            ('other@example.test', (GMAIL_DMARC,), False),
            ('test@example.test', (failing, GMAIL_DMARC), False),
            ('test@example.test', ('mx.other.test; dmarc=pass header.from=example.test', GMAIL_DMARC), False),
            ('test@example.test', ('mx.google.com; dmarc=pass header.from=other.test',), False),
            ('someone@elsewhere.test', (forward.replace('spf=pass', 'spf=fail') + '; dkim=pass',), False),
            ('someone@elsewhere.test', (forward.replace('forwarder+caf_=', 'other+caf_='),), False),
            ('test@example.test', ('mx.google.com (dmarc=pass header.from=example.test); dmarc=fail',), False),
            ('test@example.test', (), False),
        )
        for uid, (sender, auth, _) in enumerate(cases, 21):
            self.inbox.mail[uid] = email_with_attachment(sender, auth)
        with patch.object(watcher, 'message_preview', wraps=watcher.message_preview) as render:
            self.catch_up()
        self.assertEqual(render.call_count, 3)
        for uid, (sender, _, accepted) in enumerate(cases, 21):
            body = self.delivered[f'mail-fixture-7-{uid}']
            with self.subTest(uid=uid):
                if accepted:
                    self.assertIn('Subject: Fixture mail', body)
                    self.assertIn('Attachments: sample.pdf', body)
                else:
                    self.assertEqual(body.splitlines()[0], f'Held: an email from {sender}, not from an approved sender.')
                    self.assertIn('Attachments: sample.pdf (Not attached: sender not approved)', body)
                    self.assertNotIn('Subject: Fixture mail', body)
                    self.assertNotIn('Hello from an isolated fixture.', body)
                    self.assertNotIn(f'mail-fixture-7-{uid}', self.uploaded)
        self.assertEqual(json.loads(self.state.read_text())['uid'], 20 + len(cases))

    def test_mail_provenance_distinguishes_allowlist_forwarding_and_held_mail(self):
        self.catch_up()
        forwarding = 'spf=pass smtp.mailfrom=forwarder+caf_=inbox=example.test@gmail.com'
        self.inbox.mail[21] = email_with_attachment()
        self.inbox.mail[22] = email_with_attachment(authentication=(GMAIL_DMARC + '; ' + forwarding,))
        self.inbox.mail[23] = email_with_attachment(sender='other@example.test')
        self.inbox.mail[24] = email_with_attachment(authentication=(GMAIL_DMARC + '; ' + forwarding.replace('=pass', '=fail'),))
        self.inbox.mail[25] = email_with_attachment(authentication=(GMAIL_DMARC + '; dmarc=fail header.from=example.test',))
        self.inbox.mail[26] = email_with_attachment(sender='forwarder@gmail.com',
                                                    authentication=('mx.google.com; dmarc=pass header.from=gmail.com',))
        ambiguous = GMAIL_DMARC + '; dmarc=fail header.from=example.test header.from=example.test'
        self.inbox.mail[27] = email_with_attachment(authentication=(ambiguous,))
        self.catch_up()
        self.assertEqual(self.delivery_metadata['mail-fixture-7-21'], {
            'admission_path': 'dmarc_allowlist', 'approved_from': 'test@example.test', 'request': FIXTURE_REQUEST,
        })
        self.assertEqual(self.delivery_metadata['mail-fixture-7-22'], {
            'admission_path': 'forwarded', 'approved_from': None,
        })
        self.assertIsNone(self.delivery_metadata['mail-fixture-7-23'])
        self.assertEqual(self.delivery_metadata['mail-fixture-7-24'], self.delivery_metadata['mail-fixture-7-22'])
        self.assertIsNone(self.delivery_metadata['mail-fixture-7-25'])
        self.assertEqual(self.delivery_metadata['mail-fixture-7-26']['request'], FIXTURE_REQUEST)
        self.assertIsNone(self.delivery_metadata['mail-fixture-7-27'])

    def test_auto_forward_upload_requires_the_original_sender_to_be_approved(self):
        self.catch_up()
        forwarding = 'spf=pass smtp.mailfrom=forwarder+caf_=inbox=example.test@gmail.com'
        self.inbox.mail[21] = email_with_attachment(sender='unlisted@example.test',
                                                    authentication=(GMAIL_DMARC + '; ' + forwarding,))
        self.inbox.mail[22] = email_with_attachment(authentication=(GMAIL_DMARC + '; ' + forwarding,))
        self.catch_up()

        unapproved, approved = ('mail-fixture-7-21', 'mail-fixture-7-22')
        self.assertIn('Subject: Fixture mail', self.delivered[unapproved])
        self.assertIn('sample.pdf (Not attached: sender not approved)', self.delivered[unapproved])
        self.assertNotIn(unapproved, self.uploaded)
        self.assertIsNone(self.sent_attachments[unapproved])
        self.assertEqual(len(self.sent_attachments[approved]), 1)
        self.assertEqual(self.uploaded[approved][0].data, b'attachment')
        self.assertEqual(self.delivery_metadata[unapproved], self.delivery_metadata[approved])
        self.assertEqual(self.delivery_metadata[approved]['admission_path'], 'forwarded')

    def test_recoverable_mime_defects_keep_decoded_bytes(self):
        complete = email_with_attachment()
        no_boundary = complete.rstrip(b'\n').rsplit(b'\n', 1)[0] + b'\n'
        no_padding = complete.replace(b'YXR0YWNobWVudA==', b'YXR0YWNobWVudA')
        for raw in (no_boundary, no_padding):
            with self.subTest(kind='missing boundary' if raw == no_boundary else 'missing padding'):
                preview, _, files = watcher.message_preview(raw, permit_request=True)
                self.assertIn('Attachments: sample.pdf', preview)
                self.assertIn('Email has MIME formatting defects', preview)
                self.assertEqual([(file.name, file.data) for file in files], [('sample.pdf', b'attachment')])

    def test_request_excludes_forwarded_and_quoted_content_and_automatic_notices(self):
        self.catch_up()
        mail = EmailMessage()
        mail['From'] = 'test@example.test'
        mail['Authentication-Results'] = GMAIL_DMARC
        mail['Subject'] = 'Fwd: Earlier subject'
        mail.set_content('Please review my note.\n\n---------- Forwarded message ---------\nOld request text.')
        self.inbox.mail[21] = mail.as_bytes()
        mail.set_content('<p>Please review my note.</p><blockquote><p>Old request text.</p></blockquote>', subtype='html')
        self.inbox.mail[22] = mail.as_bytes()
        mail['Auto-Submitted'] = 'auto-replied'
        self.inbox.mail[23] = mail.as_bytes()
        del mail['Auto-Submitted']
        mail.set_content('> Old request text.')
        self.inbox.mail[24] = mail.as_bytes()
        mail.replace_header('Subject', 'Status')
        mail.set_content('On Tuesday,\nsomeone wrote:\nOld request text.')
        mail.add_alternative('<blockquote><p>Old request text.</p></blockquote>', subtype='html')
        self.inbox.mail[25] = mail.as_bytes()
        mail.clear_content()
        mail.set_content('Old request text.')
        mail['In-Reply-To'] = '<earlier@example.test>'
        self.inbox.mail[26] = mail.as_bytes()
        del mail['In-Reply-To']
        mail.set_content('A note in an unsupported charset.')
        mail.set_param('charset', 'fixture-unsupported')
        self.inbox.mail[27] = mail.as_bytes()
        mail.set_content('\n' * (watcher.REQUEST_NOTE_LIMIT + 10) + '> Old request text.')
        self.inbox.mail[28] = mail.as_bytes()
        self.catch_up()
        for uid in (21, 22):
            operation = f'mail-fixture-7-{uid}'
            self.assertIn('Old request text.', self.delivered[operation])
            self.assertEqual(self.delivery_metadata[operation]['request'], {
                'subject': '', 'note': 'Please review my note.',
            })
        for uid in (23, 24, 25, 26, 27, 28):
            self.assertNotIn('request', self.delivery_metadata[f'mail-fixture-7-{uid}'])

    def test_request_requires_plain_and_html_notes_to_agree(self):
        self.catch_up()
        mail = EmailMessage()
        mail['From'] = 'test@example.test'
        mail['Authentication-Results'] = GMAIL_DMARC
        mail['Subject'] = 'Review request'
        note = 'Please review the weekly summary.'
        mail.set_content(note)
        mail.add_alternative('<p>Please review the monthly summary.</p>', subtype='html')
        self.inbox.mail[21] = mail.as_bytes()
        mail.clear_content()
        mail.set_content(note)
        mail.add_alternative('<p>Please review the<br>weekly summary.</p>', subtype='html')
        self.inbox.mail[22] = mail.as_bytes()
        self.catch_up()
        self.assertIn(note, self.delivered['mail-fixture-7-21'])
        self.assertEqual(self.delivery_metadata['mail-fixture-7-21'], {
            'admission_path': 'dmarc_allowlist', 'approved_from': 'test@example.test',
        })
        self.assertEqual(self.delivery_metadata['mail-fixture-7-22']['request'], {
            'subject': 'Review request', 'note': note,
        })

    def test_held_address_is_one_line_and_at_most_eighty_characters(self):
        self.catch_up()
        long_address = 'a' * 64 + '@a-longer-domain.example.test'
        self.inbox.mail[21] = email_with_attachment(long_address, ())
        self.inbox.mail[22] = email_with_attachment('"alpha beta"@example.test', ())
        self.catch_up()
        self.assertEqual(self.delivered['mail-fixture-7-21'].splitlines()[0],
                         f'Held: an email from {long_address[:80]}, not from an approved sender.')
        self.assertEqual(self.delivered['mail-fixture-7-22'].splitlines()[0],
                         'Held: an email from an unavailable address, not from an approved sender.')

    def test_earlier_pending_preview_is_held_with_its_own_operation(self):
        prefix = 'mail-fixture-7'
        saved = dict(identity='fixture', validity=7, uid=20, skipped=None,
                     pending=dict(uid=21, body='An earlier preview', kind='preview', approval=APPROVAL[1]))
        watcher.save_cursor(self.state, saved)
        publish = Mock(side_effect=watcher.DeliveryUnavailable)
        publish.already_posted.return_value = False
        with self.assertRaises(watcher.DeliveryUnavailable):
            watcher.deliver_pending(self.state, saved, prefix, publish, 'changed-policy')
        publish.already_posted.assert_called_once_with(prefix + '-21')
        held_args = (prefix + '-21-approval-held', watcher.held_notice(None))
        publish.assert_called_once_with(*held_args)
        publish.reset_mock(side_effect=True)
        saved = json.loads(self.state.read_text())
        self.assertEqual(saved['uid'], 20)
        watcher.deliver_pending(self.state, saved, prefix, publish, APPROVAL[1])
        publish.assert_called_once_with(*held_args)
        publish.already_posted.assert_not_called()
        self.assertEqual(json.loads(self.state.read_text())['uid'], 21)

    def test_unconfirmed_outcome_keeps_legacy_preview_pending(self):
        saved = dict(identity='fixture', validity=7, uid=20, skipped=None,
                     pending=dict(uid=21, body='An earlier preview'))
        watcher.save_cursor(self.state, saved)
        publish = Mock()
        publish.already_posted.side_effect = watcher.DeliveryUnavailable
        with self.assertRaises(watcher.DeliveryUnavailable):
            self.catch_up(publish)
        publish.already_posted.assert_called_once_with('mail-fixture-7-21')
        publish.assert_not_called()
        self.assertEqual(json.loads(self.state.read_text()), saved)

    def test_start_skips_20_and_restart_recovers_only_new_mail(self):
        self.catch_up()
        self.assertEqual(list(self.delivered.values()), ['Mail watcher is active from now. Earlier emails skipped: 20.'])
        self.assertEqual(self.inbox.fetched, [])
        for uid in (21, 24):
            self.inbox.mail[uid] = email_with_attachment()
        self.catch_up()
        self.catch_up()
        self.assertEqual(self.inbox.fetched, [21, 24])
        self.assertEqual(len(self.delivered), 3)
        post = self.delivered['mail-fixture-7-21']
        self.assertIn('Subject: Fixture mail', post)
        self.assertIn('Attachments: sample.pdf', post)
        self.assertIn('Hello from an isolated fixture.', post)
        self.assertNotIn('YXR0YWNobWVudA==', post)
        self.assertEqual(stat_mode(self.state), 0o600)

    def test_retries_exact_notice_and_expunged_email_after_a_lost_receipt(self):
        def lose_receipt(operation, body):
            self.publish(operation, body)
            raise watcher.DeliveryUnavailable

        with self.assertRaises(watcher.DeliveryUnavailable):
            self.catch_up(lose_receipt)
        self.catch_up()
        self.assertEqual(len(self.delivered), 1)
        self.inbox.mail[21] = email_with_attachment()

        def unavailable(operation, body, mail_delivery, *, attachments):
            self.assertEqual(len(attachments), 1)
            self.assertEqual(mail_delivery, {
                'admission_path': 'dmarc_allowlist', 'approved_from': 'test@example.test', 'request': FIXTURE_REQUEST,
            })
            raise watcher.DeliveryUnavailable

        with self.assertRaises(watcher.DeliveryUnavailable):
            self.catch_up(unavailable)
        del self.inbox.mail[21]
        self.catch_up()
        self.assertEqual(len(self.delivered), 2)
        self.assertEqual(self.inbox.fetched, [21])
        self.assertEqual(self.delivery_metadata['mail-fixture-7-21'], {
            'admission_path': 'dmarc_allowlist', 'approved_from': 'test@example.test', 'request': FIXTURE_REQUEST,
        })
        self.assertEqual(json.loads(self.state.read_text())['uid'], 21)
        self.assertNotIn('pending', json.loads(self.state.read_text()))

    def test_wrong_uidvalidity_does_not_replay_old_mail(self):
        self.catch_up()
        self.inbox.validity = 8
        with self.assertRaisesRegex(watcher.SetupError, 'UIDVALIDITY changed'):
            self.catch_up()
        self.assertEqual(len(self.delivered), 1)

    def test_bad_mail_posts_placeholders_and_keeps_delivering(self):
        self.catch_up()
        for uid in (21, 22, 23):
            self.inbox.mail[uid] = email_with_attachment()
        real_preview = watcher.message_preview(self.inbox.mail[23], permit_request=True)
        with patch.object(watcher, 'message_preview', side_effect=[
                ValueError('private header'), RecursionError('private content'), real_preview]):
            self.catch_up()
        self.assertEqual(self.delivered['mail-fixture-7-21'], 'Email UID 21 could not be read (ValueError).')
        self.assertEqual(self.delivered['mail-fixture-7-22'], 'Email UID 22 could not be read (RecursionError).')
        self.assertEqual(self.delivered['mail-fixture-7-23'], real_preview[0])
        self.assertNotIn('request', self.delivery_metadata['mail-fixture-7-21'])
        self.assertEqual(json.loads(self.state.read_text())['uid'], 23)
        self.catch_up()
        self.assertEqual(self.inbox.fetched, [21, 22, 23])

    def test_attachment_limits_and_inline_signatures(self):
        message = EmailMessage()
        message.set_content('An informational forward.')
        message.add_alternative('<p>Mail</p><img src="cid:signature%40example.test">', subtype='html')
        message.get_payload()[-1].add_related(b'logo', maintype='image', subtype='png',
                                             cid='<signature@example.test>', filename='logo.png')
        files = [
            ('too-large.pdf', 30), ('first.pdf', 25), ('second.pdf', 24),
            ('third.pdf', 24), ('fourth.pdf', 24), ('over-total.pdf', 4), ('after-total.pdf', 1),
        ]
        message.add_attachment(b'not an image', maintype='image', subtype='png', filename='bad-image.png')
        for name, size in files:
            message.add_attachment(b'x' * size, maintype='application', subtype='pdf', filename=name)
        with patch.object(watcher, 'ATTACHMENT_BYTES', 25), patch.object(watcher, 'EMAIL_ATTACHMENT_BYTES', 100):
            preview, _, attachments = watcher.message_preview(message.as_bytes())
        self.assertNotIn('logo.png', preview)
        self.assertIn('bad-image.png (Not attached: unreadable attachment)', preview)
        self.assertIn('too-large.pdf (Not attached: over 25 MB)', preview)
        self.assertIn('over-total.pdf (Not attached: over 100 MB total)', preview)
        self.assertIn('after-total.pdf (Not attached: over 100 MB total)', preview)
        self.assertEqual([(file.name, len(file.data)) for file in attachments], files[1:5])

    def test_inline_forward_keeps_the_original_email_and_its_files_together(self):
        original = EmailMessage(policy=policy.SMTP)
        original.set_content('The forwarded email.')
        original.add_attachment(b'%PDF-1.7', maintype='application', subtype='pdf', filename='inner.pdf')
        expected = original.as_bytes()
        for disposition in (None, 'inline', 'attachment'):
            with self.subTest(disposition=disposition):
                message = EmailMessage(policy=policy.SMTP)
                message.set_content('Forwarding the original email.')
                message.add_attachment(original)
                enclosed = message.get_payload()[-1]
                del enclosed['Content-Disposition']
                if disposition:
                    enclosed['Content-Disposition'] = disposition
                raw = message.as_bytes()
                preview, _, attachments = watcher.message_preview(raw)
                self.assertEqual(attachments, [watcher.MailAttachment('forwarded email.eml', 'message/rfc822', expected)])
                self.assertIn('Attachments: forwarded email.eml', preview)
                self.assertNotIn('inner.pdf', preview)
                preview, _, attachments = watcher.message_preview(raw, permit_attachments=False)
                self.assertEqual(attachments, [])
                self.assertIn('forwarded email.eml (Not attached: sender not approved)', preview)
                self.assertNotIn('inner.pdf', preview)

    def test_internationalized_forward_keeps_utf8_headers(self):
        original = EmailMessage(policy=policy.SMTPUTF8)
        original['From'] = 'Équipe <équipe@example.test>'
        original['Subject'] = 'État du projet'
        original.set_content('The original message.')
        original.add_attachment(b'%PDF-1.7', maintype='application', subtype='pdf', filename='inner.pdf')
        expected = original.as_bytes()
        variants = (
            (b'8bit', b'', expected),
            (b'base64', b'Content-Disposition: inline\r\n', base64.encodebytes(expected)),
            (b'quoted-printable', b'Content-Disposition: attachment; filename="original.u8msg"\r\n',
             quopri.encodestring(expected)),
        )
        for encoding, disposition, body in variants:
            with self.subTest(encoding=encoding):
                raw = (b'Content-Type: multipart/mixed; boundary=forward-fixture\r\n\r\n'
                       b'--forward-fixture\r\nContent-Type: text/plain\r\n\r\nForwarding email.\r\n'
                       b'--forward-fixture\r\nContent-Type: message/global\r\n'
                       b'Content-Transfer-Encoding: ' + encoding + b'\r\n' + disposition
                       + b'\r\n' + body + b'\r\n--forward-fixture--\r\n')
                preview, _, attachments = watcher.message_preview(raw)
                name = 'original.u8msg' if encoding == b'quoted-printable' else 'forwarded email.eml'
                self.assertEqual(attachments, [watcher.MailAttachment(name, 'message/global', expected)])
                self.assertIn('Attachments: ' + name, preview)
                self.assertNotIn('inner.pdf', preview)
                preview, _, attachments = watcher.message_preview(raw, permit_attachments=False)
                self.assertEqual(attachments, [])
                self.assertIn(name + ' (Not attached: sender not approved)', preview)
                self.assertNotIn('État du projet', preview)

    def test_attached_email_counts_against_both_size_limits(self):
        original = EmailMessage(policy=policy.SMTP)
        original.set_content('The attached email.')
        message = EmailMessage(policy=policy.SMTP)
        message.set_content('Forwarding the original as a file.')
        message.add_attachment(b'%PDF-1.7', maintype='application', subtype='pdf', filename='cover.pdf')
        message.add_attachment(original, filename='original.eml')
        raw = message.as_bytes()
        size = len(original.as_bytes())
        with patch.object(watcher, 'ATTACHMENT_BYTES', size - 1):
            preview, _, attachments = watcher.message_preview(raw)
        self.assertIn('original.eml (Not attached: over 25 MB)', preview)
        self.assertEqual([file.name for file in attachments], ['cover.pdf'])
        with patch.object(watcher, 'EMAIL_ATTACHMENT_BYTES', size + len(b'%PDF-1.7') - 1):
            preview, _, attachments = watcher.message_preview(raw)
        self.assertIn('original.eml (Not attached: over 100 MB total)', preview)
        self.assertEqual([file.name for file in attachments], ['cover.pdf'])

    def test_truncated_mail_never_uploads_a_partial_attachment(self):
        raw = email_with_attachment()
        with patch.object(watcher, 'MESSAGE_LIMIT', len(raw)):
            preview, request, attachments = watcher.message_preview(raw, permit_request=True)
        self.assertIn('Not attached: email exceeded the preview limit', preview)
        self.assertIsNone(request)
        self.assertEqual(attachments, [])

    def test_decoded_header_and_filename_stay_on_their_lines(self):
        raw = (b'From: fixture@example.test\r\n'
               b'Subject: =?utf-8?Q?alpha=0D=0Abeta=C2=85gamma=E2=80=A8delta?=\r\n'
               b'Content-Disposition: attachment; filename*=UTF-8\'\'part%0D%0Aname.txt\r\n'
               b'\r\nFixture.')
        preview, _, _ = watcher.message_preview(raw)
        self.assertIn('\nSubject: alpha  beta gamma delta\n', preview)
        self.assertIn('\nAttachments: part  name.txt\n', preview)

    def test_idling_connection_recovers_a_message_on_reconnect(self):
        first = Mock(wraps=self.inbox)
        after_disconnect = TestInbox()
        after_disconnect.mail[23] = email_with_attachment()
        second = Mock(wraps=after_disconnect)
        for connection in (first, second):
            connection.capabilities = ('IMAP4REV1', 'IDLE')
            connection.login = Mock()
        first.wait_for_change = Mock(side_effect=imaplib.IMAP4.abort)
        second.wait_for_change = Mock(side_effect=KeyboardInterrupt)
        publisher = Mock(side_effect=self.publish)
        publisher.attachments.side_effect = self.upload
        publisher.instance = 'fixture'
        args = SimpleNamespace(state_dir=self.state.parent, recipient='kalyan', topic='mail-fixture',
                               host='localhost', account='fixture@example.test')
        with patch.object(watcher, 'Mailbox') as connect, patch.object(watcher.time, 'sleep') as sleep:
            connect.side_effect = [FixtureConnection(first), FixtureConnection(second)]
            with self.assertRaises(KeyboardInterrupt):
                watcher.watch(args, publisher, 'fixture', APPROVAL)
            self.assertEqual(connect.call_count, 2)
            sleep.assert_called_once_with(3)
        self.assertEqual(len(self.delivered), 2)
        self.assertEqual(self.inbox.fetched, [])
        self.assertEqual(after_disconnect.fetched, [23])

    def test_refused_delivery_keeps_pending_uid_and_caps_backoff(self):
        self.state = self.state.parent / 'inbox-cursor.json'
        self.catch_up()
        self.inbox.mail[21] = email_with_attachment()
        mailbox = Mock(wraps=self.inbox)
        mailbox.capabilities = ('IDLE',)
        mailbox.login = Mock()
        profile = self.state.parent / 'mail.json'
        profile.touch(mode=0o600)
        bound = subprocess.CompletedProcess([], 0, stdout='{"binding":{"actor_id":"mail","instance_id":"fixture"}}')
        refused = subprocess.CompletedProcess([], 2, stdout='{"status":"rejected"}')
        status_path = self.state.parent / 'status.json'
        status = watcher.WatcherStatus(status_path)
        status.posted()
        last_posted = json.loads(status_path.read_text())['last_email_posted_ms']
        args = SimpleNamespace(state_dir=self.state.parent, recipient='kalyan', topic='mail-fixture',
                               host='localhost', account='fixture@example.test')
        delays = []
        retry_starts = []

        def sleeping(seconds):
            delays.append(seconds)
            saved = json.loads(status_path.read_text())
            self.assertEqual(saved['state'], 'retrying')
            self.assertEqual(saved['retry_seconds'], seconds)
            self.assertIsInstance(saved.get('since_ms'), int)
            retry_starts.append(saved['since_ms'])
            self.assertEqual(saved['last_email_posted_ms'], last_posted)
            if len(delays) == 7:
                raise KeyboardInterrupt

        identity = hashlib.sha256(b'fixture\nmail-fixture\nkalyan\nlocalhost\nfixture@example.test').hexdigest()[:24]
        watcher.save_cursor(self.state, dict(json.loads(self.state.read_text()), identity=identity))
        with patch.object(watcher, 'Mailbox', return_value=FixtureConnection(mailbox)), \
                patch.object(watcher.Publisher, 'attachments', side_effect=self.upload), \
                patch.object(watcher.Publisher, 'call', side_effect=[bound] + [refused] * 7) as call, \
                patch.object(watcher.time, 'sleep', side_effect=sleeping), \
                patch.object(watcher.time, 'time_ns', side_effect=iter((status.started_ms + i * 120_000) * 1_000_000 for i in range(1, 8))):
            publish = watcher.Publisher('cli', profile, self.state.parent, 'mail-fixture', 'kalyan')
            with self.assertRaises(KeyboardInterrupt):
                watcher.watch(args, publish, 'fixture', APPROVAL, status)
        self.assertEqual(delays, [3, 6, 12, 24, 48, 60, 60])
        self.assertEqual(retry_starts, [retry_starts[0]] * 7)
        saved = json.loads(self.state.read_text())
        self.assertEqual(saved['uid'], 20)
        self.assertEqual(saved['pending']['uid'], 21)
        self.assertEqual(self.inbox.fetched, [21])
        self.assertEqual(watcher.WatcherStatus(status_path).last_email_posted_ms, last_posted)
        operations = [attempt.args[0][-2] for attempt in call.call_args_list[1:]]
        self.assertEqual(operations, [f'mail-{identity}-7-21'] * 7)

    def test_password_rejection_stops_and_unexpected_failure_requests_restart(self):
        root = self.state.parent.resolve()
        password = root / 'app-password'
        password.write_text('abcdefghijklmnop')
        password.chmod(0o600)
        allowlist = root / 'approved-senders'
        allowlist.write_text('test@example.test\n')
        allowlist.chmod(0o600)
        argv = ['--account', 'fixture@example.test', '--mail-profile', str(root / 'mail.profile.json'),
                '--topic', 't-' + 'a' * 32, '--state-dir', str(root), '--password-file', str(password)]
        mailbox = Mock()
        mailbox.login.side_effect = imaplib.IMAP4.error('private details')
        status_path = root / 'status.json'
        scope = {'instance_id': 'fixture', 'db_path': str(root / 'data.sqlite3')}
        publisher = Mock(instance='fixture', status_scope=scope)
        with patch.object(watcher, 'Publisher', return_value=publisher), \
                patch.object(watcher, 'Mailbox', return_value=FixtureConnection(mailbox)), \
                patch.object(watcher.time, 'sleep') as sleep:
            self.assertEqual(watcher.main(argv), 0)
            self.assertEqual(mailbox.login.call_count, 1)
            sleep.assert_not_called()
        stopped = json.loads(status_path.read_text())
        self.assertEqual(stopped['state'], 'stopped')
        self.assertTrue(all(stopped.get(key) == value for key, value in scope.items()))
        self.assertEqual(stopped['reason'], 'Gmail rejected the app password.')
        self.assertIsInstance(stopped['started_ms'], int)
        self.assertIsNone(stopped['last_email_posted_ms'])
        self.assertEqual(stat_mode(status_path), 0o600)
        with patch.object(watcher, 'Publisher', return_value=publisher), patch.object(watcher, 'watch', side_effect=RuntimeError('private details')):
            self.assertEqual(watcher.main(argv), 1)
        failed = json.loads(status_path.read_text())
        self.assertEqual(failed['state'], 'failed')
        self.assertEqual(failed['reason'], 'RuntimeError')
        self.assertNotIn('private details', status_path.read_text())

    def test_a_local_setup_stop_keeps_the_last_verified_scope_for_the_same_profile(self):
        root = self.state.parent
        profile = root / 'mail.json'
        profile.touch(mode=0o600)
        args = SimpleNamespace(state_dir=root, mail_profile=profile, password_file=root / 'app-password',
                               host='imap.gmail.com')
        scope = {'instance_id': 'fixture', 'db_path': str(root / 'data.sqlite3')}
        previous = watcher.WatcherStatus(root / 'status.json', profile)
        previous.bind(scope)
        previous.posted()
        self.assertEqual(watcher.run_watcher(args), 0)
        stopped = json.loads(previous.path.read_text())
        self.assertEqual(stopped['state'], 'stopped')
        self.assertEqual(stopped['instance_id'], 'fixture')
        self.assertEqual(stopped['last_email_posted_ms'], previous.last_email_posted_ms)
        profile.write_text('changed profile')
        self.assertEqual(watcher.run_watcher(args), 0)
        replaced = json.loads(previous.path.read_text())
        self.assertNotIn('instance_id', replaced)
        self.assertIsNone(replaced['last_email_posted_ms'])

    def test_repeated_idle_failures_keep_the_same_retry_timestamp(self):
        root = self.state.parent
        args = SimpleNamespace(state_dir=root, recipient='kalyan', topic='mail-fixture',
                               host='localhost', account='fixture@example.test')
        mailbox = Mock(capabilities=('IDLE',))
        mailbox.wait_for_change.side_effect = imaplib.IMAP4.abort('fixture disconnect')
        publish = Mock(instance='fixture')
        status = watcher.WatcherStatus(root / 'status.json')
        readings = []

        def sleeping(seconds):
            readings.append((seconds, status.since_ms))
            if len(readings) == 3:
                raise KeyboardInterrupt

        with patch.object(watcher, 'Mailbox', return_value=FixtureConnection(mailbox)), \
                patch.object(watcher, 'catch_up', return_value=({}, 'fixture')), \
                patch.object(watcher, 'deliver_new'), patch.object(watcher.time, 'sleep', side_effect=sleeping), \
                patch.object(watcher.time, 'time_ns', side_effect=iter(range(1_000_000_000, 2_000_000_000, 100_000_000))):
            with self.assertRaises(KeyboardInterrupt):
                watcher.watch(args, publish, 'fixture', APPROVAL, status)
        self.assertEqual([seconds for seconds, _ in readings], [3, 6, 12])
        self.assertEqual(len({since for _, since in readings}), 1)
        self.assertEqual(status.state, 'retrying')

    def scoped_status_fixture(self):
        home = self.state.parent
        root = home / '.config' / 'theseus-mail-watcher'
        root.mkdir(mode=0o700, parents=True)
        profile = root / 'mail.json'
        profile.touch(mode=0o600)
        scope = {'instance_id': 'fixture', 'db_path': str(home / 'data.sqlite3')}
        args = SimpleNamespace(state_dir=root, mail_profile=profile, password_file=root / 'app-password',
                               cli='cli', topic='mail-fixture', recipient='kalyan', host='imap.gmail.com',
                               account='fixture@example.test')
        home_patch = patch.object(Path, 'home', return_value=home)
        home_patch.start()
        self.addCleanup(home_patch.stop)
        return args, scope

    def test_a_post_during_failed_idle_updates_health_without_restarting_the_retry_clock(self):
        args, scope = self.scoped_status_fixture()
        now = 1_000_000
        outage = now
        readings = {}
        mailbox = Mock(capabilities=('IDLE',))
        mailbox.wait_for_change.side_effect = [imaplib.IMAP4.abort('fixture IDLE failed'),
                                               imaplib.IMAP4.abort('fixture IDLE still failed'), None]
        publish = Mock(instance=scope['instance_id'])
        saved = {'uid': 20, 'pending': {'uid': 21, 'body': 'fixture only',
                                       'kind': 'preview', 'approval': APPROVAL[1]}}
        resumes = iter((573_000, 633_000))

        def read_health():
            return mail_watcher_health.view(scope['db_path'], scope['instance_id'], now)

        def sleeping(_seconds):
            nonlocal now
            now = outage + next(resumes)
            if now == outage + 633_000:
                readings['continued'] = read_health()

        def deliver(_mailbox, state_path, saved, prefix, publish, approval, status):
            if now == outage + 573_000:
                watcher.deliver_pending(state_path, saved, prefix, publish, approval[1], status)
                readings['posted'] = read_health()
            if mailbox.wait_for_change.call_count == 3:
                readings['recovered'] = read_health()
                raise KeyboardInterrupt

        with patch.object(watcher.time, 'time_ns', side_effect=lambda: now * 1_000_000), \
                patch.object(watcher.time, 'sleep', side_effect=sleeping), \
                patch.object(watcher, 'Mailbox', return_value=FixtureConnection(mailbox)), \
                patch.object(watcher, 'catch_up', return_value=(saved, 'fixture')), \
                patch.object(watcher, 'deliver_new', side_effect=deliver):
            status = watcher.WatcherStatus(args.state_dir / 'status.json', args.mail_profile)
            status.bind(scope)
            with self.assertRaises(KeyboardInterrupt):
                watcher.watch(args, publish, 'fixture', APPROVAL, status)

        publish.assert_called_once_with('fixture-21', 'fixture only')
        self.assertEqual(readings['posted']['last_email_posted_ms'], outage + 573_000)
        self.assertEqual(readings['posted']['state'], 'retrying')
        self.assertFalse(readings['posted']['red'])
        self.assertEqual(readings['continued']['since_ms'], outage)
        self.assertTrue(readings['continued']['red'])
        self.assertEqual(readings['recovered']['state'], 'watching')
        self.assertFalse(readings['recovered']['red'])
        self.assertEqual(readings['recovered']['last_email_posted_ms'], outage + 573_000)

    def test_startup_binding_retries_remain_red_until_the_first_successful_poll(self):
        args, scope = self.scoped_status_fixture()
        now = 1_000_000
        outage = now
        readings = {}
        mailbox = Mock(capabilities=('IDLE',))
        temporary = subprocess.CompletedProcess([], watcher.CLI_TEMPORARY_FAILURE, stdout='')
        confirmed = subprocess.CompletedProcess([], 0, stdout=json.dumps({
            'binding': {'actor_id': 'mail', **scope}}))

        def read_health():
            return mail_watcher_health.view(scope['db_path'], scope['instance_id'], now)

        def binding(_arguments):
            if now < outage + 601_000:
                return temporary
            readings['before_binding'] = read_health()
            readings['other_instance'] = mail_watcher_health.view(scope['db_path'], 'other-instance', now)
            return confirmed

        def polling():
            if 'after_binding' not in readings:
                readings['after_binding'] = read_health()
                raise imaplib.IMAP4.abort('fixture IDLE still failed')
            readings['before_success'] = read_health()

        def deliver(*_arguments):
            if 'before_success' in readings:
                readings['after_poll'] = read_health()
                raise KeyboardInterrupt

        def sleeping(seconds):
            nonlocal now
            if now < outage + 601_000:
                now = min(now + seconds * 1000, outage + 601_000)
            else:
                now += seconds * 1000

        mailbox.wait_for_change.side_effect = polling
        with patch.object(watcher.time, 'time_ns', side_effect=lambda: now * 1_000_000), \
                patch.object(watcher.time, 'sleep', side_effect=sleeping), \
                patch.object(watcher, 'read_password', return_value='fixture'), \
                patch.object(watcher, 'approved_senders', return_value=APPROVAL), \
                patch.object(watcher.Publisher, 'call', side_effect=binding), \
                patch.object(watcher, 'Mailbox', return_value=FixtureConnection(mailbox)), \
                patch.object(watcher, 'catch_up', return_value=({}, 'fixture')), \
                patch.object(watcher, 'deliver_new', side_effect=deliver):
            prior = watcher.WatcherStatus(args.state_dir / 'status.json', args.mail_profile)
            prior.bind(scope)
            prior.record('watching')
            with self.assertRaises(KeyboardInterrupt):
                watcher.run_watcher(args)

        self.assertIsNone(readings['other_instance'])
        for phase in ('before_binding', 'after_binding', 'before_success'):
            self.assertEqual(readings[phase]['state'], 'retrying', phase)
            self.assertEqual(readings[phase]['since_ms'], outage, phase)
            self.assertTrue(readings[phase]['red'], phase)
        self.assertEqual(readings['after_poll']['state'], 'watching')
        self.assertFalse(readings['after_poll']['red'])

    def test_unavailable_list_holds_all_mail_with_one_setup_notice(self):
        root = self.state.parent
        args = SimpleNamespace(state_dir=root, password_file=root / 'app-password', mail_profile=root / 'mail.json',
                               cli='cli', topic='mail-fixture', recipient='kalyan', host='imap.gmail.com',
                               account='fixture@example.test')
        cursor = root / 'inbox-cursor.json'
        cursor.write_bytes(b'unchanged fixture cursor')
        publisher = Mock(side_effect=self.publish, instance='fixture', status_scope=None)
        allowlist = root / 'approved-senders'
        with patch.object(watcher, 'read_password', return_value='fixture'), \
                patch.object(watcher, 'Publisher', return_value=publisher), patch.object(watcher, 'Mailbox') as mailbox:
            self.assertEqual(watcher.run_watcher(args), 0)
            allowlist.write_text('test@example.test\n')
            allowlist.chmod(0o640)
            self.assertEqual(watcher.run_watcher(args), 0)
            allowlist.chmod(0o600)
            for invalid in ('other@example..test', 'other..sender@example.test', 'other@-example.test'):
                with self.subTest(invalid=invalid):
                    allowlist.write_text(f'test@example.test\n{invalid}\n')
                    self.assertEqual(watcher.run_watcher(args), 0)
        mailbox.assert_not_called()
        self.assertEqual(cursor.read_bytes(), b'unchanged fixture cursor')
        self.assertEqual(list(self.delivered.values()), [
            'Mail held in Gmail. The private approved-senders list is unavailable.',
        ])
        self.assertEqual(json.loads((root / 'status.json').read_text())['state'], 'stopped')

    def test_unsafe_lock_records_stop_without_changing_its_target(self):
        root = self.state.parent
        status = watcher.WatcherStatus(root / 'status.json')
        status.posted()
        last_posted = status.last_email_posted_ms
        target = root / 'other-file'
        target.write_text('fixture')
        (root / 'watcher.lock').symlink_to(target)
        with patch.object(watcher, 'read_password') as read:
            self.assertEqual(watcher.run_watcher(SimpleNamespace(state_dir=root)), 0)
        read.assert_not_called()
        saved = json.loads(status.path.read_text())
        self.assertEqual(saved['state'], 'stopped')
        self.assertEqual(saved['reason'], 'The mailbox cursor lock cannot be used.')
        self.assertEqual(saved['last_email_posted_ms'], last_posted)
        self.assertEqual(target.read_text(), 'fixture')

    def test_busy_lock_preserves_running_watchers_status(self):
        root = self.state.parent
        status = watcher.WatcherStatus(root / 'status.json')
        status.record('watching')
        previous = status.path.read_bytes()
        lock = root / 'watcher.lock'
        lock.touch(mode=0o600)
        with lock.open('rb') as holder, patch.object(watcher, 'read_password') as read:
            fcntl.flock(holder, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaisesRegex(watcher.SetupError, 'already holds the inbox cursor'):
                watcher.run_watcher(SimpleNamespace(state_dir=root))
        read.assert_not_called()
        self.assertEqual(status.path.read_bytes(), previous)

    def test_password_is_normalized_and_exposed_or_missing_files_are_refused(self):
        password = self.state.parent / 'app-password'
        with self.assertRaisesRegex(watcher.SetupError, 'Missing app-password'):
            watcher.read_password(password)
        password.write_text('abcd efgh ijkl mnop\n')
        password.chmod(0o640)
        with self.assertRaisesRegex(watcher.SetupError, 'owner-only regular file'):
            watcher.read_password(password)
        password.chmod(0o600)
        self.assertEqual(watcher.read_password(password), 'abcdefghijklmnop')

    def test_binding_retries_with_capped_backoff_and_stops_on_refusal(self):
        profile = self.state.parent / 'mail.json'
        profile.touch(mode=0o600)
        busy = subprocess.CompletedProcess([], 75, stdout='', stderr='DATABASE_BUSY')
        refused = subprocess.CompletedProcess([], 2, stdout='{}')
        with patch.object(watcher.Publisher, 'call', side_effect=[busy] * 7 + [refused]) as call:
            with patch.object(watcher.time, 'sleep') as sleep:
                with self.assertRaisesRegex(watcher.SetupError, 'dedicated mail actor profile'):
                    watcher.Publisher('cli', profile, self.state.parent, 'mail-fixture', 'kalyan')
        self.assertEqual(call.call_count, 8)
        self.assertEqual([attempt.args for attempt in call.call_args_list], [(['binding'],)] * 8)
        self.assertEqual([delay.args[0] for delay in sleep.call_args_list], [1, 2, 4, 8, 16, 30, 30])

    def test_launch_agent_keeps_credentials_out_of_the_plist(self):
        root = self.state.parent.resolve()
        password = root / 'app-password'
        password.write_text('abcd efgh ijkl mnop\n')
        password.chmod(0o600)
        launch_agent = root / 'mail.plist'
        wrote = watcher.main(['--account', 'fixture@example.test', '--mail-profile', str(root / 'mail.profile.json'),
                              '--topic', 't-' + 'a' * 32, '--state-dir', str(root), '--password-file', str(password),
                              '--write-launch-agent', str(launch_agent)])
        self.assertEqual(wrote, 0)
        job = plistlib.loads(launch_agent.read_bytes())
        self.assertTrue(job['RunAtLoad'])
        self.assertEqual(job['KeepAlive'], {'SuccessfulExit': False})
        self.assertEqual(job['ThrottleInterval'], 30)
        self.assertIn(str(password), job['ProgramArguments'])
        self.assertNotIn('abcdefghijklmnop', launch_agent.read_text())
        self.assertNotIn('abcd efgh', launch_agent.read_text())
        self.assertEqual(stat_mode(launch_agent), 0o600)


def stat_mode(path):
    return path.stat().st_mode & 0o777


class FixtureConnection:
    def __init__(self, mailbox):
        self.mailbox = mailbox

    def __enter__(self):
        return self.mailbox

    def __exit__(self, *error):
        pass


class WireMailbox(watcher.Mailbox):
    open = imaplib.IMAP4.open
    _create_socket = imaplib.IMAP4._create_socket


class IMAPFixture(socketserver.StreamRequestHandler):
    def send(self, line):
        self.wfile.write(line + b'\r\n')

    def handle(self):
        self.send(b'* OK isolated test server')
        for line in self.rfile:
            tag, command, *arguments = line.rstrip().split(b' ')
            if command == b'CAPABILITY':
                self.send(b'* CAPABILITY IMAP4rev1 IDLE')
            elif command == b'EXAMINE':
                self.send(b'* 20 EXISTS')
                self.send(b'* OK [UIDVALIDITY 7]')
            elif command == b'IDLE':
                self.send(b'+ ready')
                self.send(b'* 21 EXISTS')
                self.server.done = self.rfile.readline().strip()
            elif command == b'UID' and arguments[0] == b'SEARCH':
                self.send(b'* SEARCH 20 21')
            elif command == b'UID' and arguments[0] == b'FETCH':
                raw = self.server.mail
                self.wfile.write(b'* 21 FETCH (BODY[]<0> {' + str(len(raw)).encode() + b'}\r\n' + raw + b' UID 21)\r\n')
            elif command == b'LOGOUT':
                self.send(b'* BYE')
                self.send(tag + b' OK done')
                return
            self.send(tag + b' OK done')


class MailWireTest(unittest.TestCase):
    def test_idle_leaves_the_protocol_ready_to_search_and_fetch(self):
        with socketserver.ThreadingTCPServer(('127.0.0.1', 0), IMAPFixture) as server:
            server.mail = email_with_attachment()
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with WireMailbox(*server.server_address, timeout=2) as mailbox:
                    mailbox.login('fixture', 'fixture')
                    self.assertEqual(mailbox.uid_validity(), 7)
                    with patch.object(watcher, 'IDLE_SECONDS', 0.25):
                        started = time.monotonic()
                        mailbox.wait_for_change()
                        self.assertLess(time.monotonic() - started, 2)
                    self.assertEqual(server.done, b'DONE')
                    self.assertEqual(mailbox.uids(after=20), [21])
                    self.assertEqual(mailbox.fetch_message(21), server.mail)
            finally:
                server.shutdown()
                thread.join()


class MailCoreTest(unittest.TestCase):
    def test_mail_actor_retry_records_one_addressed_tell_in_isolated_core(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            database = root / 'fixture.sqlite3'
            instance = 'mail-fixture'
            binding = initialize(database, instance, [
                {'id': 'owner', 'kind': 'human'}, {'id': 'mail', 'kind': 'agent'}, {'id': 'kalyan', 'kind': 'agent'},
            ], authority_path=root / 'control' / 'authority.json')['binding']
            core = Store(database, instance, expected_binding=binding)
            authority = {key: binding[key] for key in ('authority_id', 'authority_epoch')}
            made = core.command('owner', {
                'v': 1, 'instance_id': instance, 'kind': 'workspace.create', 'operation_id': 'workspace-mail-test',
                'target': {}, 'expected': {'authority': authority},
                'args': {'id': 'mail-fixture', 'title': 'Isolated Mail', 'team': ['mail', 'kalyan'], 'coordinator': 'kalyan'},
            })
            self.assertEqual(made['status'], 'committed', made)
            owner = root / 'owner.json'
            mail = root / 'mail.json'
            kalyan = root / 'kalyan.json'
            for actor, profile in (('owner', owner), ('mail', mail), ('kalyan', kalyan)):
                write_profile(profile, str(database), instance, actor, binding=binding)
            cli = watcher.ROOT / 'bin' / 'aim-next'
            opening = 'open-fixture-mail'
            topic = 't-' + hashlib.sha256(opening.encode()).hexdigest()[:32]
            opened = subprocess.run(['/usr/bin/python3', '-I', str(cli), '--profile', str(owner),
                                     '--outbox', str(root / 'owner-outbox'), 'start', 'mail-fixture',
                                     '--with', 'mail,kalyan', '--title', 'Mail', '--operation', opening, 'Isolated fixture'],
                                    capture_output=True, text=True, check=False)
            self.assertEqual(opened.returncode, 0, opened.stderr)
            approved_delivery = {
                'admission_path': 'dmarc_allowlist', 'approved_from': 'test@example.test', 'request': FIXTURE_REQUEST,
            }
            trusted_delivery = dict(approved_delivery, instruction_eligible=True)
            denied = core.command('owner', {
                'v': 1, 'instance_id': instance, 'kind': 'message.post', 'operation_id': 'mail-fixture-other-actor',
                'target': {'topic_id': topic}, 'expected': {'authority': authority},
                'args': {'body': 'An informational note.', 'intent': 'tell', 'addressees': ['kalyan'],
                         'mail_delivery': approved_delivery},
            })
            self.assertEqual(denied['error']['code'], 'FORBIDDEN', denied)
            refused_forward = core.command('mail', {
                'v': 1, 'instance_id': instance, 'kind': 'message.post', 'operation_id': 'mail-fixture-invalid-forward',
                'target': {'topic_id': topic}, 'expected': {'authority': authority},
                'args': {'body': 'An informational note.', 'intent': 'tell', 'addressees': ['kalyan'],
                         'mail_delivery': {'admission_path': 'forwarded', 'approved_from': None,
                                           'request': FIXTURE_REQUEST}},
            })
            self.assertEqual(refused_forward['error']['code'], 'INVALID_ARGUMENT', refused_forward)
            outbox = root / 'outbox'
            outbox.mkdir(mode=0o700)
            real_call = watcher.Publisher.call
            binding_attempts = []

            def startup_attempt(publisher, arguments, body=None):
                if arguments == ['binding']:
                    binding_attempts.append(publisher.command[:])
                    if len(binding_attempts) == 1:
                        return subprocess.CompletedProcess([], 75, stdout='', stderr='DATABASE_BUSY')
                return real_call(publisher, arguments, body)

            with patch.object(watcher.Publisher, 'call', startup_attempt), patch.object(watcher.time, 'sleep') as sleep:
                publish = watcher.Publisher(cli, mail, outbox, topic, 'kalyan')
            self.assertEqual(binding_attempts, [publish.command, publish.command])
            sleep.assert_called_once_with(1)
            attempts = []

            def post_with_work_context(publisher, arguments, body=None):
                attempts.append(arguments)
                result = real_call(publisher, arguments, body)
                if 'post' in arguments:
                    result.stdout += '\n{"work_context":{"contexts":[]}}\n'
                return result

            cursor = root / 'inbox-cursor.json'
            saved = dict(identity='fixture', validity=7, uid=20, skipped=None,
                         pending=dict(uid=21, body='Fixture mail body', kind='preview', approval=APPROVAL[1],
                                      mail_delivery=approved_delivery))
            watcher.save_cursor(cursor, saved)
            with patch.object(watcher.Publisher, 'call', post_with_work_context):
                watcher.deliver_pending(cursor, saved, 'mail-fixture-7', publish, APPROVAL[1])
            self.assertEqual(len(attempts), 1)
            self.assertIn('post', attempts[0])
            self.assertNotIn(approved_delivery['approved_from'], ' '.join(attempts[0]))
            self.assertEqual(json.loads(cursor.read_text())['uid'], 21)
            self.assertNotIn('pending', json.loads(cursor.read_text()))
            publish('mail-fixture-7-21', 'A retry must use the saved body', {
                'admission_path': 'forwarded', 'approved_from': None,
            })
            saved.update(uid=20, pending=dict(uid=21, body='Legacy copy of an already posted email'))
            watcher.save_cursor(cursor, saved)
            attempts.clear()
            with patch.object(watcher.Publisher, 'call', post_with_work_context):
                watcher.deliver_pending(cursor, saved, 'mail-fixture-7', publish, APPROVAL[1])
            self.assertEqual(len(attempts), 1)
            self.assertIn('reconcile', attempts[0])
            self.assertEqual(json.loads(cursor.read_text())['uid'], 21)
            items = core.view('kalyan', 'deliveries', {})['items']
            messages = [item for item in items if item['message']['author_id'] == 'mail']
            self.assertEqual(len(messages), 1, items)
            self.assertIn('addressed', messages[0]['reasons'])
            ref = {'source_ref': {'kind': 'message', 'id': messages[0]['message_id']}}
            source = core.view('kalyan', 'source', ref)
            self.assertEqual(source['body'], 'Fixture mail body')
            self.assertEqual(source['addressees'], ['kalyan'])
            self.assertEqual(source['intent'], 'tell')
            self.assertEqual(source['mail_delivery'], trusted_delivery)
            self.assertNotIn('mail_delivery', core.view('owner', 'source', ref))
            publish('mail-fixture-7-notice', 'Informational mail_delivery notice')
            page = core.view('kalyan', 'topic_messages', {'topic_id': topic})['items']
            addressed = {item['body']: item for item in page if item['author_id'] == 'mail'}
            self.assertEqual(addressed['Fixture mail body']['mail_delivery'], trusted_delivery)
            self.assertNotIn('mail_delivery', addressed['Informational mail_delivery notice'])
            read = subprocess.run(['/usr/bin/python3', '-I', str(cli), '--profile', str(kalyan),
                                   'read', topic], capture_output=True, text=True, check=False)
            self.assertEqual(read.returncode, 0, read.stderr)
            self.assertIn(
                '[Mail delivery: approved From test@example.test, domain DMARC pass, request eligible]', read.stdout
            )
            edited = core.command('mail', {
                'v': 1, 'instance_id': instance, 'kind': 'message.edit', 'operation_id': 'mail-fixture-edit',
                'target': {'message_id': messages[0]['message_id']},
                'expected': {'authority': authority, 'message_revision': 1}, 'args': {'body': 'Corrected preview'},
            })
            self.assertEqual(edited['status'], 'committed', edited)
            self.assertNotIn('mail_delivery', core.view('kalyan', 'source', ref))

            # Exercise real uploads followed by the CLI's addressed post and
            # CLI downloads. A lost media receipt and a lost post receipt
            # must each replay their original operation.
            original = EmailMessage(policy=policy.SMTP)
            original['From'] = 'original@example.test'
            original['Subject'] = 'Original message'
            original.set_content('This is the original email.')
            original.add_attachment(b'inner report', maintype='application', subtype='pdf', filename='inner.pdf')
            files = {
                'Report.pdf': ('application/pdf', b'%PDF-1.7\nfixture\x00\n'),
                'Plan.xlsx': ('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', b'PK\x03\x04fixture\x00'),
                'original.eml': ('message/rfc822', original.as_bytes()),
            }

            def attached_mail(sender):
                message = EmailMessage(policy=policy.SMTP)
                message['From'] = sender
                message['Subject'] = 'Three files'
                message['Authentication-Results'] = GMAIL_DMARC
                message.set_content('The report, plan and original email are attached.')
                for name, (content_type, data) in files.items():
                    if content_type == 'message/rfc822':
                        message.add_attachment(original, filename=name)
                    else:
                        maintype, subtype = content_type.split('/')
                        message.add_attachment(data, maintype=maintype, subtype=subtype, filename=name)
                return message.as_bytes()

            inbox = TestInbox()
            inbox.mail[22] = attached_mail('test@example.test')
            inbox.mail[23] = attached_mail('other@example.test')
            saved = json.loads(cursor.read_text())
            exposed_ids = []
            actual_upload = Store.publish_media

            def lose_media_receipt(store, actor, envelope, stream):
                outcome = actual_upload(store, actor, envelope, stream)
                self.assertEqual(outcome['status'], 'committed', outcome)
                exposed_ids.append(envelope['target']['media_id'])
                if len(exposed_ids) == len(files):
                    raise StoreError('Isolated lost upload receipt')
                return outcome

            with patch.object(Store, 'publish_media', lose_media_receipt), self.assertRaises(watcher.DeliveryUnavailable):
                watcher.deliver_new(inbox, cursor, saved, 'mail-fixture-7', publish, APPROVAL)
            self.assertEqual(json.loads(cursor.read_text())['uid'], 21)
            self.assertNotIn('pending', saved)

            def lose_post_receipt(publisher, arguments, body=None):
                response = real_call(publisher, arguments, body)
                if 'post' in arguments:
                    self.assertEqual(response.returncode, 0, response.stderr)
                    response.stdout = ''
                return response

            with patch.object(watcher.Publisher, 'call', lose_post_receipt), self.assertRaises(watcher.DeliveryUnavailable):
                watcher.deliver_new(inbox, cursor, saved, 'mail-fixture-7', publish, APPROVAL)
            pending = json.loads(cursor.read_text())['pending']
            self.assertEqual([attachment['id'] for attachment in pending['attachments']], exposed_ids)
            del inbox.mail[22]
            watcher.deliver_new(inbox, cursor, json.loads(cursor.read_text()), 'mail-fixture-7', publish, APPROVAL)
            self.assertEqual(inbox.fetched, [22, 22, 23])
            self.assertEqual(json.loads(cursor.read_text())['uid'], 23)

            sent = core.view('kalyan', 'topic_messages', {'topic_id': topic})['items']
            [approved] = [message for message in sent if 'Subject: Three files' in message['body']]
            [held] = [message for message in sent if message['body'].startswith('Held: an email from other@example.test')]
            self.assertEqual([item['name'] for item in approved['attachments']], list(files))
            self.assertEqual(held['attachments'], [])
            self.assertNotIn('mail_delivery', held)
            self.assertNotIn('The report, plan and original email are attached.', held['body'])
            self.assertNotIn('inner.pdf', approved['body'])
            self.assertNotIn('inner.pdf', held['body'])
            for name, (content_type, data) in files.items():
                self.assertIn(name + ' (Not attached: sender not approved)', held['body'])
                [attachment] = [item for item in approved['attachments'] if item['name'] == name]
                self.assertEqual(attachment['content_type'], content_type)
                output = root / ('retrieved-' + name)
                fetched = subprocess.run(['/usr/bin/python3', '-I', str(cli), '--profile', str(kalyan),
                                          'attachment', attachment['id'], '--message', approved['id'],
                                          '--out', str(output)], capture_output=True, text=True, check=False)
                self.assertEqual(fetched.returncode, 0, fetched.stderr)
                self.assertEqual(hashlib.sha256(output.read_bytes()).hexdigest(), hashlib.sha256(data).hexdigest())


if __name__ == '__main__':
    unittest.main()
