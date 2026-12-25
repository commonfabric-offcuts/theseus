#!/usr/bin/python3 -I
from __future__ import annotations

"""Deliver queued iMessages in the dedicated Messages user's login session."""

import argparse
import fcntl
import hashlib
import socket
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


def approved_group(state, alias):
    def unique(pairs):
        result = dict(pairs)
        require(len(result) == len(pairs))
        return result

    encoded = read_file(state / 'approved-groups.json', 65536, private=True)
    groups = json.loads(encoded.decode('utf-8'), object_pairs_hook=unique)
    require(isinstance(groups, dict) and alias in groups and all(wire.GROUP.fullmatch(k) for k in groups))
    pair = groups[alias]
    wire.check_handles(pair)
    require(len(pair) == 2)
    return approved(state, pair)


class ConfirmationRequired(Exception):
    """The automatic request stopped before any external effect."""


def _destination(state, group, recipients):
    # The private salt prevents a projected ID from disclosing a phone number
    # by enumeration. A group alias alone cannot identify its participants.
    path = state / 'standing-salt'
    if not path.exists():
        publish(path, os.urandom(32).hex(), private=True)
    salt = read_json(path, 128, private=True)
    require(isinstance(salt, str) and re.fullmatch('[a-f0-9]{64}', salt))
    names = sorted(handle.lower() for handle in recipients)
    target = json.dumps([salt, group, names], separators=(',', ':')).encode()
    return {'channel': 'imessage', 'to': hashlib.sha256(target).hexdigest()}


def routes(state):
    try:
        choices = read_json(state / 'standing-destinations.json', 65536, private=True)
    except FileNotFoundError:
        return []
    require(isinstance(choices, list) and len(choices) <= 100)
    result = []
    for row in choices:
        require(isinstance(row, dict) and row.keys() in ({'recipient', 'label'}, {'group', 'label'}))
        group = row.get('group')
        if 'group' in row:
            require(isinstance(group, str) and wire.GROUP.fullmatch(group))
            selected = approved_group(state, group)
        else:
            wire.check_handles([row['recipient']])
            selected = approved(state, [row['recipient']])
        require(isinstance(row['label'], str) and len(row['label']) <= 80)
        result.append(dict(_destination(state, group, selected), label=row['label']))
    return result


def _decision(spool, data):
    folder = spool / 'authority'
    info = folder.lstat()
    require(stat.S_ISDIR(info.st_mode) and not info.st_mode & 0o022)
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(3)
        client.connect(str(folder / 'core.sock'))
        require(wire.peer_uid(client) == info.st_uid)
        client.sendall(json.dumps(data, ensure_ascii=False).encode() + b'\n')
        return client.recv(1) == b'Y'


_announced = None


def announce(spool, state):
    global _announced
    try:
        info = (spool / 'authority' / 'core.sock').lstat()
    except FileNotFoundError:
        _announced = None
        return
    # A failed read blocks dispatch, but only an absent or deliberately
    # emptied list should publish a withdrawal.
    choices = routes(state)
    signature = (info.st_dev, info.st_ino, info.st_ctime_ns, choices)
    if signature != _announced:
        # A lost response can leave Core on a different list. Invalidate the
        # cache before publication so reverting the file registers it again.
        _announced = None
        require(_decision(spool, {'routes': choices}))
        _announced = signature
    return choices


def _authorize(spool, state, request, run, recipients, expires, registered):
    # Resolve again after staging. A route ID alone cannot detect a label
    # change or a rejected edit to a different row in the same list.
    require(routes(state) == registered)
    destination = _destination(state, request.get('group'), recipients)
    require(any(row['to'] == destination['to'] for row in registered))
    require(time.time() < expires)
    require(_decision(spool, {'run_id': run, 'destination': destination, 'expires': expires,
                              'routes': registered}))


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


def deliver(state, request, images, recipients, runner, *, outbox=None, authorize=None):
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
    if authorize is not None:
        try:
            authorize()
        except ConfirmationRequired:
            if paths:
                shutil.rmtree(folder)
            raise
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


def process(path, state, runner, *, outbox=None, registered=None):
    key = path.stem
    saved = state / path.name
    original = receipt(saved, key, private=True)
    if original is not None:
        return original

    try:
        envelope = read_json(path, REQUEST_LIMIT)
        require(isinstance(envelope, dict) and envelope.keys() in
                ({'expires', 'request'}, {'expires', 'request', 'run_id'}))
        request = envelope['request']
        authorize = None
        if 'run_id' in envelope:
            run = envelope['run_id']
            require(registered and wire.scheduled_request(run, request))

            def authorize():
                try:
                    _authorize(path.parent.parent, state, request, run, recipients, envelope['expires'], registered)
                    require(time.time() < envelope['expires'])
                except INVALID:
                    raise ConfirmationRequired() from None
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
        deliver(state, request, images, recipients, runner, outbox=outbox, authorize=authorize)
    except ConfirmationRequired:
        result = {'key': key, 'status': 'refused'}
        publish(saved, result, replace=True, private=True)
        return result
    except (Refused, OSError, ValueError, subprocess.SubprocessError):
        return result
    result = {'key': key, 'status': 'sent'}
    publish(saved, result, replace=True, private=True)
    return result


def drain(spool, state, *, runner=subprocess.run, outbox=None):
    info = state.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o077)
    # Serialize the private ledger across overlapping helper launches.
    lock = os.open(state, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            registered = announce(spool, state)
        except INVALID:
            registered = None
            print('Scheduled destinations unavailable.', file=sys.stderr)
        # After an upgrade, still expire old copies without moving or replaying them.
        prune_outbox(state / 'outbox')
        if outbox is not None:
            prune_outbox(outbox)
        for path in (spool / 'requests').iterdir():
            if not re.fullmatch(r'[0-9a-f]{64}\.json', path.name):
                continue
            try:
                result = process(path, state, runner, outbox=outbox, registered=registered)
                publish(spool / 'receipts' / path.name, result, replace=True)
                path.unlink(missing_ok=True)
            except INVALID:
                # A broken queue entry must not stop other requests. Never print
                # paths, stdout, stderr, arguments or exception details.
                print('Could not finalize an iMessage request.', file=sys.stderr, flush=True)
    finally:
        os.close(lock)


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
