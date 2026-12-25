from __future__ import annotations

"""Bounded wire format and file operations for the two iMessage users."""

import base64
import binascii
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile


RECEIPT_TIMEOUT = 60
FILE_LIMIT = 10_000_000
TOTAL_LIMIT = 20_000_000
# Base64 expansion plus the escaped text, recipients and request metadata.
REQUEST_LIMIT = 4 * ((TOTAL_LIMIT + 2) // 3) + 1024 * 1024
HANDLES = re.compile(r"\+[1-9][0-9]{1,14}|[A-Za-z0-9_+.'%-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")
GROUP = re.compile(r'[a-z][a-z0-9-]{0,47}')
ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,127}')
MAGIC = {'.png': (b'\x89PNG\r\n\x1a\n',), '.gif': (b'GIF87a', b'GIF89a'),
         '.jpg': (b'\xff\xd8\xff',), '.jpeg': (b'\xff\xd8\xff',)}
STATUSES = ('sent', 'refused', 'failed')


class Refused(Exception):
    """Never include request data in a refusal."""


def require(ok):
    if not ok:
        raise Refused()


def key_for(request_id):
    require(isinstance(request_id, str) and ID.fullmatch(request_id))
    return hashlib.sha256(request_id.encode('ascii')).hexdigest()


def check_handles(recipients):
    require(isinstance(recipients, list) and 1 <= len(recipients) <= 100)
    require(all(isinstance(r, str) and len(r) <= 254 and HANDLES.fullmatch(r) for r in recipients))
    require(len({r.lower() for r in recipients}) == len(recipients))


def scheduled_request(run, request):
    return (isinstance(run, str) and re.fullmatch(r'm-[0-9a-f]{32}', run)
            and isinstance(request, dict) and ('group' in request or
            isinstance(request.get('recipients'), list) and len(request['recipients']) == 1))


def fields(request, *, allow_group=False):
    require(isinstance(request, dict) and {'id', 'text'} <= request.keys()
            and not request.keys() - {'id', 'recipients', 'group', 'text', 'attachments'})
    require(('group' in request) != ('recipients' in request))
    if 'group' in request:
        require(allow_group and isinstance(request['group'], str) and GROUP.fullmatch(request['group']))
    else:
        check_handles(request['recipients'])
    key = key_for(request['id'])
    text = request['text']
    require(isinstance(text, str) and text.strip() and '\0' not in text and len(text.encode('utf-8')) <= 65536)
    attachments = request.get('attachments', [])
    require(isinstance(attachments, list) and len(attachments) <= 3)
    return key


def read_file(path, limit, *, private=False, parent=None):
    """Use the same descriptor for type, size, ownership and contents."""
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY
    with os.fdopen(os.open(path, flags, dir_fd=parent), 'rb') as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_size <= limit)
        if private:
            require(info.st_uid == os.geteuid() and not info.st_mode & 0o077)
        data = stream.read(limit + 1)
        require(len(data) == info.st_size)
        return data


def local_image(name, remaining):
    require(isinstance(name, str) and name.startswith('/') and '\0' not in name)
    path = Path(name)
    suffix = path.suffix.lower()
    require(path.name and (not suffix or suffix in MAGIC) and '..' not in path.parts)
    parents = path.parts[1:-1]
    # Map only the two macOS system aliases. Never resolve user symlinks.
    if sys.platform == 'darwin' and parents and parents[0] in ('tmp', 'var'):
        parents = ('private', *parents)
    # Pin each directory as we go. A parent symlink must not bypass the leaf check.
    directory = os.open('/', os.O_RDONLY | os.O_DIRECTORY)
    try:
        for part in parents:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            os.close(directory)
            directory = child
        data = read_file(path.name, min(remaining, FILE_LIMIT), parent=directory)
    finally:
        os.close(directory)
    if not suffix:
        suffix = next((ext for ext, signatures in MAGIC.items() if data.startswith(signatures)), None)
        require(suffix)
    require(data.startswith(MAGIC[suffix]))
    return suffix, data


def pack(request, *, allow_group=False):
    """Copy validated images without exposing names or source paths to the helper."""
    key = fields(request, allow_group=allow_group)
    images, remaining = [], TOTAL_LIMIT
    for name in request.get('attachments', []):
        suffix, data = local_image(name, remaining)
        remaining -= len(data)
        images.append({'suffix': suffix, 'data': base64.b64encode(data).decode('ascii')})
    return key, dict(request, attachments=images)


def unpack(request, key, *, allow_group=False):
    # A helper built for individual delivery still calls the two-argument form.
    require(fields(request, allow_group=allow_group) == key)
    images, remaining = [], TOTAL_LIMIT
    for image in request.get('attachments', []):
        require(isinstance(image, dict) and image.keys() == {'suffix', 'data'})
        suffix, encoded = image['suffix'], image['data']
        require(isinstance(suffix, str) and suffix in MAGIC and isinstance(encoded, str))
        limit = min(remaining, FILE_LIMIT)
        require(len(encoded) <= 4 * ((limit + 2) // 3))
        try:
            data = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            raise Refused() from None
        require(len(data) <= limit and data.startswith(MAGIC[suffix]))
        remaining -= len(data)
        images.append((suffix, data))
    return images


def read_json(path, limit, *, private=False):
    return json.loads(read_file(path, limit, private=private).decode('utf-8'))


def publish(path, record, *, replace=False, private=False):
    """Only complete files become visible. Hard-link creation never replaces a queued ID."""
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(record, stream, ensure_ascii=False, separators=(',', ':'))
            stream.flush()
            if not private:
                os.fchmod(stream.fileno(), 0o640)
            os.fsync(stream.fileno())
        if replace:
            os.replace(tmp, path)
        else:
            os.link(tmp, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        Path(tmp).unlink(missing_ok=True)


def receipt(path, key, *, private=False):
    try:
        record = read_json(path, 1024, private=private)
    except FileNotFoundError:
        return None
    require(isinstance(record, dict) and record.keys() == {'key', 'status'}
            and record['key'] == key and record['status'] in STATUSES)
    return record


def peer_uid(sock):
    """The two local accounts authenticate the socket peer using the kernel."""
    if sys.platform == "darwin":
        import ctypes
        user, group = ctypes.c_uint(), ctypes.c_uint()
        require(ctypes.CDLL(None).getpeereid(sock.fileno(), ctypes.byref(user), ctypes.byref(group)) == 0)
        return user.value
    import socket
    import struct
    return struct.unpack("3i", sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1]
