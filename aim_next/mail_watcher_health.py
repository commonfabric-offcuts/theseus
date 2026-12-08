from __future__ import annotations

"""A bounded projection of the local mail watcher's private status record."""

import json
import os
from pathlib import Path
import stat


RETRY_RED_MS = 10 * 60_000
REFRESH_MS = 30_000
STATES = {'starting', 'watching', 'retrying', 'stopped', 'failed'}
STOP_REASONS = {
    'Gmail rejected the app password.',
    'The designated mailbox does not advertise IMAP IDLE.',
    'The mailbox refused IMAP IDLE.',
    'Cannot select the designated inbox.',
    'The inbox did not provide a stable UIDVALIDITY.',
    'Mailbox cursor is invalid or UIDVALIDITY changed. Keep its state for operator recovery.',
    'The private approved-senders list is unavailable.',
    'The mailbox cursor lock cannot be used.',
    'Use a Gmail IMAP host for approved-sender authentication.',
    'Missing app-password.',
    'app-password must be an owner-only regular file.',
    'app-password exceeds its size limit.',
    'The app-password file must be UTF-8 text.',
    'The app-password file must contain a 16-character Gmail app password.',
}


def _status():
    directory = Path.home() / '.config' / 'theseus-mail-watcher'
    owner = os.getuid()
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != owner or info.st_mode & 0o077:
        return None
    fd = os.open(directory / 'status.json', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != owner or info.st_mode & 0o077:
            return None
        raw = stream.read(4097)
        return json.loads(raw) if len(raw) <= 4096 else None


def view(db_path, instance_id, now):
    try:
        status = _status()
    except (OSError, ValueError, RecursionError):
        return None
    if not isinstance(status, dict) or status.get('instance_id') != instance_id or status.get('db_path') != str(db_path):
        return None
    state = status.get('state')
    if not isinstance(state, str) or state not in STATES:
        return None
    started, since, posted = (status.get(name) for name in ('started_ms', 'since_ms', 'last_email_posted_ms'))
    if not (type(started) is int and type(since) is int and 0 <= started <= since <= now):
        return None
    retry_remaining = since + RETRY_RED_MS - now
    answer = {
        'state': state, 'started_ms': started, 'since_ms': since,
        'last_email_posted_ms': posted if type(posted) is int and 0 <= posted <= now else None,
        'red': state in {'stopped', 'failed'} or (state == 'retrying' and retry_remaining <= 0),
        'refresh_in_ms': min(REFRESH_MS, retry_remaining) if state == 'retrying' and retry_remaining > 0 else REFRESH_MS,
    }
    if state == 'stopped':
        reason = status.get('reason')
        answer['reason'] = reason if isinstance(reason, str) and reason in STOP_REASONS else 'The watcher stopped during setup.'
    if state == 'failed':
        answer['reason'] = 'The watcher exited unexpectedly.'
    return answer
