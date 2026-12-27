from __future__ import annotations

"""Reader counts shared by topic rows, folder and Build sums, and outcome refreshes."""

from . import message_edit, snoozes
from .unfollow import Routes
from .workspace_waits import WorkspaceWaits


class RailCounts:
    def __init__(self, store, db, actor, *, topics=None, workspaces=None, displayed=None):
        # Keep the rail's existing scope: a batch of topic IDs or one page
        # of permitted outcomes. A read Ask can be absent from unread entirely.
        assert (topics is None) != (workspaces is None)
        self.by_workspace = {}
        self.uncovered = {}
        self.batches = {}
        # Waking a timer and showing it in a clock use the same instant.
        current = message_edit.reading.get()
        self.timers = snoozes.read(db, actor, now=current.now if current else None)
        asks = set()
        if topics is not None:
            self.waits = store._reader_wait_counts(db, actor, topics=topics, counted_asks=asks, snoozed=self.timers.active)
        else:
            self.waits = {}
            routes = Routes(db, actor)
            # Read the permitted page once. An empty group is a complete
            # answer too, so no outcome repeats the payload lookup.
            payloads = {workspace: [] for workspace in workspaces}
            for row in store._payload_candidates(db, actor, workspaces, None):
                payloads[row["workspace_id"]].append(row)
            for workspace in workspaces:
                self.uncovered[workspace] = {}
                batch = self.batches[workspace] = WorkspaceWaits(
                    db, actor, workspace, self.timers.active, payloads=payloads[workspace])
                waits = store._reader_wait_counts(db, actor, workspace_id=workspace, routes=routes, batch=batch,
                                                  uncovered=self.uncovered[workspace], counted_asks=asks, snoozed=self.timers.active)
                self.waits.update(waits)
                self.by_workspace[workspace] = set(waits)

        # A paged Build list has a separate whole-list delivery total.
        # Read details for visible rows and any other topics where an Ask
        # can overlap a wait, including ones outside the page and Now.
        if displayed is not None:
            topics = sorted(displayed | self.waits.keys())
        self.overlap = {}
        self.unread = store._unread(db, actor, topics=topics, workspaces=workspaces,
                                    counted_asks=asks, overlap=self.overlap, timers=self.timers)
        if workspaces is not None:
            for topic, (_, _, workspace) in self.unread.items():
                self.by_workspace[workspace].add(topic)

    def topic(self, topic):
        unread, addressed, _ = self.unread.get(topic, (0, 0, None))
        waits = self.waits.get(topic, {"questions": 0, "to_accept": 0})
        # Several pending Asks can supply a single actionable dossier.
        needs = sum(waits.values()) + addressed - self.overlap.get(topic, 0)
        return {"unread": unread, "addressed": addressed, "needs_you": needs, "wait_counts": waits}

    def totals(self, topics):
        result = {"unread": 0, "addressed": 0, "needs_you": 0}
        for topic in topics:
            row = self.topic(topic)
            for field in result:
                result[field] += row[field]
        return result

    def needs_for_batch(self, addressed):
        """Include waits beyond the visible page in the whole Build total."""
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
