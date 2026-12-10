"""Disposable copies owned by an Audit seat, bound to one frozen Review."""
from __future__ import annotations

from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile

from . import host_work

TEMP = Path('/private/tmp')
OWNER = '.theseus-audit-copy.json'


def root_for(instance):
    scope = hashlib.sha256(instance.encode()).hexdigest()[:20]
    return TEMP / f'theseus-audit-{os.getuid()}-{scope}'


@contextmanager
def area(instance, *, create=False):
    path = root_for(instance)
    if create:
        path.mkdir(mode=0o700, exist_ok=True)
    try:
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except FileNotFoundError:
        yield None
        return
    try:
        info = os.fstat(fd)
        if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
            raise ValueError('Audit copies need a private directory owned by this user')
        fcntl.flock(fd, fcntl.LOCK_EX)
        if identity(path.lstat()) != identity(info):
            raise ValueError('The Audit copy directory changed')
        yield path
    finally:
        os.close(fd)


def identity(info):
    return [info.st_dev, info.st_ino]


def review(piece):
    stage = piece.get('stage') or {}
    freeze = piece.get('freeze') or {}
    if stage.get('stage_id') != 'review' or not freeze.get('head_commit'):
        return None
    return {'piece': piece['id'], 'topic': piece['topic']['id'], 'round': stage['round'],
            'entered_ms': stage['entered_ms'], 'head': freeze['head_commit']}


def create(instance, actor, board, repository):
    item = board['item']
    current = review(item.get('piece') or {})
    if current is None:
        raise ValueError('The item must have a frozen source in Review')
    with area(instance, create=True) as root:
        folder = Path(tempfile.mkdtemp(prefix='audit-', dir=root))
        try:
            source = folder / 'source'
            source.mkdir()
            with tempfile.TemporaryFile(dir=folder) as payload:
                subprocess.run(['git', '-C', str(repository), 'archive', current['head']],
                               stdout=payload, check=True)
                payload.seek(0)
                subprocess.run(['/usr/bin/tar', '-xf', '-', '-C', str(source)], stdin=payload, check=True)
            with (folder / OWNER).open('x', encoding='utf-8') as receipt:
                json.dump(dict(current, instance=instance, actor=actor, item=item['number'],
                               workspace=board['workspace_id'], identity=identity(folder.lstat())), receipt)
            return source
        except BaseException:
            host_work.remove_owned_scratch(folder)
            raise


def records(root, instance):
    for folder in root.glob('audit-*'):
        try:
            info = folder.lstat()
            if (not stat.S_ISDIR(info.st_mode) or info.st_dev != root.stat().st_dev
                    or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700):
                continue
            fd = os.open(folder / OWNER, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(fd, 'rb') as source:
                if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
                    continue
                saved = json.loads(source.read(4096))
            if saved['instance'] == instance and saved['identity'] == identity(info):
                yield folder, saved
        except (OSError, ValueError, KeyError, TypeError):
            continue


def retire(instance, done, actor=None):
    removed = []
    with area(instance) as root:
        if root is None:
            return removed
        for folder, saved in records(root, instance):
            if (actor is not None and actor != saved.get('actor')) or not done(saved):
                continue
            if not host_work.has_open_files(folder) and saved['identity'] == identity(folder.lstat()):
                host_work.remove_owned_scratch(folder)
                removed.append(str(folder))
    return removed


def departure(view, saved):
    answer = view('pipeline_item', {'workspace_id': saved['workspace'], 'number': saved['item']})
    if answer.get('error') or answer.get('instance_id') != saved['instance']:
        return False
    current = review(answer['item'].get('piece') or {})
    return current is None or any(saved[key] != value for key, value in current.items())


def verdict(topic, body):
    # The same first-line syntax as Core's release audit handoff.
    from .ordinary_landing import audit_decision
    decision = audit_decision(body)
    if not decision:
        return None
    _status, head, round_number, items = decision
    return lambda saved: (saved['topic'], saved['head'], saved['round']) == (topic, head, round_number) and saved['item'] in items


def settled(view, saved):
    if departure(view, saved):
        return True
    args = {'topic_id': saved['topic'], 'direction': 'before', 'limit': 50}
    while True:
        page = view('topic_messages', args)
        if page.get('error') or page.get('instance_id') != saved['instance']:
            return False
        for message in reversed(page['items']):
            sent = message.get('sent_ms')
            if sent is None:
                continue
            if sent < saved['entered_ms']:
                return False
            if (message['author_id'] != saved['actor'] or message.get('whisper')
                    or message.get('withheld') or message.get('intent') == 'ask'):
                continue
            done = verdict(saved['topic'], message['body'])
            if done and done(saved):
                return True
        cursor = page['next_cursor']
        if cursor is None or cursor == args.get('cursor'):
            return False
        args['cursor'] = cursor
