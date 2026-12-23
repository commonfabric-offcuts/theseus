from __future__ import annotations

"""Reader counts shared by topic rows, folder and Build sums, and outcome refreshes."""

from . import snoozes
from .unfollow import Routes


class RailCounts:
    def __init__(self, store, db, actor, *, topics=None, workspaces=None, displayed=None):
        # Keep the rail's existing scope: a batch of topic IDs or one page
        # of permitted outcomes. A read Ask can be absent from unread entirely.
        assert (topics is None) != (workspaces is None)
        self.by_workspace = {}
        self.uncovered = {}
        self.timers = snoozes.read(db, actor)
        asks = set()
        if topics is not None:
            self.waits = store._reader_wait_counts(db, actor, topics=topics, counted_asks=asks, snoozed=self.timers.active)
        else:
            self.waits = {}
            routes = Routes(db, actor)
            for workspace in workspaces:
                self.uncovered[workspace] = {}
                waits = store._reader_wait_counts(db, actor, workspace_id=workspace, routes=routes,
                                                  uncovered=self.uncovered[workspace], counted_asks=asks, snoozed=self.timers.active)
                self.waits.update(waits)
                self.by_workspace[workspace] = set(waits)

        # A paged Build list needs unread mentions beyond the visible page,
        # as well as counts for any displayed rows outside the open list.
        if displayed is not None:
            counted_topics = topics if self.timers.human else self.waits.keys()
            topics = sorted(displayed.union(counted_topics))
        self.overlap = {}
        self.mentioned = {} if self.timers.human else None
        self.unread = store._unread(db, actor, topics=topics, workspaces=workspaces,
                                    counted_asks=asks, overlap=self.overlap, mentioned=self.mentioned,
                                    timers=self.timers)
        if workspaces is not None:
            for topic, (_, _, workspace) in self.unread.items():
                self.by_workspace[workspace].add(topic)

    def topic(self, topic):
        unread, addressed, _ = self.unread.get(topic, (0, 0, None))
        waits = self.waits.get(topic, {"questions": 0, "to_accept": 0})
        # Several pending Asks can supply a single actionable dossier.
        named = addressed if self.mentioned is None else self.mentioned.get(topic, 0)
        needs = sum(waits.values()) + named - self.overlap.get(topic, 0)
        return {"unread": unread, "addressed": addressed, "needs_you": needs, "wait_counts": waits}

    def totals(self, topics):
        result = {"unread": 0, "addressed": 0, "needs_you": 0}
        for topic in topics:
            row = self.topic(topic)
            for field in result:
                result[field] += row[field]
        return result

    def needs_for_batch(self, addressed):
        """Include agent waits beyond the visible page in the whole Build total."""
        waits = sum(sum(row.values()) for row in self.waits.values())
        return addressed + waits - sum(self.overlap.values())

    def outcome(self, workspace, build):
        topics = self.by_workspace[workspace]
        waits = {"questions": 0, "to_accept": 0}
        for topic in topics:
            if topic in self.waits:
                for kind in waits:
                    waits[kind] += self.waits[topic][kind]
        return {**self.totals(topics), "build": build,
                "wait_counts": waits, **self.uncovered[workspace]}
