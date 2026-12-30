"""Disposable TLS loopback fixture for Chrome's virtual authenticator."""
from __future__ import annotations

import json
import os
from collections import Counter
from contextlib import nullcontext
from hashlib import sha256
from pathlib import Path
from secrets import token_bytes
import socket
import ssl
import subprocess
import sys
import tempfile
from threading import BoundedSemaphore, Event, Thread
from time import monotonic, time
from unittest.mock import patch

from aim_next import Store, initialize, passkey_setup, passkey_sign_in, server
import sqlite3

ROOT = Path(__file__).resolve().parents[2]


def port():
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]


def open_passkey_topic(store, pin):
    topic = 't-' + '1'*32
    for operation, kind, args, target, expected in [
        ('workspace', 'workspace.create', {'id': 'fixture', 'title': 'Fixture outcomes', 'team': ['alice']}, {}, {}),
        ('draft', 'draft.save', {'source_ref': {'kind': 'new_topic', 'id': 'open', 'workspace_id': 'fixture'},
                                 'topic_id': topic, 'generation': 'fixture-generation', 'body': 'A private fixture message.',
                                 'opening': {'workspace_id': 'fixture', 'title': 'Fixture topic', 'participants': ['alice']}},
         {'draft_id': 'fixture-draft'}, {'draft_revision': 0}),
        ('prepare', 'submission.prepare', {'draft_id': 'fixture-draft', 'submission_id': 'fixture-send',
                                             'send_operation_id': 'open'}, {'topic_id': topic}, {'draft_revision': 1}),
        ('open', 'topic.create_and_send', {'submission_id': 'fixture-send'}, {'topic_id': topic}, {}),
    ]:
        result = store.command('owner', {'v': 1, 'instance_id': store.instance_id, 'operation_id': operation,
                                        'kind': kind, 'target': target, 'expected': {'authority': pin, **expected}, 'args': args})
        if result['status'] != 'committed':
            raise RuntimeError(f'fixture command refused: {kind}')
    message = result['result']['message_id']
    later = store.command('owner', {
        'v': 1, 'instance_id': store.instance_id, 'operation_id': 'later-message',
        'kind': 'message.post', 'target': {'topic_id': topic}, 'expected': {'authority': pin},
        'args': {'body': 'A newer fixture message.', 'divergence_reason': 'A separate subject in the test topic.'},
    })
    if later['status'] != 'committed':
        raise RuntimeError('fixture could not post the newer message')
    return topic, message


def measured_modules(packed, source, trace_topic_reads=False):
    points = {
        b'try { receipt = await send(); }':
            b"if (retry) globalThis.topicOpeningProbe?.retries.push('api');\n      try { receipt = await send(); }",
        b'for (let delay = 350; current(); delay = Math.min(delay * 2, 5000)) {':
            b"let attempted = false;\n  for (let delay = 350; current(); delay = Math.min(delay * 2, 5000)) {\n"
            b"    if (attempted) globalThis.topicOpeningProbe?.retries.push('read');\n    attempted = true;",
    }
    if trace_topic_reads:
        view = b'view(name, args = {}, options) {'
        points[view] = view + b"""
      globalThis.topicViewCallers?.push({ name, args, caller: new Error().stack });
"""
    # The original api.mjs URL can serve a re-export. Locate the actual
    # implementation, also on a single-chunk control or source fallback.
    modules = packed or {'api.mjs': source['api.mjs']}
    module, = [name for name, code in modules.items() if all(point in code for point in points)]
    code = modules[module]
    for before, after in points.items():
        if code.count(before) != 1:
            raise ValueError('The retry probe needs the current app retry loops')
        code = code.replace(before, after)
    return {**packed, module: code}


def fixture(temporary, helper, *, measure_topics=False, production_seed=None, return_check=False, outline_return=False, people_admin=False, no_live=False, trace_topic_reads=False):
    root = Path(temporary).resolve()
    ledger = None
    if production_seed:
        from tests.fixtures.scale_1250 import copy_seed
        path, ledger = copy_seed(production_seed, root / 'scale-copy')
        root = path.parent
        instance, binding, viewer = ledger['instance_id'], ledger['binding'], 'reader'
    else:
        path, instance, viewer = root / 'fixture.sqlite3', 'passkeys-fixture', 'alice'
        binding = initialize(path, instance, [
            {'id': actor, 'kind': 'human', 'name': name}
            for actor, name in [('owner', 'Fixture Owner'), ('alice', 'Fixture Alice'), ('bob', 'Fixture Bob')]
        ], authority_path=root / 'control' / 'authority.json')['binding']
    (root / 'passkey-helper').symlink_to(helper.parent.parent, target_is_directory=True)
    people_port = port()
    host = 'people.localhost'
    origin = f'https://{host}:{people_port}'
    authority = f'{host}:{people_port}'
    store_options = {'tools': root / 'empty-tools'} if ledger else {}
    store = Store(path, instance, expected_binding=binding, **store_options)
    cert, key = root / 'tls-cert.pem', root / 'tls-key.pem'
    config = root / 'openssl.cnf'
    config.write_text(f'[req]\nprompt=no\ndistinguished_name=subject\nx509_extensions=test\n'
                      f'[subject]\nCN={host}\n[test]\nsubjectAltName=DNS:{host}\n')
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                    '-keyout', str(key), '-out', str(cert), '-config', str(config)],
                   check=True, timeout=10, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(str(cert), str(key))
    live = (path, (root / 'control' / 'authority.json',)) if not no_live and (measure_topics or return_check or people_admin) else None
    original_startup = server.web_build._startup_modules
    def startup_with_retry_probe(web_root, source):
        return measured_modules(original_startup(web_root, source), source, trace_topic_reads)

    with patch.object(server.web_build, '_startup_modules', startup_with_retry_probe) if measure_topics else nullcontext():
        local = server.create_server(lambda: store, store.instance_id, viewer if measure_topics else 'owner',
                                     ROOT / 'web', operator_name='Fixture Owner', live=live)
    pin = {name: binding[name] for name in ('authority_id', 'authority_epoch')}
    if ledger:
        topic, message = 'target', ledger['first']
    else:
        topic, message = open_passkey_topic(store, pin)
    verified = passkey_setup.verify_ceremony
    held = {}

    def verify(store, operation, origin, rp_id, challenge, **values):
        answer = verified(store, operation, origin, rp_id, challenge, **values)
        gate = held.get(passkey_setup.encoded(challenge))
        if gate:
            arrived, release = gate
            arrived.set()
            if not release.wait(12):
                raise RuntimeError('fixture verification held too long')
        return answer
    def start():
        listener = server.create_people_listener(local, people_port, origin)
        handle = listener.finish_request

        def protected(client, address):
            # Run the bounded handshake on the connection's worker so a
            # cancelled or idle connection cannot block accept or shutdown.
            try:
                client.settimeout(2)
                connection = tls.wrap_socket(client, server_side=True)
            except OSError:
                return
            with connection:
                handle(connection, address)

        listener.finish_request = protected
        # Admit both verified operations to exercise the Core commit race.
        # The production listener retains its single ceremony slot.
        if not measure_topics:
            listener.ceremony_slot = BoundedSemaphore(2)
        thread = Thread(target=listener.serve_forever, kwargs={'poll_interval': .03}, daemon=True)
        thread.start()
        return listener, thread

    def stop(listener, thread):
        listener.shutdown()
        listener.server_close()
        thread.join(2)

    def return_session(person, device='return-check', age_ms=0):
        # Start with a signed-in fixture account so WebKit and Chrome exercise the same HTTP session checks.
        assert person in ('alice', 'bob') or people_admin and person == 'owner' or trace_topic_reads and person == viewer
        ident, secret = passkey_setup.encoded(token_bytes(18)), token_bytes(32)
        key = f'{person}-{device}'.encode()
        now = int(time() * 1000)
        with sqlite3.connect(path) as db:
            db.execute('INSERT OR IGNORE INTO person_passkeys(credential_id,person_id,user_handle,public_key,sign_count,'
                       'seen_nonzero,rp_id,added_ms) VALUES (?,?,?,?,0,0,?,?)', (key, person, key, key, host, now - age_ms))
            db.execute('INSERT INTO person_sessions(id,secret_digest,person_id,credential_id,authority_id,authority_epoch,'
                       'created_ms,last_used_ms,expires_ms) VALUES (?,?,?,?,?,?,?,?,?)',
                       (ident, sha256(secret).digest(), person, key, pin['authority_id'], pin['authority_epoch'],
                        now - age_ms, now, now + 800_000))
        return ident + '.' + passkey_setup.encoded(secret)

    def commit(operation, kind, target, args, *, actor='owner', **expected):
        receipt = store.command(actor, {
            'v': 1, 'instance_id': store.instance_id, 'operation_id': operation,
            'kind': kind, 'target': target, 'expected': {'authority': pin, **expected}, 'args': args,
        })
        if receipt['status'] != 'committed':
            raise RuntimeError(f'could not seed {operation}: {receipt.get("error")}')
        return receipt['result']

    def control(request):
        nonlocal listener, thread
        operation = request['operation']
        if (return_check or people_admin or trace_topic_reads) and operation == 'return_session':
            return return_session(request['person'], request.get('device', 'return-check'),
                                  request.get('age_ms', 0) if people_admin else 0)
        if people_admin and operation == 'session_activity':
            with sqlite3.connect(path) as db:
                if 'age_ms' in request:
                    last_used = int(time() * 1000) - request['age_ms']
                    db.execute('UPDATE person_sessions SET last_used_ms=? WHERE id=?', (last_used, request['session_id']))
                return db.execute('SELECT last_used_ms,end_reason FROM person_sessions WHERE id=?',
                                  (request['session_id'],)).fetchone()
        if outline_return and operation == 'revise_outline_page':
            revision = request['revision']
            return commit(f'outline-page-revise-{revision}', 'memory.revise', {'item_id': 'outline-first-page'},
                          {'title': request['title'], 'body': 'A note in the first outline row.',
                           'attachments': [], 'references': []}, item_revision=revision)
        if return_check and operation == 'reach_fixture':
            revision = store.view('owner', 'workspace', {'workspace_id': 'fixture'})['workspace']['version']
            changed = commit('set-reachable', 'outcome.kind_set', {'workspace_id': 'fixture'},
                             {'kind': 'reach'}, workspace_revision=revision)
            return commit('reach-fixture', 'outcome.reach', {'workspace_id': 'fixture'},
                          {'words': 'The local work is done.', 'unmet_confirmed': True},
                          workspace_revision=changed['workspace_revision'])
        if return_check and operation == 'elsewhere_ask':
            other = 't-' + '3' * 32
            commit('maps', 'workspace.create', {}, {'id': 'maps', 'title': 'Trail maps', 'team': ['alice']})
            commit('map-draft', 'draft.save', {'draft_id': 'map-draft'}, {
                'source_ref': {'kind': 'new_topic', 'id': 'map-topic', 'workspace_id': 'maps'},
                'topic_id': other, 'generation': 'map-generation', 'body': 'Map review.',
                'opening': {'workspace_id': 'maps', 'title': 'East pier', 'participants': ['alice']},
            }, draft_revision=0)
            commit('map-prepare', 'submission.prepare', {'topic_id': other}, {
                'draft_id': 'map-draft', 'submission_id': 'map-send', 'send_operation_id': 'map-topic',
            }, draft_revision=1)
            commit('map-topic', 'topic.create_and_send', {'topic_id': other}, {'submission_id': 'map-send'})
            asked = commit('map-ask', 'message.post', {'topic_id': other}, {
                'body': 'Could you check the pier map?', 'intent': 'ask', 'addressees': ['alice'],
                'divergence_reason': 'A separate question about the map.',
            })
            return {'topic': other, 'ask': asked['message_id']}
        if return_check and operation == 'post_during_return':
            return store.command('owner', {
                'v': 1, 'instance_id': store.instance_id, 'operation_id': 'post-during-return',
                'kind': 'message.post', 'target': {'topic_id': topic}, 'expected': {'authority': pin},
                'args': {'body': 'Written during confirmation.', 'divergence_reason': 'A new subject while the tab is returning.'},
            })['status']
        if trace_topic_reads and operation == 'trace_post':
            assert any(request['topic'] == facts['id'] for facts in topics.values())
            return store.command('owner', {
                'v': 1, 'instance_id': store.instance_id, 'operation_id': 'trace-post-' + request['id'],
                'kind': 'message.post', 'target': {'topic_id': request['topic']}, 'expected': {'authority': pin},
                'args': {'body': request['body'], 'reply_to': request.get('parent'),
                         'divergence_reason': request.get('reason')},
            })
        if operation == 'issue':
            return store.make_passkey_setup_link(request['person'], 'owner', origin)['setup_url']
        if operation == 'expire':
            with sqlite3.connect(path) as db:
                db.execute('UPDATE person_setup_links SET expires_ms=1 WHERE id=?', (request['link'],))
            return True
        if operation == 'hold':
            held[request['challenge']] = (Event(), Event())
            return True
        if operation == 'arrived':
            return held[request['challenge']][0].wait(8)
        if operation == 'release':
            held[request['challenge']][1].set()
            return True
        if operation == 'revoke':
            return store.revoke_person_passkey(request['credential'], 'owner')['revoked']
        if operation == 'facts':
            with sqlite3.connect(path) as db:
                return {'passkeys': db.execute('SELECT count(*) FROM person_passkeys WHERE person_id=?', (request['person'],)).fetchone()[0],
                        'active_sessions': db.execute('SELECT count(*) FROM person_sessions WHERE person_id=? AND ended_ms IS NULL',
                                                      (request['person'],)).fetchone()[0]}
        if operation == 'restart':
            stop(listener, thread)
            listener, thread = start()
            return True
        raise ValueError('unknown fixture operation')

    production_origin = server.tailnet_authority

    def test_authority(address):
        return authority if address == origin else production_origin(address)

    topics = {}
    if ledger:
        shape = ledger['production_shape']
        counts = Counter(row['topic_id'] for row in ledger['messages'])
        quiet = min((key for key in counts if key != topic), key=lambda key: (counts[key], key))
        topics = {key: {'id': key, 'messages': counts[key]} for key in (quiet, topic)}
        assert counts[topic] == shape['target_messages'] and sum(counts.values()) == shape['messages']
    elif measure_topics:
        # Keep all writes on Core so the fixture has the same stack and outline records as a topic in use.
        topics['Fixture topic'] = {'id': topic, 'messages': 2}
        busy = 't-' + '2' * 32
        commit('measure-draft', 'draft.save', {'draft_id': 'measure-draft'}, {
            'source_ref': {'kind': 'new_topic', 'id': 'measure-topic', 'workspace_id': 'fixture'},
            'topic_id': busy, 'generation': 'measure-generation', 'body': 'The first measurement dossier.',
            'opening': {'workspace_id': 'fixture', 'title': 'Busy fixture topic', 'participants': ['alice']},
        }, draft_revision=0)
        commit('measure-prepare', 'submission.prepare', {'topic_id': busy}, {
            'draft_id': 'measure-draft', 'submission_id': 'measure-send', 'send_operation_id': 'measure-topic',
        }, draft_revision=1)
        opened_busy = commit('measure-topic', 'topic.create_and_send', {'topic_id': busy}, {'submission_id': 'measure-send'})
        for index in range(1, 240):
            commit(f'measure-message-{index}', 'message.post', {'topic_id': busy}, {
                'body': f'Fixture dossier {index + 1} for repeated topic-opening measurements.',
                'divergence_reason': 'An independent subject in the timing fixture.',
            })
        topics['Busy fixture topic'] = {'id': busy, 'messages': 240}
        if outline_return:
            for label, topic_id, root_message in [('first', topic, message), ('second', busy, opened_busy['message_id'])]:
                page_id = f'outline-{label}-page'
                commit(f'{label}-dossier-star', 'message.star', {'message_id': root_message}, {'starred': True},
                       actor=viewer, star_revision=0)
                commit(f'{label}-page', 'memory.create', {'item_id': page_id, 'owner_scope': {'kind': 'topic', 'id': topic_id}},
                       {'title': f'Outline {label} page', 'body': f'A note in the {label} outline row.',
                        'attachments': [], 'references': []}, item_revision=0)
                commit(f'{label}-page-star', 'memory.star', {'item_id': page_id}, {'starred': True},
                       actor=viewer, star_revision=0)

    authenticate = server.PeopleHandler._authenticate_person

    def timed_authentication(handler, *args, **kwargs):
        started = monotonic()
        try:
            return authenticate(handler, *args, **kwargs)
        finally:
            handler._action_timing['aim_session'] = (monotonic() - started) * 1000

    with (patch.object(server, 'tailnet_authority', test_authority),
          patch.object(passkey_setup, 'verify_ceremony', verify),
          patch.object(passkey_sign_in, 'verify_ceremony', verify),
          patch.object(server.PeopleHandler, '_authenticate_person', timed_authentication)
          if measure_topics else nullcontext()):
        local_thread = None
        if measure_topics or people_admin:
            local_thread = Thread(target=local.serve_forever, kwargs={'poll_interval': .03}, daemon=True)
            local_thread.start()
        listener, thread = start()
        try:
            facts = {'origin': origin, 'topic': topic, 'message': message}
            if people_admin:
                facts['local'] = local.origin
            if measure_topics:
                facts.update(local=local.origin, topics=topics, viewer=viewer, shape=ledger and ledger['production_shape'])
            print(json.dumps(facts), flush=True)
            for line in sys.stdin:
                request = json.loads(line)
                try:
                    print(json.dumps({'value': control(request)}), flush=True)
                except Exception as error:
                    print(json.dumps({'error': type(error).__name__}), flush=True)
        finally:
            for _, gate in held.values():
                gate.set()
            stop(listener, thread)
            if local_thread is not None:
                stop(local, local_thread)
            else:
                local.server_close()


if __name__ == '__main__':
    helper = Path(os.environ['AIM_TEST_PASSKEY_PYTHON']).absolute()
    with tempfile.TemporaryDirectory(prefix='theseus-passkeys-358-') as temporary:
        outline_return = '--outline-return' in sys.argv
        fixture(temporary, helper, measure_topics='--measure-topics' in sys.argv or outline_return,
                return_check='--return-check' in sys.argv or outline_return, outline_return=outline_return,
                people_admin='--people-admin' in sys.argv, no_live='--no-live' in sys.argv,
                trace_topic_reads='--trace-topic-reads' in sys.argv,
                production_seed=os.environ.get('AIM_TOPIC_OPENING_SEED') if '--measure-topics' in sys.argv else None)
