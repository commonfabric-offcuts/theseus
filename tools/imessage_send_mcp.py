#!/usr/bin/python3 -I
from __future__ import annotations

"""Queue an explicitly requested iMessage and wait for its receipt over MCP stdio."""

import argparse
import json
from pathlib import Path
import sys
import time

if __package__:
    from . import imessage_spool as wire
    from .imessage_spool import ID, RECEIPT_TIMEOUT, Refused, fields, pack, publish, receipt
else:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import imessage_spool as wire
    from imessage_spool import ID, RECEIPT_TIMEOUT, Refused, fields, pack, publish, receipt


FRAME_LIMIT = 1024 * 1024
PROTOCOL_VERSIONS = ('2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05')
TOOL = {
    'name': 'send_imessage',
    'description': ('Send an explicitly requested iMessage separately to each approved recipient. '
                    'Use a unique stable ID per send. Never retry an unconfirmed send under another ID.'),
    'inputSchema': {
        'type': 'object',
        'properties': {
            'id': {'type': 'string', 'pattern': '^' + ID.pattern + '$',
                   'description': 'Opaque request ID. Reuse only to retrieve this same operation.'},
            'recipients': {'type': 'array', 'minItems': 1, 'maxItems': 100, 'uniqueItems': True,
                           'items': {'type': 'string', 'description': 'Email or phone number with + and country code.'}},
            'text': {'type': 'string', 'minLength': 1},
            'attachments': {'type': 'array', 'maxItems': 3, 'items': {'type': 'string'},
                            'description': 'Absolute PNG, JPEG or GIF paths, up to 10 MB each and 20 MB total.'},
        },
        'required': ['id', 'recipients', 'text'],
        'additionalProperties': False,
    },
    'annotations': {'readOnlyHint': False, 'destructiveHint': True, 'idempotentHint': True, 'openWorldHint': True},
}
GROUP = getattr(wire, 'GROUP', None)
if GROUP is not None:
    TOOL['description'] = (
        'Send an explicitly requested iMessage. For a shared thread supply only group (approved alias). '
        'For individual messages supply only recipients. Never substitute individual messages for a group. '
        'Use a unique stable ID per send. Never retry an unconfirmed send under another ID.'
    )
    schema = TOOL['inputSchema']
    schema['properties']['group'] = {
        'type': 'string', 'pattern': '^' + GROUP.pattern + '$',
        'description': 'Private alias of an approved three-person chat. Omit recipients.',
    }
    schema['required'] = ['id', 'text']
    schema['oneOf'] = [{'required': ['recipients']}, {'required': ['group']}]

OUTCOMES = {
    'sent': 'sent — Messages accepted the commands. Attachment transfer and device delivery are unverified. Do not resend.',
    'refused': 'refused — Check the ID, recipients or group, text, private approvals and image files.',
    'failed': 'failed — Delivery may be partial or unconfirmed. Check Messages before any further action.',
    'no receipt': 'no receipt — Delivery is unknown. Do not resend. Check the helper and Messages.',
}


def check_receipt(request_id, *, spool):
    """Read the shared result for an existing send. Never queue a request."""
    if not isinstance(request_id, str) or not ID.fullmatch(request_id):
        return 'refused'
    key = wire.key_for(request_id)
    try:
        result = receipt(spool / 'receipts' / (key + '.json'), key)
    except (Refused, ValueError, OSError, RecursionError):
        return 'no receipt'
    return result['status'] if result else 'no receipt'


def send_imessage(arguments, *, spool, timeout=RECEIPT_TIMEOUT, packed=False, before_publish=None):
    wire_options = {'allow_group': True} if GROUP is not None else {}
    try:
        key = fields(arguments, **wire_options)
    except (Refused, ValueError):
        return 'refused'
    result_path = spool / 'receipts' / (key + '.json')
    try:
        previous = receipt(result_path, key)
        if previous is not None:
            return previous['status']
    except (Refused, ValueError, OSError, RecursionError):
        # An unreadable receipt cannot prove that no send took place.
        return 'no receipt'
    try:
        if packed:
            # Private replies pin the exact images before reserving a number.
            # Validate those bytes without reopening mutable source paths.
            wire.unpack(arguments, key, **wire_options)
            request = arguments
        else:
            _, request = pack(arguments, **wire_options)
    except (Refused, ValueError, OSError, RecursionError):
        return 'refused'

    deadline = time.monotonic() + timeout
    envelope = {'expires': time.time() + timeout, 'request': request}
    if before_publish is not None:
        before_publish()
    try:
        try:
            publish(spool / 'requests' / (key + '.json'), envelope)
        except FileExistsError:
            # Another caller already published this ID. Wait on that operation.
            pass
        while True:
            result = receipt(result_path, key)
            if result is not None:
                return result['status']
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return 'no receipt'
            time.sleep(min(remaining, 0.1))
    except (Refused, ValueError, OSError, RecursionError):
        return 'no receipt'


def serve(input_stream, output_stream, send):
    def reply(request_id, **payload):
        output_stream.write(json.dumps({'jsonrpc': '2.0', 'id': request_id, **payload}) + '\n')
        output_stream.flush()

    def error(request_id, code, message):
        reply(request_id, error={'code': code, 'message': message})

    negotiated = initialized = False
    while line := input_stream.readline(FRAME_LIMIT + 1):
        if len(line) > FRAME_LIMIT or not line.endswith(b'\n'):
            error(None, -32700, 'Invalid MCP frame.')
            break
        try:
            request = json.loads(line.decode('utf-8'))
        except (ValueError, RecursionError):
            error(None, -32700, 'Invalid JSON.')
            continue
        if not isinstance(request, dict) or request.get('jsonrpc') != '2.0' or not isinstance(request.get('method'), str):
            error(None, -32600, 'Invalid request.')
            continue
        method, params = request['method'], request.get('params', {})
        if 'id' not in request:
            if method == 'notifications/initialized' and negotiated:
                initialized = True
            continue
        request_id = request['id']
        if type(request_id) not in (str, int):
            error(None, -32600, 'Invalid request ID.')
        elif not isinstance(params, dict):
            error(request_id, -32602, 'Invalid parameters.')
        elif method == 'ping':
            reply(request_id, result={})
        elif method == 'initialize' and not negotiated and isinstance(params.get('protocolVersion'), str):
            version = params['protocolVersion']
            negotiated = True
            reply(request_id, result={
                'protocolVersion': version if version in PROTOCOL_VERSIONS else PROTOCOL_VERSIONS[0],
                'capabilities': {'tools': {}}, 'serverInfo': {'name': 'theseus-imessage-send', 'version': '1.0'}})
        elif not initialized:
            error(request_id, -32002, 'Initialize the iMessage tool first.')
        elif method == 'tools/list':
            reply(request_id, result={'tools': [TOOL]})
        elif method == 'tools/call' and params.get('name') == TOOL['name']:
            status = send(params.get('arguments'))
            reply(request_id, result={'content': [{'type': 'text', 'text': OUTCOMES[status]}],
                                      'isError': status != 'sent'})
        elif method == 'tools/call':
            error(request_id, -32602, 'Unknown iMessage tool.')
        else:
            error(request_id, -32601, 'Method not found.')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--spool', type=Path, required=True)
    args = parser.parse_args(argv)
    if not args.spool.is_absolute():
        parser.error('Use an absolute spool directory.')
    serve(sys.stdin.buffer, sys.stdout, lambda arguments: send_imessage(arguments, spool=args.spool))


if __name__ == '__main__':
    main()
