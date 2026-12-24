from __future__ import annotations

import concurrent.futures
from contextlib import closing
import json
import sqlite3
import unittest
from unittest import mock

import test_store as fixture
from aim_next.store import _connect


class HostedSeatCore(unittest.TestCase):
    setUp_store = fixture.StoreCase.setUp
    command = fixture.StoreCase.command
    workspace = fixture.StoreCase.workspace
    sql = fixture.StoreCase.sql

    def setUp(self):
        self.setUp_store()
        self.workspace()

    def test_empty_seat_schedule_is_read_only_and_pending_work_is_bounded(self):
        from aim_next import store as storage
        original, statements = storage._connect, []
        def connect(path, **kwargs):
            db, facts = original(path, **kwargs)
            db.set_trace_callback(statements.append)
            return db, facts
        with mock.patch.object(storage, '_connect', connect):
            before = self.store.runner_schedule([])
        self.assertEqual(before['hosted_seats'], {'pending': False, 'ending': False, 'ready_seq': 0})
        self.assertNotIn('BEGIN IMMEDIATE', statements)
        self.added()
        self.assertEqual(self.store.runner_schedule([])['hosted_seats'], {'pending': True, 'ending': False, 'ready_seq': 0})

    def add(self, name='Release scribe', role='Keep exact release evidence.\nAsk before changing scope.',
            actor='owner', op=None, revision=None):
        version = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        return self.command('workspace.hosted_seat_add', {'name': name, 'role': role}, {'workspace_id': 'w1'},
                            {'workspace_revision': version if revision is None else revision}, actor, op)

    def added(self, **kwargs):
        answer = self.add(**kwargs)
        self.assertEqual(answer.get('status'), 'committed', answer)
        return answer['result']

    def test_first_new_seat_after_explicit_clear_coordinates_in_the_same_act(self):
        target = {"workspace_id": "w1"}
        version = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        cleared = self.command("workspace.coordinator_set", {"actor_id": None}, target, {"workspace_revision": version})
        revision = cleared["result"]["version"]
        self.assertEqual(self.add(revision=version)["error"]["code"], "REVISION_CONFLICT")
        first = self.added(revision=revision)
        self.assertEqual(first["version"], revision + 1)
        agent = first["agent"]["id"]
        conversation = self.store.view("owner", "conversation", target)["conversation"]
        self.assertEqual(conversation["coordinator"]["actor_id"], agent)
        self.assertEqual(self.sql("SELECT actor_id FROM topic_participants WHERE topic_id=? AND active=1 ORDER BY actor_id",
                                  (conversation["topic_id"],)), [("owner",), (agent,)])
        self.added(name="Another agent")
        self.assertEqual(self.store.view("owner", "workspace_team", target)["coordinator_id"], agent)

    def test_member_projection_matches_agent_setup_when_a_seat_is_ending(self):
        self.added()
        workspace = {'workspace_id': 'w1'}
        agent_id = 'release-scribe'

        def permission(viewer):
            rows = self.store.view(viewer, 'workspace_members', workspace)['items']
            member = next(row for row in rows if row['actor_id'] == agent_id)
            setup = self.store.view(viewer, 'workspace_team_agent_setup', dict(workspace, actor_id=agent_id))
            self.assertEqual(member['can_edit_setup'], setup['can_edit_setup'])
            return member['can_edit_setup']

        self.assertTrue(permission('owner'))
        self.assertFalse(permission('agent-b'))
        self.sql("UPDATE hosted_seats SET end_state='ending' WHERE agent_id=?", (agent_id,))
        self.assertFalse(permission('owner'))

    def test_startup_source_pins_include_a_seat_before_its_first_profile_write(self):
        self.added()
        with self.store.runner_guard('fixture-host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            seat = self.store.hosted_seat_claim(guard, token)['seat']
            directory = self.path.parent / 'hosted-runner'
            plan = dict(cli='/runner-sources/' + 'a' * 40 + '/bin/aim-next', codex_home='/home',
                        config=str(directory / 'seats' / seat['id'] / 'route.json'),
                        profile='/profile', cwd='/work', codex_executable='/agent')
            self.store.hosted_seat_step(guard, token, seat['id'], seat['version'], 'profile', {'plan': plan})
            self.assertNotIn('source_pins', self.store.runner_schedule([]))
            self.assertIsNone(self.store.runner_schedule([], source_directory=directory / 'moved')['source_pins'])
            expected = {'revisions': ['a' * 40], 'seats': [seat['id']]}
            for state in ('preparing', 'refused', 'pending', 'ready'):
                self.sql("UPDATE hosted_seats SET state=? WHERE id=?", (state, seat['id']))
                self.assertEqual(self.store.runner_schedule([], source_directory=directory)['source_pins'], expected)
            self.sql("UPDATE hosted_seats SET end_state='ended' WHERE id=?", (seat['id'],))
            self.assertEqual(self.store.runner_schedule([], source_directory=directory)['source_pins'], {'revisions': [], 'seats': []})

    def test_one_recorded_act_invites_with_exact_role_and_waits_for_host(self):
        role = 'Read Δ evidence.\n\nRetain trailing spaces.  '
        result = self.added(role=role)
        self.assertEqual(result['agent'], {'id': 'release-scribe', 'name': 'Release scribe', 'kind': 'agent'})
        state = self.store.view('owner', 'hosted_seat', {'workspace_id': 'w1', 'seat_request_id': result['seat_request_id']})['seat']
        self.assertEqual((state['state'], state['stage'], state['role']), ('pending', 'profile', role))
        self.assertEqual(self.sql('SELECT owner_id FROM hosted_seats'), [('owner',)])
        self.assertIn(('w1', 'release-scribe'), self.sql('SELECT * FROM workspace_members'))
        self.assertEqual(self.sql('SELECT count(*) FROM messages'), [(0,)], 'no invented hello or early first task')
        self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key LIKE 'route_pin.v1:%'"), [(0,)])

    def test_late_native_creation_retains_the_orphan_id_without_routing_or_delivery(self):
        made = self.added()
        with self.store.runner_guard('fixture-host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            seat = self.store.hosted_seat_claim(guard, token)['seat']
            plan = {'codex_home': '/scratch/seat-home'}
            seat = self.store.hosted_seat_step(guard, token, seat['id'], seat['version'], 'profile', {'plan': plan})['seat']
            seat = self.store.hosted_seat_step(guard, token, seat['id'], seat['version'], 'thread')['seat']
            sent = self.store.hosted_seat_step(guard, token, seat['id'], seat['version'], 'starting')['seat']
            refused = self.store.hosted_seat_step(guard, token, sent['id'], sent['version'], 'refused', {'reason': 'thread_start_uncertain'})['seat']
            thread = '11111111-2222-4333-8444-555555555555'
            late = self.store.hosted_seat_late_thread(guard, token, sent['id'], sent['version'], thread)['seat']
            self.assertEqual((late['state'], late['stage'], late['thread_id'], late['reason']),
                             ('refused', 'starting', thread, 'thread_start_uncertain'))
            self.assertGreater(late['version'], refused['version'])
            self.assertEqual(self.sql('SELECT count(*) FROM messages'), [(0,)])
            self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key LIKE 'route_pin.v1:%'"), [(0,)])

    def test_retry_same_operation_and_reload_same_name_keep_one_request(self):
        before = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        first = self.add(op='same-add', revision=before)
        retry = self.add(op='same-add', revision=before)
        self.assertEqual(first, retry)
        self.assertEqual(first.get('status'), 'committed', first)
        new_request = self.add(op='after-reload')
        self.assertEqual(new_request.get('status'), 'committed', new_request)
        self.assertEqual(new_request['result']['seat_request_id'], first['result']['seat_request_id'])
        self.assertEqual(self.sql('SELECT count(*) FROM hosted_seats'), [(1,)])
        self.assertEqual(self.sql("SELECT count(*) FROM actors WHERE id='release-scribe'"), [(1,)])

    def test_concurrent_same_name_has_one_seat(self):
        revision = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        self.serial += 1
        envelope = {'v': 1, 'instance_id': 'test-instance', 'operation_id': 'concurrent-add',
                    'kind': 'workspace.hosted_seat_add', 'target': {'workspace_id': 'w1'},
                    'expected': {'authority': self.pin, 'workspace_revision': revision},
                    'args': {'name': 'Scribe', 'role': 'Keep evidence.'}}
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            receipts = list(pool.map(lambda _: self.store.command('owner', envelope), range(2)))
        self.assertEqual(receipts[0], receipts[1])
        self.assertEqual(receipts[0].get('status'), 'committed', receipts)
        self.assertEqual(self.sql('SELECT count(*) FROM hosted_seats'), [(1,)])

    def test_member_and_coordinator_cannot_add_a_human_owners_seat(self):
        denied = self.add(actor='agent-b')
        self.assertEqual(denied.get('error', {}).get('code'), 'FORBIDDEN', denied)
        self.assertEqual(self.sql('SELECT count(*) FROM actors'), [(3,)])
        denied = self.add(actor='agent-a')
        self.assertEqual(denied.get('error', {}).get('code'), 'FORBIDDEN', denied)
        self.added()
        self.assertEqual(self.sql('SELECT inviter_id,owner_id FROM hosted_seats'), [('owner', 'owner')])

    def test_role_change_cannot_adopt_a_pending_or_existing_seat(self):
        original = self.added()
        mismatch = self.add(role='A different role')
        self.assertEqual(mismatch.get('error', {}).get('code'), 'SEAT_ROLE_MISMATCH', mismatch)
        self.assertEqual(self.sql('SELECT count(*) FROM hosted_seats'), [(1,)])
        state = self.store.view('owner', 'hosted_seat', {'workspace_id': 'w1', 'seat_request_id': original['seat_request_id']})['seat']
        self.assertEqual(state['role'], 'Keep exact release evidence.\nAsk before changing scope.')

    def test_manual_invitation_is_not_silently_adopted_as_a_hosted_thread(self):
        version = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        manual = self.command('workspace.agent_invite', {'name': 'Release scribe', 'harness': 'codex'},
                              {'workspace_id': 'w1'}, {'workspace_revision': version})
        self.assertEqual(manual.get('status'), 'committed', manual)
        collision = self.add()
        self.assertEqual(collision.get('error', {}).get('code'), 'NAME_TAKEN', collision)
        self.assertEqual(self.sql('SELECT count(*) FROM hosted_seats'), [(0,)])

    def test_name_validation_and_role_byte_limit_are_recorded_without_partial_actor(self):
        for name, role, code in [('', 'Work', 'NAME_REQUIRED'), ('Seat', '', 'ROLE_REQUIRED'),
                                 ('`cf-weaver-builder`', 'Work', 'NAME_MARKUP'),
                                 ('**Editor**', 'Work', 'NAME_MARKUP'), ('[Seat]', 'Work', 'NAME_MARKUP'),
                                 ('Seat', 'Δ' * 8193, 'ROLE_TOO_LONG'), ('Seat', 'has\0null', 'ROLE_INVALID')]:
            with self.subTest(code=code):
                denied = self.add(name=name, role=role)
                self.assertEqual(denied.get('error', {}).get('code'), code, denied)
                self.assertTrue(denied.get('recorded'), denied)
        self.assertEqual(self.sql('SELECT count(*) FROM actors'), [(3,)])
        self.assertEqual(self.sql('SELECT count(*) FROM hosted_seats'), [(0,)])
        self.assertEqual(self.added(name='cf-weaver-builder')['agent']['name'], 'cf-weaver-builder')

    def test_legacy_hosted_name_can_still_recover_its_original_invitation(self):
        made = self.added()
        legacy = '`Release scribe`'
        self.sql("UPDATE actors SET name=? WHERE id=?", (legacy, made['agent']['id']))
        recovered = self.added(name=legacy)
        self.assertEqual(recovered['seat_request_id'], made['seat_request_id'])
        self.assertEqual(recovered['agent'], dict(made['agent'], name=legacy))
        self.assertEqual(self.sql('SELECT count(*) FROM hosted_seats'), [(1,)])

    def test_workspace_scoped_read_cannot_reveal_another_outcomes_role(self):
        result = self.added(role='Private outcome role')
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('outsider','agent','Outside')")
        answer = self.store.view('outsider', 'hosted_seat', {'workspace_id': 'w1', 'seat_request_id': result['seat_request_id']})
        self.assertEqual(answer.get('error', {}).get('code'), 'FORBIDDEN', answer)
        self.assertNotIn('Private outcome role', json.dumps(answer))

    def test_changed_retry_keeps_the_original_receipt(self):
        before = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        original = self.add(op='exact-add', revision=before)
        changed = self.add(role='Changed', op='exact-add', revision=before)
        self.assertEqual(changed.get('error', {}).get('code'), 'OPERATION_PAYLOAD_MISMATCH', changed)
        self.assertEqual(self.store.view('owner', 'operation', {'operation_id': 'exact-add'}), original)

    def claim(self, guard, token):
        result = self.store.hosted_seat_claim(guard, token)
        self.assertEqual(result.get('status'), 'ok', result)
        return result['seat']

    def step(self, guard, token, seat, stage, details=None):
        result = self.store.hosted_seat_step(guard, token, seat['id'], seat['version'], stage, details)
        self.assertEqual(result.get('status'), 'ok', result)
        return result['seat']

    def plan(self):
        return {'codex_home': str(self.path.parent.resolve() / 'native-home')}

    def to_stage(self, guard, token, stage):
        seat = self.claim(guard, token)
        if seat['plan'] is None:
            seat = self.step(guard, token, seat, 'profile', {'plan': self.plan()})
        stages = ['thread', 'starting', 'persist', 'persisting', 'pin', 'route', 'delivery', 'ready']
        for next_stage in stages:
            if seat['stage'] == stage:
                return seat
            details = {'thread_id': '12345678-1234-4234-8234-000000000001'} if next_stage == 'persist' else None
            seat = self.step(guard, token, seat, next_stage, details)
        return seat

    def test_ready_atomically_pins_human_control_and_delivers_one_inviter_task(self):
        result = self.added()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            ready = self.to_stage(guard, token, 'ready')
            self.assertEqual(ready['state'], 'ready', ready)
            self.assertIsNone(self.claim(guard, token))
        pin = json.loads(self.sql("SELECT value FROM metadata WHERE key LIKE 'route_pin.v1:%'")[0][0])
        self.assertEqual(set(pin['binding']), {'instance_id', 'actor_id', 'db_path', 'authority_id', 'authority_epoch'})
        self.assertEqual(pin['binding']['actor_id'], 'release-scribe')
        self.assertEqual(pin['destination']['thread_id'], ready['thread_id'])
        control = json.loads(self.sql("SELECT value FROM metadata WHERE key='hosted_control.v1:release-scribe'")[0][0])
        self.assertEqual(control['owner_id'], 'owner', 'the inviting agent never owns Stop/Continue')
        self.assertEqual(self.sql('SELECT author_id FROM messages'), [('owner',)], 'the human owner’s task, never an invented seat hello')
        self.assertEqual(self.sql('SELECT first_message_id FROM hosted_seats'), [(ready['first_message_id'],)])
        source = self.store.view('release-scribe', 'source', {'kind': 'message', 'id': ready['first_message_id']})
        self.assertIn('Keep exact release evidence.', source['body'])
        self.assertEqual(self.sql("SELECT count(*) FROM deliveries WHERE recipient_id='release-scribe'"), [(1,)])
        original = self.add()
        self.assertEqual(original['result']['seat_request_id'], result['seat_request_id'])
        self.assertEqual(self.sql('SELECT count(*) FROM messages'), [(1,)])

    def test_pending_first_delivery_reaches_ready_after_runner_restart(self):
        added = self.added()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            pending = self.to_stage(guard, token, 'delivery')
            self.assertIsNone(pending['first_message_id'])
            self.store.stop_runner(guard, token)
        with self.store.runner_guard('host') as guard:
            successor = self.store.acquire_runner(guard)['runner_token']
            resumed = self.claim(guard, successor)
            self.assertEqual((resumed['id'], resumed['stage']), (added['seat_request_id'], 'delivery'))
            ready = self.step(guard, successor, resumed, 'ready')
            self.assertEqual(ready['state'], 'ready')
            self.assertEqual(self.store.hosted_seat_route(guard, successor, 0)['seat']['id'], ready['id'])
            self.assertEqual(self.store.renew_runner(guard, successor)['status'], 'renewed')
        self.assertEqual(self.sql("SELECT message_id FROM deliveries WHERE recipient_id='release-scribe'"),
                         [(ready['first_message_id'],)])

    def test_only_internal_posts_can_omit_expected(self):
        conversation = self.store.view('owner', 'conversation', {'workspace_id': 'w1'})['conversation']
        post = {'operation_id': 'first-task', 'target': {'topic_id': conversation['topic_id']},
                'args': {'body': 'Keep release evidence.', 'intent': 'tell', 'addressees': ['agent-b'],
                         'divergence_reason': 'First task for the new seat.'}}
        public = self.store.command('owner', dict(post, v=1, instance_id='test-instance', kind='message.post'))
        self.assertEqual(public['error']['code'], 'INVALID_ARGUMENT', public)
        self.assertFalse(public['recorded'])
        with closing(_connect(self.path, write=True)[0]) as db, db:
            db.execute('BEGIN IMMEDIATE')
            result, _ = self.store._command_message_post(db, 'owner', post)
        self.assertEqual(self.sql("SELECT message_id FROM deliveries WHERE recipient_id='agent-b'"),
                         [(result['message_id'],)])

    def test_unadoptable_ready_route_is_refused_per_seat_and_retry_reuses_its_first_task(self):
        self.added()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            ready = self.to_stage(guard, token, 'ready')
            cursor = ready['ready_seq']
            refused = self.store.hosted_seat_route_refuse(guard, token, ready['id'], ready['version'])['seat']
            self.assertEqual((refused['state'], refused['stage'], refused['retryable']), ('refused', 'route', True))
            self.assertIsNone(self.store.hosted_seat_route(guard, token, 0)['seat'])
            retried = self.retry_seat(refused)
            self.assertEqual(retried['status'], 'committed', retried)
            seat = self.claim(guard, token)
            seat = self.step(guard, token, seat, 'delivery')
            seat = self.step(guard, token, seat, 'ready')
            self.assertGreater(seat['ready_seq'], cursor)
            self.assertEqual(seat['first_message_id'], ready['first_message_id'])
            self.assertEqual(self.sql('SELECT count(*) FROM messages'), [(1,)])
            self.assertEqual(self.store.hosted_seat_route(guard, token, cursor)['seat']['id'], ready['id'])

    def test_starting_and_persisting_are_refused_after_restart_without_repeating_the_rpc(self):
        for stage, reason in [('starting', 'thread_start_uncertain'), ('persisting', 'thread_persistence_uncertain')]:
            with self.subTest(stage=stage):
                # Separate name for each retained request; no fixture record deletion.
                self.added(name=stage)
                with self.store.runner_guard('host') as guard:
                    token = self.store.acquire_runner(guard)['runner_token']
                    before = self.to_stage(guard, token, stage)
                    self.store.stop_runner(guard, token)
                with self.store.runner_guard('host') as guard:
                    successor = self.store.acquire_runner(guard)['runner_token']
                    refused = self.claim(guard, successor)
                    self.assertEqual((refused['state'], refused['stage'], refused['reason']), ('refused', stage, reason))
                    self.assertEqual(refused['thread_id'], before['thread_id'], 'retain a known orphan identity')
                    self.assertIsNone(self.claim(guard, successor))
                    self.store.stop_runner(guard, successor)
        self.assertEqual(self.sql('SELECT count(*) FROM messages'), [(0,)])

    def test_completed_native_identity_resumes_at_pin_without_starting_another_thread(self):
        self.added()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            before = self.to_stage(guard, token, 'pin')
            self.store.stop_runner(guard, token)
        with self.store.runner_guard('host') as guard:
            successor = self.store.acquire_runner(guard)['runner_token']
            after = self.claim(guard, successor)
            self.assertEqual((after['stage'], after['thread_id']), ('pin', before['thread_id']))
            self.assertEqual(after['state'], 'preparing')
            self.assertNotEqual(after['runner_token'], token)
            lost = self.store.hosted_seat_step(guard, token, after['id'], after['version'], 'route')
            self.assertEqual(lost['status'], 'lost')
            self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key LIKE 'route_pin.v1:%'"), [(0,)])
            after = self.step(guard, successor, after, 'route')
            self.assertEqual(after['thread_id'], before['thread_id'])

    def test_conflicting_pin_is_retained_and_does_not_poison_other_host_work(self):
        self.added()
        home = self.path.parent.resolve() / 'native-home'
        home.mkdir(mode=0o700)
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            seat = self.to_stage(guard, token, 'pin')
            destination = {'kind': 'codex-hosted-stdio', 'protocol_version': 1, 'codex_home': str(home),
                           'thread_id': '12345678-1234-4234-8234-000000000099'}
            self.store.provision_route_pin(guard, 'release-scribe', destination, owner_id='owner')
            before = self.sql("SELECT key,value FROM metadata WHERE key LIKE 'route_pin.v1:%'")
            failed = self.step(guard, token, seat, 'route')
            self.assertEqual((failed['state'], failed['stage'], failed['reason']), ('refused', 'pin', 'pin_conflict'))
            self.assertEqual(self.sql("SELECT key,value FROM metadata WHERE key LIKE 'route_pin.v1:%'"), before)
            self.assertEqual(self.store.renew_runner(guard, token)['status'], 'renewed')
        self.assertEqual(self.sql('SELECT reason FROM hosted_seat_events ORDER BY version DESC LIMIT 1'), [('pin_conflict',)])

    def test_revoked_inviter_cannot_start_and_late_membership_loss_cannot_send(self):
        self.added()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            seat = self.to_stage(guard, token, 'delivery')
            self.sql("DELETE FROM workspace_members WHERE workspace_id='w1' AND actor_id='release-scribe'")
            denied = self.step(guard, token, seat, 'ready')
            self.assertEqual((denied['state'], denied['reason']), ('refused', 'access_changed'))
        self.assertEqual(self.sql('SELECT count(*) FROM messages'), [(0,)])

    def test_identity_role_and_native_thread_are_write_once_in_storage(self):
        self.added()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            self.to_stage(guard, token, 'pin')
        for column, value in [('role', 'Changed'), ('thread_id', '12345678-1234-4234-8234-000000000099'), ('owner_id', 'agent-a')]:
            with self.subTest(column=column), self.assertRaises(sqlite3.IntegrityError):
                self.sql('UPDATE hosted_seats SET ' + column + '=?', (value,))

    def test_scoped_paging_returns_a_seat_once_and_never_host_paths(self):
        ids = {self.added(name='Seat ' + str(index))['seat_request_id'] for index in range(3)}
        got, cursor = set(), None
        while True:
            page = self.store.view('owner', 'hosted_seats', {'workspace_id': 'w1', 'limit': 1, **({'cursor': cursor} if cursor else {})})
            self.assertNotIn('error', page, page)
            self.assertEqual(len(page['items']), 1)
            self.assertNotIn('plan', page['items'][0])
            self.assertNotIn('runner_token', page['items'][0])
            got.add(page['items'][0]['id'])
            cursor = page['next_cursor']
            if cursor is None:
                break
        self.assertEqual(got, ids)

    def test_managed_route_cursor_reads_new_routes_without_replaying_known_actor_lists(self):
        self.added()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            ready = self.to_stage(guard, token, 'ready')
            first = self.store.hosted_seat_route(guard, token, 0)
            self.assertEqual(first['seat']['id'], ready['id'])
            sequence = first['seat']['ready_seq']
            self.assertGreater(sequence, 0)
            self.assertIsNone(self.store.hosted_seat_route(guard, token, sequence)['seat'])
        plan = self.sql("EXPLAIN QUERY PLAN SELECT * FROM hosted_seats WHERE state='ready' AND ready_seq>? ORDER BY ready_seq LIMIT 1", (sequence,))
        self.assertTrue(any('INDEX' in str(row) and 'ready_seq' in str(row) for row in plan), plan)

    def test_ready_route_survives_departure_from_the_provisioning_outcome(self):
        agent = self.added()['agent']['id']
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            ready = self.to_stage(guard, token, 'ready')
            ready_seq = ready['ready_seq']
            for workspace in ('w2', 'w3'):
                created = self.command('workspace.create', {'id': workspace, 'title': workspace, 'team': [agent]})
                self.assertEqual(created['status'], 'committed', created)

            def remove(workspace):
                version = self.store.view('owner', 'workspace', {'workspace_id': workspace})['workspace']['version']
                result = self.command('workspace.member_set', {'actor_id': agent, 'present': False},
                                      {'workspace_id': workspace}, {'workspace_revision': version})
                self.assertEqual(result['status'], 'committed', result)

            remove('w1')
            self.assertEqual(self.store.view(agent, 'workspace', {'workspace_id': 'w1'})['error']['code'], 'FORBIDDEN')
            self.assertEqual(self.store.runner_schedule([])['hosted_seats']['ready_seq'], ready_seq)
            route = self.store.hosted_seat_route(guard, token, 0)['seat']
            self.assertEqual((route['id'], route['workspace_id'], route['ready_seq']), (ready['id'], 'w1', ready_seq))
            self.assertIsNone(self.store.hosted_seat_route(guard, token, ready_seq)['seat'])

            remove('w2')
            self.assertEqual(self.store.runner_schedule([])['hosted_seats']['ready_seq'], ready_seq)
            self.assertEqual(self.store.hosted_seat_route(guard, token, 0)['seat']['id'], ready['id'])
            remove('w3')
            self.assertEqual(self.store.runner_schedule([])['hosted_seats']['ready_seq'], 0)
            self.assertIsNone(self.store.hosted_seat_route(guard, token, 0)['seat'])

    def retry_seat(self, seat, actor='owner', op=None):
        return self.command('workspace.hosted_seat_retry', {}, {'workspace_id': 'w1', 'seat_request_id': seat['id']},
                            {'seat_revision': seat['version']}, actor, op)

    def test_definite_refusal_retries_the_same_safe_stage_without_inviting_again(self):
        result = self.added()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            refused = self.step(guard, token, self.claim(guard, token), 'refused', {'reason': 'host_not_configured'})
            self.store.stop_runner(guard, token)
        receipt = self.retry_seat(refused, op='retry-safe')
        self.assertEqual(receipt.get('status'), 'committed', receipt)
        self.assertEqual(receipt['result']['seat_request_id'], result['seat_request_id'])
        self.assertEqual((receipt['result']['seat']['state'], receipt['result']['seat']['stage']), ('pending', 'profile'))
        self.assertEqual(self.sql('SELECT count(*) FROM hosted_seats'), [(1,)])
        self.assertEqual(self.retry_seat(refused, op='retry-safe'), receipt)
        self.assertEqual(self.sql('SELECT reason FROM hosted_seat_events WHERE state=?', ('refused',)), [('host_not_configured',)])

    def test_uncertain_native_creation_cannot_be_retried_as_another_thread(self):
        self.added()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            seat = self.to_stage(guard, token, 'starting')
            refused = self.step(guard, token, seat, 'refused', {'reason': 'thread_start_uncertain'})
        denied = self.retry_seat(refused)
        self.assertEqual(denied.get('error', {}).get('code'), 'SEAT_REQUIRES_RECONCILIATION', denied)
        self.assertEqual(self.sql('SELECT state,stage,thread_id FROM hosted_seats'), [('refused', 'starting', None)])

    def test_only_current_organizer_can_retry_and_the_exact_seat_revision_is_required(self):
        self.added()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            refused = self.step(guard, token, self.claim(guard, token), 'refused', {'reason': 'host_not_configured'})
        denied = self.retry_seat(refused, actor='agent-b')
        self.assertEqual(denied.get('error', {}).get('code'), 'FORBIDDEN', denied)
        stale = self.retry_seat(dict(refused, version=refused['version'] - 1))
        self.assertEqual(stale.get('error', {}).get('code'), 'REVISION_CONFLICT', stale)


if __name__ == '__main__':
    unittest.main()
