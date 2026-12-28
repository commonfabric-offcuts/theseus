from __future__ import annotations

"""Bounded same-actor activity observations and fenced hosted recovery (1104)."""

import json
import sqlite3
import uuid

from . import assessments, builder_wake, delivery, journal, queue_wake, route_pins
from .agent_roles import recorded_agent_owner
from .contract import Refusal, _identifier, _json, _revision


DEFAULT_TURNS = 3
VISIBLE_MS = 24 * 60 * 60 * 1000
REASON = 'Three consecutive completed turns left deliveries pending without recorded CLI activity.'
PREFIX = 'hosted_recovery.v1:'
RECEIPTS = 'hosted_recovery_receipt.v1:'
INTENTS = 'hosted_recovery_intent.v1:'
ROLLOUT_PAGE = 16
ROLLOUT_STATE_LIMIT = 512
ROLLOUT_AGE_MS = 24 * 60 * 60 * 1000
ACTIVITY = 'hosted_cli_activity.v1:'
MAX_RECORD = 32768
REFRESH_REASON = 'The outcome human owner requested a fresh hosted thread.'
REFRESH_BATCH_LIMIT = 32
REFRESH_DELEGATE = 'hosted_refresh_delegate.v1:'
IDLE_REFRESH = 'hosted_idle_refresh.v1:'
MCP_FAILURE_STREAK = 3
MCP_RETRYABLE_STATES = frozenset(('failed', 'cancelled'))
MCP_RECOVERY = 'hosted_connector_recovery.v1:'
MCP_RECOVERY_REASON = 'Three consecutive wakes confirmed that a configured connector could not connect.'


def read(db, key):
    row = db.execute('SELECT substr(CAST(value AS BLOB),1,?) FROM metadata WHERE key=?',
                     (MAX_RECORD + 1, key)).fetchone()
    if row is None:
        return None
    try:
        if len(row[0]) > MAX_RECORD:
            raise ValueError()
        value = json.loads(row[0].decode('utf-8'), object_pairs_hook=route_pins._unique,
                           parse_constant=route_pins._invalid_constant)
        if type(value) is not dict or value.get('v') != 1:
            raise ValueError()
        return value
    except (ValueError, TypeError, RecursionError) as error:
        raise Refusal('HOSTED_RECOVERY_INVALID', 'Preserve the malformed hosted recovery record') from error


def put(db, key, value):
    raw = _json(value)
    if len(raw.encode('utf-8')) > MAX_RECORD:
        raise Refusal('HOSTED_RECOVERY_INVALID', 'Hosted recovery record exceeds its bound')
    db.execute('INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
               (key, raw))


def _bounded(rows):
    rows = list(rows)
    if len(rows) > ROLLOUT_STATE_LIMIT:
        raise ValueError('Incomplete thread inventory')
    return [row[0] for row in rows]


def _protected_threads(db):
    """Runner only. Missing part of the live inventory means retaining everything."""
    limit = ROLLOUT_STATE_LIMIT + 1
    threads = set(_bounded(db.execute('SELECT thread_id FROM hosted_seats LIMIT ?', (limit,))))
    threads.update(_bounded(db.execute('SELECT thread_id FROM hosted_turns INDEXED BY hosted_turns_open '
                                      'WHERE final_status IS NULL LIMIT ?', (limit,))))
    for prefix in (route_pins.KEY_PREFIX, PREFIX):
        keys = _bounded(db.execute('SELECT key FROM metadata WHERE key>=? AND key<? LIMIT ?',
                                   (prefix, prefix[:-1] + ';', limit)))
        for key in keys:
            if prefix == route_pins.KEY_PREFIX:
                # Includes stopped actors and queue routes sharing a home.
                threads.add(route_pins._stored(db, key)['destination']['thread_id'])
                continue
            state = read(db, key)
            if state['probe'] is not None:
                threads.add(state['probe']['thread_id'])
            intent = state['intent']
            if intent is not None and intent['phase'] not in ('committed', 'cancelled'):
                for destination in (intent['old'], intent['new']):
                    if destination is not None:
                        threads.add(route_pins._destination(destination, resolve_root=False)['thread_id'])
            if state['receipt'] is not None:
                threads.add(state['receipt']['new']['thread_id'])
    return threads


class HostedRecovery:
    def _refresh_seat_state(self, db, workspace, actor):
        _identifier(actor, 'actor_id')
        member = self._actor(db, actor)
        if member['kind'] != 'agent' or not db.execute(
                'SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?',
                (workspace['id'], actor)).fetchone():
            raise Refusal('NOT_A_HOSTED_MEMBER', 'Name an enabled hosted agent in this outcome')
        if db.execute('SELECT 1 FROM hosted_seats WHERE agent_id=? AND end_state IS NOT NULL', (actor,)).fetchone():
            raise Refusal('SEAT_ENDED', 'An ending or ended seat cannot be refreshed')
        binding = self._recovery_binding(actor)
        try:
            pin = route_pins._stored(db, route_pins._key(binding))
        except route_pins.RoutePinError as error:
            raise Refusal(error.code, str(error)) from error
        control = self._hosted_control(db, actor)
        if not pin or pin.get('binding') != binding or pin['destination']['kind'] != route_pins.HOSTED_KIND or not control:
            raise Refusal('HOSTED_CONTROL_MISSING', 'This actor has no bound hosted pin and controls')
        if control['desired'] != 'running':
            raise Refusal('HOSTED_SEAT_STOPPED', 'A stopped seat cannot be refreshed')
        return dict(actor_id=actor, execution_revision=control['revision'],
                    thread_id=pin['destination']['thread_id'], destination=pin['destination'])

    @staticmethod
    def _refresh_actors(actors):
        if type(actors) is not list or not 1 <= len(actors) <= REFRESH_BATCH_LIMIT:
            raise Refusal('INVALID_ARGUMENT', 'Name between1 and32 distinct hosted actors')
        for actor in actors:
            _identifier(actor, 'actor_id')
        if len(set(actors)) != len(actors):
            raise Refusal('INVALID_ARGUMENT', 'Name each hosted actor once')
        return actors

    def _eligible_refresh_delegate(self, db, workspace, named):
        control = self._hosted_control(db, named)
        if control and control['owner_id'] != workspace['owner_id']:
            return False
        return (db.execute(
            "SELECT 1 FROM workspace_members m JOIN actors a ON a.id=m.actor_id "
            "WHERE m.workspace_id=? AND m.actor_id=? AND a.enabled=1 AND a.kind='agent' "
            "AND NOT EXISTS (SELECT 1 FROM hosted_seats WHERE agent_id=a.id "
            "AND (state!='ready' OR end_state IS NOT NULL))", (workspace['id'], named)).fetchone()
            and recorded_agent_owner(db, named) == workspace['owner_id'])

    @staticmethod
    def _remove_refresh_grant(db, workspace, member=None):
        # Leaving and rejoining a team must not restore an old grant.
        db.execute("DELETE FROM metadata WHERE key=? AND (? IS NULL OR "
                   "CASE WHEN json_valid(value) THEN json_extract(value,'$.actor_id')=? END)",
                   (REFRESH_DELEGATE + workspace, member, member))

    def _command_workspace_hosted_seat_refresh_delegate_set(self, db, actor, envelope):
        target, args = envelope['target'], envelope['args']
        if (set(target) != {'workspace_id'} or set(args) != {'actor_id', 'present'}
                or type(args['present']) is not bool):
            raise Refusal('INVALID_ARGUMENT', 'Name one outcome, one agent and whether to grant access')
        workspace = self._workspace(db, actor, target['workspace_id'], organise=True)
        self._seat_owner(db, actor, workspace)
        named = _identifier(args['actor_id'], 'actor_id')
        key = REFRESH_DELEGATE + workspace['id']
        if args['present']:
            prior = read(db, key)
            if not self._eligible_refresh_delegate(db, workspace, named):
                raise Refusal('FORBIDDEN', 'Choose an active agent you own on this team')
            if not prior or prior.get('actor_id') != named or prior.get('granted_by') != actor:
                # The grant identity also fences revoke/regrant in one clock tick.
                put(db, key, dict(v=1, actor_id=named, granted_by=actor,
                                  granted_ms=delivery._now_ms(), grant_id=uuid.uuid4().hex))
        else:
            self._remove_refresh_grant(db, workspace['id'], named)
        return dict(workspace_id=workspace['id'], actor_id=named, present=args['present']), []

    def _refresh_access(self, db, actor, workspace_id):
        workspace = self._workspace(db, actor, workspace_id)
        owner = workspace['owner_id']
        self._seat_owner(db, owner, workspace)
        grant = read(db, REFRESH_DELEGATE + workspace_id)
        if grant and (grant.get('granted_by') != owner or not isinstance(grant.get('grant_id'), str) or not grant['grant_id']
                      or not isinstance(grant.get('actor_id'), str) or type(grant.get('granted_ms')) is not int
                      or not self._eligible_refresh_delegate(db, workspace, grant['actor_id'])):
            grant = None
        if actor != owner and (not grant or grant['actor_id'] != actor):
            raise Refusal('FORBIDDEN', 'Only the human owner or their named refresh delegate can refresh seats')
        return workspace, grant

    def _delegate_target(self, db, workspace, named):
        control = self._hosted_control(db, named)
        if (not control or control['owner_id'] != workspace['owner_id'] or not db.execute(
                'SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?',
                (workspace['id'], named)).fetchone()):
            raise Refusal('FORBIDDEN', 'Choose a hosted seat owned by this outcome’s owner on this team')

    def _idle_refresh_generation(self, db, named, thread):
        schedule = db.execute('SELECT pending_count,wake_generation FROM recipient_schedule WHERE recipient_id=?',
                              (named,)).fetchone()
        if (schedule and schedule['pending_count']) or db.execute(
                'SELECT 1 FROM hosted_turns INDEXED BY hosted_turns_open '
                'WHERE thread_id=? AND final_status IS NULL LIMIT 1', (thread,)).fetchone():
            raise Refusal('HOSTED_SEAT_BUSY', 'This seat has a turn open or messages waiting; refresh it when idle')
        return schedule['wake_generation'] if schedule else 0

    @staticmethod
    def _refresh_summary(intent):
        # A delegate needs the thread IDs, never private host paths or other recovery details.
        result = {k: intent[k] for k in ('id', 'phase', 'created_ms', 'committed_ms') if k in intent}
        for key in ('old', 'new'):
            result[key] = {'thread_id': intent[key]['thread_id']} if intent[key] else None
        trigger = intent.get('trigger', {})
        result['trigger'] = {k: trigger[k] for k in ('kind', 'actor_id', 'requested_ms') if k in trigger}
        return result

    def _view_hosted_seat_refresh(self, db, actor, args):
        workspace, grant = self._refresh_access(db, actor, args.get('workspace_id'))
        delegated = actor != workspace['owner_id']
        seats = []
        for named in self._refresh_actors(args.get('actor_ids')):
            if delegated:
                self._delegate_target(db, workspace, named)
            value = self._recovery_record(db, named)
            intent = value.get('intent') or value.get('receipt')
            member = db.execute('SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?',
                                (workspace['id'], named)).fetchone()
            if not member and (not intent or intent.get('trigger', {}).get('workspace_id') != workspace['id']):
                raise Refusal('FORBIDDEN', 'This actor has no seat or refresh history in this outcome')
            try:
                state = self._refresh_seat_state(db, workspace, named)
                seats.append({k: state[k] for k in ('actor_id', 'execution_revision', 'thread_id')})
            except Refusal as error:
                # Status remains readable after Stop or loss of eligibility;
                # the guarded command still refuses the whole request.
                seats.append(dict(actor_id=named, error=dict(code=error.code, message=str(error))))
            seats[-1]['intent'] = self._refresh_summary(intent) if delegated and intent else intent
        return dict(workspace_id=workspace['id'], workspace_revision=workspace['version'],
                    delegate=grant['actor_id'] if grant else None, seats=seats)

    def _command_workspace_hosted_seat_refresh(self, db, actor, envelope):
        if set(envelope['target']) != {'workspace_id'} or set(envelope['args']) != {'seats'}:
            raise Refusal('INVALID_ARGUMENT', 'Name one outcome and its captured hosted seats')
        workspace, grant = self._refresh_access(db, actor, envelope['target']['workspace_id'])
        delegated = actor != workspace['owner_id']
        _revision(envelope['expected'], 'workspace_revision', workspace['version'])
        supplied = envelope['args']['seats']
        if type(supplied) is not list or any(type(s) is not dict or set(s) != {
                'actor_id', 'execution_revision', 'thread_id'} for s in supplied):
            raise Refusal('INVALID_ARGUMENT', 'Use captured actor, control revision and thread for each seat')
        self._refresh_actors([s['actor_id'] for s in supplied])
        plans, superseded = [], []
        # No metadata mutation until every member, control, pin and prior intent is admitted.
        for sent in supplied:
            if delegated:
                if sent['actor_id'] == actor:
                    raise Refusal('FORBIDDEN', 'A delegate cannot refresh their own seat')
                self._delegate_target(db, workspace, sent['actor_id'])
            state = self._refresh_seat_state(db, workspace, sent['actor_id'])
            if delegated:
                generation = self._idle_refresh_generation(db, sent['actor_id'], state['thread_id'])
            if type(sent['execution_revision']) is not int or sent['execution_revision'] != state['execution_revision']:
                raise Refusal('REVISION_CONFLICT', 'This hosted control changed; read it again')
            if sent['thread_id'] != state['thread_id']:
                raise Refusal('ROUTE_PIN_MISMATCH', 'This hosted pin changed; preserve the original request')
            value = self._recovery_record(db, sent['actor_id'])
            intent = value.get('intent')
            # No native creation is authorized before 'creating'. An offline
            # runner must not leave an expired, unstarted grant in the way.
            if (intent and intent['phase'] == 'ready' and 'grant_id' in intent.get('trigger', {})
                    and self._refresh_context(db, state['actor_id'], intent) != {
                        'revision': intent['context']['revision']}):
                superseded.append((value['binding'], dict(intent, phase='cancelled')))
                intent = None
            if intent and intent['phase'] not in ('committed', 'cancelled'):
                if (intent.get('trigger', {}).get('kind') != 'seat_refresh'
                        or intent['trigger']['actor_id'] != actor or intent['trigger']['workspace_id'] != workspace['id']
                        or (delegated and intent['trigger'].get('grant_id') != grant['grant_id'])
                        or intent['old'] != state['destination']
                        or intent['context']['revision'] != state['execution_revision']):
                    raise Refusal('HOSTED_RECOVERY_IN_PROGRESS', 'Reconcile the existing recovery before another refresh')
                plans.append((state, value, False))
                continue
            now = delivery._now_ms()
            value['intent'] = dict(id='hr-' + uuid.uuid4().hex, phase='ready', old=state['destination'], new=None,
                origin=(value.get('receipt') or {}).get('origin', state['destination']),
                context=dict(revision=state['execution_revision'], config_sha256=None),
                turns=[], triggering_turns=[], created_ms=now, reason=REFRESH_REASON,
                trigger=dict(kind='seat_refresh', operation_id=envelope['operation_id'],
                             actor_id=actor, workspace_id=workspace['id'], requested_ms=now))
            if delegated:
                value['intent']['trigger'].update(grant_id=grant['grant_id'], wake_generation=generation)
                value['intent']['reason'] = 'The outcome’s named delegate requested a fresh hosted thread.'
            value['streak'] = []
            plans.append((state, value, True))
        for binding, prior in superseded:
            put(db, INTENTS + prior['id'], dict(v=1, binding=binding, **prior))
        for state, value, changed in plans:
            if changed:
                self._save_recovery(db, state['actor_id'], value)
                db.execute('UPDATE recipient_schedule SET unanswered_wakes=0,named_seq=NULL,retry_count=0,'
                           'next_due_ms=CASE WHEN claim_token IS NULL THEN ? ELSE claim_until_ms END '
                           'WHERE recipient_id=? AND pending_count>0',
                           (value['intent']['created_ms'], state['actor_id']))
        intents = [dict(self._refresh_summary(v['intent']) if delegated else v['intent'], actor_id=s['actor_id'])
                   for s, v, unused in plans]
        return dict(workspace_id=workspace['id'], intents=intents), []

    def _refresh_context(self, db, actor, intent):
        trigger = intent['trigger']
        try:
            requester = trigger['actor_id']
            workspace, grant = self._refresh_access(db, requester, trigger['workspace_id'])
            state = self._refresh_seat_state(db, workspace, actor)
            if requester != workspace['owner_id']:
                self._delegate_target(db, workspace, actor)
                if (actor == requester or trigger.get('grant_id') != grant['grant_id']
                        or trigger.get('wake_generation') != self._idle_refresh_generation(
                            db, actor, state['thread_id'])):
                    return None
            elif 'grant_id' in trigger:
                return None
        except Refusal:
            return None
        if state['destination'] != intent['old']:
            return None
        return dict(revision=state['execution_revision'])

    def _recovery_binding(self, actor):
        return dict(instance_id=self.instance_id, actor_id=actor, db_path=str(self.path),
                    authority_id=self.binding['authority_id'], authority_epoch=self.binding['authority_epoch'])

    def _recovery_record(self, db, actor):
        value = read(db, PREFIX + actor)
        if value and value.get('binding') != self._recovery_binding(actor):
            raise Refusal('HOSTED_RECOVERY_BINDING_MISMATCH', 'Retain the original recovery binding')
        return value or dict(v=1, binding=self._recovery_binding(actor), streak=[], probe=None, intent=None, receipt=None)

    def _save_recovery(self, db, actor, value):
        put(db, PREFIX + actor, value)
        intent = value.get('intent')
        if intent:
            put(db, INTENTS + intent['id'], dict(v=1, binding=value['binding'], **intent))
        # A real delivery would invalidate an idle request. Keep a small
        # lookup by routed actor for the runner, in the same transaction.
        if (intent and 'grant_id' in intent.get('trigger', {})
                and intent['phase'] in ('ready', 'created', 'prepared')):
            db.execute('INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)',
                       (IDLE_REFRESH + actor, intent['id']))
        else:
            db.execute('DELETE FROM metadata WHERE key=?', (IDLE_REFRESH + actor,))

    def _cli_seq(self, db, actor):
        value = read(db, ACTIVITY + actor)
        if value is None:
            return 0
        if value.get('binding') != self._recovery_binding(actor) or type(value.get('seq')) is not int or value['seq'] < 0:
            raise Refusal('HOSTED_ACTIVITY_INVALID', 'Retain the original activity binding')
        return value['seq']

    def _cli_observed_in_turn(self, db, actor, seq):
        value = self._recovery_record(db, actor)
        probe = value.get('probe')
        return (isinstance(probe, dict) and type(probe.get('cli_seq')) is int
                and seq > probe['cli_seq'])

    def _cli_activity(self, actor, write):
        from .store import _connect
        # This is entered by the actual selected CLI/transport, not a command
        # string event. It has no runner privilege and never acknowledges work.
        with self._authority.shared() as fence:
            db, _ = _connect(self.path, write=write, fence=fence)
            try:
                db.execute('BEGIN')
                fence.verify()
                self._check_instance(db)
                self._actor(db, actor)
                if write and self._hosted_thread(db, actor) is None:
                    return dict(v=1, seq=0)
                seq = self._cli_seq(db, actor)
                if write:
                    # One successful observation is enough for this turn,
                    # including a call before turn/start's answer. Read first
                    # so later CLI reads need no optional write lock.
                    if self._cli_observed_in_turn(db, actor, seq):
                        return dict(v=1, seq=seq)
                    db.rollback()
                    db.execute('BEGIN IMMEDIATE')
                    fence.verify()
                    self._check_instance(db)
                    self._actor(db, actor)
                    seq = self._cli_seq(db, actor)
                    # A concurrent CLI may have recorded the same probe while
                    # this connection waited for the writer.
                    if self._cli_observed_in_turn(db, actor, seq):
                        return dict(v=1, seq=seq)
                    seq += 1
                    put(db, ACTIVITY + actor, dict(v=1, binding=self._recovery_binding(actor), seq=seq))
                    fence.verify()
                    journal.commit(db, self.path)
                return dict(v=1, seq=seq)
            except sqlite3.Error as error:
                from .store import StoreOpenError
                from .runner_faults import busy
                raise StoreOpenError('DATABASE_BUSY' if busy(error) else 'HOSTED_ACTIVITY_UNCONFIRMED',
                                     'CLI activity could not be confirmed', retryable=busy(error)) from error
            finally:
                try:
                    if db.in_transaction: db.rollback()
                finally:
                    db.close()

    def observe_cli(self, actor):
        from .store import StoreOpenError
        try:
            return self._cli_activity(actor, True)
        except StoreOpenError as error:
            if error.code not in ('DATABASE_BUSY', 'HOSTED_ACTIVITY_UNCONFIRMED'):
                raise
            # Optional activity telemetry never decides the actual command's
            # outcome. Actor/binding/authority/route and command refusals are
            # outside this catch. A lost observation may cause replacement
            # after three turns; the reason therefore says "recorded" activity.
            return dict(v=1, seq=None)

    def cli_activity(self, actor):
        return self._cli_activity(actor, False)

    def _recovery_context(self, db, actor, destination):
        binding = self._recovery_binding(actor)
        key, expected = route_pins._key(binding), dict(v=1, binding=binding, destination=destination)
        self._actor(db, actor)
        if db.execute('SELECT 1 FROM hosted_seats WHERE agent_id=? AND end_state IS NOT NULL', (actor,)).fetchone():
            return None
        if route_pins._stored(db, key, expected) is None:
            raise route_pins.RoutePinError('ROUTE_PIN_MISSING', 'Explicit provisioning is required')
        control = self._hosted_control_read(db, actor)
        if (not control or control.get('desired') != 'running' or control.get('ending') or control.get('fault')
                or destination['kind'] != route_pins.HOSTED_KIND):
            return None
        schedule = db.execute('SELECT * FROM recipient_schedule WHERE recipient_id=?', (actor,)).fetchone()
        if not schedule or not schedule['pending_count'] or self._pending_head(db, actor) is None:
            return None
        return dict(cli_seq=self._cli_seq(db, actor), revision=control['revision'])

    def begin_hosted_observation(self, guard, token, actor, destination, claim_token, capable, fingerprint=None):
        destination = route_pins._request(self, actor, destination)[1]['destination']
        if type(capable) is not bool:
            raise Refusal('INVALID_ARGUMENT', 'Name whether the selected CLI supports activity observations')
        def action(db, now):
            if self._ownership(self._runner_state(db), guard, token, now) != 'running':
                return {'status':'stale'}, False
            claim = db.execute('SELECT recipient_id,claim_until_ms FROM recipient_schedule WHERE claim_token=?', (claim_token,)).fetchone()
            if not claim or claim['recipient_id'] != actor or claim['claim_until_ms'] <= now:
                return {'status':'stale'}, False
            if not queue_wake.still_current(self, db, actor, claim_token, now):
                return {'status':'stale'}, False
            start = builder_wake.start_status(self, db, actor, claim_token, now)
            if start == 'restart_pending':
                return {'status':start}, builder_wake.record_superseded(db, actor, claim_token)
            if start != 'current':
                return {'status':start}, False
            context = self._recovery_context(db, actor, destination)
            if context is not None:
                context['config_sha256'] = fingerprint
            value = self._recovery_record(db, actor)
            if value['intent'] and value['intent']['phase'] in ('committed', 'cancelled'):
                value.update(intent=None, streak=[])
            observed = {'status': 'observed'}
            runtime = self._seat_turn_runtime(db, actor)
            if runtime:
                observed['runtime'] = runtime
            probe = value['probe']
            # A steer does not restart the interval of an already observed turn.
            if probe and probe.get('thread_id') == destination['thread_id'] and probe.get('turn_id'):
                return observed, False
            value['probe'] = dict(context or {}, thread_id=destination['thread_id'], turn_id=None,
                                  claim_token=claim_token, capable=capable and context is not None and isinstance(fingerprint, str) and len(fingerprint) == 64, runner_token=token)
            self._save_recovery(db, actor, value)
            return observed, True
        return self._effect(guard, action)

    def _recovery_handed(self, db, attempt, turn):
        value = self._recovery_record(db, attempt['recipient_id'])
        probe = value['probe']
        if (probe and probe['claim_token'] == attempt['claim_token'] and probe['runner_token'] == attempt['runner_token']
                and probe['thread_id'] == turn['thread_id']):
            probe['turn_id'] = turn['turn_id']
            self._save_recovery(db, attempt['recipient_id'], value)

    def _recovery_pending(self, db, actor):
        group = db.execute('SELECT id,pending_count FROM delivery_groups INDEXED BY eligible_heads '
                           'WHERE recipient_id=? AND active=1 AND pending_count>0 ORDER BY first_pending_seq LIMIT 1', (actor,)).fetchone()
        if group is None:
            return None
        head = db.execute("SELECT id,seq FROM deliveries INDEXED BY pending_group_deliveries WHERE group_id=? AND state='pending' ORDER BY seq LIMIT 1", (group['id'],)).fetchone()
        return dict(delivery_id=head['id'], seq=head['seq'], group_pending=group['pending_count']) if head else None

    def _recovery_completed(self, db, actor, thread, turn, status, unseen, now):
        if read(db, PREFIX + actor) is None:
            return
        value = self._recovery_record(db, actor)
        probe, value['probe'] = value['probe'], None
        context = None
        if (probe and probe['thread_id'] == thread and probe['turn_id'] == turn and probe['capable']
                and not self._retired_agent(db, actor)
                and probe['runner_token'] == self._runner_state(db)['runner_token']):
            key = route_pins._key(self._recovery_binding(actor))
            pin = route_pins._stored(db, key)
            if pin and pin['destination']['thread_id'] == thread:
                context = self._recovery_context(db, actor, pin['destination'])
                if context is not None: context['config_sha256'] = probe.get('config_sha256')
        eligible = (status == 'completed' and not unseen and context is not None
                    and context['cli_seq'] == probe.get('cli_seq') and context['revision'] == probe.get('revision'))
        old = value['streak']
        if eligible and self._recovery_pending(db, actor) is None:
            eligible = False
        if not eligible:
            value['streak'] = []
        else:
            # Calls between turns/control changes also break consecutiveness.
            same = old and old[-1]['context'] == context and old[-1]['thread_id'] == thread
            value['streak'] = ((old if same else []) + [dict(turn_id=turn, thread_id=thread, context=context, pending=self._recovery_pending(db, actor))])[-DEFAULT_TURNS:]
            if len(value['streak']) == DEFAULT_TURNS and not value['intent']:
                value['intent'] = dict(id='hr-' + uuid.uuid4().hex, phase='ready', old=pin['destination'], new=None,
                    origin=(value.get('receipt') or {}).get('origin', pin['destination']), context=context,
                    turns=[x['turn_id'] for x in value['streak']], triggering_turns=list(value['streak']), created_ms=now, reason=REASON)
                # The third unanswered wake ordinarily parks. This explicit
                # recovery intent must get its next dispatch without a person
                # manufacturing a fourth message. Work itself remains pending.
                db.execute('UPDATE recipient_schedule SET unanswered_wakes=0,named_seq=NULL WHERE recipient_id=?', (actor,))
        self._save_recovery(db, actor, value)

    def _clear_connector_recovery(self, db, actor, *, handed=False):
        # An intervening refusal clears a partial streak. Only a successful
        # handoff releases the automatic allowance after it has been spent.
        sql = ("DELETE FROM metadata WHERE key=? AND "
               "CASE WHEN json_valid(value) THEN json_extract(value,'$.binding')=? END")
        if not handed:
            sql += " AND CASE WHEN json_valid(value) THEN json_extract(value,'$.used')=0 END"
        db.execute(sql, (MCP_RECOVERY + actor, _json(self._recovery_binding(actor))))

    def _record_connector_refusal(self, db, attempt, failure, now):
        actor = attempt['recipient_id']
        destination = failure['destination']
        binding = self._recovery_binding(actor)
        key = route_pins._key(binding)
        expected = dict(v=1, binding=binding, destination=destination)
        child = db.execute('SELECT codex_home FROM hosted_children WHERE id=? AND runner_token=? '
                           'AND user_agent IS NOT NULL AND exited_ms IS NULL',
                           (failure['child_id'], attempt['runner_token'])).fetchone()
        if (child is None or child['codex_home'] != destination.get('codex_home')
                or destination['kind'] != route_pins.HOSTED_KIND or route_pins._stored(db, key) != expected):
            return self._clear_connector_recovery(db, actor)
        context = self._recovery_context(db, actor, destination)
        if context is None:
            return self._clear_connector_recovery(db, actor)
        context['config_sha256'] = failure['fingerprint']
        budget_key = MCP_RECOVERY + actor
        streak = read(db, budget_key)
        if streak and streak.get('binding') != binding:
            raise Refusal('HOSTED_RECOVERY_BINDING_MISMATCH', 'Retain the original recovery binding')
        if streak and streak['used']:
            return
        same = (streak and streak['old'] == destination and streak['context'] == context
                and streak.get('server_sha256') == failure['server_sha256'])
        count = streak['count'] if same else 0
        count = min(count + 1, MCP_FAILURE_STREAK)
        used = False
        if count == MCP_FAILURE_STREAK:
            value = self._recovery_record(db, actor)
            intent = value['intent']
            if intent is None or intent['phase'] in ('cancelled', 'committed'):
                value['intent'] = dict(id='hr-' + uuid.uuid4().hex, phase='ready', old=destination, new=None,
                    origin=(value.get('receipt') or {}).get('origin', destination), context=context,
                    turns=[], triggering_turns=[], created_ms=now, reason=MCP_RECOVERY_REASON,
                    trigger=dict(kind='connector_refusal', attempt_id=attempt['id'], status=failure['status']))
                value['streak'] = []
                self._save_recovery(db, actor, value)
                used = True
        put(db, budget_key, dict(v=1, binding=binding, old=destination, context=context, count=count, used=used,
                                 server_sha256=failure['server_sha256']))

    def hosted_recovery(self, guard, token, actor, destination, action='read', args=None, fingerprint=None):
        destination = route_pins._request(self, actor, destination)[1]['destination']
        args = args or {}
        allowed = {'read':set(), 'creating':{'intent_id'}, 'created':{'intent_id','thread_id'},
                   'persisted':{'intent_id'}, 'activate':{'intent_id'}, 'failed':{'intent_id'},
                   'connector_exhausted':{'intent_id'}, 'refresh_busy':{'intent_id'}}
        if action not in allowed or type(args) is not dict or set(args) != allowed[action]:
            raise Refusal('INVALID_ARGUMENT', 'Use the exact hosted recovery phase fields')
        def effect(db, now):
            if self._ownership(self._runner_state(db), guard, token, now) != 'running':
                return {'status':'stale'}, False
            value = self._recovery_record(db, actor)
            intent = value['intent']
            if action == 'created' and (intent is None or args['intent_id'] != intent['id']):
                prior = read(db, INTENTS + args['intent_id'])
                if (not prior or prior.get('binding') != value['binding'] or prior.get('old') != destination
                        or 'creation_started_ms' not in prior):
                    raise Refusal('HOSTED_RECOVERY_STALE', 'Retain the original authorized creation')
                new = route_pins._destination(dict(destination, thread_id=args['thread_id']), resolve_root=False)
                if new == destination or prior['new'] is not None and prior['new'] != new:
                    raise Refusal('HOSTED_RECOVERY_ID_MISMATCH', 'This intent already has its one new thread')
                if prior['phase'] == 'committed':
                    return {'status':'late', 'intent':prior}, False
                prior.update(new=new, phase='cancelled')
                put(db, INTENTS + prior['id'], prior)
                return {'status':'late', 'intent':prior}, True
            if action != 'read' and (intent is None or args['intent_id'] != intent['id']):
                # A response can race a stop, resume and new refresh. Only
                # acknowledge a known, superseded operation for this exact
                # seat and pin. Never run its callback against the successor.
                prior = read(db, INTENTS + args['intent_id'])
                if (action in ('creating', 'persisted', 'activate', 'failed', 'connector_exhausted', 'refresh_busy')
                        and prior and prior.get('binding') == value['binding'] and prior.get('old') == destination
                        and prior.get('phase') == 'cancelled'):
                    return {'status': 'late', 'intent': None}, False
                if intent is not None:
                    raise Refusal('HOSTED_RECOVERY_STALE', 'Retain the original recovery identity')
            if intent is None:
                self._recovery_context(db, actor, destination)
                return {'status':'ok', 'intent':None}, False
            if action == 'connector_exhausted' and intent.get('trigger', {}).get('kind') != 'connector_refusal':
                raise Refusal('HOSTED_RECOVERY_STALE', 'Only automatic connector repair can exhaust its allowance')
            if action == 'created' and intent['new'] is not None and intent['new']['thread_id'] != args['thread_id']:
                raise Refusal('HOSTED_RECOVERY_ID_MISMATCH', 'This intent already has its one new thread')
            if intent['phase'] == 'committed' and intent['new'] == destination:
                return {'status':'ok', 'intent':None}, False
            if intent['old'] != destination:
                raise Refusal('ROUTE_PIN_MISMATCH', 'Recovery names another original destination')
            if intent['phase'] == 'committed':
                return {'status':'ok', 'intent':intent}, False
            # A late creation answer must retain its one id even if control or
            # pending work changed meanwhile. Activation still rechecks below.
            if action == 'created':
                new = route_pins._destination(dict(destination, thread_id=args['thread_id']), resolve_root=False)
                if new == intent['old']:
                    raise Refusal('HOSTED_RECOVERY_ID_MISMATCH', 'Recovery requires a new thread identity')
                if intent['new'] is not None and intent['new'] != new:
                    raise Refusal('HOSTED_RECOVERY_ID_MISMATCH', 'This intent already has its one new thread')
                if intent['phase'] not in ('creating','created','uncertain','prepared','cancelled') or 'creation_started_ms' not in intent:
                    raise Refusal('HOSTED_RECOVERY_STALE', 'Creation was not authorized for this intent')
                intent.update(new=new, phase=intent['phase'] if intent['phase'] in ('cancelled','prepared') else 'created')
            else:
                trigger = intent.get('trigger', {}).get('kind')
                manual = trigger == 'seat_refresh'
                context = self._refresh_context(db, actor, intent) if manual else self._recovery_context(db, actor, destination)
                if context is not None:
                    context['config_sha256'] = fingerprint
                if (manual and intent['phase'] == 'ready' and intent['context'].get('config_sha256') is None
                        and type(fingerprint) is str and len(fingerprint) == 64
                        and context is not None and context['revision'] == intent['context']['revision']):
                    intent['context']['config_sha256'] = fingerprint
                active = db.execute('SELECT 1 FROM hosted_turns INDEXED BY hosted_turns_open WHERE thread_id=? AND final_status IS NULL LIMIT 1',
                                    (destination['thread_id'],)).fetchone()
                if context != intent['context'] or (action == 'refresh_busy' and 'grant_id' in intent.get('trigger', {})):
                    intent['phase'] = 'cancelled'
                elif active and trigger in ('seat_refresh', 'connector_refusal'):
                    self._save_recovery(db, actor, value)
                    return {'status':'waiting', 'intent':intent,
                            **({'create':False} if action == 'creating' else {})}, True
                elif active:
                    intent['phase'] = 'cancelled'
                elif action == 'creating' and intent['phase'] == 'ready':
                    intent.update(phase='creating', creation_started_ms=now)
                    self._save_recovery(db, actor, value)
                    return {'status':'ok', 'intent':intent, 'create':True}, True
                elif action == 'failed' and intent['phase'] == 'creating':
                    intent['phase'] = 'uncertain'
                elif action == 'connector_exhausted' and intent['phase'] == 'prepared':
                    intent.update(phase='cancelled', connector_exhausted_ms=now)
                elif action == 'persisted' and intent['phase'] == 'created':
                    intent['phase'] = 'prepared'
                elif action == 'activate' and intent['phase'] == 'prepared':
                    binding = self._recovery_binding(actor)
                    key, old = route_pins._key(binding), dict(v=1, binding=binding, destination=destination)
                    route_pins._stored(db, key, old)
                    put(db, key, dict(old, destination=intent['new']))
                    intent.update(phase='committed', committed_ms=now)
                    value['receipt'] = dict(intent)
                    put(db, RECEIPTS + intent['id'], dict(v=1, binding=value['binding'], **intent))
                    db.execute('UPDATE recipient_schedule SET handed_seq=NULL,retry_count=0,next_due_ms=CASE WHEN claim_token IS NULL THEN ? ELSE claim_until_ms END WHERE recipient_id=?', (now,actor))
            self._save_recovery(db, actor, value)
            return {'status':'ok', 'intent':intent, **({'create':False} if action == 'creating' else {})}, True
        return self._effect(guard, effect)

    def _rollout_candidates(self, db, now, keys):
        candidates = []
        try:
            protected = _protected_threads(db) if keys else set()
            for key in keys:
                receipt = read(db, key)
                binding = receipt['binding']
                actor = binding['actor_id']
                if (key != RECEIPTS + receipt['id'] or binding != self._recovery_binding(actor)
                        or receipt['phase'] != 'committed' or type(receipt['committed_ms']) is not int
                        or not 0 < receipt['committed_ms'] <= now - ROLLOUT_AGE_MS
                        or read(db, INTENTS + receipt['id']) != receipt):
                    continue
                old = route_pins._destination(receipt['old'], resolve_root=False)
                new = route_pins._destination(receipt['new'], resolve_root=False)
                if (old['kind'] != route_pins.HOSTED_KIND or old['thread_id'] in protected
                        or new == old or new != dict(old, thread_id=new['thread_id'])):
                    continue
                # An assessor can attach an unpinned thread after replacement.
                if db.execute('SELECT 1 FROM metadata WHERE key=?',
                              (assessments.THREAD + old['thread_id'],)).fetchone():
                    continue
                # This replacement (or a subsequent one from the same
                # origin) must still explain the actor's current pin.
                pin = route_pins._stored(db, route_pins._key(binding))
                latest = self._recovery_record(db, actor)['receipt']
                if (pin and latest and pin['binding'] == binding and latest['phase'] == 'committed'
                        and latest['origin'] == receipt['origin'] and latest['new'] == pin['destination']
                        and pin['destination'] == dict(old, thread_id=pin['destination']['thread_id'])):
                    candidates.append(dict(key=key, home=old['codex_home'], thread=old['thread_id']))
        except (Refusal, route_pins.RoutePinError, KeyError, TypeError, ValueError):
            # A damaged inventory cannot authorize retirement or stop dispatch.
            candidates = []
        return candidates

    def hosted_rollout_page(self, guard, token, after):
        """A page of committed replacements, fenced again after the slow copy."""
        def effect(db, now):
            ownership = self._ownership(self._runner_state(db), guard, token, now)
            if ownership != 'running':
                return dict(status=ownership), False
            keys = [row[0] for row in db.execute(
                'SELECT key FROM metadata WHERE key>? AND key<? ORDER BY key LIMIT ?',
                (after or RECEIPTS, RECEIPTS[:-1] + ';', ROLLOUT_PAGE))]
            candidates = self._rollout_candidates(db, now, keys)
            return dict(status='ok', candidates=candidates,
                        after=keys[-1] if len(keys) == ROLLOUT_PAGE else ''), False
        return self._effect(guard, effect)

    def reserve_hosted_rollout(self, guard, token, candidate, checksum):
        """Serialize the last reference check and retirement with assessment.attach."""
        def effect(db, now):
            state = self._runner_state(db)
            ownership = self._ownership(state, guard, token, now)
            if ownership != 'running':
                return dict(status=ownership), False
            if self._rollout_candidates(db, now, [candidate['key']]) != [candidate]:
                return dict(status='retain'), False
            # The assessment index and this reservation share BEGIN IMMEDIATE.
            # Keep the decision across a crash between commit and unlink.
            key = assessments.ROLLOUT_RETIREMENT + candidate['thread']
            reservation = dict(v=1, receipt=candidate['key'], sha256=checksum)
            try:
                prior = read(db, key)
            except Refusal:
                return dict(status='retain'), False
            if prior is not None and prior != reservation:
                return dict(status='retain'), False
            if self._ownership(state, guard, token, delivery._now_ms()) != 'running':
                return dict(status='lost'), False
            if prior is None:
                put(db, key, reservation)
            return dict(status='reserved', lease_until_ms=state['lease_until_ms']), prior is None
        return self._effect(guard, effect, content_unchanged=True)

    def _resolve_recovered_pin(self, db, actor, expected, actual):
        value = self._recovery_record(db, actor)
        receipt = value.get('receipt')
        if (actual and actual['binding'] == expected['binding'] and receipt and receipt['phase'] == 'committed'
                and receipt['origin'] == expected['destination'] and receipt['new'] == actual['destination']):
            return actual
        raise route_pins.RoutePinError('ROUTE_PIN_MISMATCH', 'No committed same-binding recovery connects this configured origin')

    def _recovery_health(self, db, actor, now):
        try:
            value = self._recovery_record(db, actor)
            receipt = value.get('receipt')
            visible = receipt if receipt and 0 <= now - receipt['committed_ms'] < VISIBLE_MS else None
            intent = value.get('intent')
            return dict(replacement=visible, recovery_state=intent['phase'] if intent else None) if receipt or intent else {}
        except (Refusal, KeyError, TypeError):
            return dict(replacement=None, recovery_state='invalid')
