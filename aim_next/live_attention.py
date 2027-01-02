from __future__ import annotations

"""A socket's private attention counters, computed on the read side of a commit."""

from hashlib import sha256

from . import delivery
from .blocking import Blocking
from .contract import _json
from .live_changes import LiveChanges
from .topic_reading import ADDRESSED, LISTENING
from .topic_state import TopicState
from .unfollow import Unfollow


class LiveAttention(delivery.Delivery, TopicState, Unfollow, Blocking):
    """One reader and one connection owner. Never share this cache across sessions.

    Use the same visibility, subscription, quiet outcome and snooze rules as
    attention. Reuse the result over unrelated commits using the append-only
    changes log. A gap costs at most one fresh count, never a history walk.
    """

    def __init__(self, actor):
        self.actor = actor
        self.through = self.expires = self.value = None

    def read(self, db, changes=None):
        # Tabs can take turns reading for one session. If another tab read
        # last time, check our own bounded gap before doing a full recount.
        if changes is None or (self.value is not None and self.through not in (changes.after, changes.through)):
            changes = LiveChanges(db, self.through)
        if (self.value is None or self.expires is not None and self.expires <= delivery._now_ms()
                or self._changed(db, changes)):
            keys = []
            totals, waiting, routes, exceptions, snoozed = self._attention_counts(db, self.actor, waiting_keys=keys)
            addressed = [tuple(row) for row in self._latest_addressed(
                db, self.actor, routes, exceptions, snoozed, marker=True)]
            # An older blocking Ask may change without moving the topic's
            # newest Ask. Include the five independent banner entries too.
            blocking = self._blocking_on(db, self.actor, limit=5)
            # Hash only the visible cards, including replacements beyond the
            # first five. Never send the identities, words or other readers' keys.
            self.value = {**totals, "waiting_outcomes": totals["waiting_outcomes"]["count"],
                          "after": self._addressed_after(db, self.actor),
                          "addressed_marker": sha256(_json(addressed).encode()).hexdigest(),
                          "waiting_marker": sha256(_json([keys, waiting, blocking]).encode()).hexdigest()}
            self.expires = min(snoozed.values(), default=None)
        self.through = changes.through
        return self.value

    def _changed(self, db, changes):
        if changes.through == self.through:
            return False
        if not changes.complete or changes.recount or self.actor in changes.attention:
            return True
        # Archiving a topic can hide pending rows without settling them.
        if not changes.touched:
            return False
        return db.execute(
            "SELECT 1 FROM json_each(?) c WHERE "
            "EXISTS (SELECT 1 FROM topic_waiting WHERE actor_id=? AND topic_id=c.value) OR "
            "EXISTS (SELECT 1 FROM message_marks INDEXED BY reader_marks "
            "WHERE actor_id=? AND topic_id=c.value AND revision%2=1) OR "
            "EXISTS (SELECT 1 FROM delivery_groups g INDEXED BY sqlite_autoindex_delivery_groups_1 "
            "WHERE " + LISTENING + " AND g.topic_id=c.value AND g.pending_count>0) OR "
            "EXISTS (SELECT 1 FROM delivery_groups g "
            "CROSS JOIN deliveries d INDEXED BY pending_group_topic_deliveries ON d.group_id=g.id "
            "WHERE " + ADDRESSED + " AND d.state='pending' AND d.topic_id=c.value) LIMIT 1",
            (_json(sorted(changes.touched)), self.actor, self.actor, self.actor, self.actor)).fetchone() is not None
