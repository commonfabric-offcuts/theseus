from __future__ import annotations

"""Apply one approved change as the dedicated reader login, under both pass locks."""

from contextlib import contextmanager
import ctypes
import errno
import fcntl
import hashlib
import json
import os
import re
import stat
import sys
import time
import uuid

from imessage_helper import CHANGE, GROUP_LIMIT, REGISTRY, group_pairs, pending_change, state_lock
from imessage_spool import GROUP, Refused, check_handles, publish, require

LIMIT = 16384
GUID = re.compile(r'(?:iMessage|any);\+;[!-~]{1,254}')
ALIAS = re.compile(r'g-[a-f0-9]{12}')
READ = os.O_RDONLY | os.O_NONBLOCK | os.O_NOCTTY | (
    0x20000000 if sys.platform == 'darwin' else os.O_NOFOLLOW)  # O_NOFOLLOW_ANY on macOS


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(',', ':'),
                      allow_nan=False).encode('utf-8')


def digest(guid, handles):
    return hashlib.sha256('\n'.join([guid, *sorted(handles)]).encode('ascii')).hexdigest()


def member(handle):
    return 'm-' + hashlib.sha256(handle.encode('ascii')).hexdigest()[:12]


@contextmanager
def directory(path, mode, group=None):
    fd = os.open(path, READ | os.O_DIRECTORY)
    try:
        check_file(fd, mode, group)
        yield fd
    finally:
        os.close(fd)


def check_file(fd, mode, group):
    info = os.fstat(fd)
    require(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == mode)
    require(group is None or info.st_gid == group)
    # A shared ACL can grant writes despite the requested POSIX mode.
    if sys.platform == 'darwin':
        libc = ctypes.CDLL(None, use_errno=True)
        libc.acl_get_fd_np.restype = ctypes.c_void_p
        acl = libc.acl_get_fd_np(fd, 0x100)  # ACL_TYPE_EXTENDED
        if acl:
            try:
                entry_ptr = ctypes.c_void_p()
                require(libc.acl_get_entry(ctypes.c_void_p(acl), 0, ctypes.byref(entry_ptr)) != 0
                        and ctypes.get_errno() == errno.ENOENT)
            finally:
                libc.acl_free(ctypes.c_void_p(acl))
        else:
            require(ctypes.get_errno() == errno.ENOENT)
    return info


def load(fd, name, group=None):
    with os.fdopen(os.open(name, READ, dir_fd=fd), 'rb') as stream:
        info = check_file(stream.fileno(), 0o600 if group is None else 0o640, group)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 < info.st_size <= LIMIT)
        raw = stream.read(LIMIT + 1)
        require(len(raw) == info.st_size)
        obj = json.loads(raw.decode('utf-8'))
        require(isinstance(obj, dict) and encode(obj) == (raw.removesuffix(b'\n') if group is None else raw))
        return obj


def replace_policy(fd, data):
    name = '.writing-' + str(uuid.uuid4()).upper()
    temp = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=fd)
    try:
        with os.fdopen(temp, 'wb') as stream:
            os.fchmod(temp, 0o600)
            stream.write(data)
            stream.flush()
            os.fsync(temp)
        os.replace(name, 'policy.json', src_dir_fd=fd, dst_dir_fd=fd)
        os.fsync(fd)
    finally:
        try:
            os.unlink(name, dir_fd=fd)
        except FileNotFoundError:
            pass


def entry(policy, guid, identifier, handles, since_ms):
    require(type(since_ms) is int and 0 < since_ms < 2**63)
    require(GUID.fullmatch(guid) and re.fullmatch('[!-~]{1,254}', identifier))
    check_handles(handles)
    require(len(handles) == 2 and policy['handle'] in handles)
    key = digest(guid, handles)
    members = {member(h): h for h in handles}
    alias = 'g-' + key[:12]
    require(len(members) == 2 and alias != policy['alias'] and policy['alias'] not in members)
    return dict(alias=alias, chat=guid, digest=key, identifier=identifier, members=members, since_ms=since_ms)


def index(policy, host):
    require(type(policy['generation']) is int and 0 < policy['generation'] < 2**53)
    require(policy['chat'] in ('iMessage;-;' + policy['handle'], 'any;-;' + policy['handle']))
    require(re.fullmatch('[!-~]{1,254}', policy['account']))
    require('group' not in policy and type(policy['host_uid']) is int and policy['host_uid'] == host)
    require(type(policy['enabled']) is bool and GROUP.fullmatch(policy['alias']))
    require(isinstance(policy['groups'], list))
    check_handles([policy['handle']])
    groups = {}
    for item in policy['groups']:
        require(isinstance(item['members'], dict))
        expected = entry(policy, item['chat'], item['identifier'], list(item['members'].values()),
                         item['since_ms'])
        require(expected == item)
        require(item['alias'] not in groups)
        groups[item['alias']] = item
    require(list(groups) == sorted(groups))
    return groups


def pair(item):
    return sorted(item['members'].values())


def recovery_check(policy, record, changes, groups):
    # Bind both possible sides of the rename to the approved operation.
    # A fresh Core sequence or a new display label does not change consent.
    request = {key: record[key] for key in ('alias', 'digest', 'guid', 'state', 'by', 'at_ms', 'replaces')}
    request['people'] = {key: value['person'] for key, value in record['members'].items()}
    touched = {key: groups.get(key) for key in changes}
    return hashlib.sha256(encode([policy['handle'], request, changes, touched])).hexdigest()


def sync_registry(state, registry, changes, groups):
    # A marker contains only the exact pairs touched by this transaction.
    # Policy is authoritative, including when a reader consumed the candidate.
    updated = registry.copy()
    for alias, handles in changes.items():
        require(ALIAS.fullmatch(alias) and registry.get(alias, handles) == handles)
        if alias in groups:
            require(pair(groups[alias]) == handles)
            updated[alias] = handles
        else:
            updated.pop(alias, None)
    if updated != registry:
        require(len(encode(updated)) <= GROUP_LIMIT)
        publish(state / REGISTRY, updated, private=True, replace=True)
    return updated


def finish(state, lock, registry, changes, groups):
    updated = sync_registry(state, registry, changes, groups)
    os.unlink(CHANGE, dir_fd=lock)
    os.fsync(lock)
    return updated


def candidate(path, group, policy, record):
    try:
        with directory(path, 0o2750, group) as folder:
            obj = load(folder, record['digest'] + '.json', group)
    except FileNotFoundError:
        return 'failed:candidate_gone'
    require(obj.keys() == {'v', 'guid', 'identifier', 'members', 'first_seen_ms', 'digest', 'display_name'})
    require(type(obj['v']) is int and obj['v'] == 1 and obj['guid'] == record['guid'])
    require(type(obj['first_seen_ms']) is int and obj['first_seen_ms'] > 0)
    require(obj['display_name'] is None or isinstance(obj['display_name'], str))
    handles = obj['members']
    require(isinstance(handles, list) and handles == sorted(handles))
    require(digest(obj['guid'], handles) == obj['digest'] == record['digest'])
    if policy['handle'] not in handles:
        return 'failed:not_enrolled'
    if len(handles) != 2:
        return 'failed:too_many_members'
    item = entry(policy, obj['guid'], obj['identifier'], handles, time.time_ns() // 1_000_000)
    require(item['members'].keys() == record['members'].keys())
    return item


INVALID = (Refused, TypeError, ValueError, KeyError, AttributeError, RecursionError)


def plan(policy, groups, registry, record, candidates, group):
    alias, key, guid = record['alias'], record['digest'], record['guid']
    require(re.fullmatch('[0-9a-f]{64}', key) and alias == 'g-' + key[:12] and GUID.fullmatch(guid))
    members, actor = record['members'], record['by']
    direct = members.get(member(policy['handle']))
    if not (isinstance(actor, str) and actor and isinstance(direct, dict) and direct.get('person') == actor):
        return 'failed:not_enrolled'
    current = groups.get(alias)
    if current:
        require(current['digest'] == key and current['chat'] == guid and current['members'].keys() == members.keys())
    changes = {}
    if record['state'] == 'stopping':
        if current:
            changes[alias] = pair(current)
        elif alias in registry:
            require(digest(guid, registry[alias]) == key)
            changes[alias] = registry[alias]
        groups.pop(alias, None)
        return changes
    require(record['state'] == 'approved')
    old = record['replaces']
    if old is not None:
        require(ALIAS.fullmatch(old) and old != alias)
        if current:
            require(old not in groups)
            if old in registry:
                require('g-' + digest(guid, registry[old])[:12] == old)
                changes[old] = registry[old]
        else:
            require(old in groups and groups[old]['chat'] == guid)
            changes[old] = pair(groups.pop(old))
    require(all(k == alias or v['chat'] != guid for k, v in groups.items()))
    if current is None:
        if not policy['enabled'] or policy.get('lapse') not in ('catch-up', 'skip'):
            return 'failed:reader_not_ready'
        current = candidate(candidates, group, policy, record)
        if isinstance(current, str):
            return current
        require(alias not in registry)
        groups[alias] = current
    changes[alias] = pair(current)
    return changes


def precommit_failure(record, present, code):
    # The host may have died after the worker removed its marker but before
    # Core settled. A failure would leave Core on the previous policy forever.
    # Only report one when the affected aliases still show the pre-write state.
    alias = record['alias']
    if record['state'] == 'approved':
        require(alias not in present)
        require(record['replaces'] is None or record['replaces'] in present)
    else:
        require(record['state'] == 'stopping' and alias in present)
    return dict(alias=alias, result=code)


def apply(home, candidates, host, group, records):
    """Return a settle result. An uncertain write raises, leaving Core pending."""
    require(isinstance(records, list) and records)
    record = records[0]
    state = home / '.theseus-messages'
    with state_lock(state) as lock, directory(home / '.theseus-replies', 0o700) as fd:
        fcntl.flock(fd, fcntl.LOCK_EX)
        check_file(lock, 0o700, None)
        marker, checks = pending_change(state)
        registry = group_pairs(state)
        try:
            policy = load(fd, 'policy.json')
            groups = index(policy, host)
        except INVALID + (FileNotFoundError,):
            if marker:
                raise
            # The registry can still show a previous completed file change.
            return precommit_failure(record, registry, 'failed:reader_not_ready')
        if marker:
            # Equal timestamps can change the order after a crash. Recover
            # exactly one matching approval before touching any other chat.
            matches = [row for row in records if row['alias'] in marker
                       and recovery_check(policy, row, marker, groups) in checks]
            require(len(matches) == 1)
            record = matches[0]
            # The previous process may have died before syncing the rename.
            os.fsync(fd)
            registry = finish(state, lock, registry, marker, groups)
        after = groups.copy()
        try:
            changes = plan(policy, after, registry, record, candidates, group)
            if not isinstance(changes, str):
                require(all(registry.get(k, v) == v for k, v in changes.items()))
        except INVALID:
            changes = 'failed:digest_mismatch'
        if isinstance(changes, str):
            return precommit_failure(record, groups, changes)
        result = 'stopped'
        if record['state'] == 'approved':
            since = after[record['alias']]['since_ms']
            require(type(record['at_ms']) is int and 0 < record['at_ms'] <= since)
            result = ['applied', since]
        if after == groups:
            sync_registry(state, registry, changes, groups)
            return dict(alias=record['alias'], result=result)
        data = encode(dict(policy, groups=[after[k] for k in sorted(after)]))
        staged = {**registry, **{k: v for k, v in changes.items() if k in after}}
        if len(data) > LIMIT or len(encode(staged)) > GROUP_LIMIT:
            return precommit_failure(record, groups, 'failed:write_failed')
        checks = [recovery_check(policy, record, changes, snapshot) for snapshot in (groups, after)]
        try:
            publish(state / CHANGE, dict(pairs=changes, checks=checks), private=True)
            if staged != registry:
                publish(state / REGISTRY, staged, private=True, replace=True)
            replace_policy(fd, data)
        except OSError:
            # A failed fsync after rename can mean the swap already happened.
            # Never tell Core the old entry is still active without checking.
            if load(fd, 'policy.json') != policy:
                raise
            if pending_change(state)[0]:
                finish(state, lock, group_pairs(state), changes, groups)
            return precommit_failure(record, groups, 'failed:write_failed')
        finish(state, lock, staged, changes, after)
        return dict(alias=record['alias'], result=result)
