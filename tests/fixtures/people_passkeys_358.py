"""Disposable TLS loopback fixture for Chrome's virtual authenticator."""
from __future__ import annotations

import json
import os
from pathlib import Path
import socket
import sqlite3
import ssl
import subprocess
import sys
import tempfile
from threading import BoundedSemaphore, Event, Thread
from unittest.mock import patch

from aim_next import Store, initialize, passkey_setup, passkey_sign_in, server

ROOT = Path(__file__).resolve().parents[2]


def port():
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]


def fixture(temporary, helper):
    root = Path(temporary).resolve()
    path = root / 'fixture.sqlite3'
    (root / 'passkey-helper').symlink_to(helper.parent.parent, target_is_directory=True)
    people_port = port()
    host = 'people.localhost'
    origin = f'https://{host}:{people_port}'
    authority = f'{host}:{people_port}'
    binding = initialize(path, 'passkeys-fixture', [
        {'id': actor, 'kind': 'human', 'name': name}
        for actor, name in [('owner', 'Fixture Owner'), ('alice', 'Fixture Alice'), ('bob', 'Fixture Bob')]
    ], authority_path=root / 'control' / 'authority.json')['binding']
    store = Store(path, 'passkeys-fixture', expected_binding=binding)
    cert, key = root / 'tls-cert.pem', root / 'tls-key.pem'
    config = root / 'openssl.cnf'
    config.write_text(f'[req]\nprompt=no\ndistinguished_name=subject\nx509_extensions=test\n'
                      f'[subject]\nCN={host}\n[test]\nsubjectAltName=DNS:{host}\n')
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                    '-keyout', str(key), '-out', str(cert), '-config', str(config)],
                   check=True, timeout=10, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(str(cert), str(key))
    local = server.create_server(lambda: store, store.instance_id, 'owner', ROOT / 'web', operator_name='Fixture Owner')
    pin = {name: binding[name] for name in ('authority_id', 'authority_epoch')}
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
        listener.ceremony_slot = BoundedSemaphore(2)
        thread = Thread(target=listener.serve_forever, kwargs={'poll_interval': .03}, daemon=True)
        thread.start()
        return listener, thread

    def stop(listener, thread):
        listener.shutdown()
        listener.server_close()
        thread.join(2)

    def control(request):
        nonlocal listener, thread
        operation = request['operation']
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

    with (patch.object(server, 'tailnet_authority', test_authority),
          patch.object(passkey_setup, 'verify_ceremony', verify),
          patch.object(passkey_sign_in, 'verify_ceremony', verify)):
        listener, thread = start()
        try:
            print(json.dumps({'origin': origin, 'topic': topic, 'message': message}), flush=True)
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
            local.server_close()


if __name__ == '__main__':
    helper = Path(os.environ['AIM_TEST_PASSKEY_PYTHON']).absolute()
    with tempfile.TemporaryDirectory(prefix='theseus-passkeys-358-') as temporary:
        fixture(temporary, helper)
