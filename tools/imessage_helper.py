#!/usr/bin/python3 -I
from __future__ import annotations

"""Deliver queued iMessages in the dedicated Messages user's login session."""

import argparse
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
import imessage_spool as wire
from imessage_spool import (HANDLES, RECEIPT_TIMEOUT, REQUEST_LIMIT, Refused, key_for,
                            publish, read_file, read_json, receipt, require, unpack)


# The program is constant. All content, including the recipient, arrives as data.
SCRIPT = """on run argv
    set destination to item 1 of argv
    set messageText to item 2 of argv
    set outgoingFiles to {}
    repeat with n from 3 to count of argv
        set end of outgoingFiles to POSIX file (item n of argv)
    end repeat
    tell application "Messages"
        set senderAccount to first account whose service type is iMessage
        set recipientHandle to participant destination of senderAccount
        send messageText to recipientHandle
        repeat with imageRef in outgoingFiles
            set imageToSend to contents of imageRef
            send imageToSend to recipientHandle
        end repeat
    end tell
end run
"""
INVALID = (Refused, ValueError, OSError, RecursionError)
CLOCK_SKEW = 15
IMAGE_RETENTION = 15 * 60


def approved(state, recipients):
    contents = read_file(state / 'approved-recipients', 65536, private=True).decode('utf-8')
    allowed = {}
    for line in contents.splitlines():
        if not line:
            continue
        require(HANDLES.fullmatch(line) and len(line) <= 254 and line.lower() not in allowed)
        allowed[line.lower()] = line
    require(all(r.lower() in allowed for r in recipients))
    return [allowed[r.lower()] for r in recipients]


REGISTRY = 'approved-groups.json'
CHANGE = 'group-change.json'
GROUP_LIMIT = 65536


def _group_file(state, name):
    def unique(pairs):
        result = dict(pairs)
        require(len(result) == len(pairs))
        return result

    try:
        encoded = read_file(state / name, GROUP_LIMIT, private=True)
    except FileNotFoundError:
        return None
    value = json.loads(encoded.decode('utf-8'), object_pairs_hook=unique)
    require(isinstance(value, dict))
    return value


def _checked_pairs(groups):
    require(isinstance(groups, dict))
    for key, pair in groups.items():
        require(wire.GROUP.fullmatch(key))
        wire.check_handles(pair)
        require(len(pair) == 2)
    return groups


def group_pairs(state):
    return _checked_pairs(_group_file(state, REGISTRY) or {})


def pending_change(state):
    marker = _group_file(state, CHANGE)
    if marker is None:
        return {}, []
    require(marker.keys() == {'pairs', 'checks'} and marker['pairs'])
    checks = marker['checks']
    require(isinstance(checks, list) and len(checks) == 2
            and all(isinstance(key, str) and re.fullmatch('[0-9a-f]{64}', key) for key in checks))
    return _checked_pairs(marker['pairs']), checks


def approved_group(state, alias):
    blocked, _ = pending_change(state)
    require(alias not in blocked)
    groups = group_pairs(state)
    require(alias in groups)
    return groups[alias]


@contextmanager
def state_lock(state):
    lock = os.open(state, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(lock)
        require(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700)
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield lock
    finally:
        os.close(lock)


def check_outbox(outbox):
    info = outbox.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and stat.S_IMODE(info.st_mode) == 0o700)


def prune_outbox(outbox):
    try:
        check_outbox(outbox)
    except FileNotFoundError:
        return
    cutoff = time.time() - IMAGE_RETENTION
    for folder in outbox.iterdir():
        if re.fullmatch(r'[0-9a-f]{64}', folder.name):
            info = folder.lstat()
            if stat.S_ISDIR(info.st_mode) and info.st_mtime <= cutoff:
                shutil.rmtree(folder)


def deliver(state, request, images, recipients, runner, *, outbox=None):
    # Only generated private paths reach Messages, never any paths from the queue.
    paths = []
    if images:
        if outbox is None:
            outbox = state / 'outbox'
        outbox.mkdir(mode=0o700, exist_ok=True)
        check_outbox(outbox)
        folder = outbox / key_for(request['id'])
        folder.mkdir(mode=0o700)
        for index, (suffix, data) in enumerate(images):
            path = folder / f'image-{index}{suffix}'
            with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as stream:
                stream.write(data)
            paths.append(str(path))
    try:
        if 'group' in request:
            # Only the dedicated app understands group frames. Never use the direct runner.
            runner.send_group(recipients, request['text'], paths)
            return
        for recipient in recipients:
            runner(['/usr/bin/osascript', '-', recipient, request['text'], *paths],
                   input=SCRIPT.encode('utf-8'), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                   check=True, timeout=60)
    finally:
        # Messages can still be reading files after dispatch, including partial sends.
        if paths:
            os.utime(folder, None)


def process(path, state, runner, *, outbox=None):
    key = path.stem
    saved = state / path.name
    original = receipt(saved, key, private=True)
    if original is not None:
        return original

    try:
        envelope = read_json(path, REQUEST_LIMIT)
        require(isinstance(envelope, dict) and envelope.keys() == {'expires', 'request'})
        request = envelope['request']
        if isinstance(request, dict) and 'group' in request:
            require(getattr(wire, 'GROUP', None) is not None
                    and callable(getattr(runner, 'send_group', None)))
            images = unpack(request, key, allow_group=True)
            recipients = approved_group(state, request['group'])
        else:
            images = unpack(request, key)
            recipients = approved(state, request['recipients'])
        require(type(envelope['expires']) in (int, float))
    except INVALID:
        result = {'key': key, 'status': 'refused'}
        publish(saved, result, private=True)
        return result

    # Persist an uncertain outcome *before* the first external effect. If the
    # process dies after any send, recovery returns failed and never sends again.
    result = {'key': key, 'status': 'failed'}
    publish(saved, result, private=True)
    now = time.time()
    if not now < envelope['expires'] <= now + RECEIPT_TIMEOUT + CLOCK_SKEW:
        return result
    try:
        deliver(state, request, images, recipients, runner, outbox=outbox)
    except (Refused, OSError, ValueError, subprocess.SubprocessError):
        return result
    result = {'key': key, 'status': 'sent'}
    publish(saved, result, replace=True, private=True)
    return result


def drain(spool, state, *, runner=subprocess.run, outbox=None):
    with state_lock(state):
        # After an upgrade, still expire old copies without moving or replaying them.
        prune_outbox(state / 'outbox')
        if outbox is not None:
            prune_outbox(outbox)
        for path in (spool / 'requests').iterdir():
            if not re.fullmatch(r'[0-9a-f]{64}\.json', path.name):
                continue
            try:
                result = process(path, state, runner, outbox=outbox)
                publish(spool / 'receipts' / path.name, result, replace=True)
                path.unlink(missing_ok=True)
            except INVALID:
                # A broken queue entry must not stop other requests. Never print
                # paths, stdout, stderr, arguments or exception details.
                print('Could not finalize an iMessage request.', file=sys.stderr, flush=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--spool', type=Path, required=True)
    parser.add_argument('--state-dir', type=Path, required=True)
    args = parser.parse_args(argv)
    if not args.spool.is_absolute() or not args.state_dir.is_absolute():
        parser.error('Use absolute spool and private state directories.')
    while True:
        try:
            drain(args.spool, args.state_dir)
        except INVALID:
            sys.exit('Check the iMessage queue and private state directory.')
        time.sleep(1)


if __name__ == '__main__':
    main()
