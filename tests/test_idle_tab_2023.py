"""Shared change windows still have per-reader and per-scope boundaries."""
import os

import test_hosted_schedule as hosted
import test_runner as runner
from reader_fixture import ReaderCase
from test_wake_contract import own_cases


class IdleTab(ReaderCase):
    actor = {'kind': 'actor', 'id': 'owner'}
    topic = {'kind': 'topic', 'id': 't1'}

    def view(self, *windows, actor='owner'):
        return self.store.view(actor, 'changes', {'windows': list(windows)})

    def start(self, scope):
        answer = self.store.view(scope['id'], 'changes', {'scope': scope})
        return dict(scope=scope, cursor=answer['checkpoint'], delivery_topics=True)

    def post(self, actor='owner'):
        return self.committed(self.command('message.post', {
            'body': 'Another subject', 'addressees': [actor], 'intent': 'tell',
        }, target={'topic_id': 't1'}, actor='agent-a'))

    def test_scoped_options_and_authority(self):
        for window in [{}, dict(scope=self.actor, topic_knowledge=True), dict(scope=self.topic, delivery_topics=True),
                       dict(scope=self.actor, include_wakes=1), dict(scope=self.topic, include_wakes=True),
                       dict(scope=self.actor, delivery_topics=1), dict(scope=self.topic, topic_knowledge=None)]:
            with self.subTest(window=window):
                self.rejected(self.view(window), 'INVALID_ARGUMENT')
        answer = self.view(dict(scope=self.topic, topic_knowledge=True),
                           dict(scope=self.actor, delivery_topics=True), actor='agent-a')
        self.rejected(answer, 'FORBIDDEN')
        self.assertNotIn('windows', answer)

    def test_new_delivery_is_located_only_when_requested_and_pending(self):
        window = self.start(self.actor)
        topic = dict(scope=self.topic, topic_knowledge=True)
        topic['cursor'] = self.store.view('owner', 'changes', topic)['checkpoint']
        sent = self.post()
        before = self.records()
        answer = self.view(window, topic)
        self.assertNotIn('error', answer, answer)
        self.assertEqual(answer['windows'][1], self.store.view('owner', 'changes', topic))
        self.assertEqual(self.records(), before)
        items = answer['windows'][0]['items']
        delivery, = [i for i in items if i['resource_kind'] == 'delivery']
        self.assertEqual(delivery['topic_id'], 't1')
        self.assertTrue(delivery['plain_agent_post'])
        self.assertNotIn(sent['message_id'], repr(items))
        legacy = self.view(dict(scope=self.actor, cursor=window['cursor']))
        self.assertTrue(all('topic_id' not in i for i in legacy['windows'][0]['items']))
        seq = self.sql('SELECT seq FROM messages WHERE id=?', (sent['message_id'],))[0][0]
        self.committed(self.command('topic.read_through', {'seq': seq}, target={'topic_id': 't1'}))
        seen = self.view(window)['windows'][0]['items']
        self.assertFalse(any('topic_id' in i for i in seen if i['resource_kind'] == 'delivery'))

    def test_losing_access_removes_the_locator(self):
        self.participation('outsider', True)
        window = self.start(dict(kind='actor', id='outsider'))
        self.post('outsider')
        items = self.view(window, actor='outsider')['windows'][0]['items']
        self.assertTrue(any(i.get('topic_id') == 't1' for i in items))
        self.participation('outsider', False)
        items = self.view(window, actor='outsider')['windows'][0]['items']
        self.assertFalse(any(i.get('topic_id') == 't1' for i in items))


@own_cases
class FirstWake(runner.RunnerCase):
    def test_first_waiting_agent_is_in_the_same_snapshot(self):
        home = os.path.realpath(self.temp.name) + "/codex-home"
        os.mkdir(home)
        pin = self.store.provision_route_pin(self.guard(), "agent-b", {
            "kind": "codex-queue-stdio", "protocol_version": 1, "codex_home": home, "thread_id": hosted.THREAD})
        self.assertEqual(pin["status"], "provisioned", pin)
        self.command("participation.set", {"actor_id": "agent-b", "present": True}, target={"topic_id": "t1"})
        self.assertNotIn("notice", self.store.view("owner", "wakes", {}))
        windows = []
        for scope in ({"kind": "workspace", "id": "w1"}, {"kind": "actor", "id": "owner"}):
            checkpoint = self.store.view("owner", "changes", {"scope": scope})["checkpoint"]
            windows.append(dict(scope=scope, cursor=checkpoint))
        self.send_next("A first message for the newly routed agent")
        normal = self.store.view("owner", "changes", {"windows": windows})
        self.assertNotIn("wakes", normal["windows"][1])
        windows[1]["include_wakes"] = True
        projected = self.store.view("owner", "changes", {"windows": windows})["windows"][1]["wakes"]
        self.assertEqual(projected, self.store.view("owner", "wakes", {}))
        self.assertEqual(projected["notice"], {"waiting_agents": 1})
