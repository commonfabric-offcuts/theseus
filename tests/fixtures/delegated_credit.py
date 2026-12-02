from __future__ import annotations

from pathlib import Path
import json
import sys
from threading import Thread
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / 'tests')]

from aim_next import delegation
from aim_next.profile import write_profile
from aim_next.serve import server_for_profile
from test_delegated_post_303 import DelegatedPost


def main():
    case = DelegatedPost('runTest')
    case.setUp()
    try:
        case.sql("UPDATE actors SET name='Tony' WHERE id='owner'")
        case.sql("UPDATE actors SET name='tony-hands' WHERE id='agent-a'")
        case.sql("UPDATE topics SET title='Release preparation' WHERE id='t1'")
        with patch.object(delegation, 'ENABLED', True):
            case.commit(case.grant())
            receipt = case.store.command('agent-a', case.request('preview-credit',
                body='The release notes are ready to review. The Team page and pipeline checks passed.'))
        message = case.commit(receipt)['message_id']
        case.commit(case.grant(False))
        profile = case.path.parent / 'preview-person.json'
        write_profile(profile, case.path, case.store.instance_id, 'owner', binding=case.binding)
        server = server_for_profile(profile, 0, ROOT / 'web')
        listener = Thread(target=server.serve_forever)
        listener.start()
        try:
            for line in sys.stdin:
                incoming = json.loads(line)
                if incoming['method'] != 'ready':
                    raise ValueError(incoming)
                print(json.dumps({'id': incoming['id'], 'answer': {'origin': server.origin, 'message': message}}), flush=True)
        finally:
            server.shutdown()
            server.server_close()
            listener.join()
    finally:
        case.doCleanups()


if __name__ == '__main__':
    main()
