from __future__ import annotations

"""Status-only proof using the new runner's own pinned Codex connections."""

from dataclasses import replace
import hashlib
import os
from pathlib import Path
import stat
import uuid

from . import broker_routes, recovery_io
from .codex_host import HostFault
from .profile import ProfileError
from .seat_host import SeatRefusal

PROOF_ENV = 'THESEUS_CODEX_TRANSITION_PROOF'
PENDING = 'codex-transition-pending.json'
RECORD_LIMIT = 256 * 1024
DEADLINE_SECONDS = 45


def load(path, instance_id, revision, instance):
    pending_path = instance / PENDING
    pending = recovery_io.read_record(pending_path, RECORD_LIMIT)[0] if os.path.lexists(pending_path) else None
    if path is None:
        if pending is not None:
            raise HostFault('codex_transition_still_pending')
        return None
    path = Path(path)
    record, digest = recovery_io.read_record(path, RECORD_LIMIT)
    if (set(record) != {'v', 'instance_id', 'revision', 'threads'} or
            type(record['v']) is not int or record['v'] != 1 or
            record['instance_id'] != instance_id or
            type(record['threads']) is not dict or not record['threads']):
        raise HostFault('codex_transition_proof_invalid')
    if pending is not None and (pending['instance_id'] != instance_id or
                                pending['target'] != revision or pending['request_sha256'] != digest):
        raise HostFault('codex_transition_proof_invalid')
    receipt = {'v': 1, 'instance_id': instance_id, 'revision': record['revision'], 'request_sha256': digest}
    if pending is None and admitted(path.parent, receipt):
        return None
    if record['revision'] != revision:
        raise HostFault('codex_transition_proof_invalid')
    return record['threads'], path.parent, receipt


def admitted(directory, receipt, owner=None):
    admission = directory / 'codex-transition-admitted.json'
    if os.path.lexists(admission):
        saved, _ = recovery_io.read_record(admission)
        confirmed = saved.pop('owner', None)
        if saved != receipt or runner_identity(confirmed) is None:
            raise HostFault('codex_transition_proof_invalid')
        return owner is None or owner == confirmed
    return False


def finalize(loop, directory, receipt, owner):
    if not admitted(directory, receipt, owner):
        return False
    if loop.watch.stopped or current_runner(loop.store) != owner or any(
            not thread_ready(loop, thread) for thread in loop.host.threads.values()):
        raise HostFault('codex_transition_resume_unconfirmed')
    try:
        write_receipt(directory / ('codex-transition-active-%d.json' % owner['version']), dict(receipt, owner=owner))
    except (OSError, recovery_io.RecoveryError) as error:
        raise HostFault('codex_transition_receipt_unconfirmed') from error
    loop._response(loop._core('activate_hosted_executable', receipt['request_sha256'], owner), 'ok')
    return True


def runner_identity(value):
    if type(value) is dict and set(value) == {'pid', 'started_ms', 'version'} and all(
            type(value[name]) is int and value[name] > 0 for name in value):
        return value
    return None


def current_runner(store):
    status = store.runner_status()
    holder = status.get('holder') or {}
    if status.get('state') != 'running' or status.get('lease_expired') is not False:
        return None
    return runner_identity({'pid': holder.get('runner_pid'), 'started_ms': holder.get('runner_started_ms'),
                            'version': status.get('version')})


def write_receipt(path, receipt, *, limit=65536):
    temporary = path.with_name('.' + path.name + '.' + uuid.uuid4().hex)
    try:
        recovery_io.write_record(temporary, receipt, limit)
        temporary.replace(path)
        flush_directory(path.parent)
    finally:
        temporary.unlink(missing_ok=True)


def flush_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        directory = os.fstat(fd)
        if directory.st_uid != os.getuid() or stat.S_IMODE(directory.st_mode) & 0o022:
            raise recovery_io.RecoveryError('CONTROL_INVALID')
        recovery_io.full_flush(fd)
    finally:
        os.close(fd)


def executable_identity(path, expected):
    def facts(info):
        return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)

    try:
        path = Path(broker_routes._codex_executable(path))
        with path.open('rb') as binary:
            first = facts(os.fstat(binary.fileno()))
            digest = hashlib.sha256()
            for block in iter(lambda: binary.read(1024 * 1024), b''):
                digest.update(block)
            if first == facts(os.fstat(binary.fileno())) == facts(path.lstat()) and digest.hexdigest() == expected:
                return first
    except (OSError, broker_routes.BrokerConfigError) as error:
        raise HostFault('codex_transition_executable_changed') from error
    raise HostFault('codex_transition_executable_changed')


def thread_ready(loop, thread):
    child = loop.host.children.get(thread.home)
    return (child is not None and child is thread.reconciled_child and child.state == 'ready' and
            thread.attached and thread.status in ('idle', 'active'))


def verify(loop, proof):
    expected, directory, receipt = proof
    if loop.host is None or loop.seats is None:
        raise HostFault('codex_transition_host_missing')
    loop.host.verifying_transition = True
    # Read and adopt managed routes before the first wake or provisioning task.
    cursor = 0
    for _ in range(len(expected) + 1):
        seat = loop.seats._core('hosted_seat_route', cursor)['seat']
        if seat is None:
            break
        if (seat['agent_id'] not in expected or
                seat['plan']['codex_executable'] != expected[seat['agent_id']]['executable']):
            raise HostFault('codex_transition_route_changed')
        if loop.routes.get(seat['agent_id']) != seat['plan']['config']:
            try:
                loop.seats._adopt(seat)
            except (SeatRefusal, OSError, ProfileError, broker_routes.BrokerConfigError) as error:
                raise HostFault('codex_transition_route_changed') from error
        cursor = seat['ready_seq']
    else:
        raise HostFault('codex_transition_route_changed')
    threads = {thread.actor: thread for thread in loop.host.threads.values()}
    if set(threads) != set(expected):
        raise HostFault('codex_transition_route_changed')

    pending, failures = set(threads), {}
    executables = {}

    def failed(actor, reason):
        failures[actor] = reason
        pending.discard(actor)

    for actor, thread in threads.items():
        wanted = expected[actor]
        if thread.id != wanted['thread_id'] or thread.config.codex_executable != wanted['executable']:
            raise HostFault('codex_transition_thread_changed')
        path = thread.config.codex_executable
        checksum = wanted['executable_sha256']
        if path not in executables:
            executables[path] = (checksum, executable_identity(path, checksum))
        elif executables[path][0] != checksum:
            raise HostFault('codex_transition_executable_changed')
        if set(thread.config.mcp_servers or {}) != set(wanted['connectors']):
            raise HostFault('codex_transition_connectors_changed')
        # Managed runtime settings may have been changed after the plan was
        # created. These exact values came from the freshly fenced Core plans.
        thread.config = replace(thread.config, model=wanted['model'], reasoning_effort=wanted['reasoning_effort'])
        loop.host.ensure_thread(thread, lambda actor=actor: pending.discard(actor),
                                lambda reason, actor=actor: failed(actor, reason))
    deadline = loop.clock.monotonic() + DEADLINE_SECONDS
    while pending and not failures and not loop.watch.stopped:
        remaining = deadline - loop.clock.monotonic()
        if remaining <= 0:
            break
        if loop._renew_needed(loop.clock.monotonic(), loop.clock.wall_ms()) and loop._renew() is not None:
            raise HostFault('codex_transition_owner_changed')
        loop._wait(min(remaining, 0.2))
        loop.host.advance_deadlines()
    if pending or failures or loop.watch.stopped:
        raise HostFault('codex_transition_resume_unconfirmed')
    loop._wait(0)
    for path, (checksum, earlier) in executables.items():
        if executable_identity(path, checksum) != earlier:
            raise HostFault('codex_transition_executable_changed')
    for actor, thread in threads.items():
        if not thread_ready(loop, thread) or loop.watch.stopped:
            raise HostFault('codex_transition_resume_unconfirmed')
        for name, connector in expected[actor]['connectors'].items():
            auth, tools = thread.connector_status.get(name, (None, set()))
            if auth != connector['auth_status'] or not set(connector['required_tools']) <= tools:
                raise HostFault('codex_transition_connector_status_changed')
    loop._publish_hosted_routes()
    owner = current_runner(loop.store)
    if owner is None or owner['pid'] != os.getpid():
        raise HostFault('codex_transition_owner_changed')
    try:
        write_receipt(directory / ('codex-transition-ready-%d.json' % owner['version']), dict(receipt, owner=owner))
    except (OSError, recovery_io.RecoveryError) as error:
        raise HostFault('codex_transition_receipt_unconfirmed') from error
    loop._event('codex_transition_verified', actors=sorted(threads))
    return directory, receipt, owner
