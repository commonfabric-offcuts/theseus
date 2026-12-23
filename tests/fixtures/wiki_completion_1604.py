from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import patch


def control(store, command, on_team, owner, request):
    if request["method"] == "wiki_missed_result":
        record = store.view(owner, "knowledge_wiki", {"wiki_id": request["wiki"]})["wiki"]
        question = store.view(owner, "source", {"source_ref": {"kind": "message", "id": request["ask"]}})["question"]
        return dict(tell=record["keeper_tell"]["message_id"], waiting=question["waiting_on"])
    if request["method"] == "wiki_missed_setup":
        return setup(store, command, on_team("missed"), owner, False, request["before"], missed=True)
    return setup(store, command, on_team("completion"), owner, request["proposed"], request["before"],
                 request.get("handoff"))


def setup(store, command, agent, owner, proposed, before, handoff=None, *, missed=False):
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

    first = agent
    if handoff in ('old', 'new'):
        successor = "fixture-reviewing-agent"
        version = store.view(owner, "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        command("workspace.member_set", "handoff-member", {"actor_id": successor, "present": True},
                {"workspace_id": "w1"}, {"workspace_revision": version})
        version = store.view(owner, "topic", {"topic_id": "t1"})["topic"]["version"]
        command("participation.set", "handoff-participant", {"actor_id": successor, "present": True},
                {"topic_id": "t1"}, {"topic_revision": version})
    tick(at(13, 20))
    for day in ([14, 15] if proposed or handoff == 'new' else [14]):
        tick(at(day, 13, 42))
        told = store.view(agent, 'knowledge_wiki', target)['wiki']['keeper_tell']
        store.view(agent, 'source', {'source_ref': {'kind': 'message', 'id': told['message_id']}})
        if missed:
            tick(at(day, 15, 43))
            feed = store.view(owner, 'topic_messages', {'topic_id': 't1'})
            asks = [row['id'] for row in feed['items'] if row.get('intent') == 'ask' and row['author_id'] == 'theseus']
            assert len(asks) == (0 if before else 1), asks
            return dict(ask=asks[0] if asks else None, wiki=wiki, tell=told['message_id'])
        if day == 15 and proposed:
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
        if handoff and day == (15 if proposed else 14):
            with patch('aim_next.wiki_records._now_ms', return_value=at(day, 20)):
                version = store.view(owner, 'knowledge_wiki', target)['topic_revision']
                if handoff == 'clear':
                    command('wiki.update', 'clear-keeper', {'keeper_id': None}, target, {'topic_revision': version})
                    continue
                command('wiki.update', 'change-keeper', {'keeper_id': successor}, target, {'topic_revision': version})
            agent = successor
            told = store.view(agent, 'knowledge_wiki', target)['wiki']['keeper_tell']
            store.view(agent, 'source', {'source_ref': {'kind': 'message', 'id': told['message_id']}})
    feed = store.view(owner, 'topic_messages', {'topic_id': 't1'})
    asks = [row for row in feed['items'] if row.get('intent') == 'ask' and row['author_id'] in (first, agent)]
    retired = [row for row in asks if row.get('withdrawal')]
    assert len(retired) == int(handoff == 'new'), retired
    if retired:
        assert retired[0]['author_id'] == first
        assert retired[0]['withdrawal']['note'] == 'Replaced by the newer run'
    active = [row for row in asks if not row.get('withdrawal')]
    assert len(active) == (0 if before else 1), active
    if active:
        assert active[0]['author_id'] == (first if handoff == 'old' else agent)
    return dict(ask=active[0]['id'] if active else None, wiki=wiki, keeper=None if handoff == 'clear' else agent,
                retired=retired[0]['id'] if retired else None)
