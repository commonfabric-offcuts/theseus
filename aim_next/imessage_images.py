from __future__ import annotations

"""Volatile per-recipient inbox. No production endpoint provisions this channel.

The trusted producer supplies sanitized pixels and separate, revocable grants.
Keep this object in the recipient's isolated process. The relay gets only the
ticket lookup. Neither a ticket nor a caller-supplied name authorizes a read.
"""

import base64
from dataclasses import dataclass, field
import hashlib
import re
from threading import RLock
import uuid

from .contract import Refusal
from .delivery import _now_ms
from .imessage_intake import GUID, valid_alias
from .media import _verified_inline

MIB = 1 << 20
DAY = 86_400_000
HEX = re.compile("[0-9a-f]{64}")
FIELDS = frozenset("v grant assistant scope generation alias guid sent_ms device inode event_sha256 sha256 images".split())


@dataclass(frozen=True)
class Grant:
    token: str
    alias: str
    scope: str
    generation: int
    since_ms: int


@dataclass(frozen=True, repr=False)
class PrivateImage:
    data: bytes
    content_type: str = field(default="image/png", init=False)


@dataclass(frozen=True, repr=False)
class _Bundle:
    grant: Grant
    sent_ms: int
    file: tuple
    digest: str
    images: tuple
    ticket: str = field(default_factory=lambda: uuid.uuid4().hex, compare=False)

    @property
    def size(self):
        return sum(len(image.data) for image in self.images)


def _pixels(values, digests):
    if (type(values) is not list or not 1 <= len(values) <= 4 or type(digests) is not list
            or len(digests) != len(values)):
        return None
    result = []
    remaining = 8 * MIB
    for value, digest in zip(values, digests):
        if type(value) is not str or len(value) > ((min(remaining, 4 * MIB) + 2) // 3) * 4:
            return None
        try:
            data = base64.b64decode(value, validate=True)
        except ValueError:
            return None
        if len(data) > min(remaining, 4 * MIB) or hashlib.sha256(data).hexdigest() != digest:
            return None
        try:
            if not _verified_inline("image/png", data):
                return None
        except Refusal:
            return None
        width, height = (int.from_bytes(data[i:i + 4], "big") for i in (16, 20))
        if max(width, height) > 8192 or width * height > 32_000_000:
            return None
        remaining -= len(data)
        result.append(PrivateImage(data))
    return tuple(result)


class ImageInbox:
    """One instance per isolated recipient. No disk cache or recovery by path."""

    def __init__(self, assistant, *, clock=_now_ms):
        self._assistant = assistant
        self._clock = clock
        self._grants = {}
        self._pending = {}
        self._retired = {}
        self._lock = RLock()

    def authorize(self, grants):
        """Replace the complete trusted grant set, including on Stop."""
        with self._lock:
            self._grants = {grant.alias: grant for grant in grants}
            self._sweep()

    def _sweep(self):
        now = self._clock()
        for guid, item in list(self._pending.items()):
            if self._grants.get(item.grant.alias) != item.grant or not 0 <= now - item.sent_ms < DAY:
                self._retire(guid)
        self._retired = {key: end for key, end in self._retired.items() if now < end}

    @property
    def queued_bytes(self):
        with self._lock:
            self._sweep()
            return sum(item.size for item in self._pending.values())

    def stage(self, packet):
        """Reader-only input from a private channel. Never accept board media."""
        if (type(packet) is not dict or packet.keys() != FIELDS
                or any(type(packet[k]) is not int for k in ("v", "generation", "sent_ms", "device", "inode"))
                or packet["v"] != 1 or packet["assistant"] != self._assistant
                or not valid_alias(packet["alias"]) or type(packet["guid"]) is not str
                or not GUID.fullmatch(packet["guid"]) or type(packet["event_sha256"]) is not str
                or not HEX.fullmatch(packet["event_sha256"])):
            return False
        guid = packet["guid"]
        with self._lock:
            self._sweep()
            grant = self._grants.get(packet["alias"])
            if (not grant or not grant.token or not HEX.fullmatch(grant.scope)
                    or (grant.token, grant.scope, grant.generation) !=
                    (packet["grant"], packet["scope"], packet["generation"])
                    or not 0 < grant.since_ms < packet["sent_ms"]
                    or not 0 <= self._clock() - packet["sent_ms"] < DAY or guid in self._retired):
                return False
            images = _pixels(packet["images"], packet["sha256"])
            if not images:
                return False
            item = _Bundle(grant, packet["sent_ms"], (packet["device"], packet["inode"]),
                           packet["event_sha256"], images)
            old = self._pending.get(guid)
            if old is not None:
                if old == item:
                    return True
                del self._pending[guid]
                self._retired[guid] = max(old.sent_ms, item.sent_ms) + DAY
                return False
            # Retain only GUIDs and expiry for retired messages. Bound both
            # tables without evicting a replay guard to make room.
            if (len(self._pending) >= 128 or len(self._pending) + len(self._retired) >= 4096
                    or self.queued_bytes + item.size > 64 * MIB):
                return False
            self._pending[guid] = item
            return True

    def ticket(self, guid, assistant, stamp):
        with self._lock:
            self._sweep()
            item = self._pending.get(guid)
            if (item and assistant == self._assistant and stamp["generation"] == item.grant.generation
                    and tuple(stamp["identity"][:2]) == item.file):
                return item.ticket
            return None

    def open(self, actor, event, stamp, digest, ticket, scope, applied):
        guid = event["guid"]
        with self._lock:
            if not ticket or ticket != self.ticket(guid, actor, stamp):
                return None
            item = self._pending[guid]
            if (item.digest == digest and item.sent_ms == event["sent_ms"]
                    and item.grant.scope == scope and item.grant.alias == event["alias"]
                    and item.grant.since_ms >= applied):
                return item.images
            return None

    def _retire(self, guid):
        item = self._pending.pop(guid, None)
        if item:
            self._retired[guid] = item.sent_ms + DAY

    def discard(self, guid, actor):
        if actor != self._assistant:
            return
        with self._lock:
            self._retire(guid)
