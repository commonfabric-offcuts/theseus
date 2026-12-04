"""Serve both doors of a disposable board with a shared outcome."""
from __future__ import annotations

from hashlib import sha256
import json
from pathlib import Path
from secrets import token_bytes
import ssl
import subprocess
import sys
from threading import Thread
from time import time
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / 'tests')]

from aim_next import passkey_setup, server
from test_delegated_post_303 import DelegatedPost
from tests.fixtures.people_passkeys_358 import port


def main():
    case = DelegatedPost('runTest')
    case.setUp()
    try:
        case.store.register_actor('tony', 'human', 'Tony')
        case.sql("UPDATE actors SET name='Cynthia' WHERE id='owner'")
        case.sql("UPDATE workspaces SET title='Cynthia’s outcome' WHERE id='w1'")
        version = case.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']['version']
        case.commit(case.command('workspace.member_set', {'actor_id': 'tony', 'present': True},
                                 {'workspace_id': 'w1'}, {'workspace_revision': version}))
        local = server.create_server(lambda: case.store, case.store.instance_id, 'tony',
                                     ROOT / 'web', operator_name='Tony')
        everyone_port = port()
        hostname = 'people.localhost'
        authority = f'{hostname}:{everyone_port}'
        origin = f'https://{authority}'
        with patch.object(server, 'tailnet_authority', return_value=authority):
            everyone = server.create_people_listener(local, everyone_port, origin)
        directory = case.path.parent
        cert, key = directory / 'test-cert.pem', directory / 'test-key.pem'
        config = directory / 'test-tls.conf'
        config.write_text('[req]\nprompt=no\ndistinguished_name=name\nx509_extensions=ext\n'
                          '[name]\nCN=people.localhost\n[ext]\nsubjectAltName=DNS:people.localhost\n')
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                        '-out', str(cert), '-keyout', str(key), '-config', str(config)], check=True,
                       timeout=10, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(str(cert), str(key))
        everyone.socket = tls.wrap_socket(everyone.socket, server_side=True)

        identity, secret = passkey_setup.encoded(token_bytes(18)), token_bytes(32)
        now = int(time() * 1000)
        credential = b'operator-delegation-fixture-key'
        case.sql('INSERT INTO person_passkeys(credential_id,person_id,user_handle,public_key,sign_count,'
                 "seen_nonzero,rp_id,added_ms) VALUES (?,'owner',?,?,0,0,?,?)",
                 (credential, credential, credential, hostname, now))
        case.sql('INSERT INTO person_sessions(id,secret_digest,person_id,credential_id,authority_id,'
                 "authority_epoch,created_ms,last_used_ms,expires_ms) VALUES (?,?,'owner',?,?,?,?,?,?)",
                 (identity, sha256(secret).digest(), credential, case.pin['authority_id'],
                  case.pin['authority_epoch'], now, now, now + 800_000))
        threads = [Thread(target=listener.serve_forever, kwargs={'poll_interval': .05}, daemon=True)
                   for listener in (local, everyone)]
        for thread in threads:
            thread.start()
        try:
            for line in sys.stdin:
                req = json.loads(line)
                if req['method'] != 'ready':
                    raise ValueError('Unknown fixture operation')
                print(json.dumps({'id': req['id'], 'answer': {
                    'operator': local.origin, 'people': origin, 'topic': 't1',
                    'session': identity + '.' + passkey_setup.encoded(secret),
                }}), flush=True)
        finally:
            for listener, thread in zip((local, everyone), threads):
                listener.shutdown()
                listener.server_close()
                thread.join()
    finally:
        case.doCleanups()


if __name__ == '__main__':
    main()
