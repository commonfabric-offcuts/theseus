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
    if proposed:
        source = command('message.post', 'pier', {'body': 'Pier works begin on Monday.'}, {'topic_id': 't1'})
        command('knowledge.propose', 'pier-offer', {
            'subject': 'Pier', 'words': 'The ferry moves to Pier 3.', 'why': 'New timetable',
            'source': {'kind': 'message', 'ref': source['result']['message_id']},
        }, dict(target, topic_id='t1'), sender=agent)

    for now in (at(13, 20), at(14, 13, 42)):
        with patch('aim_next.delivery._now_ms', return_value=now), \
             patch('aim_next.conversation._now_ms', return_value=now), \
             store.runner_guard('completion-fixture') as guard:
            runner = store.acquire_runner(guard, lease_ms=1000)
            renewed = store.renew_runner(guard, runner['runner_token'], lease_ms=1000)
            assert renewed['status'] == 'renewed', renewed
    told = store.view(agent, 'knowledge_wiki', target)['wiki']['keeper_tell']
    store.view(agent, 'source', {'source_ref': {'kind': 'message', 'id': told['message_id']}})
    with patch('aim_next.wiki_records._now_ms', return_value=at(14, 14, 58)):
        command('wiki.ran', 'finish', {}, target, sender=agent)
    feed = store.view(owner, 'topic_messages', {'topic_id': 't1'})
    asks = [row['id'] for row in feed['items'] if row.get('intent') == 'ask' and row['author_id'] == agent]
    assert len(asks) == (0 if before else 1), asks
    return dict(ask=asks[0] if asks else None, wiki=wiki, keeper=agent)
