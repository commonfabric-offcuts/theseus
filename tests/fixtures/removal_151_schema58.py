from __future__ import annotations

"""Seed/read only a disposable fixture using archived approved625/schema58 code."""

import json
from pathlib import Path
import sys

source, root, mode = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), sys.argv[3]
assert sys.flags.isolated and sys.pycache_prefix and sys.version_info[:2] == (3, 9)
assert root.is_dir() and root.name.startswith('fixture-')
sys.path.insert(0, str(Path(__file__).resolve().parent))
from archived_sqlite import sqlite3
sys.path.pop(0)
sys.path[:0] = [str(source), str(source / 'tests')]
from aim_next import Store, initialize
from aim_next.store import SCHEMA_VERSION, StoreOpenError
from reader_fixture import ReaderCase

assert SCHEMA_VERSION == '58', SCHEMA_VERSION
assert Path(sys.modules['aim_next'].__file__).resolve().is_relative_to(source)
case = ReaderCase()
case.path = root / 'instance.sqlite3'
if mode == 'seed':
    case.binding = initialize(case.path, 'test-instance', [
        {'id': 'owner', 'kind': 'human'}, {'id': 'agent-a', 'kind': 'agent'},
        {'id': 'agent-b', 'kind': 'agent'}], authority_path=root / 'control' / 'authority.json')['binding']
else:
    case.binding = json.loads((root / 'seed.json').read_text())['binding']
case.pin = {key: case.binding[key] for key in ('authority_id', 'authority_epoch')}
if mode == 'newer':
    try:
        Store(case.path, 'test-instance', expected_binding=case.binding)
    except StoreOpenError as error:
        assert error.code == 'SCHEMA_MISMATCH'
        print(json.dumps(dict(mode=mode, cache=sys.pycache_prefix, error=error.code)))
        sys.exit(0)
    raise AssertionError('Actual162/schema56 source admitted schema59')
case.store = Store(case.path, 'test-instance', expected_binding=case.binding)
case.serial = 0
if mode == 'seed':
    opening = case.create_topic()['id']
    case.store.view('agent-a', 'source', {'source_ref': {'kind': 'message', 'id': opening}})
    items = case.store.view('agent-a', 'deliveries', {'limit': 100})['items']
    case.committed(case.command('delivery.ack', target={'delivery_id': items[0]['id']}, actor='agent-a'))
    case.committed(case.command('message.edit', {'body': 'Original message, edited'}, target={'message_id': opening}, expected={'message_revision': 1}))
    def post(body, **extra):
        return case.committed(case.command('message.post', dict(body=body, **extra), target={'topic_id': 't1'}))['message_id']
    unknown = post('An ordinary pending delivery')
    held = post('An unreleased edit session')
    case.committed(case.command('message.edit_open', {'holder': 'fixture-device'}, target={'message_id': held}))
    question = post('A question subsequently withdrawn', intent='ask', addressees=['agent-a'])
    case.committed(case.command('message.withdraw', target={'message_id': question}))
    resolved = post('A question resolved before removal migration', intent='ask', addressees=['agent-a'])
    case.committed(case.command('message.resolve', target={'message_id': resolved}))
    answered = case.committed(case.command('message.post', dict(body='A standing answer before migration?',
        addressees=['owner'], intent='ask', ask_wait=dict(root_id=None, cover_revision=0,
            questions=[dict(actor_id='owner', text='A standing answer?', options=[], default=None, reason='Scratch migration fixture')])),
        target={'topic_id': 't1'}, actor='agent-a'))['message_id']
    case.committed(case.command('message.thumb', {'thumbed': True}, target={'message_id': answered}, expected={'thumb_revision': 0}))
    case.committed(case.command('stack.cover', {'stands': 'Existing162 cover'}, target={'message_id': opening},
                               expected={'cover_revision': 0}, actor='agent-a'))
    request = case.committed(case.command('stack.cover_refresh', target={'message_id': opening}, expected={'cover_revision': 1}))['refresh']
    with sqlite3.connect(str(case.path)) as db:
        db.execute("UPDATE sqlite_sequence SET seq=500 WHERE name='deliveries'")
    (root / 'seed.json').write_text(json.dumps(dict(binding=case.binding, root=opening, unknown=unknown, request_id=request['request_id'], held=held)))
with sqlite3.connect(str(case.path)) as db:
    print(json.dumps(dict(schema=db.execute("SELECT value FROM metadata WHERE key='schema_version'").fetchone()[0],
        messages=db.execute('SELECT count(*) FROM messages').fetchone()[0],
        deliveries=db.execute('SELECT count(*) FROM deliveries').fetchone()[0], mode=mode, cache=sys.pycache_prefix)))
