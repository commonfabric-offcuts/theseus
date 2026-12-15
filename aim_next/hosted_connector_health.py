from __future__ import annotations

import hashlib
import json
import re
import uuid

from . import owner_signal
from .contract import ACTOR_SEAT_ENDED, _json

PREFIX = 'hosted_connector_health.v1:'
NAME = re.compile(r'[A-Za-z0-9_-]+')
SIGN_IN = 'Ask tony-hands for the sign-in links. They work after the next restart.'
OTHER_WORDS = 'An agent needs its owner to sign in to a connection again. Its owner can see which one here.'


def connector_label(name):
    return name if len(name) <= 80 else name[:79] + '…'


def validated_names(names):
    from .wake_adapter import MAX_ROUTE_BYTES

    if (not isinstance(names, (tuple, list)) or
            any(not isinstance(name, str) or NAME.fullmatch(name) is None for name in names) or
            sum(len(name) + 1 for name in names) > MAX_ROUTE_BYTES or len(set(names)) != len(names)):
        raise ValueError('Use the configured connector names')
    return sorted(names)


def record(db, actor, owner, names, now):
    """Keep one incident per missing connector until a complete attach clears it."""
    key = PREFIX + actor
    row = db.execute('SELECT value FROM metadata WHERE key=?', (key,)).fetchone()
    previous = json.loads(row[0]) if row else {}
    old_incidents = previous.get('connectors', {})
    can_notify = owner is not None and owner_signal.enabled_recipient(db, owner)
    current = {}
    for name in names:
        connector = hashlib.sha256(name.encode('ascii')).hexdigest()
        prior = old_incidents.get(connector)
        if (prior is not None and previous.get('owner_id') == owner
                and (prior['notice'] is not None or not can_notify)):
            current[connector] = prior
            continue
        label = connector_label(name)
        # The incident id separates a fresh loss of sign-in from a prior one
        # even if both attaches were recorded in the same millisecond.
        notice = 'connector:' + uuid.uuid4().hex if can_notify else None
        current[connector] = {'name': label, 'notice': notice}
        if notice is not None:
            words = f"{actor[:80]} can't use {label} until you sign in again."
            owner_signal.record_connector_alert(db, notice, words, actor, owner, now)
    snapshot = {'owner_id': owner, 'connectors': current}
    if (row is None and not current) or snapshot == previous:
        return False
    for connector, prior in old_incidents.items():
        if prior.get('notice') is not None and (connector not in current or prior != current[connector]):
            owner_signal.retire_connector_alert(db, prior['notice'])
    if current:
        db.execute('INSERT INTO metadata VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
                   (key, _json(snapshot)))
    else:
        db.execute('DELETE FROM metadata WHERE key=?', (key,))
    return True


def active(db):
    return db.execute(
        "SELECT a.id,value FROM metadata m JOIN actors a ON a.id=substr(m.key,?) "
        "WHERE m.key>=? AND m.key<? AND a.kind='agent' AND a.enabled=1 AND NOT " + ACTOR_SEAT_ENDED
        + " ORDER BY m.key", (len(PREFIX) + 1, PREFIX, PREFIX[:-1] + ';'))


def visible(db, viewer):
    found = []
    for actor, value in active(db):
        status = json.loads(value)
        if viewer == status['owner_id']:
            connectors = sorted(connector['name'] for connector in status['connectors'].values())
            joined = connectors[0]
            if len(connectors) > 1:
                joined = ', '.join(connectors[:-1]) + ' or ' + connectors[-1]
            found.append(f"{actor} can't use {joined} until you sign in again. {SIGN_IN}")
    return found or [OTHER_WORDS]
