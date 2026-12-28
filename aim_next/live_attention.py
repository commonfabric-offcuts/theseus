from __future__ import annotations

"""A socket's private attention counters, computed on the read side of a commit."""

from hashlib import sha256

from . import delivery
from .blocking import Blocking
from .contract import _json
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

    def read(self, db):
        through = db.execute("SELECT coalesce(max(seq),0) FROM changes").fetchone()[0]
        if (self.value is None or self.expires is not None and self.expires <= delivery._now_ms()
                or self._changed(db, through)):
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
        self.through = through
        return self.value

    def _changed(self, db, through):
        if through == self.through:
            return False
        if not 0 < through - self.through <= 128:
            return True
        # Deliveries, marks, waits, membership and private changes name the
        # actor. Archiving a topic can hide pending rows without settling them.
        # Also include directory and outcome changes (e.g. stand-in coverage).
        return db.execute(
            "SELECT 1 FROM changes c WHERE c.seq>? AND ("
            "(scope_kind='actor' AND scope_id=? AND resource_kind NOT IN "
            "('draft','opening','submission','memory_read','edit_session','image_star','memory_star')) "
            "OR scope_kind='directory' OR (scope_kind='workspace' AND resource_kind='workspace') "
            "OR (scope_kind='topic' AND resource_kind='topic' AND ("
            "EXISTS (SELECT 1 FROM topic_waiting WHERE actor_id=? AND topic_id=c.scope_id) OR "
            "EXISTS (SELECT 1 FROM message_marks INDEXED BY reader_marks "
            "WHERE actor_id=? AND topic_id=c.scope_id AND revision%2=1) OR "
            "EXISTS (SELECT 1 FROM delivery_groups g INDEXED BY sqlite_autoindex_delivery_groups_1 "
            "WHERE " + LISTENING + " AND g.topic_id=c.scope_id AND g.pending_count>0) OR "
            "EXISTS (SELECT 1 FROM delivery_groups g "
            "CROSS JOIN deliveries d INDEXED BY pending_group_topic_deliveries ON d.group_id=g.id "
            "WHERE " + ADDRESSED + " AND d.state='pending' AND d.topic_id=c.scope_id)))) LIMIT 1",
            (self.through, self.actor, self.actor, self.actor, self.actor, self.actor)).fetchone() is not None
