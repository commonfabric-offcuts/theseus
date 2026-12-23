#!/usr/bin/python3 -I
from __future__ import annotations

"""Send approved-recipient email through a local MCP stdio tool."""

import argparse
from contextlib import suppress
from email import policy
from email.headerregistry import Address
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
import json
import os
from pathlib import Path
import smtplib
import ssl
import stat
import sys
import unicodedata


# Isolated Python does not add the script's directory to the import path.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from mail_watcher import PRIVATE_DIR, SetupError, approved_senders, normalized_address, read_password


GMAIL_HOST = 'smtp.gmail.com'
GMAIL_PORT = 465
SMTP_TIMEOUT = 15
FRAME_LIMIT = 1024 * 1024
MAX_ATTACHMENTS = 3
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_TOTAL_BYTES = 20 * 1024 * 1024
ATTACHMENT_SIGNATURES = (
    (b'\x89PNG\r\n\x1a\n', 'image/png'),
    (b'\xff\xd8\xff', 'image/jpeg'),
    (b'GIF87a', 'image/gif'),
    (b'GIF89a', 'image/gif'),
    (b'%PDF-', 'application/pdf'),
)
ATTACHMENT_SUFFIXES = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.gif': 'image/gif', '.webp': 'image/webp', '.pdf': 'application/pdf',
}
PROTOCOL_VERSIONS = ('2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05')
RECIPIENT_FIELDS = ('to', 'cc', 'bcc')
TOOL = {
    'name': 'send_email',
    'description': 'Send plain-text email with optional images or PDFs when explicitly requested. '
                   'Every To, Cc and Bcc address must be approved.',
    'inputSchema': {
        'type': 'object',
        'properties': {
            **{name: {'type': 'array', 'items': {'type': 'string'}} for name in RECIPIENT_FIELDS},
            'subject': {'type': 'string'},
            'body': {'type': 'string'},
            'attachments': {
                'type': 'array', 'maxItems': MAX_ATTACHMENTS, 'items': {'type': 'string'},
                'description': 'Absolute local paths to PNG, JPEG, GIF, WebP or PDF files. '
                               'Up to 10 MB per file and 20 MB total before encoding.',
            },
        },
        'required': ['to', 'subject', 'body'],
        'additionalProperties': False,
    },
    'annotations': {'readOnlyHint': False, 'destructiveHint': True, 'idempotentHint': False, 'openWorldHint': True},
}


class SendRefused(Exception):
    pass


def approved_recipients(arguments, approved):
    by_case = {}
    for address in approved:
        by_case.setdefault(address.casefold(), []).append(address)
    groups = {}
    for field in RECIPIENT_FIELDS:
        values = arguments.get(field, [])
        if not isinstance(values, list) or any(not isinstance(value, str) for value in values):
            raise SendRefused(f'Use an array of bare addresses for {field.upper()}.')
        addresses = []
        for value in values:
            bare = value.strip(' \t')
            normalized = normalized_address(bare)
            if normalized is None:
                raise SendRefused(f'Use a valid bare address in {field.upper()}.')
            matches = by_case.get(normalized.casefold(), [])
            if not matches:
                raise SendRefused(f'Refused: {bare} is not on the approved list.')
            if normalized not in approved and len(matches) != 1:
                raise SendRefused(f'Refused: use the exact approved spelling for {bare}.')
            # Use the approved spelling for delivery to a case-sensitive inbox.
            addresses.append(normalized if normalized in approved else matches[0])
        groups[field] = tuple(dict.fromkeys(addresses))
    return groups


def attachment_type(path, data):
    if data.startswith(b'RIFF') and data[8:12] == b'WEBP':
        media_type = 'image/webp'
    else:
        media_type = next((kind for magic, kind in ATTACHMENT_SIGNATURES if data.startswith(magic)), None)
    if not media_type:
        raise SendRefused(f'Unsupported attachment {path.name!r}. Use PNG, JPEG, GIF, WebP or PDF.')
    if ATTACHMENT_SUFFIXES.get(path.suffix.lower(), media_type) != media_type:
        raise SendRefused(f'The extension of {path.name!r} does not match its file type.')
    return media_type.split('/')


def open_attachment(path, flags):
    # A FIFO must not block the stdio server before the regular-file check.
    return os.open(path, flags | os.O_NONBLOCK | os.O_NOFOLLOW)


def add_attachments(message, paths):
    if not isinstance(paths, list):
        raise SendRefused('Use an array of absolute paths for attachments.')
    if len(paths) > MAX_ATTACHMENTS:
        extra = paths[MAX_ATTACHMENTS]
        name = f' Extra path {extra!r}.' if isinstance(extra, str) else ''
        raise SendRefused(f'Use at most {MAX_ATTACHMENTS} attachments.{name}')
    total = 0
    for index, value in enumerate(paths, 1):
        if not isinstance(value, str) or not value:
            raise SendRefused(f'Provide a file path for attachment {index}.')
        path = Path(value)
        if not path.is_absolute() or any(unicodedata.category(ch) in ('Cc', 'Cs') for ch in value):
            raise SendRefused(f'Use an absolute path without control characters for {value!r}.')
        try:
            with open(value, 'rb', opener=open_attachment) as stream:
                if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                    raise SendRefused(f'Attachment {value!r} must be a regular file.')
                # Bound the actual read even if the file grows while being read.
                data = stream.read(min(MAX_FILE_BYTES, MAX_TOTAL_BYTES - total) + 1)
        except OSError:
            raise SendRefused(f'Cannot read attachment {value!r}. Use a readable regular file.') from None
        if len(data) > MAX_FILE_BYTES:
            raise SendRefused(f'Attachment {path.name!r} exceeds 10 MB.')
        total += len(data)
        if total > MAX_TOTAL_BYTES:
            raise SendRefused(f'Attachment {path.name!r} takes the total over 20 MB.')
        maintype, subtype = attachment_type(path, data)
        message.add_attachment(data, maintype=maintype, subtype=subtype, filename=path.name)


def submit(account, password, recipients, payload, message_id, smtp_factory):
    smtp = None
    try:
        smtp = smtp_factory(GMAIL_HOST, GMAIL_PORT, timeout=SMTP_TIMEOUT, context=ssl.create_default_context())
        smtp.login(account, password)
        code, _ = smtp.mail(account)
        if code != 250:
            raise SendRefused('Gmail refused the sending account before submission.')
        for address in recipients:
            code, _ = smtp.rcpt(address)
            if code not in (250, 251):
                raise SendRefused('Gmail refused a recipient before submission.')
        try:
            code, _ = smtp.data(payload)
        except smtplib.SMTPDataError:
            raise SendRefused('Gmail refused the message.') from None
        except (smtplib.SMTPException, OSError):
            raise SendRefused(f'Gmail acceptance is unconfirmed for {message_id}. Check Sent before retrying.') from None
        if code != 250:
            raise SendRefused('Gmail refused the message.')
    except (smtplib.SMTPException, OSError):
        # Server text may include addresses or credentials.
        raise SendRefused('Could not connect to or authenticate with Gmail SMTP.') from None
    finally:
        if smtp is not None:
            with suppress(OSError):
                smtp.close()


def send_email(arguments, *, account, state_dir, smtp_factory=smtplib.SMTP_SSL):
    schema = TOOL['inputSchema']
    if not isinstance(arguments, dict) or arguments.keys() - schema['properties'].keys() or \
            not all(name in arguments for name in schema['required']):
        raise SendRefused('Provide To, subject and body, with optional Cc, Bcc and attachments.')
    subject, body = arguments['subject'], arguments['body']
    if not isinstance(subject, str) or not isinstance(body, str) or \
            any(ord(character) < 32 or ord(character) == 127 for character in subject):
        raise SendRefused('Use a single-line subject and a plain-text body.')
    try:
        approved, _ = approved_senders(state_dir / 'approved-senders')
    except (OSError, UnicodeError, SetupError):
        raise SendRefused('The private approved-senders list is unavailable. Ask the operator to check it.') from None
    groups = approved_recipients(arguments, approved)
    recipients = tuple(dict.fromkeys(address for field in RECIPIENT_FIELDS for address in groups[field]))
    if not recipients:
        raise SendRefused('Name at least one recipient.')

    message_id = make_msgid(domain='theseus.local')
    try:
        message = EmailMessage(policy=policy.SMTP)
        message['From'] = Address(addr_spec=account)
        for field in ('to', 'cc'):
            if groups[field]:
                message[field] = tuple(Address(addr_spec=address) for address in groups[field])
        message['Subject'] = subject
        message['Date'] = formatdate(usegmt=True)
        message['Message-ID'] = message_id
        message.set_content(body, cte='quoted-printable')
        add_attachments(message, arguments.get('attachments', []))
        payload = message.as_bytes()
    except (ValueError, UnicodeError):
        raise SendRefused('The email could not be encoded. Check the subject and body.') from None
    try:
        password = read_password(state_dir / 'app-password')
    except (OSError, UnicodeError, SetupError):
        raise SendRefused('The Gmail app-password file is unavailable. Ask the operator to check it.') from None
    submit(account, password, recipients, payload, message_id, smtp_factory)
    return {'message_id': message_id, 'recipient_count': len(recipients)}


def rpc_error(code, message):
    return {'error': {'code': code, 'message': message}}


def tool_result(text, *, failed=False):
    return {'result': {'content': [{'type': 'text', 'text': text}], 'isError': failed}}


def serve(input_stream, output_stream, error_stream, send):
    def reply(request_id, payload):
        output_stream.write(json.dumps({'jsonrpc': '2.0', 'id': request_id, **payload}) + '\n')
        output_stream.flush()

    negotiated = initialized = False
    while line := input_stream.readline(FRAME_LIMIT + 1):
        if len(line) > FRAME_LIMIT or not line.endswith(b'\n'):
            reply(None, rpc_error(-32700, 'Invalid MCP frame.'))
            break
        try:
            request = json.loads(line.decode('utf-8'))
        except (ValueError, RecursionError):
            reply(None, rpc_error(-32700, 'Invalid JSON.'))
            continue
        if not isinstance(request, dict) or request.get('jsonrpc') != '2.0' or not isinstance(request.get('method'), str):
            reply(None, rpc_error(-32600, 'Invalid request.'))
            continue
        method, params = request['method'], request.get('params', {})
        if 'id' not in request:
            if method == 'notifications/initialized' and negotiated:
                initialized = True
            continue
        request_id = request['id']
        if type(request_id) not in (str, int):
            reply(None, rpc_error(-32600, 'Invalid request ID.'))
            continue
        if not isinstance(params, dict):
            response = rpc_error(-32602, 'Invalid parameters.')
        elif method == 'ping':
            response = {'result': {}}
        elif method == 'initialize' and not negotiated and isinstance(params.get('protocolVersion'), str):
            version = params['protocolVersion']
            negotiated = True
            response = {'result': {'protocolVersion': version if version in PROTOCOL_VERSIONS else PROTOCOL_VERSIONS[0],
                                   'capabilities': {'tools': {}},
                                   'serverInfo': {'name': 'theseus-mail-send', 'version': '1.0'}}}
        elif not initialized:
            response = rpc_error(-32002, 'Initialize the mail tool first.')
        elif method == 'tools/list':
            response = {'result': {'tools': [TOOL]}}
        elif method == 'tools/call' and params.get('name') == TOOL['name']:
            try:
                receipt = send(params.get('arguments'))
            except SendRefused as error:
                response = tool_result(str(error), failed=True)
            else:
                with suppress(OSError):
                    print(json.dumps(receipt), file=error_stream, flush=True)
                response = tool_result(f"Gmail accepted the email. Message-ID {receipt['message_id']}.")
        elif method == 'tools/call':
            response = rpc_error(-32602, 'Unknown mail tool.')
        else:
            response = rpc_error(-32601, 'Method not found.')
        reply(request_id, response)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--account', required=True)
    parser.add_argument('--state-dir', type=Path, default=PRIVATE_DIR)
    args = parser.parse_args(argv)
    account = normalized_address(args.account)
    if account is None or not args.state_dir.is_absolute():
        parser.error('Use a bare Gmail account and an absolute private state directory.')
    serve(sys.stdin.buffer, sys.stdout, sys.stderr,
          lambda arguments: send_email(arguments, account=account, state_dir=args.state_dir))


if __name__ == '__main__':
    main()
