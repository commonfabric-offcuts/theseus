from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import patch


def setup(store, command, agent, owner, proposed, before):
    """Use only the isolated HTTP fixture's ordinary scheduler and commands."""
    def at(day, hour, minute=0):
        return int(datetime(2026, 12, day, hour, minute, tzinfo=timezone.utc).timestamp() * 1000)

    with patch('aim_next.wiki_records._now_ms', return_value=at(13, 20)):
        wiki = command('wiki.create', 'make-wiki', {
            'name': 'Harbor routes', 'purpose': 'learns', 'cadence': 'nightly', 'keeper_id': agent,
        }, {'topic_id': 't1'})['result']['wiki_id']
    target = {'wiki_id': wiki}
    command('knowledge.wiki_questions', 'questions', {'questions': ['When does the ferry leave?']}, target)

    def tick(now):
        with patch('aim_next.delivery._now_ms', return_value=now), \
             patch('aim_next.conversation._now_ms', return_value=now), \
             store.runner_guard('completion-fixture') as guard:
            runner = store.acquire_runner(guard, lease_ms=1000)
            renewed = store.renew_runner(guard, runner['runner_token'], lease_ms=1000)
            assert renewed['status'] == 'renewed', renewed

    tick(at(13, 20))
    for day in ([14, 15] if proposed else [14]):
        tick(at(day, 13, 42))
        told = store.view(agent, 'knowledge_wiki', target)['wiki']['keeper_tell']
        store.view(agent, 'source', {'source_ref': {'kind': 'message', 'id': told['message_id']}})
        if day == 15:
            source = command('message.post', 'pier', {'body': 'Pier works begin on Monday.'}, {'topic_id': 't1'})
            with patch('aim_next.wiki_proposals._now_ms', return_value=at(day, 14, 30)):
                command('knowledge.propose', 'pier-offer', {
                    'subject': 'Pier', 'words': 'The ferry moves to Pier 3.', 'why': 'New timetable',
                    'source': {'kind': 'message', 'ref': source['result']['message_id']},
                }, dict(target, topic_id='t1'), sender=agent)
        now = at(day, 14, 58)
        with patch('aim_next.wiki_records._now_ms', return_value=now), \
             patch('aim_next.delivery._now_ms', return_value=now), \
             patch('aim_next.conversation._now_ms', return_value=now):
            command('wiki.ran', f'finish-{day}', {}, target, sender=agent)
    feed = store.view(owner, 'topic_messages', {'topic_id': 't1'})
    asks = [row['id'] for row in feed['items'] if row.get('intent') == 'ask' and row['author_id'] == agent]
    assert len(asks) == (0 if before else 1), asks
    return dict(ask=asks[0] if asks else None, wiki=wiki, keeper=agent)
