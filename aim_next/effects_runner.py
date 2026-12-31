from __future__ import annotations

import argparse
import itertools
import json
from pathlib import Path
import re
import subprocess
import sys
import time

from . import broker_routes, checks_poll, codex_host, hosted_notice, machine_health, owner_signal, rollout_archive
from . import wake_adapter, wake_diagnostics, work_context
from .contract import Refusal, StoreError
from .authority import AuthorityError, GuardBusy
from .route_pins import RoutePinError
from .runner import LEASE_LOST_EXIT, STARTUP_DATABASE_BUSY_EXIT, RunnerError
from .store import WRITE_BUSY_MS, StoreOpenError
from .effects_watch import NativeWatch
from .profile import ProfileError, load_profile, read_binding
from .seat_host import SeatHost
from .runner_faults import describe as safe_fault
from .owner_signal_transport import SignalTransport
from . import runner_sources


_UNCONFIRMED_WATCHES = []
# A hosted notice reads at most this many pages of the recipient's pending deliveries.
NOTICE_PAGES = 5
STORAGE_BACKOFF = (.1, .2, .4, .8, 1.0)
STORAGE_BUDGET = WRITE_BUSY_MS / 1000 + sum(STORAGE_BACKOFF)
RUNNER_LEASE_MS = 120_000
_STARTUP_CODE = re.compile(r'[A-Za-z_]{1,64}')
_ATTEMPT_ID = re.compile(r'a-[0-9a-f]{32}')
_PIN_BINDING_CODES = frozenset(('ROUTE_PIN_MISSING', 'ROUTE_PIN_MISMATCH', 'ROUTE_PIN_INVALID',
                                'INVALID_ROUTE_DESTINATION', 'INVALID_ARGUMENT', 'INVALID_ACTOR',
                                'AUTHORITY_CHANGED', 'INVALID_BINDING'))
# Only these literal names and codes may reach the runner log. Arguments,
# exception messages and arbitrary attributes can include private data.
_CORE_CALLS = frozenset({
    'acquire_runner', 'resume_runner', 'renew_runner', 'runner_schedule', 'claim_wakes', 'finish_wake',
    'record_runner_child', 'record_machine_health', 'record_checks_poll', 'claim_owner_signal',
    'finish_owner_signal', 'begin_hosted_observation', 'end_hosted_child', 'end_hosted_turn',
    'hosted_child_ready', 'hosted_controls', 'hosted_prompt_for_start', 'hosted_prompt_start_replied',
    'hosted_recovery', 'hosted_seat_claim', 'hosted_seat_endings', 'hosted_seat_late_thread',
    'hosted_seat_retire', 'hosted_seat_route', 'hosted_seat_route_refuse', 'hosted_seat_step',
    'hosted_turn_seen', 'open_hosted_turns', 'publish_queue_hosted_routes', 'record_wake_read',
    'record_hosted_child', 'record_hosted_connector_health', 'record_hosted_quota', 'hosted_rollout_page',
    'reserve_hosted_rollout',
})
_CORE_REFUSALS = frozenset({'INVALID_ARGUMENT', 'NOT_FOUND', 'REVISION_CONFLICT', 'INVALID_GUARD', 'GUARD_NOT_DRAINED'})
_CORE_CODES = _CORE_REFUSALS | _PIN_BINDING_CODES | {
    'DATABASE_BUSY', 'LEASE_TOO_SHORT', 'RUNNER_STATE_INVALID', 'RUNNER_STORAGE_ERROR',
}
_HOSTED_BINDING_CODES = _PIN_BINDING_CODES | wake_diagnostics.BINDING_CODES | work_context.BINDING_ERRORS


def _hosted_binding_code(error):
    # Classify binding refusals by their existing structured codes. Arbitrary
    # exception fields and messages never become event data or permit isolation.
    if type(error) is broker_routes.BrokerBindingError:
        return 'BROKER_BINDING_MISMATCH'
    if type(error) in (AuthorityError, ProfileError, Refusal, RoutePinError, StoreOpenError):
        code = error.code
        if type(code) is str and code in _HOSTED_BINDING_CODES:
            return code
    return None


class Clock:
    def wall_ms(self):
        return int(time.time()*1000)

    def monotonic(self):
        return time.clock_gettime_ns(time.CLOCK_MONOTONIC_RAW)/1000000000

    def sleep(self, seconds):
        time.sleep(seconds)


class LoopFault(Exception):
    def __init__(self, reason='storage_failure', child=None, detail=None, refusal=None, core=None):
        self.reason = reason
        # cleanup_failed: the (pid, started_at) whose group cleanup was not
        # confirmed, and the fixed code of the step that did not confirm it.
        self.child, self.detail = child, detail
        # Exact refusal retained only at the calling boundary, never emitted
        # as arbitrary text in runner diagnostics or Health.
        self.refusal = refusal
        self.core = core or {}


class _RegistrationFault(wake_adapter.AdapterFault):
    # The adapter reaps the child before returning this fixed fault. A failure
    # to confirm cleanup must still take precedence over the registration.
    def __init__(self, fault):
        super().__init__('child_registration_failed')
        self.fault = fault


class HostedBindingFault(LoopFault):
    # A binding refusal before handing a hosted notice to Codex.

    def __init__(self, step, code, refusal=None):
        super().__init__('route_binding_changed', refusal=refusal)
        self.step, self.code = step, code


class ShortLease(Exception):
    pass


def _integer(value, nullable=False):
    return (nullable and value is None) or (type(value) is int and 0 <= value <= 9223372036854775807)


def _live_revision(broker_executable):
    """The deploy's explicit broker belongs to the Live checkout, even with a pinned runner."""
    if broker_executable is None:
        return None
    root = Path(broker_executable).parent.parent
    if not (root / ".git").exists():
        return ""
    try:
        result = subprocess.run(["git", "-C", str(root), "rev-parse", "--show-toplevel", "HEAD"],
                                capture_output=True, text=True, timeout=2, check=True)
    except (OSError, subprocess.SubprocessError, UnicodeError):
        return ""
    lines = result.stdout.splitlines()
    if len(lines) != 2 or Path(lines[0]).resolve() != root.resolve():
        return ""
    return lines[1] if re.fullmatch("[0-9a-f]{40}", lines[1]) else ""


class EffectsLoop:
    """Serial foreground scheduler using one caller-owned guard and watch.

    The operator mapping is a validated startup snapshot, with confirmed
    managed-seat routes adopted by this same host. Selected route/config/pin
    checks are repeated for each captured claim. No operation here acknowledges
    a delivery, provisions a pin, creates a service or reloads that mapping.
    """
    def __init__(self, profile, store, guard, watch, routes, *, selected_executable,
                 resume_version=None, resume_reason=None, clock=None, emit=None, hosted=frozenset(), host_log=None,
                 seat_directory=None, operator_routes=None, seat_template=None, owner_signal=None,
                 live_revision=None, machine_sampler=None, profile_path=None):
        self.profile, self.store, self.guard, self.watch = profile, store, guard, watch
        self.profile_path = profile_path
        self.routes = dict(routes)
        # Only these actors are ever claimed; people and unrouted agents stay pending.
        self.routed = sorted(self.routes)
        self.executable = selected_executable
        self.resume_version = resume_version
        self.resume_reason = resume_reason
        self.live_revision = live_revision
        self.prune_sources = bool(hosted and live_revision and runner_sources.pinned(profile.db_path.parent))
        self.clock = clock or Clock()
        self.emit = emit or (lambda event: None)
        self.token = None
        self.lease = None
        self.renew_at = float('inf')
        self.acquire_wall = None
        self.due = None
        self.reconcile_at = 0.0
        self.read_needed = True
        self.read_floor = 0.0
        self.dirty_at = None
        self.last_hint_read = -float('inf')
        self.gates = {key:0.0 for key in ('acquire','renew','claim','schedule','signal','machine','checks')}
        self.busy_counts = {key:0 for key in self.gates}
        self.owner_signal = owner_signal
        self.machine_sampler = machine_sampler
        self.checks_watch = self.checks_deadline = self.checks_poll = None
        self.machine_due = 0.0
        self.signal_due = self.signal_batch = self.signal_outcome = None
        self.signal_poll_at = 0.0
        self.force_renew = False
        self.short_seen = False
        self.short_at = 0.0
        self.outstanding = None
        # Core does not expose an unreturned handle when close fails. On an
        # uncertain storage exception the process must retain the watch until
        # exit instead of pretending it can establish connection-close order.
        self.cleanup_uncertain = False
        self.storage_clock, self.storage_sleep = self.clock.monotonic, self.clock.sleep
        self.running = False
        self.stop_after_host_close = False
        # Hosted routes share this process: their children's output and exits
        # arrive through the same watch, and their claims settle from responses.
        self.hosted = frozenset(hosted)
        self.published_hosted = frozenset()
        self.restart_skips = {}
        self.idle_refreshes = {}
        self.refresh_retry = {}
        self.host = None
        if self.hosted:
            configs = {actor: broker_routes.preflight_hosted(self.routes[actor], actor, profile) for actor in self.hosted}
            homes = {config.destination['codex_home'] for config in configs.values()}
            for actor in self.routed:
                if actor not in self.hosted:
                    route = broker_routes.preflight_route(self.routes[actor], actor, profile,
                                                          selected_executable=self.executable)
                    homes.add(route.destination['codex_home'])
            self.host = codex_host.Host(configs, core=self._core, settle=self._hosted_settled, watch=watch,
                                        log=host_log, monotonic=self.clock.monotonic, protected_homes=homes)
        self.seats = (SeatHost(self, directory=seat_directory, operator_routes=operator_routes, template_actor=seat_template)
                      if seat_directory is not None else None)
        self.rollout_archive = (rollout_archive.configured(profile.db_path.parent)
                                if self.host and machine_sampler else None)

    def _event(self, kind, **fields):
        self.emit(dict(event=kind, **fields))

    def _result(self, status, **fields):
        return dict(status=status, instance_id=self.profile.instance_id,
                    cleanup_confirmed=not self.cleanup_uncertain, **fields)

    def _response(self, result, status=None):
        if (type(result) is not dict or result.get('instance_id') != self.profile.instance_id
                or (status is not None and result.get('status') != status)):
            raise LoopFault()
        return result

    @staticmethod
    def _cleanup_known(error):
        # These exact Core paths complete cleanup or override the refusal with
        # an uncertainty error. A matching string on another class is no proof.
        clean = {
            StoreOpenError: {'DATABASE_BUSY', 'INSTANCE_MISMATCH'},
            RunnerError: {'DATABASE_BUSY','INVALID_ARGUMENT','INVALID_GUARD',
                'LEASE_TOO_SHORT','RUNNER_STATE_INVALID','REVISION_CONFLICT','GUARD_NOT_DRAINED'},
            RoutePinError: {'DATABASE_BUSY','INVALID_ARGUMENT','INVALID_ROUTE_DESTINATION',
                'INVALID_ACTOR','ROUTE_PIN_INVALID','ROUTE_PIN_MISMATCH','ROUTE_PIN_MISSING','SEAT_ENDED'},
            AuthorityError: {'AUTHORITY_CHANGED','INVALID_BINDING','AUTHORITY_BUSY'},
            Refusal: {'INSTANCE_MISMATCH'},
        }
        if type(error) in clean:
            return error.code in clean[type(error)]
        if isinstance(error,wake_adapter.RouteUnavailable):
            return True
        if type(error) is ProfileError:
            # Profile validation forwards a busy result only after the Store
            # finished cleanup. Other coded failures still need inspection.
            if error.code == 'DATABASE_BUSY' and error.retryable is True:
                cause = error.__cause__
                return cause is None or (type(cause) is StoreOpenError and cause.code == 'DATABASE_BUSY'
                                         and cause.retryable is True)
            if _hosted_binding_code(error):
                cause = error.__cause__
                return cause is None or (type(cause) in (AuthorityError, StoreOpenError)
                                         and EffectsLoop._cleanup_known(cause))
            return error.code is None and not isinstance(error.__cause__, StoreError)
        return False

    def _storage(self, operation, *, retry_while_leased=False):
        deadline = self.storage_clock() + STORAGE_BUDGET
        for attempt in itertools.count():
            try:
                return operation()
            except BaseException as error:
                known = self._cleanup_known(error)
                if not known:
                    self.cleanup_uncertain = True
                # The exact recognized Core refusal establishes rollback AND
                # close. Strings on unknown errors or uncertain commits do not.
                retry = (known and getattr(error, 'code', None) == 'DATABASE_BUSY'
                         and getattr(error, 'retryable', False) is True)
                if not retry:
                    raise
                delay = STORAGE_BACKOFF[min(attempt, len(STORAGE_BACKOFF) - 1)]
                if retry_while_leased and self.token is not None:
                    # A Core call inside a hosted callback must finish before
                    # the callback can continue. Replay only that rolled-back
                    # call while we still own the lease.
                    remaining = (self.lease - self.clock.wall_ms()) / 1000
                    if remaining > 0 and not self.watch.stopped:
                        self.storage_sleep(min(delay, remaining))
                    if self.watch.stopped:
                        raise LoopFault('stopped_during_contention') from error
                    if self.clock.wall_ms() >= self.lease:
                        raise LoopFault('idle_lease_lost') from error
                else:
                    remaining = deadline - self.storage_clock()
                    if attempt >= len(STORAGE_BACKOFF) or remaining <= 0:
                        raise
                    self.storage_sleep(min(delay, remaining))
                    if self.storage_clock() >= deadline:
                        raise

    def _core(self, name, *args):
        """One Core runner act for the host, under this process's guard and token."""
        optional = name in ('record_hosted_quota', 'hosted_rollout_page', 'reserve_hosted_rollout')
        try:
            return self._response(self._storage(
                lambda: getattr(self.store, name)(self.guard, self.token, *args),
                retry_while_leased=self.running and not optional))
        except LoopFault:
            raise
        except Exception as error:
            if (optional and self._cleanup_known(error)
                    and getattr(error, 'code', None) == 'DATABASE_BUSY' and getattr(error, 'retryable', False) is True):
                # Skipping optional maintenance after a confirmed rollback does not stop wakes.
                return {"status": "busy", "instance_id": self.profile.instance_id}
            raise self._core_failure(name, error) from error

    @staticmethod
    def _core_failure(call, error):
        if type(error) is not RunnerError:
            return LoopFault(EffectsLoop._pin_reason(error))
        code = error.code
        if type(code) is not str or code not in _CORE_CODES:
            code = 'UNKNOWN'
        if type(call) is not str or call not in _CORE_CALLS:
            call = 'unknown'
        return LoopFault(EffectsLoop._pin_reason(error), core={'core_call': call, 'core_code': code})

    def _success(self, action):
        if self.busy_counts[action]:
            self._event('contention_recovered',action=action)
        self.busy_counts[action] = 0
        self.gates[action] = 0.0

    def _preclaim(self, action, call, *args, **kwargs):
        try:
            result = self._storage(lambda: getattr(self.store, call)(*args, **kwargs))
        except Exception as error:
            # A hosted claim stays outstanding while its RPC runs; renewals and
            # schedule reads go on beside it with the same pacing.
            if ((self.outstanding is None or action in ('renew','schedule','signal','machine','checks')) and getattr(error,'code',None)=='DATABASE_BUSY'
                    and getattr(error,'retryable',False) is True and self._cleanup_known(error)):
                count = self.busy_counts[action]
                self.gates[action] = self.clock.monotonic()+min(2**min(count,6),60)
                self.busy_counts[action] = min(count+1,7)
                if not count: self._event('contention',action=action)
                return None
            if (action in ('claim','renew') and getattr(error,'code',None)=='LEASE_TOO_SHORT'
                    and self._cleanup_known(error)):
                raise ShortLease() from error
            if type(error) is RunnerError:
                raise self._core_failure(call, error) from error
            raise LoopFault() from error
        self._success(action)
        return self._response(result)

    def _paused_or_lost(self, response):
        if response.get('status') == 'paused':
            return self._result('paused',pause_saved=True)
        if response.get('status') == 'lost':
            return self._result('ownership_lost',pause_saved=False)
        return None

    def _publish_hosted_routes(self):
        if self.token is not None and self.hosted != self.published_hosted:
            self._response(self._core('publish_queue_hosted_routes', self.hosted, self.live_revision), 'ok')
            self.published_hosted = self.hosted
            self.read_needed = True

    def _acquire(self):
        templates = self.seats.template_options() if self.seats is not None else []
        if self.resume_version is not None:
            value = self._preclaim('acquire', 'resume_runner', self.guard, self.resume_version,
                                   lease_ms=RUNNER_LEASE_MS, reason=self.resume_reason, seat_templates=templates)
        else:
            value = self._preclaim('acquire', 'acquire_runner', self.guard,
                                   lease_ms=RUNNER_LEASE_MS, seat_templates=templates)
        if value is None: return None
        if value.get('status')=='paused':
            return self._result('paused',pause_saved=True)
        if self.resume_version is None and value.get('status')=='busy':
            if not _integer(value.get('lease_until_ms')) or value['lease_until_ms'] <= self.clock.wall_ms():
                raise LoopFault()
            self.acquire_wall = value['lease_until_ms']
            return None
        self._response(value,'acquired')
        if (not isinstance(value.get('runner_token'),str) or not value['runner_token']
                or not _integer(value.get('lease_until_ms'))):
            raise LoopFault()
        self.token, self.lease = value['runner_token'], value['lease_until_ms']
        self.renew_at = self.clock.monotonic()+9
        self.acquire_wall = None
        self._event('acquired')
        self._publish_hosted_routes()
        if self.host is not None:
            self.host.start()
        return None

    def _renew(self):
        try:
            value = self._preclaim('renew', 'renew_runner', self.guard, self.token, lease_ms=RUNNER_LEASE_MS)
        except ShortLease:
            self.force_renew = True
            self.gates['renew'] = self.clock.monotonic()+1
            return None
        if value is None: return None
        stopped = self._paused_or_lost(value)
        if stopped: return stopped
        self._response(value,'renewed')
        if not _integer(value.get('lease_until_ms')): raise LoopFault()
        self.lease = value['lease_until_ms']
        self.renew_at = self.clock.monotonic()+9
        self.force_renew = False
        return None

    def _read(self, hint):
        options = {'queue_hint': True} if self.hosted else {}
        if self.prune_sources and self.token is not None:
            options['source_directory'] = self.seats.directory if self.seats else self.profile.db_path.parent / 'hosted-runner'
        if self.owner_signal is not None:
            options['signal_sender_revisions'] = self.owner_signal.revisions
        value = self._preclaim('schedule', 'runner_schedule', self.routed, **options)
        if value is None: return
        if (value.get('state') not in ('idle','running','paused','stopped','exited')
                or not _integer(value.get('version'))
                or 'next_due_ms' not in value or not _integer(value['next_due_ms'],True)
                or 'lease_until_ms' not in value or not _integer(value['lease_until_ms'],True)):
            raise LoopFault()
        # A diagnostic read never supplies or changes the held token/lease.
        self.due = value['next_due_ms']
        self.signal_due = value.get('owner_signal_due_ms')
        self.checks_watch = value.get('checks_watch')
        self.checks_deadline = value.get('checks_deadline')
        if 'source_directory' in options:
            self.prune_sources = False
            runner_sources.start(self, value.get('source_pins'))
        if self.host is not None:
            self.host.apply_controls(value.get('hosted_controls', {}))
            self.idle_refreshes = value.get('idle_refreshes', {})
            self.refresh_retry = {key: until for key, until in self.refresh_retry.items()
                                  if self.idle_refreshes.get(key[0]) == key[1]}
            skips = {decision["lane"]: decision for decision in value.get("restart_skips", ())}
            for lane, decision in skips.items():
                if self.restart_skips.get(lane) != decision:
                    self.host.log.write("restart_resume", outcome="skipped", **decision)
            self.restart_skips = skips
        self.read_needed = False
        self.reconcile_at = self.clock.monotonic()+60
        if hint: self.last_hint_read = self.clock.monotonic()
        self.dirty_at = None
        if self.seats is not None and self.token is not None:
            self.seats.read(value['hosted_seats'])
            self._publish_hosted_routes()
        elif self.token is not None and not self.watch.stopped:
            # A Mac-only runner can finalize Core holds even though it has no
            # seat provisioner. A configured host will handle any native End.
            due = value.get('hosted_seats', {}).get('retirement_due_ms')
            wall = self.clock.wall_ms()
            if due is not None and due <= wall:
                answer = self._core('hosted_seat_endings')
                due = answer.get('retirement_due_ms')
                self.read_needed = answer.get('status') == 'ok'
            if due is not None:
                self.reconcile_at = min(self.reconcile_at, self.clock.monotonic() + max(0, due - wall) / 1000)

    def _settle_wake(self, claim, outcome, **fields):
        try:
            return self._response(self._storage(lambda: self.store.finish_wake(
                self.guard, self.token, claim['claim_token'], outcome, **fields), retry_while_leased=True))
        except LoopFault:
            raise
        except Exception as error:
            raise self._core_failure('finish_wake', error) from error

    def _finish(self, claim, outcome, turn=None, reason=None, from_turn=None, *, connector_failure=None):
        result = self._settle_wake(claim, outcome, turn=turn, reason=reason, from_turn=from_turn,
                                   **({'connector_failure': connector_failure} if connector_failure is not None else {}))
        stale = result.get('status') == 'stale'
        if not stale and result.get('status') != 'settled':
            raise LoopFault()
        if stale and turn is not None:
            # A handed turn settled after Core's lease: the thread is re-read before its next dispatch.
            self.host.stale(claim['attempt_id'],turn['thread_id'])
        woken = not stale and (outcome == "handed" or reason == "builder_wake_delivered")
        self._restart_decision(claim, "woken" if woken else "skipped",
                               "settlement_stale" if stale else reason or outcome)
        # Any other answer read after the lease is simply late: Core records the
        # claim expired at the next claim, as for an abandoned one.
        self.outstanding = None
        self.due = None
        self.read_needed = True
        self._event('settled',outcome=outcome,**({'stale':True} if stale else {}))

    def _restart_decision(self, claim, outcome, reason):
        wake = claim.get("builder_wake")
        if wake and wake["kind"] == "restart":
            self.host.log.write("restart_resume", outcome=outcome, reason=reason, lane=claim["recipient_id"],
                                item=wake["item"], release=wake["release"], source=wake["source"],
                                attempt=claim["attempt_id"])

    def _hosted_settled(self, outcome, turn, reason, from_turn=None, *, connector_failure=None):
        if self.outstanding is not None:
            self._finish(self.outstanding,outcome,turn,reason,from_turn,connector_failure=connector_failure)

    def _pending(self, config):
        """The recipient's pending deliveries through its own binding, which acknowledges nothing."""
        items, cursor = [], None
        self.pending_read = None
        self.pending_refusal = None
        for page_index in range(NOTICE_PAGES):
            args = dict(limit=100) if cursor is None else dict(limit=100,cursor=cursor)
            try:
                page = self._storage(lambda:config.profile.store().view(config.profile.actor_id,'deliveries',args))
            except Exception as error:
                self.pending_read = wake_diagnostics.observation('transport_failure', page_index, cursor, len(items),
                    {'code': getattr(error, 'code', None), 'retryable': getattr(error, 'retryable', None)})
                # Unknown handle cleanup still stops the runner. Its safe event
                # describes this attempt; it never opens another storage handle.
                claim = self.outstanding or {}
                self._event('pending_read_failed', actor_id=config.profile.actor_id,
                            attempt_id=claim.get('attempt_id'), observation=self.pending_read)
                if not self._cleanup_known(error):
                    self.cleanup_uncertain = True
                code = _hosted_binding_code(error)
                if code:
                    raise HostedBindingFault('pending_read', code) from error
                raise LoopFault(self._pin_reason(error)) from error
            if (type(page) is dict and page.get('instance_id') == config.profile.instance_id
                    and type(page.get('error')) is dict):
                self.pending_refusal = page
                self.pending_read = wake_diagnostics.observation('core_refusal', page_index, cursor, len(items), page['error'])
                return None, False
            if (type(page) is not dict or page.get('instance_id') != config.profile.instance_id
                    or 'error' in page or type(page.get('items')) is not list or len(page['items']) > 100):
                self.pending_read = wake_diagnostics.observation('malformed', page_index, cursor, len(items))
                return None, False
            try:
                from .delivery import _position
                next_position = _position(page.get('next_cursor'))
                if page.get('next_cursor') is not None and next_position <= _position(cursor):
                    raise ValueError('Nonadvancing pending page')
                # Exercise the existing projection owner before calling this a
                # successful page. No rendered words enter diagnostics.
                hosted_notice.notice(page['items'], None, config.profile.actor_id, 'validation')
            except (Refusal, ValueError, TypeError, KeyError, AttributeError, IndexError):
                self.pending_read = wake_diagnostics.observation('malformed', page_index, cursor, len(items))
                return None, False
            items.extend(page['items'])
            self.pending_read = wake_diagnostics.observation(
                'complete' if page.get('next_cursor') is None else 'partial', page_index, cursor, len(items))
            cursor = page.get('next_cursor')
            if cursor is None:
                return items, True
        return items, False

    def _binding_event(self, claim, fault, check):
        actor, attempt = claim.get('recipient_id'), claim.get('attempt_id')
        self._event('route_binding_fault', step=fault.step, code=fault.code, check=check,
                    actor_id=actor if type(actor) is str and actor in self.routes else None,
                    attempt_id=attempt if type(attempt) is str and _ATTEMPT_ID.fullmatch(attempt) else None)

    def _verify_runner_binding(self, claim, check):
        try:
            # Compare the runner's explicit profile without opening any replacement
            # it may name. Prove the original authority and read its own actor.
            if self.profile_path is not None and read_binding(self.profile_path) != self.profile:
                raise HostedBindingFault('runner_binding', 'RUNNER_PROFILE_CHANGED')
            self.guard.verify()
            observed = self._storage(lambda: self.store.view(self.profile.actor_id, 'capabilities', {}),
                                     retry_while_leased=True)
            if (type(observed) is not dict or observed.get('instance_id') != self.profile.instance_id
                    or 'error' in observed or type(observed.get('limits')) is not dict):
                refusal = observed.get('error') if type(observed) is dict else None
                code = refusal.get('code') if type(refusal) is dict else None
                raise HostedBindingFault('runner_binding', code if type(code) is str and code in _HOSTED_BINDING_CODES
                                         else 'RUNNER_BINDING_UNCONFIRMED')
        except HostedBindingFault as error:
            self._binding_event(claim, error, check)
            raise
        except LoopFault:
            raise
        except Exception as error:
            fault = HostedBindingFault('runner_binding', _hosted_binding_code(error) or 'RUNNER_BINDING_UNCONFIRMED')
            self._binding_event(claim, fault, check)
            raise LoopFault('route_binding_changed') from error

    def _dispatch_hosted(self, claim, route):
        for check in (1, 2):
            try:
                self._check_claim_binding(claim)
                if not self.watch.stopped:
                    self._dispatch_hosted_once(claim, route)
                return
            except HostedBindingFault as error:
                self._binding_event(claim, error, check)
                if self.cleanup_uncertain:
                    raise
                if self.watch.stopped:
                    return
                self._verify_runner_binding(claim, check)
                if self.watch.stopped:
                    return
                if error.step != 'claim_binding' and self._hosted_claim_expired(claim):
                    return
                if check == 1:
                    continue
                if error.step == 'claim_binding':
                    # A claim is immutable Core output. Its binding or shape
                    # could not be established, so it cannot be settled.
                    raise
                if error.step == 'pending_read' and not self._observe_pending(claim, self.pending_read):
                    return
                reason = 'seat_ending' if error.code == 'SEAT_ENDED' else 'binding_mismatch'
                self._finish(claim, 'unavailable', reason=reason)

    def _dispatch_hosted_once(self, claim, route):
        actor = claim['recipient_id']
        try:
            config = self._storage(lambda:broker_routes.preflight_hosted(route,actor,self.profile),
                                   retry_while_leased=True)
        except LoopFault:
            raise
        except Exception as error:
            code = _hosted_binding_code(error)
            if code:
                raise HostedBindingFault('preflight_hosted', code) from error
            if isinstance(error, wake_adapter.RouteUnavailable):
                return self._finish(claim, 'unavailable', reason='route_unavailable')
            if isinstance(error, ProfileError) and error.code is None and not isinstance(error.__cause__, StoreError):
                return self._finish(claim, 'unavailable', reason='profile_unavailable')
            raise LoopFault(self._pin_reason(error)) from error
        if self.watch.stopped or self._hosted_claim_expired(claim):
            return
        if "queue_item" in claim:
            self.host.dispatch(claim, config, hosted_notice.queue_notice(claim["queue_item"], claim["captured_seq"]))
            return
        builder = claim.get("builder_wake")
        if builder is not None and not builder["with_deliveries"]:
            self.host.dispatch(claim, config, hosted_notice.builder_notice(builder, claim["captured_seq"], lane=actor))
            return
        if not self._observe_pending(claim, wake_diagnostics.observation('reading', 0)):
            return
        try:
            items, complete = self._pending(config)
        except LoopFault as error:
            if not self.cleanup_uncertain and error.reason != 'route_binding_changed':
                self._observe_pending(claim, self.pending_read)
            raise
        if self.pending_refusal is not None:
            code = self.pending_refusal['error'].get('code')
            if type(code) is str and code in _HOSTED_BINDING_CODES:
                self._event('pending_read_failed', actor_id=actor, attempt_id=claim['attempt_id'],
                            observation=self.pending_read)
                raise HostedBindingFault('pending_read', code, self.pending_refusal)
        if not self._observe_pending(claim, self.pending_read):
            return
        if items is None:
            return self._finish(claim,'unavailable',reason='deliveries_unavailable')
        topic_ids, truncated = work_context.topics(items)
        context = None
        if topic_ids:
            try:
                context = self._storage(lambda:work_context.fetch(config.profile.store(), actor,
                    {"topic_ids": topic_ids}, truncated))
            except Exception as error:
                code = _hosted_binding_code(error)
                if code:
                    raise HostedBindingFault('work_context_fetch', code) from error
                raise LoopFault(self._pin_reason(error)) from error
            if context.get("code") in work_context.BINDING_ERRORS:
                raise HostedBindingFault('work_context_fetch', context['code'])
        notice = hosted_notice.notice(items,claim.get('handed_seq'),actor,claim['attempt_id'],complete,context)
        if builder is not None:
            notice = hosted_notice.builder_notice(builder, claim["captured_seq"], notice, lane=actor)
        if notice is None:
            return self._finish(claim,'unavailable',reason='nothing_pending' if complete else 'deliveries_unavailable')
        if not self.watch.stopped and not self._hosted_claim_expired(claim):
            self.host.dispatch(claim, config, notice)

    def _hosted_claim_expired(self, claim):
        if self.clock.wall_ms() < claim['lease_until_ms']:
            return False
        # Core owns expiry. Settle through its existing stale path to clear
        # this loop's outstanding claim without handing a late notice.
        self._finish(claim, 'unavailable', reason='insufficient_lease')
        return True

    def _observe_pending(self, claim, observation):
        if self._hosted_claim_expired(claim):
            return False
        value = self._core('record_wake_read', claim['claim_token'], observation)
        if value.get('status') == 'observed':
            return True
        if value.get('status') == 'stale' and self._hosted_claim_expired(claim):
            return False
        raise LoopFault('lease_lost')

    def _register(self, claim, pid, started_at):
        try:
            return self._response(self._storage(lambda: self.store.record_runner_child(
                self.guard, self.token, claim['claim_token'], pid, started_at)), 'recorded')
        except RunnerError as error:
            raise _RegistrationFault(self._core_failure('record_runner_child', error)) from error

    def _check_claim_binding(self, claim):
        try:
            binding = wake_adapter._claim(claim)
        except wake_adapter.RouteUnavailable as error:
            raise HostedBindingFault('claim_binding', 'INVALID_CLAIM') from error
        expected = dict(broker_routes.profile_binding(self.profile), actor_id=claim['recipient_id'])
        if binding != expected:
            raise HostedBindingFault('claim_binding', 'BINDING_MISMATCH')

    def _dispatch(self, claim):
        actor = claim.get('recipient_id') if type(claim) is dict else None
        if type(actor) is str and actor in self.hosted:
            return self._dispatch_hosted(claim, self.routes.get(actor))
        try:
            self._check_claim_binding(claim)
        except HostedBindingFault as error:
            if type(claim) is dict:
                self._binding_event(claim, error, 1)
            raise
        if self.watch.stopped: return
        route = self.routes.get(actor)
        result = wake_adapter.RouteResult('unavailable',None,'missing_route')
        if route is not None:
            try:
                self._storage(lambda:broker_routes.preflight_route(route,claim['recipient_id'],
                    self.profile,selected_executable=self.executable,claim=claim))
            except broker_routes.BrokerBindingError as error:
                raise LoopFault('route_binding_changed') from error
            except wake_adapter.RouteUnavailable:
                # Ordinary missing/invalid route/config, not a Core pin verdict.
                result = wake_adapter.RouteResult('unavailable',None,'route_unavailable')
            except ProfileError as error:
                if error.code is not None or isinstance(error.__cause__,StoreError):
                    raise LoopFault(self._pin_reason(error)) from error
                result = wake_adapter.RouteResult('unavailable',None,'profile_unavailable')
            except Exception as error:
                raise LoopFault(self._pin_reason(error)) from error
            else:
                if self.watch.stopped: return
                try:
                    result = wake_adapter.run_route(route,claim,self.guard,
                        owner_lease_until_ms=self.lease,
                        record_child=lambda pid,started_at:self._register(claim,pid,started_at))
                except _RegistrationFault as error:
                    raise error.fault from error
                except wake_adapter.AdapterFault as error:
                    if str(error)=='cleanup_unconfirmed':
                        raise LoopFault('cleanup_failed',child=error.child,
                                        detail=_fault_code(error.__cause__)) from error
                    raise LoopFault('storage_failure') from error
                except wake_adapter.RouteUnavailable as error:
                    # The adapter propagates these post-validation binding
                    # verdicts instead of presenting them as ordinary absence.
                    raise LoopFault('route_binding_changed') from error
                except (StoreError,ProfileError) as error:
                    if not self._cleanup_known(error):
                        self.cleanup_uncertain = True
                    raise LoopFault(self._pin_reason(error)) from error
                except (Exception,KeyboardInterrupt) as error:
                    self.cleanup_uncertain = True
                    raise LoopFault('storage_failure') from error
        # A normal adapter return means no child started or owned cleanup was
        # confirmed. Stop cannot skip the result of this already finished act.
        if (not isinstance(result,wake_adapter.RouteResult)
                or result.outcome not in ('accepted','queued','busy','unavailable','error')
                or (result.outcome=='accepted' and result.exit_code != 0)
                or (result.outcome=='queued' and result.exit_code != wake_adapter.QUEUED_EXIT)):
            raise LoopFault()
        settled = self._settle_wake(claim, result.outcome, reason=result.reason)
        stale = settled.get('status') == 'stale'
        if not stale and settled.get('status') != 'settled':
            raise LoopFault()
        # A result confirmed after the claim's lease (cleanup may take until the
        # runner's own lease ends) is late, as on the hosted path: Core records
        # the claim expired at the next claim, and a lost or paused runner
        # learns so at its next renewal. The child's cleanup is already confirmed.
        self.outstanding = None
        self.due = None
        self.read_needed = True
        self._event('settled',outcome=result.outcome,**({'stale':True} if stale else {}))

    @staticmethod
    def _pin_reason(error):
        code = getattr(error, 'code', None)
        # INVALID_ARGUMENT at broker preflight is still a binding failure.
        # A guarded Core act rejecting its arguments says nothing about the pin.
        if type(error) is RunnerError and type(code) is str and code in _CORE_REFUSALS:
            return 'core_call_refused'
        if type(code) is str and code in _PIN_BINDING_CODES:
            return 'route_binding_changed'
        return 'storage_failure'

    def _refresh_idle(self, now):
        # Do not manufacture a delivery. A schedule hint permits only a
        # preflight and a guarded read of that same active recovery intent.
        while self.idle_refreshes:
            actor, intent_id = self.idle_refreshes.popitem()
            key = (actor, intent_id)
            if actor not in self.hosted or now < self.refresh_retry.get(key, 0):
                continue
            self.refresh_retry[key] = now + 30
            try:
                config = self._storage(lambda: broker_routes.preflight_hosted(self.routes[actor], actor, self.profile),
                                       retry_while_leased=True)
            except (wake_adapter.RouteUnavailable, ProfileError, RoutePinError, broker_routes.BrokerBindingError) as error:
                self.host.log.write('recovery_waits', actor=actor, intent=intent_id,
                                    reason=_hosted_binding_code(error) or 'route_unavailable')
                return
            if not self.watch.stopped:
                self.host.refresh_idle(config, intent_id)
            return

    def _claim(self):
        options = {'queue_hint': True} if self.hosted else {}
        try:
            value = self._preclaim('claim', 'claim_wakes', self.guard, self.token, self.routed,
                                   limit=1, lease_ms=20000, **options)
        except ShortLease:
            self.short_at = self.clock.monotonic()+(1 if self.short_seen else 0)
            self.short_seen = True
            self.force_renew = True
            return None
        if value is None: return None
        stopped = self._paused_or_lost(value)
        if stopped: return stopped
        self._response(value,'ok')
        claims = value.get('claims')
        if (type(claims) is not list or len(claims)>1 or 'next_due_ms' not in value
                or not _integer(value['next_due_ms'],True)):
            raise LoopFault()
        self.short_seen = False
        self.due = value['next_due_ms']
        if claims:
            self.outstanding = claims[0]
            self._dispatch(claims[0])
        elif self.due is not None and self.due <= self.clock.wall_ms():
            self.due = None
            self.read_needed = True
            self.read_floor = self.clock.monotonic()+1
        return None

    def _fault(self, reason, child=None, detail=None, fault=None, core=None):
        diagnosed = {} if fault is None else dict(fault=fault)
        if self.token is None:
            return self._result('startup_failed',reason=reason,pause_saved=False,**diagnosed,**(core or {}))
        # The pause names the child it waits on, so whoever resumes it (a person,
        # or the supervisor once that group is gone) checks the right group.
        named = dict(diagnosed, **({} if child is None else dict(child=child)))
        # Keep the persisted fault schema unchanged. The bounded call details
        # belong to the event and result, including when saving the pause fails.
        diagnosed.update(core or {})
        said = dict(reason=reason,**({} if detail is None else dict(detail=detail)),
                    **({} if child is None else dict(child_pid=child[0])), **diagnosed)
        try:
            self._response(self._storage(lambda:self.store.pause_runner(
                self.guard,self.token,reason,**named)),'paused')
        except BaseException as error:
            unsaved = dict(pause_fault=safe_fault(error))
            self._event('pause_unsaved',**said,**unsaved)
            return self._result('fatal_unsaved',reason=reason,pause_saved=False,**diagnosed,**unsaved)
        self._event('paused',**said)
        return self._result('paused',reason=reason,pause_saved=True,**diagnosed)

    def _lost_idle_lease(self):
        self._event('idle_lease_lost')
        return self._result('idle_lease_lost', pause_saved=False)

    def _stopped(self):
        """A graceful stop says so in Core, so a page can tell it from a runner that died, and frees the lease."""
        if self.token is None:
            return self._result('stopped',stop_recorded=False)
        try:
            recorded = self._response(self._storage(lambda:self.store.stop_runner(self.guard,self.token))).get('status')=='stopped'
        except (RunnerError, StoreError, StoreOpenError, AuthorityError, LoopFault):
            # Unrecorded: the supervisor records the clean exit it sees, or else the lease ends.
            recorded = False
        return self._result('stopped',stop_recorded=recorded)

    def _read_at(self):
        wanted = min(self.reconcile_at,self.dirty_at if self.dirty_at is not None else float('inf'),
                     0 if self.read_needed else float('inf'))
        return max(wanted,self.gates['schedule'],self.read_floor)

    def _machine_at(self):
        if self.machine_sampler is None or self.token is None or self.watch.stopped:
            return float('inf')
        return max(self.machine_due, self.gates['machine'])

    def _machine_tick(self, now):
        sample = self.machine_sampler()
        revision = self.owner_signal.revisions.get(owner_signal.RECIPIENT) if self.owner_signal else None
        result = self._preclaim('machine', 'record_machine_health', self.guard, self.token, sample, revision)
        if result is None:
            return None
        stopped = self._paused_or_lost(result)
        if stopped:
            return stopped
        self._response(result, 'recorded')
        self.machine_due = now + machine_health.SAMPLE_SECONDS
        if result['alert']:
            self.read_needed = True
        if self.rollout_archive and not sample.get('disk_deferred'):
            self.rollout_archive.tick(now, self._core, self.host)
        return None

    def _checks_at(self, now, wall):
        if self.token is None or self.watch.stopped:
            return float("inf")
        if self.checks_poll is not None:
            due = self.checks_poll.next_at
        elif self.checks_watch is not None:
            due = now + max(0, self.checks_watch["due_ms"] - wall) / 1000
        else:
            return float("inf")
        if self.checks_deadline:
            due = min(due, now + max(0, self.checks_deadline["deadline_ms"] - wall) / 1000)
        return max(due, self.gates["checks"])

    def _checks_tick(self, now, wall):
        # Expire even a second wait while a slow GitHub request is outstanding.
        watch = self.checks_deadline
        if watch and wall >= watch["deadline_ms"]:
            if self.checks_poll and self.checks_poll.watch == watch:
                self.checks_poll.close()
                self.checks_poll = None
            conclusion = None
        else:
            if self.checks_poll is None:
                self.checks_poll = checks_poll.Poll(self.checks_watch, now, wall)
            if not self.checks_poll.finished(now, wall):
                return None
            watch, conclusion = self.checks_poll.watch, self.checks_poll.conclusion
        result = self._preclaim('checks', 'record_checks_poll', self.guard, self.token, watch, conclusion)
        if result is None:
            return None
        stopped = self._paused_or_lost(result)
        if stopped:
            return stopped
        if result.get("status") not in ("recorded", "stale"):
            raise LoopFault()
        if self.checks_poll and self.checks_poll.watch == watch:
            self.checks_poll = None
        self.checks_watch = self.checks_deadline = None
        self.read_needed = True
        return None

    def _signal_at(self, now, wall):
        if self.owner_signal is None or self.token is None or self.watch.stopped:
            return float('inf')
        if self.signal_batch is not None:
            return max(self.signal_poll_at, self.gates['signal'])
        if self.signal_due is None:
            return float('inf')
        return max(now + (self.signal_due - wall) / 1000, self.gates['signal'])

    def _signal_tick(self, now, wall):
        if self.signal_batch is None:
            result = self._preclaim('signal', 'claim_owner_signal', self.guard, self.token, self.owner_signal.revisions)
            if result is None:
                return None
            stopped = self._paused_or_lost(result)
            if stopped:
                return stopped
            if result.get('status') not in ('claimed', 'idle'):
                raise LoopFault()
            self.signal_due = None
            self.signal_batch = result['batch']
            self.signal_outcome = None
            self.signal_poll_at = now
            if result['batch'] is None:
                self.read_needed = True
                return None

        batch = self.signal_batch
        if self.signal_outcome is None:
            try:
                self.signal_outcome = self.owner_signal.advance(batch, wall)
            except (OSError, ValueError, UnicodeError):
                self.signal_outcome = 'unknown'
            if self.signal_outcome is None:
                self.signal_poll_at = now + 1
                return None
        result = self._preclaim('signal', 'finish_owner_signal', self.guard, self.token,
                                batch['id'], batch['attempt'], self.signal_outcome)
        if result is None:
            return None
        stopped = self._paused_or_lost(result)
        if stopped:
            return stopped
        if result.get('status') not in ('recorded', 'stale'):
            raise LoopFault()
        self.signal_batch = self.signal_outcome = self.signal_due = None
        self.read_needed = True
        return None

    def _renew_needed(self, now, wall):
        due = self.due is not None and self.due <= wall
        return now >= self.renew_at or (due and self.lease-wall<21000) or self.force_renew

    def _accept_event(self, event):
        if event['dirty'] and self.dirty_at is None:
            self.dirty_at = max(self.clock.monotonic()+0.1,self.last_hint_read+0.1)

    def _wait(self, timeout):
        """One wait; an ended claim lease, then child input space, output and exits, all before any other claim work."""
        event = self.watch.wait(timeout)
        self._accept_event(event)
        if self.host is not None:
            # A lease that ended during the wait is abandoned before any input is
            # flushed, so a dead claim's queued bytes never reach the child.
            self._expire()
            for fd in event.get('writable',()):
                self.host.on_writable(fd)
            for fd in event.get('readable',()):
                self.host.on_readable(fd)
            for pid in event.get('exited',()):
                self.host.on_exit(pid)

    def _expire(self):
        """Core's claim lease is the only bound on an outstanding RPC: once it ends, the dispatch is abandoned."""
        if (self.outstanding is None or self.host is None or self.host.current is None
                or self.clock.wall_ms() < self.outstanding['lease_until_ms']):
            return False
        self.host.abandon()
        self._restart_decision(self.outstanding, "skipped", "claim_lease_expired")
        self.outstanding = None
        self.due = None
        self.read_needed = True
        return True

    def run(self):
        self.running = True
        try:
            while True:
                self._wait(0)
                # A host stops its children first: interrupt live turns, close
                # input, and wait for each exit (design §6.3).
                if self.host is not None:
                    self.host.advance_deadlines()
                if self.seats is not None:
                    self.seats.tick()
                    self._publish_hosted_routes()
                if self.watch.stopped and (self.host is None or self.host.stop_step(self.watch.stop_count)):
                    return self._stopped()
                now,wall = self.clock.monotonic(),self.clock.wall_ms()
                if self.token is not None and wall >= self.lease:
                    return self._lost_idle_lease()
                if self._expire():
                    continue
                renew = self.token is not None and self._renew_needed(now,wall)
                if renew and now >= max(self.gates['renew'],self.short_at):
                    result = self._renew()
                    if result: return result
                    continue
                if (self.token is None and now >= self.gates['acquire']
                        and (self.acquire_wall is None or wall >= self.acquire_wall)):
                    result = self._acquire()
                    if result: return result
                    continue
                if now >= self._read_at():
                    self._read(self.dirty_at is not None and now >= self.dirty_at)
                    continue
                if now >= self._signal_at(now, wall):
                    result = self._signal_tick(now, wall)
                    if result: return result
                    continue
                if not renew and now >= self._checks_at(now, wall):
                    result = self._checks_tick(now, wall)
                    if result: return result
                    continue
                if not renew and now >= self._machine_at():
                    result = self._machine_tick(now)
                    if result: return result
                    continue
                # The host has one dispatch slot, shared with idle replacement.
                maintaining = self.host is not None and self.host.current is not None and self.host.current.claim is None
                available = self.outstanding is None and not maintaining and not self.watch.stopped
                if (self.token is not None and not renew and self.due is not None and self.due <= wall
                        and available
                        and now >= max(self.gates['claim'],self.short_at)):
                    result = self._claim()
                    if result: return result
                    continue
                if self.token is not None and not renew and available and self.idle_refreshes:
                    self._refresh_idle(now)
                    continue
                deadlines = [self._read_at(), self._signal_at(now, wall)]
                if not renew:
                    deadlines.extend((self._machine_at(), self._checks_at(now, wall)))
                if self.seats is not None and self.seats.deadline is not None:
                    deadlines.append(self.seats.deadline)
                if self.seats is not None and self.seats.next_deadline() is not None:
                    deadlines.append(self.seats.next_deadline())
                if self.host is not None and self.host.next_deadline() is not None:
                    deadlines.append(self.host.next_deadline())
                if self.token is None:
                    acquire = now if self.acquire_wall is None else now+max(0,(self.acquire_wall-wall)/1000)
                    deadlines.append(max(acquire,self.gates['acquire']))
                else:
                    deadlines.append(now+max(0,(self.lease-wall)/1000))
                    deadlines.append(max(now if renew else self.renew_at,self.gates['renew'],self.short_at))
                    if self.due is not None and not renew and available:
                        deadlines.append(max(now+max(0,(self.due-wall)/1000),self.gates['claim'],self.short_at))
                    if self.outstanding is not None:
                        deadlines.append(now+max(0,(self.outstanding['lease_until_ms']-wall)/1000))
                timeout = max(0,min(60,min(deadlines)-now))
                self._wait(timeout)
        except LoopFault as error:
            if error.reason == 'idle_lease_lost':
                return self._lost_idle_lease()
            if error.reason == 'stopped_during_contention':
                if self.host is not None:
                    # The foreground entry still owns and reaps the host.
                    # Keep the Core lease in place for those exit receipts.
                    self.stop_after_host_close = True
                    return self._result('stopped', stop_recorded=False)
                return self._stopped()
            return self._fault(error.reason,error.child,error.detail,safe_fault(error),error.core)
        except codex_host.HostFault as error:
            if error.reason in ('runner_lease_lost', 'seat_runner_paused'):
                return self._result('paused', pause_saved=True) if error.reason == 'seat_runner_paused' else self._result('ownership_lost', pause_saved=False)
            return self._fault('storage_failure' if error.reason == 'seat_schedule_invalid' else error.reason, fault=safe_fault(error))
        except (Exception,KeyboardInterrupt) as error:
            self.cleanup_uncertain = True
            return self._fault('storage_failure',fault=safe_fault(error))
        finally:
            if self.checks_poll is not None:
                self.checks_poll.close()
            # Host.close still calls Core after this loop exits. Those cleanup
            # receipts use the bounded retry and cannot keep a stopped host alive.
            self.running = False
            if self.rollout_archive:
                self.rollout_archive.close()


def _fault_code(cause):
    """The fixed code of the step that failed, never exception text."""
    steps = {'process_observation_failed', 'leader_identity_unconfirmed', 'exit_observation_failed',
             'cleanup_unconfirmed', 'invocation_interrupted', 'child_registration_failed',
             'stdin_write_failed', 'invocation_fault'}
    if (type(cause) is wake_adapter.AdapterFault and cause.args
            and isinstance(cause.args[0], str) and cause.args[0] in steps):
        return cause.args[0]
    return None if cause is None else safe_fault(cause)['exception_class']


def _cleanup_result(result, reason, error):
    # A later close failure cannot erase a previously kept cause or turn an
    # actually saved pause into an unsaved one. It has its own safe cause.
    answer = dict(result or {}, status='fatal_unsaved', reason=reason,
                  cleanup_confirmed=False, cleanup_fault=safe_fault(error))
    answer.setdefault('pause_saved', False)
    answer.setdefault('fault', answer['cleanup_fault'])
    return answer


def _startup_reason(error):
    trusted = (Refusal, StoreError, StoreOpenError, RunnerError, RoutePinError, AuthorityError,
               GuardBusy, ProfileError, broker_routes.BrokerConfigError,
               broker_routes.BrokerBindingError, wake_adapter.RouteUnavailable)
    if not any(type(error) is kind for kind in trusted):
        return None
    try:
        code = getattr(error, 'code', None)
    except BaseException:
        return None
    return code if type(code) is str and _STARTUP_CODE.fullmatch(code) else None


def run_foreground(profile_path, runner_id, routes_path, *, resume_version=None, resume_reason=None,
                   selected_executable=None, emit=None, host_dir=None, seat_template=None):
    """Dedicated process entry. No successful return implies activation.

    No non-SQLite descriptor on db_path may be closed while a SQLite connection
    is open. NativeWatch closes last only when storage cleanup is known. If an API's
    cleanup was uncertain, retain that descriptor until process exit; there is
    no handle-discovery or garbage-collection claim about the failed SQL call.
    """
    emit = emit or (lambda event:None)
    profile = store = watch = guard = loop = host_log = None
    result = None
    try:
        profile = load_profile(profile_path)
        store = profile.store()
        executable = selected_executable or str(Path(__file__).resolve().parents[1]/'bin'/'aim-next-codex-broker')
        routes,hosted = broker_routes.load_route_table(routes_path,profile,selected_executable=executable)
        if hosted:
            if host_dir is None:
                default_host = profile.db_path.parent / 'hosted-runner'
                default_host.mkdir(mode=0o700, exist_ok=True)
                host_dir = str(default_host)
            host_log = codex_host.HostLog(host_dir,emit)
        watch = NativeWatch(profile.db_path)
        guard = store.runner_guard(runner_id)
        guard.__enter__()
        try:
            signal = SignalTransport.configured(profile)
        except (OSError, TypeError, ValueError):
            emit({'event': 'owner_signal_configuration_invalid'})
            signal = None
        loop = EffectsLoop(profile,store,guard,watch,routes,
            selected_executable=executable,resume_version=resume_version,resume_reason=resume_reason,emit=emit,
            hosted=hosted,host_log=host_log,operator_routes=routes_path,seat_template=seat_template,
            seat_directory=host_dir or str(profile.db_path.parent / 'hosted-runner'), owner_signal=signal,
            live_revision=_live_revision(selected_executable),
            machine_sampler=lambda: machine_health.sample(profile.db_path.parent), profile_path=profile_path)
        result = loop.run()
    except (Exception,KeyboardInterrupt) as error:
        # Startup messages are fixed and contain no route/profile or exception
        # text; a typed error's own fixed code is the reason. Preserve typed
        # busy without adding an implicit pin-read retry.
        reason = _startup_reason(error)
        busy = reason=='DATABASE_BUSY'
        result = dict(status='startup_failed',code='DATABASE_BUSY' if busy else 'STARTUP_REFUSED',reason=reason,
                      retryable=busy and getattr(error,'retryable',False) is True,pause_saved=False,
                      fault=safe_fault(error),
                      cleanup_confirmed=reason != 'STORE_OPEN_UNCONFIRMED' and not (loop is not None and loop.cleanup_uncertain))
    finally:
        if loop is not None and loop.host is not None:
            # Every child is reaped before the guard and watch close.
            try:
                if not loop.host.close():
                    result = dict(result,cleanup_confirmed=False)
                elif loop.stop_after_host_close and not loop.cleanup_uncertain:
                    result = loop._stopped()
            except BaseException as error:
                result = _cleanup_result(result, 'children_unconfirmed', error)
        if host_log is not None:
            try:
                host_log.close()
            except BaseException as error:
                result = _cleanup_result(result, 'host_log_close_unconfirmed', error)
        if guard is not None:
            try:
                guard.close()
            except BaseException as error:
                result = _cleanup_result(result, 'guard_close_unconfirmed', error)
        if watch is not None:
            if loop is not None and loop.cleanup_uncertain:
                _UNCONFIRMED_WATCHES.append(watch)
            else:
                try:
                    watch.close()
                except BaseException as error:
                    result = _cleanup_result(result, 'watch_close_unconfirmed', error)
    return result


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if argv[:1] == ['host-provision']:
        return codex_host.provision_main(argv[1:])
    if argv[:1] == ['supervise']:
        from . import supervisor
        return supervisor.main(argv[1:])
    parser = argparse.ArgumentParser(description='Run one explicit Theseus effects process in the foreground')
    parser.add_argument('--profile',required=True)
    parser.add_argument('--runner-id',required=True)
    parser.add_argument('--routes',required=True)
    parser.add_argument('--resume-version',type=int)
    parser.add_argument('--resume-reason',choices=['cleanup_confirmed'],
                        help='why this resume is safe, recorded with it: the supervisor saw the paused child\'s group gone')
    parser.add_argument('--host-dir',help='private directory for the host event log, required by hosted routes')
    parser.add_argument('--seat-template',help='existing hosted actor whose reviewed runtime settings new seats use')
    parser.add_argument('--broker-executable', help='explicit configured broker when the runner uses a pinned source')
    args = parser.parse_args(argv)
    if args.resume_reason is not None and args.resume_version is None:
        parser.error('--resume-reason needs --resume-version')
    def report(event):
        print(json.dumps(event,separators=(',',':')),flush=True)
    result = run_foreground(args.profile,args.runner_id,args.routes,
                            resume_version=args.resume_version,resume_reason=args.resume_reason,
                            emit=report,host_dir=args.host_dir,seat_template=args.seat_template,
                            **({'selected_executable': args.broker_executable} if args.broker_executable else {}))
    report(result)
    if result['status'] == 'stopped':
        return 0
    if result['status'] == 'idle_lease_lost':
        return LEASE_LOST_EXIT
    if (result['status'] == 'startup_failed' and result.get('code') == 'DATABASE_BUSY'
            and result.get('retryable') is True and result.get('cleanup_confirmed') is True):
        return STARTUP_DATABASE_BUSY_EXIT
    return 2
