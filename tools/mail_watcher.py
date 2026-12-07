#!/usr/bin/python3 -I
from __future__ import annotations

"""Watch one IMAP inbox and deliver new mail through the dedicated mail actor."""

import argparse
from email import policy
from email.parser import BytesParser
import fcntl
import hashlib
from html.parser import HTMLParser
import imaplib
import json
import os
from pathlib import Path
import plistlib
import re
import select
import ssl
import stat
import subprocess
import sys
import tempfile
import time


ROOT = Path(__file__).resolve().parents[1]
PRIVATE_DIR = Path.home() / '.config' / 'theseus-mail-watcher'
TEXT_LIMIT = 16 * 1024
MESSAGE_LIMIT = 64 * 1024 * 1024
IDLE_SECONDS = 12
BINDING_RETRY_MAX_SECONDS = 30
CLI_TEMPORARY_FAILURE = 75


class SetupError(Exception):
    pass


class DeliveryUnavailable(Exception):
    pass


def require_private(path, *, directory=False):
    try:
        info = path.lstat()
    except FileNotFoundError:
        raise SetupError(f'Missing {path.name}.') from None
    valid_type = stat.S_ISDIR if directory else stat.S_ISREG
    if not valid_type(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise SetupError(f'{path.name} must be an owner-only {"directory" if directory else "regular file"}.')


def read_private(path, limit=8192):
    require_private(path.parent, directory=True)
    require_private(path)
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, encoding='utf-8') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise SetupError(f'{path.name} must be an owner-only regular file.')
        text = stream.read(limit + 1)
        if len(text) > limit:
            raise SetupError(f'{path.name} exceeds its size limit.')
        return text


def read_password(path):
    password = ''.join(read_private(path).split())
    if not re.fullmatch(r'[A-Za-z0-9]{16}', password):
        raise SetupError('The app-password file must contain a 16-character Gmail app password.')
    return password


def write_atomic(path, payload):
    descriptor, temporary = tempfile.mkstemp(prefix=f'.{path.name}-', dir=path.parent)
    try:
        with os.fdopen(descriptor, 'wb') as stream:
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass


class Mailbox(imaplib.IMAP4_SSL):
    def uid_validity(self):
        if self.select('INBOX', readonly=True)[0] != 'OK':
            raise SetupError('Cannot select the designated inbox.')
        _, values = self.response('UIDVALIDITY')
        if not values or not values[0] or not values[0].isdigit():
            raise SetupError('The inbox did not provide a stable UIDVALIDITY.')
        return int(values[0])

    def uids(self, after=None):
        search = ('ALL',) if after is None else ('UID', f'{after + 1}:*')
        status, results = self.uid('SEARCH', None, *search)
        if status != 'OK':
            raise self.abort('UID search was refused')
        values = (results[0] or b'').split()
        if any(not value.isdigit() for value in values):
            raise self.abort('UID search returned malformed results')
        return sorted({int(value) for value in values if int(value) > (after or 0)})

    def fetch_message(self, uid):
        status, parts = self.uid('FETCH', str(uid), f'(UID BODY.PEEK[]<0.{MESSAGE_LIMIT}>)')
        if status != 'OK':
            raise self.abort('UID fetch was refused')
        for index, part in enumerate(parts):
            if isinstance(part, tuple):
                metadata, content = part
                # A server may put the UID after the literal. Read the complete response.
                following = parts[index + 1:index + 2]
                suffix = following[0] if following and isinstance(following[0], bytes) else b''
                if re.search(rb'(?:^|[ (])UID ' + str(uid).encode() + rb'(?:[ )]|$)', metadata + b' ' + suffix):
                    return content
        if parts != [None]:
            raise self.abort('UID fetch did not identify the requested message')
        return None

    def wait_for_change(self):
        # CPython 3.9 imaplib has no IDLE helper. Use its existing parser and
        # tag handling, and finish IDLE before issuing the next UID search.
        tag = self._new_tag()
        self.send(tag + b' IDLE\r\n')
        while self._get_response() is not None:
            if self.tagged_commands[tag] is not None:
                self._command_complete('IDLE', tag)
                raise SetupError('The mailbox refused IMAP IDLE.')
        if not (isinstance(self.sock, ssl.SSLSocket) and self.sock.pending()):
            select.select([self.sock], [], [], IDLE_SECONDS)
        self.send(b'DONE\r\n')
        if self._command_complete('IDLE', tag)[0] != 'OK':
            raise self.abort('IMAP IDLE did not complete')


def bounded(value, limit):
    clean = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]', '\ufffd', value)
    return clean.encode('utf-8', 'replace')[:limit].decode('utf-8', 'ignore')


class MailHTML(HTMLParser):
    def __init__(self):
        super().__init__()
        self.words = []
        self.ignored = None

    def handle_starttag(self, tag, attrs):
        if self.ignored is None and tag in ('style', 'script', 'head'):
            self.ignored = tag
        elif self.ignored is None and tag in ('br', 'p', 'div', 'li', 'tr'):
            self.words.append('\n')

    def handle_endtag(self, tag):
        if self.ignored == tag:
            self.ignored = None

    def handle_data(self, text):
        if self.ignored is None:
            self.words.append(text)


def message_text(raw):
    message = BytesParser(policy=policy.default).parsebytes(raw)
    lines = [f'{header}: {bounded(str(message.get(header, "")), 512)}' for header in ('From', 'Subject', 'Date')]
    attachment_names = [bounded(part.get_filename(), 256) for part in message.walk() if part.get_filename()]
    if attachment_names:
        lines.append('Attachments: ' + bounded(', '.join(attachment_names), 4096))
    part = message.get_body(preferencelist=('plain', 'html'))
    text = ''
    if part is not None:
        try:
            text = str(part.get_content(errors='replace'))
        except (LookupError, ValueError):
            text = (part.get_payload(decode=True) or b'').decode('utf-8', 'replace')
        if part.get_content_subtype() == 'html':
            plain = MailHTML()
            plain.feed(bounded(text, 4 * TEXT_LIMIT))
            plain.close()
            text = ''.join(plain.words).strip()
    lines.extend(('', bounded(text, TEXT_LIMIT)))
    if len(raw) == MESSAGE_LIMIT:
        lines.append('[Email exceeded the preview limit.]')
    content = '\n'.join(lines)
    # Quote the envelope and body as data, even when mail contains Markdown fences.
    fences = (mark * max(3, 1 + max((len(run) for run in re.findall(mark + '+', content)), default=0))
              for mark in ('~', '`'))
    fence = min(fences, key=len)
    return f'Forwarded email\n\n{fence}text\n{content}\n{fence}\n'


class Publisher:
    def __init__(self, cli, profile, outbox, topic, recipient):
        require_private(profile)
        self.command = ['/usr/bin/python3', '-I', str(cli), '--profile', str(profile)]
        self.outbox, self.topic, self.recipient = outbox, topic, recipient
        delay = 1
        while True:
            try:
                completed = self.call(['binding'])
            except DeliveryUnavailable:
                completed = None
            if completed is not None and completed.returncode != CLI_TEMPORARY_FAILURE:
                break
            print('Core is temporarily unavailable. Retrying the mail actor binding.', file=sys.stderr, flush=True)
            time.sleep(delay)
            delay = min(delay * 2, BINDING_RETRY_MAX_SECONDS)
        binding = self.response(completed).get('binding') if completed.returncode == 0 else None
        if not isinstance(binding, dict) or binding.get('actor_id') != 'mail' or not binding.get('instance_id'):
            raise SetupError('Use a dedicated mail actor profile for this watcher.')
        self.instance = binding['instance_id']

    def call(self, arguments, body=None):
        try:
            return subprocess.run(self.command + arguments, input=body, text=True, encoding='utf-8',
                                  capture_output=True, timeout=12, check=False)
        except subprocess.TimeoutExpired:
            raise DeliveryUnavailable('Mail delivery has no receipt yet.') from None

    @staticmethod
    def response(completed):
        try:
            response = json.loads(completed.stdout)
        except ValueError:
            return {}
        return response if isinstance(response, dict) else {}

    def __call__(self, operation, body):
        saved = self.outbox / f'{operation}.request.json'
        arguments = ['--json', '--outbox', str(self.outbox)]
        if saved.exists():
            completed = self.call(arguments + ['retry', operation])
        else:
            completed = self.call(arguments + ['post', self.topic, '--tells', self.recipient,
                                                '--divergence-reason', 'The mailbox watcher publishes an automatic Mail update.',
                                                '--operation', operation, '-'], body)
        receipt = self.response(completed)
        if (receipt.get('operation_id') == operation and receipt.get('status') == 'committed'
                and receipt.get('recorded') and receipt.get('result', {}).get('message_id')):
            return
        if completed.returncode == 2:
            # Do not print CLI output, which may include the forwarded message.
            raise SetupError('The mail actor could not post. Check its binding and Mail topic access.')
        raise DeliveryUnavailable('Mail delivery has no receipt yet.')


def save_cursor(state_path, cursor):
    write_atomic(state_path, json.dumps(cursor, ensure_ascii=False).encode())


def catch_up(mailbox, state_path, identity, publish):
    validity = mailbox.uid_validity()
    if state_path.exists():
        try:
            saved = json.loads(read_private(state_path, limit=128 * 1024))
            if (saved['identity'] != identity or saved['validity'] != validity or
                    type(saved['uid']) is not int or saved['uid'] < 0 or
                    saved['skipped'] is not None and (type(saved['skipped']) is not int or saved['skipped'] < 0)):
                raise ValueError
            pending = saved.get('pending')
            if pending is not None and (saved['skipped'] is not None or type(pending['uid']) is not int or
                                       pending['uid'] <= saved['uid'] or not isinstance(pending['body'], str)):
                raise ValueError
        except (KeyError, TypeError, ValueError):
            raise SetupError('Mailbox cursor is invalid or UIDVALIDITY changed. Keep its state for operator recovery.') from None
    else:
        existing = mailbox.uids()
        saved = dict(identity=identity, validity=validity, uid=max(existing, default=0), skipped=len(existing))
        save_cursor(state_path, saved)
    prefix = f'mail-{identity}-{validity}'
    if saved['skipped'] is not None:
        publish(prefix + '-start', f'Mail watcher is active from now. Earlier emails skipped: {saved["skipped"]}.')
        saved['skipped'] = None
        save_cursor(state_path, saved)
    return saved, prefix


def deliver_pending(state_path, saved, prefix, publish):
    pending = saved.get('pending')
    if pending is not None:
        publish(f'{prefix}-{pending["uid"]}', pending['body'])
        saved['uid'] = pending['uid']
        del saved['pending']
        save_cursor(state_path, saved)


def deliver_new(mailbox, state_path, saved, prefix, publish):
    deliver_pending(state_path, saved, prefix, publish)
    for uid in mailbox.uids(after=saved['uid']):
        raw = mailbox.fetch_message(uid)
        if raw is not None:
            saved['pending'] = dict(uid=uid, body=message_text(raw))
            save_cursor(state_path, saved)
            deliver_pending(state_path, saved, prefix, publish)
        else:
            saved['uid'] = uid
            save_cursor(state_path, saved)


def watch(args, publish, password):
    state_path = args.state_dir / 'inbox-cursor.json'
    identity = hashlib.sha256(f'{publish.instance}\n{args.topic}\n{args.recipient}\n{args.host}\n{args.account}'.encode()).hexdigest()[:24]
    context = ssl.create_default_context()
    while True:
        try:
            with Mailbox(args.host, ssl_context=context, timeout=12) as mailbox:
                try:
                    mailbox.login(args.account, password)
                except imaplib.IMAP4.abort:
                    raise
                except imaplib.IMAP4.error:
                    raise SetupError('Gmail rejected the app password.') from None
                if not {'IDLE', 'IMAP4REV2'}.intersection(mailbox.capabilities):
                    raise SetupError('The designated mailbox does not advertise IMAP IDLE.')
                saved, prefix = catch_up(mailbox, state_path, identity, publish)
                while True:
                    deliver_new(mailbox, state_path, saved, prefix, publish)
                    mailbox.wait_for_change()
        except (OSError, imaplib.IMAP4.abort, DeliveryUnavailable):
            print('Mail watcher lost its mailbox connection or delivery receipt. Retrying from the saved cursor.', file=sys.stderr, flush=True)
            time.sleep(3)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--account', required=True)
    parser.add_argument('--host', default='imap.gmail.com')
    parser.add_argument('--mail-profile', type=Path, required=True)
    parser.add_argument('--topic', required=True)
    parser.add_argument('--recipient', default='kalyan')
    parser.add_argument('--cli', type=Path, default=ROOT / 'bin' / 'aim-next')
    parser.add_argument('--password-file', type=Path, default=PRIVATE_DIR / 'app-password')
    parser.add_argument('--state-dir', type=Path, default=PRIVATE_DIR)
    parser.add_argument('--write-launch-agent', type=Path)
    args = parser.parse_args(argv)
    if not all(path.is_absolute() for path in (args.mail_profile, args.cli, args.password_file, args.state_dir)):
        parser.error('Use absolute paths for the mail profile, CLI, password, and state.')
    if not re.fullmatch(r't-[0-9a-f]{32}', args.topic) or not re.fullmatch(r'[a-z0-9][a-z0-9_-]*', args.recipient):
        parser.error('Use the exact Mail topic ID and one recipient actor ID.')
    try:
        require_private(args.state_dir, directory=True)
        if args.write_launch_agent:
            label = 'com.theseus.mail-watcher'
            arguments = ['/usr/bin/python3', '-I', str(Path(__file__).resolve())]
            for flag in ('account', 'host', 'mail-profile', 'topic', 'recipient', 'cli', 'password-file', 'state-dir'):
                arguments.extend((f'--{flag}', str(getattr(args, flag.replace('-', '_')))))
            job = dict(Label=label, ProgramArguments=arguments, RunAtLoad=True, ProcessType='Background',
                       StandardErrorPath=str(args.state_dir / 'watcher.log'))
            write_atomic(args.write_launch_agent, plistlib.dumps(job))
            return 0
        password = read_password(args.password_file)
        outbox = args.state_dir / 'outbox'
        outbox.mkdir(mode=0o700, exist_ok=True)
        require_private(outbox, directory=True)
        lock = os.open(args.state_dir / 'watcher.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(lock, 'rb') as stream:
            try:
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise SetupError('Another mail watcher already holds the inbox cursor.') from None
            publish = Publisher(args.cli, args.mail_profile, outbox, args.topic, args.recipient)
            watch(args, publish, password)
    except (OSError, UnicodeError, SetupError) as error:
        print(str(error) if isinstance(error, SetupError) else 'Mail watcher could not open its required private files.', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
