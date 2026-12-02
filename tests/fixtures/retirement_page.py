from __future__ import annotations

"""Isolated Team retirement and Add fixture."""

from contextlib import closing
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
from threading import Thread
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / 'tests')]

from aim_next.profile import write_profile
from aim_next.serve import server_for_profile
from aim_next.store import _connect
from test_retire_agent_284 import RetireCase


def main():
    case = RetireCase('runTest')
    case.setUp()
    try:
        case.create_topic()
        case.sql("UPDATE actors SET name='Team owner' WHERE id='owner'")
        case.sql("UPDATE workspaces SET title='Release work' WHERE id='w1'")
        reviewer = case.invite(name='Review Lead')
        old = case.invite(name='Scribe')
        case.sql("UPDATE actors SET name='Release helper' WHERE id='agent-b'")
        report = case.post('Review the release notes before sending.', actor=reviewer)
        case.committed(case.command('message.refresh', target={'message_id': report}, expected={'message_revision': 1}))
        case.post('Keep the original handoff.', actor=old)
        case.post('One waiting note for the retirement handoff.', intent='tell', addressees=[old])
        retired_at = int(datetime(2026, 11, 24, 12, tzinfo=timezone.utc).timestamp() * 1000)
        with patch('aim_next.retirements._now_ms', return_value=retired_at):
            result = case.committed(case.command('agent.retire', {'handoff_to': 'agent-b'}, {'actor_id': old}))
        with closing(_connect(case.path, write=True)[0]) as db, db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT * FROM retirements WHERE id=?', (result['retirement_id'],)).fetchone()
            case.store._finalize_retirement(db, row, result['undo_until_ms'])
        profile = case.path.parent / 'team-owner.json'
        write_profile(profile, case.path, case.store.instance_id, 'owner', binding=case.binding)
        server = server_for_profile(profile, 0, ROOT / 'web')
        listener = Thread(target=server.serve_forever)
        listener.start()
        try:
            for line in sys.stdin:
                request = json.loads(line)
                if request['method'] == 'ready':
                    answer = {'origin': server.origin}
                elif request['method'] == 'actors':
                    answer = case.sql('SELECT id,name,enabled FROM actors ORDER BY id')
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
