#!/usr/bin/python3 -I
from __future__ import annotations

"""Watch one IMAP inbox and deliver new mail through the dedicated mail actor."""

import argparse
from email import policy
from email.errors import InvalidBase64CharactersDefect, InvalidBase64LengthDefect, MultipartInvariantViolationDefect
from email.message import EmailMessage, Message
from email.parser import BytesHeaderParser, BytesParser
import fcntl
import hashlib
from html.parser import HTMLParser
import imaplib
import io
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
from typing import NamedTuple
from urllib.parse import unquote


ROOT = Path(__file__).resolve().parents[1]
if __package__ in (None, ""):
    sys.path.insert(0, str(ROOT))

from aim_next.contract import Refusal, StoreError
from aim_next.mail_delivery import (
    ATTACHMENT_BYTES, ATTACHMENT_COUNT, EMAIL_ATTACHMENT_BYTES, REQUEST_NOTE_LIMIT, REQUEST_SUBJECT_LIMIT, WATCHER, normalized_address,
)
from aim_next.media import _verified_inline
from aim_next.profile import ProfileError, load_profile


PRIVATE_DIR = Path.home() / '.config' / 'theseus-mail-watcher'
TEXT_LIMIT = 16 * 1024
# Base64 and its line breaks expand the combined decoded attachment budget.
MESSAGE_LIMIT = 160 * 1024 * 1024
INLINE_IMAGE_LIMIT = 20 * 1024
CID_REFERENCE = re.compile(r"""cid:([^"'<>\s)]+)""", re.I)
MEDIA_TYPE = re.compile(r"[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+")
ATTACHED_MAIL_POLICY = policy.SMTP.clone(refold_source='none')
INTERNATIONAL_MAIL_POLICY = policy.SMTPUTF8.clone(refold_source='none')
ATTACHED_EMAIL_TYPES = {'message/rfc822', 'message/global'}
ENCODED_GLOBAL_TRANSFERS = {'base64', 'quoted-printable'}
IDLE_SECONDS = 12
BINDING_RETRY_MAX_SECONDS = 30
RETRY_SECONDS = 3
RETRY_MAX_SECONDS = 60
CLI_TEMPORARY_FAILURE = 75
HEADER_BREAKS = str.maketrans({character: ' ' for character in '\r\n\v\f\x85\u2028\u2029'})
HEADER_LIMIT = 64 * 1024
CURSOR_LIMIT = 128 * 1024
GMAIL_HOSTS = {'imap.gmail.com', 'imap.googlemail.com'}
AUTH_TOKEN = re.compile(r'"(?:\\.|[^"\\])*"|\((?:\\.|[^()\\])*\)|[^;()"]+|;')
AUTH_METHOD = re.compile(r'([a-z0-9_-]+)(?:/[0-9]+)?\s*=\s*([a-z0-9_-]+)(.*)', re.I)
AUTH_PROPERTY = re.compile(r'\s+([a-z][a-z0-9_.-]*)\s*=\s*("(?:\\.|[^"\\])*"|[^\s"]+)', re.I)
QUOTED_MAIL = re.compile(r'^(?:>|On .+ wrote:|From:|Begin forwarded message:|[- ]*(?:Original|Forwarded) Message[- :]*$)', re.I)
REUSED_SUBJECT = re.compile(r'^\s*(?:re|fw|fwd)\s*:', re.I)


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


def read_private(path, limit=8192, *, mode=None):
    require_private(path.parent, directory=True)
    require_private(path)
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, encoding='utf-8') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise SetupError(f'{path.name} must be an owner-only regular file.')
        if mode is not None and stat.S_IMODE(info.st_mode) != mode:
            raise SetupError(f'{path.name} must have mode {mode:04o}.')
        text = stream.read(limit + 1)
        if len(text) > limit:
            raise SetupError(f'{path.name} exceeds its size limit.')
        return text


def read_password(path):
    try:
        password = ''.join(read_private(path).split())
    except UnicodeError:
        raise SetupError('The app-password file must be UTF-8 text.') from None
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


class WatcherStatus:
    def __init__(self, path, profile=None):
        self.path = path
        self.started_ms = time.time_ns() // 1_000_000
        self.state = self.scope = None
        self.reason = self.retry_seconds = None
        self.profile_identity = None
        if profile is not None:
            try:
                require_private(profile)
                info = profile.lstat()
                identity = [str(profile), info.st_dev, info.st_ino, info.st_mtime_ns, info.st_ctime_ns]
                self.profile_identity = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
            except (SetupError, OSError):
                pass
        self.since_ms = self.started_ms
        try:
            prior = json.loads(read_private(path))
        except (SetupError, OSError, ValueError):
            prior = {}
        if not isinstance(prior, dict):
            prior = {}
        prior_scope = {key: prior.get(key) for key in ('instance_id', 'db_path')}
        self.prior_scope = prior_scope if all(isinstance(value, str) for value in prior_scope.values()) else None
        if self.profile_identity is not None and prior.get('profile_identity') == self.profile_identity:
            self.scope = self.prior_scope
        posted = prior.get('last_email_posted_ms')
        self.last_email_posted_ms = posted if type(posted) is int and posted >= 0 else None
        if self.prior_scope is not None and self.scope is None:
            self.last_email_posted_ms = None

    def bind(self, scope):
        if self.prior_scope is not None and self.prior_scope != scope:
            self.last_email_posted_ms = None
        self.scope = scope

    def record(self, state, *, reason=None, retry_seconds=None):
        if state != self.state:
            self.state = state
            self.since_ms = time.time_ns() // 1_000_000
        self.reason, self.retry_seconds = reason, retry_seconds
        payload = dict(state=state, started_ms=self.started_ms, since_ms=self.since_ms,
                       last_email_posted_ms=self.last_email_posted_ms, reason=reason, retry_seconds=retry_seconds)
        if self.scope is not None:
            payload.update(self.scope, profile_identity=self.profile_identity)
        write_atomic(self.path, json.dumps(payload).encode())

    def posted(self):
        self.last_email_posted_ms = time.time_ns() // 1_000_000
        self.record(self.state or 'watching', reason=self.reason, retry_seconds=self.retry_seconds)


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


def bounded_header(value, limit):
    return bounded(value.translate(HEADER_BREAKS), limit)


def approved_senders(path):
    addresses = {normalized_address(line.strip()) for line in read_private(path, mode=0o600).splitlines() if line.strip()}
    if not addresses or None in addresses:
        raise SetupError('approved-senders must contain one approved address per line.')
    fingerprint = hashlib.sha256(('gmail-sender-policy-v1\n' + '\n'.join(sorted(addresses))).encode()).hexdigest()
    return addresses, fingerprint


def authentication_results(value):
    # Read literal provider syntax. Comments and quoted strings cannot begin a method.
    value = re.sub(r'\r?\n[ \t]+', ' ', value)
    if not value.isascii() or '\r' in value or '\n' in value:
        return []
    clauses = ['']
    end = 0
    for token in AUTH_TOKEN.finditer(value):
        if token.start() != end:
            return []
        end = token.end()
        part = token.group()
        if part == ';':
            clauses.append('')
        else:
            clauses[-1] += ' ' if part.startswith('(') else part
    if end != len(value) or not re.fullmatch(r'mx\.google\.com(?:[ \t]+[0-9]+)?', clauses[0].strip(), re.I):
        return []
    results = []
    for clause in clauses[1:]:
        clause = clause.strip()
        method = AUTH_METHOD.fullmatch(clause)
        if method is None:
            if re.match(r'^(dmarc|spf|dkim)\b', clause, re.I):
                return []
            continue
        name, outcome, remainder = method.groups()
        properties = {}
        while remainder.strip():
            prop = AUTH_PROPERTY.match(remainder)
            if prop is None or prop[1].lower() in properties:
                break
            key, item = prop.groups()
            properties[key.lower()] = item.strip('"')
            remainder = remainder[prop.end():]
        if remainder.strip():
            if name.lower() in ('dmarc', 'spf', 'dkim'):
                return []
            continue
        results.append((name.lower(), outcome.lower(), properties))
    return results


def sender_envelope(raw):
    boundary = re.search(rb'\r?\n\r?\n', raw[:HEADER_LIMIT])
    if boundary is None:
        return None, []
    header = BytesHeaderParser(policy=policy.default).parsebytes(raw[:boundary.end()])
    # The headers-only parser reports absent MIME parts for multipart messages.
    if any(not isinstance(defect, MultipartInvariantViolationDefect) for defect in header.defects):
        return None, []
    auth = next((value for field, value in header.raw_items() if field.lower() == 'authentication-results'), '')
    fields = header.get_all('From', [])
    addresses = fields[0].addresses if len(fields) == 1 and not fields[0].defects else ()
    address = addresses[0].addr_spec if len(addresses) == 1 else None
    sender = normalized_address(address) if address else None
    return sender, authentication_results(auth)


def sender_admission(sender, results, approved):
    dmarc_checks = []
    recognized_forwarding = False
    approved_forwarding = False
    for method, outcome, facts in results:
        if method == 'dmarc':
            dmarc_checks.append(outcome == 'pass' and sender in approved
                                and facts.get('header.from', '').lower() == sender.rsplit('@', 1)[1])
        if method in ('spf', 'dkim'):
            envelope = facts.get('smtp.mailfrom', '')
            if envelope.startswith('<') and envelope.endswith('>'):
                envelope = envelope[1:-1]
            forwarded = normalized_address(envelope)
            if forwarded is not None:
                local, domain = forwarded.rsplit('@', 1)
                account, marker, destination = local.partition('+caf_=')
                if domain == 'gmail.com' and account and marker and destination:
                    recognized_forwarding = True
                    approved_forwarding |= outcome == 'pass' and f'{account}@gmail.com' in approved
    domain_aligned = dmarc_checks == [True]
    if recognized_forwarding:
        if domain_aligned or approved_forwarding:
            return dict(admission_path='forwarded', approved_from=None), domain_aligned
    elif domain_aligned:
        return dict(admission_path='dmarc_allowlist', approved_from=sender), True
    return None, False


def held_notice(sender):
    label = sender[:80] if sender else 'an unavailable address'
    return f'Held: an email from {label}, not from an approved sender.'


class MailHTML(HTMLParser):
    def __init__(self):
        super().__init__()
        self.words = []
        self.ignored = None

    def handle_starttag(self, tag, attrs):
        if self.ignored is None and tag in ('style', 'script', 'head'):
            self.ignored = tag
        elif self.ignored is None:
            attrs = dict(attrs)
            if (tag == 'blockquote' or set((attrs.get('class') or '').split()) & {'gmail_quote', 'yahoo_quoted'}
                    or attrs.get('id') == 'divRplyFwdMsg'):
                self.words.append('\n> ')
            elif tag in ('br', 'p', 'div', 'li', 'tr'):
                self.words.append('\n')

    def handle_endtag(self, tag):
        if self.ignored == tag:
            self.ignored = None

    def handle_data(self, text):
        if self.ignored is None:
            self.words.append(text)


def body_text(part):
    decoded = True
    try:
        text = str(part.get_content(errors='strict'))
    except (LookupError, ValueError):
        decoded = False
        try:
            text = str(part.get_content(errors='replace'))
        except (LookupError, ValueError):
            text = (part.get_payload(decode=True) or b'').decode('utf-8', 'replace')
    complete = decoded and not part.defects
    if part.get_content_subtype() != 'html':
        return text, complete
    source = bounded(text, 4 * TEXT_LIMIT)
    plain = MailHTML()
    plain.feed(source)
    plain.close()
    return ''.join(plain.words).strip(), complete and source == text


def note_before_quote(text):
    text = text.strip()
    authored = []
    for line in text[:REQUEST_NOTE_LIMIT + 1].splitlines():
        if QUOTED_MAIL.match(line.lstrip()):
            return '\n'.join(authored).strip(), True
        authored.append(line)
    return text, False


def request_candidate(message, part, text):
    if (message.defects or message.get_content_type() == 'multipart/report'
            or message.get('List-Id') is not None
            or any(str(value).strip().lower() != 'no' for value in message.get_all('Auto-Submitted', ()))):
        return None
    subjects = message.get_all('Subject', ())
    subject = str(subjects[0]).translate(HEADER_BREAKS) if len(subjects) == 1 and not subjects[0].defects else ''
    reply = REUSED_SUBJECT.match(subject) or 'In-Reply-To' in message or 'References' in message
    if reply:
        subject = ''
    note, quoted = note_before_quote(text)
    if quoted:
        subject = ''
    elif reply:
        return None
    if part is not None and part.get_content_subtype() == 'plain':
        alternative = message.get_body(preferencelist=('html',))
        if alternative is not None:
            alternate_text, complete = body_text(alternative)
            if not complete:
                return None
            alternate_note, alternate_quoted = note_before_quote(alternate_text)
            if (alternate_quoted and not quoted) or alternate_note.split() != note.split():
                return None
    if len(subject) > REQUEST_SUBJECT_LIMIT or len(note) > REQUEST_NOTE_LIMIT:
        return None
    return dict(subject=subject, note=note) if subject.strip() or note else None


class MailAttachment(NamedTuple):
    name: str
    content_type: str
    data: bytes


class WatchedEmail(EmailMessage):
    def get_content_maintype(self):
        maintype, subtype = self.get_content_type().split('/', 1)
        if maintype == 'message' and subtype == 'global':
            encoding = str(self.get('Content-Transfer-Encoding', '')).strip().lower()
            if encoding in ENCODED_GLOBAL_TRANSFERS:
                # Keep the encoded bytes in a leaf for the MIME transfer decoder.
                # The default parser tries to read them as nested message headers.
                return 'application'
        return maintype


WATCHED_MAIL_POLICY = policy.default.clone(message_factory=WatchedEmail)


def attachment_parts(part):
    name = part.get_filename()
    content_type = part.get_content_type()
    attached_email = content_type in ATTACHED_EMAIL_TYPES
    inline_image = content_type.startswith('image/') and part.get('Content-ID') is not None
    if attached_email or name or part.get_content_disposition() == 'attachment' or inline_image:
        # A display name is data. It never becomes a filesystem path.
        fallback_name = 'forwarded email.eml' if attached_email else 'attachment'
        name = bounded_header(name or fallback_name, 256).replace('\x00', ' ')
        yield part, name
        if attached_email:
            # Files inside the attached email belong to that file.
            return
    for child in part.iter_parts():
        yield from attachment_parts(child)


def attachment_data(part, content_type):
    if content_type not in ATTACHED_EMAIL_TYPES:
        return part.get_payload(decode=True)
    encoding = str(part.get('Content-Transfer-Encoding', '7bit')).strip().lower()
    if content_type == 'message/global' and encoding in ENCODED_GLOBAL_TRANSFERS:
        return part.get_payload(decode=True)
    if encoding not in {'7bit', '8bit', 'binary'}:
        return None
    # The parser represents a directly embedded email as one nested Message.
    payload = part.get_payload()
    if not isinstance(payload, list) or len(payload) != 1 or not isinstance(payload[0], Message):
        return None
    try:
        output_policy = INTERNATIONAL_MAIL_POLICY if content_type == 'message/global' else ATTACHED_MAIL_POLICY
        return payload[0].as_bytes(policy=output_policy)
    except (ValueError, TypeError):
        return None


def referenced_images(message):
    html = message.get_body(preferencelist=('html',))
    if html is None:
        return set()
    try:
        return {unquote(match[1]) for match in CID_REFERENCE.finditer(html.get_content(errors='replace'))}
    except (LookupError, ValueError):
        return set()


def collect_attachments(message, *, truncated, approved):
    labels, files = [], []
    total = 0
    total_reached = False
    inline_ids = referenced_images(message) if approved and not truncated else set()
    for part, name in attachment_parts(message):
        content_type = part.get_content_type()
        reason = None
        if not approved:
            reason = 'sender not approved'
        elif truncated:
            reason = 'email exceeded the preview limit'
        else:
            data = attachment_data(part, content_type)
            cid = str(part.get('Content-ID', '')).strip().removeprefix('<').removesuffix('>')
            if data is None or any(isinstance(defect, (InvalidBase64CharactersDefect, InvalidBase64LengthDefect))
                                   for defect in part.defects):
                reason = 'unreadable attachment'
            elif content_type.startswith('image/') and len(data) < INLINE_IMAGE_LIMIT and cid in inline_ids:
                continue
            elif len(data) > ATTACHMENT_BYTES:
                reason = 'over 25 MB'
            elif total_reached or total + len(data) > EMAIL_ATTACHMENT_BYTES:
                total_reached = True
                reason = 'over 100 MB total'
            elif len(files) >= ATTACHMENT_COUNT:
                reason = 'too many attachments to record'
            else:
                if len(content_type) > 127 or not MEDIA_TYPE.fullmatch(content_type):
                    content_type = 'application/octet-stream'
                try:
                    _verified_inline(content_type, data)
                except Refusal:
                    # A bad declared image must not block every later UID.
                    reason = 'unreadable attachment'
                else:
                    files.append(MailAttachment(name, content_type, data))
                    total += len(data)
        labels.append(name if reason is None else f'{name} (Not attached: {reason})')
    return labels, files


def mail_fence(content):
    # Both filenames and body words remain data, even with Markdown fences.
    fences = (mark * max(3, 1 + max((len(run) for run in re.findall(mark + '+', content)), default=0))
              for mark in ('~', '`'))
    fence = min(fences, key=len)
    return f'{fence}text\n{content}\n{fence}\n'


def held_attachment_notice(sender, raw):
    body = held_notice(sender)
    try:
        message = BytesParser(policy=WATCHED_MAIL_POLICY).parsebytes(raw)
        names, _ = collect_attachments(message, truncated=False, approved=False)
    except Exception:
        # The held message has no other text on display, even on malformed mail.
        return body
    return body + '\n\n' + mail_fence('Attachments: ' + bounded(', '.join(names), 4096)) if names else body


def message_preview(raw, *, permit_request=False, permit_attachments=True):
    message = BytesParser(policy=WATCHED_MAIL_POLICY).parsebytes(raw)
    lines = [f'{header}: {bounded_header(str(message.get(header, "")), 512)}' for header in ('From', 'Subject', 'Date')]
    truncated = len(raw) >= MESSAGE_LIMIT
    attachment_names, attachments = collect_attachments(message, truncated=truncated, approved=permit_attachments)
    if attachment_names:
        lines.append('Attachments: ' + bounded(', '.join(attachment_names), 4096))
    if any(part.defects for part in message.walk()):
        lines.append('[Email has MIME formatting defects.]')
    part = message.get_body(preferencelist=('plain', 'html'))
    text = ''
    if part is not None:
        text, decoded = body_text(part)
        permit_request = permit_request and decoded
    lines.extend(('', bounded(text, TEXT_LIMIT)))
    if truncated:
        lines.append('[Email exceeded the preview limit.]')
    body = 'Forwarded email\n\n' + mail_fence('\n'.join(lines))
    request = request_candidate(message, part, text) if permit_request and not truncated else None
    return body, request, attachments


class Publisher:
    def __init__(self, cli, profile, outbox, topic, recipient, *, status=None):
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
            if status is not None and status.scope is not None:
                status.record('retrying', reason='CoreBindingUnavailable', retry_seconds=delay)
            print('Core is temporarily unavailable. Retrying the mail actor binding.', file=sys.stderr, flush=True)
            time.sleep(delay)
            delay = min(delay * 2, BINDING_RETRY_MAX_SECONDS)
        binding = self.response(completed).get('binding') if completed.returncode == 0 else None
        if not isinstance(binding, dict) or binding.get('actor_id') != WATCHER or not binding.get('instance_id'):
            raise SetupError('Use a dedicated mail actor profile for this watcher.')
        self.profile, self.binding = profile, binding
        self.instance = binding['instance_id']
        self.status_scope = {'instance_id': self.instance, 'db_path': binding.get('db_path')}

    def call(self, arguments, body=None):
        try:
            return subprocess.run(self.command + arguments, input=body, text=True, encoding='utf-8',
                                  capture_output=True, timeout=12, check=False)
        except subprocess.TimeoutExpired:
            raise DeliveryUnavailable('Mail delivery has no receipt yet.') from None

    @staticmethod
    def response(completed, operation=None):
        for line in completed.stdout.splitlines():
            try:
                response = json.loads(line)
            except ValueError:
                continue
            if isinstance(response, dict) and (operation is None or response.get('operation_id') == operation):
                return response
        return {}

    def attachments(self, operation, files):
        """Publish through Core's normal media intent and verified byte stream."""
        try:
            profile = load_profile(self.profile)
            verified = {'actor_id': profile.actor_id, 'instance_id': profile.instance_id,
                        'db_path': str(profile.db_path), 'authority_id': profile.authority_id,
                        'authority_epoch': profile.authority_epoch}
            if verified != self.binding:
                raise SetupError('The mail actor binding changed. Keep its cursor for operator recovery.')
            store = profile.store()
            authority = {field: verified[field] for field in ('authority_id', 'authority_epoch')}
            refs = []
            for index, file in enumerate(files):
                # An interrupted upload must replay the same media identity,
                # declaration and publish operation before the message is saved.
                key = hashlib.sha256(f'{operation}\n{index}'.encode()).hexdigest()
                target = {'media_id': 'media-' + key[:32]}
                common = dict(v=1, instance_id=self.instance, target=target)
                publication = 'mail-media-publish-' + key
                begin = dict(common, kind='media.begin', operation_id='mail-media-begin-' + key,
                             expected={'authority': authority, 'media_revision': 0},
                             args={'name': file.name, 'content_type': file.content_type, 'size_bytes': len(file.data),
                                   'sha256': hashlib.sha256(file.data).hexdigest(), 'publish_operation_id': publication})
                if store.command(WATCHER, begin).get('status') != 'committed':
                    raise DeliveryUnavailable('Mail attachment intent has no confirmed outcome.')
                publish = dict(common, kind='media.publish', operation_id=publication,
                               expected={'authority': authority, 'media_revision': 1}, args={})
                receipt = store.publish_media(WATCHER, publish, io.BytesIO(file.data))
                if receipt.get('status') != 'committed':
                    raise DeliveryUnavailable('Mail attachment upload has no confirmed outcome.')
                refs.append({'id': target['media_id']})
            return refs
        except ProfileError as error:
            if not error.retryable:
                raise SetupError('The mail actor profile cannot be confirmed. Keep its cursor for operator recovery.') from None
            raise DeliveryUnavailable('The mail actor binding is temporarily unavailable.') from None
        except (StoreError, OSError):
            raise DeliveryUnavailable('Mail attachment upload has no confirmed outcome.') from None

    def __call__(self, operation, body, mail_delivery=None, *, attachments=None):
        saved = self.outbox / f'{operation}.request.json'
        arguments = ['--json', '--outbox', str(self.outbox)]
        if saved.exists():
            completed = self.call(arguments + ['retry', operation])
        else:
            post = ['post', self.topic, '--tells', self.recipient,
                    '--divergence-reason', 'The mailbox watcher publishes an automatic Mail update.']
            if mail_delivery is not None:
                post.append('--mail-delivery')
                payload = dict(body=body, mail_delivery=mail_delivery)
                if attachments:
                    payload['attachments'] = attachments
                body = json.dumps(payload)
            completed = self.call(arguments + post + ['--operation', operation, '-'], body)
        receipt = self.response(completed, operation)
        result = receipt.get('result')
        if (receipt.get('status') == 'committed' and receipt.get('recorded')
                and isinstance(result, dict) and result.get('message_id')):
            return
        # Preserve the pending UID and operation on a refused or unconfirmed post.
        raise DeliveryUnavailable('Mail delivery has no receipt yet.')

    def already_posted(self, operation):
        try:
            (self.outbox / f'{operation}.request.json').lstat()
        except FileNotFoundError:
            return False
        completed = self.call(['--json', '--outbox', str(self.outbox), 'reconcile', operation])
        response = self.response(completed, operation)
        receipt = response.get('result')
        if completed.returncode == 0 and isinstance(receipt, dict):
            state = response.get('recovery_state')
            if state == 'pending_intent' and receipt.get('recorded') is False:
                return False
            if state in ('terminal', 'committed_unseen') and receipt.get('recorded') is True:
                if receipt.get('status') == 'rejected':
                    return False
                result = receipt.get('result')
                if receipt.get('status') == 'committed' and isinstance(result, dict) and result.get('message_id'):
                    return True
        raise DeliveryUnavailable('The earlier mail delivery has no confirmed outcome.')


def save_cursor(state_path, cursor):
    write_atomic(state_path, json.dumps(cursor, ensure_ascii=False).encode())


def catch_up(mailbox, state_path, identity, publish):
    validity = mailbox.uid_validity()
    if state_path.exists():
        try:
            saved = json.loads(read_private(state_path, limit=CURSOR_LIMIT))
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


def deliver_pending(state_path, saved, prefix, publish, fingerprint, status=None):
    pending = saved.get('pending')
    if pending is None:
        return
    uid = pending['uid']
    operation = f'{prefix}-{uid}'
    kind = pending.get('kind')
    if kind in ('held', 'approval-held'):
        publish(operation + ('-approval-held' if kind == 'approval-held' else ''), pending['body'])
    elif kind == 'preview' and pending.get('approval') == fingerprint:
        delivery = pending.get('mail_delivery')
        if delivery is None:
            publish(operation, pending['body'])
        elif pending.get('attachments'):
            publish(operation, pending['body'], delivery, attachments=pending['attachments'])
        else:
            publish(operation, pending['body'], delivery)
        if status is not None:
            status.posted()
    elif publish.already_posted(operation):
        if status is not None:
            status.posted()
    else:
        # Leave the earlier request intact. Only this separate, content-free
        # notice can be retried after the earlier policy expires.
        body = held_notice(None)
        saved['pending'] = dict(uid=uid, body=body, kind='approval-held')
        save_cursor(state_path, saved)
        publish(operation + '-approval-held', body)
    saved['uid'] = uid
    del saved['pending']
    save_cursor(state_path, saved)


def deliver_new(mailbox, state_path, saved, prefix, publish, approval, status=None):
    approved, fingerprint = approval
    deliver_pending(state_path, saved, prefix, publish, fingerprint, status)
    for uid in mailbox.uids(after=saved['uid']):
        raw = mailbox.fetch_message(uid)
        if raw is not None:
            try:
                sender, results = sender_envelope(raw)
            except Exception:
                # Header parser errors can contain unapproved mail.
                sender, results = None, []
            delivery, permit_attachments = sender_admission(sender, results, approved)
            if delivery is not None:
                files = []
                try:
                    body, request, files = message_preview(
                        raw, permit_request=delivery['admission_path'] == 'dmarc_allowlist',
                        permit_attachments=permit_attachments,
                    )
                    if request is not None:
                        delivery['request'] = request
                except Exception as error:
                    body = f'Email UID {uid} could not be read ({type(error).__name__}).'
                pending = dict(uid=uid, body=body, kind='preview', approval=fingerprint, mail_delivery=delivery)
                if files:
                    pending['attachments'] = publish.attachments(f'{prefix}-{uid}', files)
            else:
                pending = dict(uid=uid, body=held_attachment_notice(sender, raw), kind='held')
            saved['pending'] = pending
            save_cursor(state_path, saved)
            deliver_pending(state_path, saved, prefix, publish, fingerprint, status)
        else:
            saved['uid'] = uid
            save_cursor(state_path, saved)


def watcher_identity(args, publish):
    identity = f'{publish.instance}\n{args.topic}\n{args.recipient}\n{args.host}\n{args.account}'
    return hashlib.sha256(identity.encode()).hexdigest()[:24]


def watch(args, publish, password, approval, status=None):
    state_path = args.state_dir / 'inbox-cursor.json'
    identity = watcher_identity(args, publish)
    context = ssl.create_default_context()
    delay = RETRY_SECONDS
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
                    deliver_new(mailbox, state_path, saved, prefix, publish, approval, status)
                    mailbox.wait_for_change()
                    if status is not None and status.state != 'watching':
                        status.record('watching')
                    delay = RETRY_SECONDS
        except (OSError, imaplib.IMAP4.abort, DeliveryUnavailable) as error:
            if status is not None:
                status.record('retrying', reason=type(error).__name__, retry_seconds=delay)
            print('Mail watcher lost its mailbox connection or delivery receipt. Retrying from the saved cursor.', file=sys.stderr, flush=True)
            time.sleep(delay)
            delay = min(delay * 2, RETRY_MAX_SECONDS)


def stop_watcher(status, reason):
    status.record('stopped', reason=reason)
    print(reason, file=sys.stderr)
    return 0


def run_watcher(args):
    status_path = args.state_dir / 'status.json'
    status = WatcherStatus(status_path, getattr(args, 'mail_profile', None))
    unusable_lock = 'The mailbox cursor lock cannot be used.'
    try:
        lock = os.open(args.state_dir / 'watcher.lock',
                       os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    except OSError:
        return stop_watcher(status, unusable_lock)
    with os.fdopen(lock, 'rb') as stream:
        try:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SetupError('Another mail watcher already holds the inbox cursor.') from None
        except OSError:
            return stop_watcher(status, unusable_lock)
        try:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise SetupError(unusable_lock)
            status.record('starting')
            if args.host.lower() not in GMAIL_HOSTS:
                raise SetupError('Use a Gmail IMAP host for approved-sender authentication.')
            password = read_password(args.password_file)
            outbox = args.state_dir / 'outbox'
            outbox.mkdir(mode=0o700, exist_ok=True)
            require_private(outbox, directory=True)
            publish = Publisher(args.cli, args.mail_profile, outbox, args.topic, args.recipient, status=status)
            if status.scope != publish.status_scope or status.state != 'retrying':
                status.bind(publish.status_scope)
                status.record('starting')
            try:
                approval = approved_senders(args.state_dir / 'approved-senders')
            except (SetupError, OSError, UnicodeError):
                # The durable operation gives the recipient one setup notice.
                operation = f'mail-{watcher_identity(args, publish)}-approved-senders-unavailable'
                publish(operation, 'Mail held in Gmail. The private approved-senders list is unavailable.')
                raise SetupError('The private approved-senders list is unavailable.') from None
            watch(args, publish, password, approval, status)
        except SetupError as error:
            return stop_watcher(status, str(error))
        except Exception as error:
            reason = type(error).__name__
            try:
                status.record('failed', reason=reason)
            except OSError:
                print('Mail watcher could not write its private status.', file=sys.stderr)
            print(f'Mail watcher exited with {reason}.', file=sys.stderr)
            return 1
    return 0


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
                       KeepAlive={'SuccessfulExit': False}, ThrottleInterval=30,
                       StandardErrorPath=str(args.state_dir / 'watcher.log'))
            write_atomic(args.write_launch_agent, plistlib.dumps(job))
            return 0
        return run_watcher(args)
    except (OSError, UnicodeError, SetupError) as error:
        print(str(error) if isinstance(error, SetupError) else 'Mail watcher could not open its required private files.', file=sys.stderr)
        return 2 if args.write_launch_agent else 0


if __name__ == '__main__':
    sys.exit(main())
