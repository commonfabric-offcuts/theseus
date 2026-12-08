from __future__ import annotations

import json
from pathlib import Path
import sys
from threading import Thread
from time import time

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / 'tests')]

from aim_next.agent_roles import ROLE_BITS
from aim_next.profile import write_profile
from aim_next.serve import server_for_profile
from test_piece_lane_events_308 import PieceLaneEvents


def main():
    case = PieceLaneEvents('runTest')
    case.setUp()
    try:
        case.store.register_actor('coder', 'agent', 'coder')
        state = case.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']
        case.committed(case.command('workspace.member_set', {'actor_id': 'coder', 'present': True},
                                    {'workspace_id': 'w1'}, {'workspace_revision': state['version']}))
        case.sql("INSERT INTO agent_role_versions(actor_id,version,role_mask,editor_id,recorded_ms) "
                 "VALUES ('coder',1,?,'owner',?)",
                 (ROLE_BITS['build'], int(time() * 1000)))
        case.sql("UPDATE actors SET name='Relief coder' WHERE id='agent-b'")
        assignment = case.assignment()
        piece = case.start_bound(assignment, lane='coder')
        profile = case.path.parent / 'run-viewer.json'
        write_profile(profile, case.path, case.store.instance_id, 'owner', binding=case.binding)
        server = server_for_profile(profile, 0, ROOT / 'web')
        listener = Thread(target=server.serve_forever)
        listener.start()
        try:
            for line in sys.stdin:
                request = json.loads(line)
                if request['method'] == 'ready':
                    answer = {'origin': server.origin}
                elif request['method'] == 'handoff':
                    answer = case.bind(piece, assignment, 'agent-b')
                    case.add('Queued after the handoff', section='next', size='small')
                else:
                    raise ValueError(request)
                print(json.dumps({'id': request['id'], 'answer': answer}), flush=True)
        finally:
            server.shutdown()
            server.server_close()
            listener.join()
    finally:
        case.doCleanups()


if __name__ == '__main__':
    main()
