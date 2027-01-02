from __future__ import annotations

"""Hold the exact prompt version across a hosted native start and its receipt."""

import json

from . import builder_wake, checks_watch
from .contract import _json
from .route_pins import RoutePinError
from .runner import CLIENT_PREFIX, MAX_SEQ, RunnerError, _bounded, _refresh_deliveries, _text, _thread


def _key(actor, thread):
    return 'hosted_prompt.' + actor + ':' + thread


def _state(db, actor, thread):
    row = db.execute('SELECT value FROM metadata WHERE key=?', (_key(actor, thread),)).fetchone()
    return json.loads(row[0]) if row else {}


def _write(db, actor, thread, state):
    db.execute('INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
               (_key(actor, thread), _json(state)))


class HostedPrompts:
    def _has_pending_refresh_handoff(self, db, actor):
        try:
            thread = self._hosted_thread(db, actor)
        except RoutePinError:
            return False
        pending = _state(db, actor, thread).get('pending') if thread else None
        return bool(pending and pending.get('refresh_deliveries'))

    def _applied_hosted_prompt_version(self, db, actor):
        try:
            thread = self._hosted_thread(db, actor)
        except RoutePinError:
            return None
        return _state(db, actor, thread).get('applied_version') if thread else None

    def hosted_prompt_for_start(self, guard, runner_token, actor, thread, claim_token, child_id, observation=None):
        """Plan only for a fresh turn on this recipient's current, claimed thread.

        Ask the host for native history when a new version may be sent or an
        earlier start is still unconfirmed. Exact client attribution proves an
        older start. An unchanged last turn proves absence if the host checked
        that the old RPC returned or its app-server was gone before reading
        native history. Otherwise keep the reservation.
        """
        _text(actor, 'actor')
        _thread(thread)
        _text(claim_token, 'claim_token')
        _text(child_id, 'child_id')
        if observation is not None:
            required = {'turn_id', 'active', 'clients', 'settled_client'}
            if (type(observation) is not dict or not required <= set(observation) <= required | {'turn_status', 'announced_seq', 'replay_end', 'refresh_deliveries'} or
                    type(observation['active']) is not bool or type(observation['clients']) is not list or
                    len(observation['clients']) > 128 or any(type(client) is not str or len(client) > 200 for client in observation['clients']) or
                    observation['turn_id'] is None and (observation['active'] or observation['clients'])):
                raise RunnerError('INVALID_ARGUMENT', 'Use the last native turn and its observed client IDs')
            if observation['turn_id'] is not None:
                _text(observation['turn_id'], 'turn_id')
            if observation['settled_client'] is not None:
                _text(observation['settled_client'], 'settled_client')
            native_status = observation.get('turn_status')
            if ('turn_status' in observation and observation['turn_id'] is not None and
                    (native_status not in ('inProgress', 'completed', 'interrupted', 'failed') or
                     (observation['active'] and native_status != 'inProgress'))):
                raise RunnerError('INVALID_ARGUMENT', 'Use the observed native turn status')
            if 'replay_end' in observation and type(observation['replay_end']) is not bool:
                raise RunnerError('INVALID_ARGUMENT', 'Specify whether the host has the exact terminal event')
            if 'announced_seq' in observation:
                _bounded(observation['announced_seq'], 0, MAX_SEQ, 'announced_seq')

        refresh_deliveries = _refresh_deliveries(observation.get('refresh_deliveries', [])) if observation else []

        def action(db, now):
            attempt = db.execute('SELECT a.id,a.captured_seq,r.last_seq FROM wake_attempts a JOIN recipient_schedule r ON r.claim_token=a.claim_token '
                                 'AND r.recipient_id=a.recipient_id WHERE a.claim_token=? AND a.runner_token=? '
                                 'AND a.recipient_id=? AND a.lease_until_ms>?', (claim_token, runner_token, actor, now)).fetchone()
            if attempt is None or self._ownership(self._runner_state(db), guard, runner_token, now) != 'running':
                return {'status': 'stale'}, False
            if self._hosted_thread(db, actor) != thread:
                raise RunnerError('ROUTE_PIN_MISMATCH', 'Use the recipient’s selected hosted thread')
            if not db.execute('SELECT 1 FROM hosted_children WHERE id=? AND runner_token=? AND exited_ms IS NULL',
                              (child_id, runner_token)).fetchone():
                return {'status': 'stale'}, False
            state = _state(db, actor, thread)
            pending = state.get('pending')
            latest = db.execute('SELECT version,body FROM agent_prompt_versions WHERE actor_id=? ORDER BY version DESC LIMIT 1',
                                (actor,)).fetchone()
            wake = builder_wake.selected_claim(db, actor, claim_token)
            if not pending and not wake and (latest is None or latest['version'] <= state.get('applied_version', 0)):
                return {'status': 'active' if observation and observation['active'] else 'current'}, False
            if observation is None:
                reply = {'status': 'inspect'}
                if pending:
                    old = db.execute('SELECT pid,cleanup FROM hosted_children WHERE id=?', (pending['child'],)).fetchone()
                    settled = bool(pending.get('replied') or old is not None and old['cleanup'] == 'confirmed')
                    prior_pid = old['pid'] if not settled and old is not None and pending['child'] != child_id else None
                    reply['pending_start'] = {'client_id': pending['client_id'], 'settled': settled, 'prior_pid': prior_pid}
                    if 'wake_source' in pending:
                        reply['pending_start']['builder_wake'] = True
                    if pending.get('refresh_deliveries'):
                        reply['pending_start']['refresh_handoff'] = True
                return reply, False

            before = observation['turn_id']
            repaired, recovered = False, {}
            if pending:
                if before != pending['previous_turn'] and pending['client_id'] in observation['clients']:
                    if 'wake_source' in pending or pending.get('refresh_deliveries'):
                        if observation.get('turn_status') is None:
                            return {'status': 'unconfirmed'}, False
                        self._recover_start_hand(db, now, actor, thread, pending, observation)
                        recovered["recovered_start"] = {"turn_id": before, "client_id": pending["client_id"]}
                    if pending.get('apply_prompt', True):
                        state.update(applied_version=pending['version'], applied_turn=before)
                elif before != pending['previous_turn'] or observation['settled_client'] != pending['client_id']:
                    return {'status': 'unconfirmed'}, False
                del state['pending']
                repaired = True
            superseded = (recovered and wake and 'wake_source' in pending
                          and builder_wake.supersede_recovered_checks(db, wake, pending))
            if wake and builder_wake.was_delivered(db, actor, wake['source']):
                if repaired:
                    _write(db, actor, thread, state)
                return {'status': 'wake_recorded', **recovered}, repaired
            if superseded:
                # A different result now leads the batch. Discard the stale
                # plan without claiming that the new lead was delivered.
                _write(db, actor, thread, state)
                return {'status': 'stale', **recovered}, True
            version = latest['version'] if latest and latest['version'] > state.get('applied_version', 0) else None
            if observation['active'] or (version is None and not wake):
                if repaired:
                    _write(db, actor, thread, state)
                return {'status': 'active' if observation['active'] else 'current', **recovered}, repaired

            state['pending'] = {'client_id': CLIENT_PREFIX + attempt['id'],
                                'version': version if version is not None else state.get('applied_version', 0),
                                'previous_turn': before, 'child': child_id}
            if wake or refresh_deliveries:
                announced = observation.get('announced_seq', 0)
                if wake and announced > attempt['captured_seq']:
                    raise RunnerError('INVALID_ARGUMENT', 'A wake can only announce captured deliveries')
                if announced > attempt['last_seq']:
                    raise RunnerError('INVALID_ARGUMENT', 'A notice cannot announce a delivery that does not exist')
                state['pending']['announced_seq'] = announced
            if refresh_deliveries:
                state['pending']['refresh_deliveries'] = refresh_deliveries
            if wake:
                state['pending'].update(wake_source=wake['source'], wake_kind=wake['notice']['kind'],
                                        apply_prompt=version is not None)
                # Recovery can run under a different claim with a different batch.
                checks = checks_watch.results(wake["notice"])
                if checks:
                    state['pending']['wake_checks'] = checks
            _write(db, actor, thread, state)
            if version is None:
                return {'status': 'reserved', **recovered}, True
            return {'status': 'prepared', 'version': version, 'body': latest['body'], **recovered}, True

        return self._effect(guard, action)

    def hosted_prompt_start_replied(self, guard, runner_token, actor, thread, client_id, child_id, unsent=False):
        """Distinguish a failed preflight from an RPC that may have reached the seat."""
        def action(db, now):
            if self._ownership(self._runner_state(db), guard, runner_token, now, allow_expired=True) != 'running':
                return {'status': 'stale'}, False
            if self._hosted_thread(db, actor) != thread or not self._own_child(db, guard, runner_token, now, child_id):
                return {'status': 'stale'}, False
            state = _state(db, actor, thread)
            pending = state.get('pending')
            if pending is None or pending['client_id'] != client_id or pending['child'] != child_id or pending.get('replied'):
                return {'status': 'unchanged'}, False
            if unsent is True and (pending.get('wake_kind') == 'checks' or pending.get('wake_checks')):
                # A coordinator change may have invalidated this reservation.
                # No turn/start was sent, so a successor can take over now.
                del state['pending']
            else:
                pending['replied'] = True
            _write(db, actor, thread, state)
            return {'status': 'recorded'}, True
        return self._effect(guard, action)

    def _record_hosted_prompt_hand(self, db, actor, turn):
        if turn['mode'] != 'start':
            return
        thread = turn['thread_id']
        state = _state(db, actor, thread)
        pending = state.get('pending')
        if pending is not None and pending['client_id'] == turn['client_id']:
            if pending.get('apply_prompt', True):
                state.update(applied_version=pending['version'], applied_turn=turn['turn_id'])
            del state['pending']
            _write(db, actor, thread, state)
