from __future__ import annotations

"""Hold the exact prompt version across a hosted native start and its receipt."""

import json

from . import builder_wake
from .contract import _json
from .route_pins import RoutePinError
from .runner import CLIENT_PREFIX, RunnerError, _text, _thread


def _key(actor, thread):
    return 'hosted_prompt.' + actor + ':' + thread


def _state(db, actor, thread):
    row = db.execute('SELECT value FROM metadata WHERE key=?', (_key(actor, thread),)).fetchone()
    return json.loads(row[0]) if row else {}


def _write(db, actor, thread, state):
    db.execute('INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
               (_key(actor, thread), _json(state)))


class HostedPrompts:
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
            if (type(observation) is not dict or set(observation) != {'turn_id', 'active', 'clients', 'settled_client'} or
                    type(observation['active']) is not bool or type(observation['clients']) is not list or
                    len(observation['clients']) > 128 or any(type(client) is not str or len(client) > 200 for client in observation['clients']) or
                    observation['turn_id'] is None and (observation['active'] or observation['clients'])):
                raise RunnerError('INVALID_ARGUMENT', 'Use the last native turn and its observed client IDs')
            if observation['turn_id'] is not None:
                _text(observation['turn_id'], 'turn_id')
            if observation['settled_client'] is not None:
                _text(observation['settled_client'], 'settled_client')

        def action(db, now):
            attempt = db.execute('SELECT a.id FROM wake_attempts a JOIN recipient_schedule r ON r.claim_token=a.claim_token '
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
                return reply, False

            before = observation['turn_id']
            repaired = False
            if pending:
                if before != pending['previous_turn'] and pending['client_id'] in observation['clients']:
                    if pending['version'] is not None:
                        state.update(applied_version=pending['version'], applied_turn=before)
                    if 'wake_source' in pending:
                        builder_wake.record_delivery(db, actor, pending['wake_source'])
                elif before != pending['previous_turn'] or observation['settled_client'] != pending['client_id']:
                    return {'status': 'unconfirmed'}, False
                del state['pending']
                repaired = True
            if wake and builder_wake.was_delivered(db, actor, wake['source']):
                if repaired:
                    _write(db, actor, thread, state)
                return {'status': 'wake_recorded'}, repaired
            version = latest['version'] if latest and latest['version'] > state.get('applied_version', 0) else None
            if observation['active'] or (version is None and not wake):
                if repaired:
                    _write(db, actor, thread, state)
                return {'status': 'active' if observation['active'] else 'current'}, repaired

            state['pending'] = {'client_id': CLIENT_PREFIX + attempt['id'], 'version': version,
                                'previous_turn': before, 'child': child_id}
            if wake:
                state['pending']['wake_source'] = wake['source']
            _write(db, actor, thread, state)
            if version is None:
                return {'status': 'reserved'}, True
            return {'status': 'prepared', 'version': version, 'body': latest['body']}, True

        return self._effect(guard, action)

    def hosted_prompt_start_replied(self, guard, runner_token, actor, thread, client_id, child_id):
        """Retain that the exact native start RPC came back with no hand."""
        def action(db, now):
            if self._ownership(self._runner_state(db), guard, runner_token, now, allow_expired=True) != 'running':
                return {'status': 'stale'}, False
            if self._hosted_thread(db, actor) != thread or not self._own_child(db, guard, runner_token, now, child_id):
                return {'status': 'stale'}, False
            state = _state(db, actor, thread)
            pending = state.get('pending')
            if pending is None or pending['client_id'] != client_id or pending['child'] != child_id or pending.get('replied'):
                return {'status': 'unchanged'}, False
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
            if pending['version'] is not None:
                state.update(applied_version=pending['version'], applied_turn=turn['turn_id'])
            del state['pending']
            _write(db, actor, thread, state)
