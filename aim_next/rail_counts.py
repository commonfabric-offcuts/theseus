from __future__ import annotations

"""Reader counts shared by topic rows, folder and Build sums, and outcome refreshes."""

from . import message_edit, snoozes
from .contract import Refusal, _json
from .delivery import INDEXED_SUBSCRIPTION, NAMED_OUTSIDE_LISTS
from .stacks import StackRoots
from .topic_reading import ADDRESSED, LISTENING, SUBSCRIBED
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
        excluded = asks | self.timers.active.keys()
        self.replies = _pending_replies(db, actor, self.timers.human, topics, workspaces, excluded) if self.unread else {}
        if workspaces is not None:
            for topic, (_, _, workspace) in self.unread.items():
                self.by_workspace[workspace].add(topic)

    def topic(self, topic):
        unread, addressed, _ = self.unread.get(topic, (0, 0, None))
        waits = self.waits.get(topic, {"questions": 0, "to_accept": 0})
        asks = sum(waits.values())
        # Several pending Asks can supply a single actionable dossier.
        needs = asks + addressed - self.overlap.get(topic, 0)
        count, oldest = self.replies.get(topic, (0, None))
        return {"unread": unread, "addressed": addressed, "needs_you": needs, "wait_counts": waits,
                "rail_badges": _badges(asks, count, (oldest, topic) if oldest else None)}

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
        return {**self.outline_totals(topics), "build": build, **self.uncovered[workspace]}

    def outline_totals(self, topics):
        result = self.totals(topics)
        waits = {"questions": 0, "to_accept": 0}
        replies = 0
        oldest = None
        for topic in topics:
            if topic in self.waits:
                for kind in waits:
                    waits[kind] += self.waits[topic][kind]
            count, first = self.replies.get(topic, (0, None))
            replies += count
            if first is not None and (oldest is None or first < oldest[0]):
                oldest = (first, topic)
        return {**result, "wait_counts": waits, "rail_badges": _badges(sum(waits.values()), replies, oldest)}


def _badges(asks, replies, oldest):
    return {"asks": asks, "replies": replies,
            "oldest_reply_id": oldest[0][1] if oldest else None,
            "oldest_reply_topic_id": oldest[1] if oldest else None}


def _pending_replies(db, actor, human, topics, workspaces, excluded):
    """Read pending rows from active unread groups. Only direct replies need a dossier root."""
    if topics == [] or workspaces == []:
        return {}
    subscribed = SUBSCRIBED if human else LISTENING
    params = {"actor": actor, "human": human}
    if topics is not None:
        params["scope"] = _json(topics)
        group_index = "sqlite_autoindex_delivery_groups_1"
        group_topics = topics_join = ""
        group_scope = " AND g.topic_id IN (SELECT value FROM json_each(:scope))"
        delivery_scope = " AND d.topic_id IN (SELECT value FROM json_each(:scope))"
        topic_scope = ""
    else:
        params["scope"] = _json(workspaces)
        group_index = "eligible_groups"
        group_topics = " CROSS JOIN topics listed ON listed.id=g.topic_id"
        group_scope = " AND listed.workspace_id IN (SELECT value FROM json_each(:scope)) AND listed.archived=0"
        delivery_scope = ""
        topics_join = " CROSS JOIN topics t ON t.id=m.topic_id"
        topic_scope = (" AND t.workspace_id IN (SELECT value FROM json_each(:scope))"
                       " AND (CASE WHEN g.kind='direct' THEN " + NAMED_OUTSIDE_LISTS + " ELSE t.archived=0 END)")
    # A reply to the reader always scores as directed. Use the subscription
    # index to skip quiet history only while its ancestry is still current.
    # Unscored, joined and moved topics still take the full pending path.
    candidates = {
        row["id"]: row for row in db.execute(
            "WITH groups AS ("
            "SELECT g.id,g.kind,g.topic_id FROM delivery_groups g INDEXED BY " + group_index + group_topics + " WHERE "
            + subscribed.replace("?", ":actor") + " AND g.pending_count>0" + group_scope
            + " UNION ALL SELECT g.id,g.kind,g.topic_id FROM delivery_groups g INDEXED BY sqlite_autoindex_delivery_groups_1 WHERE "
            + ADDRESSED.replace("?", ":actor") + " AND g.pending_count>0)"
            ", routes AS MATERIALIZED ("
            " SELECT g.id,g.kind,CASE WHEN :human AND g.kind='subscription' THEN " + INDEXED_SUBSCRIPTION +
            " ELSE 0 END AS scored FROM groups g LEFT JOIN topics t ON t.id=g.topic_id"
            "), pending AS ("
            " SELECT d.seq,g.kind FROM routes g"
            " CROSS JOIN deliveries d INDEXED BY pending_group_topic_deliveries ON d.group_id=g.id"
            " WHERE NOT g.scored AND d.state='pending'" + delivery_scope +
            " UNION ALL SELECT d.delivery_seq,g.kind FROM routes g"
            " CROSS JOIN directed_deliveries d INDEXED BY pending_directed_group_deliveries ON d.group_id=g.id"
            " WHERE g.scored AND d.state='pending' AND d.unjoined_for_reader=1" + delivery_scope + ")"
            " SELECT m.id,m.topic_id,m.seq FROM pending g CROSS JOIN deliveries d ON d.seq=g.seq"
            " CROSS JOIN messages m ON m.id=d.message_id"
            " CROSS JOIN messages parent ON parent.id=m.reply_to" + topics_join +
            " WHERE parent.author_id=:actor AND m.author_id<>:actor" + topic_scope, params)
        if row["id"] not in excluded and not message_edit.withheld(row["id"])
    }
    if not candidates:
        return {}
    roots = StackRoots(db, actor)
    roots.prefetch(candidates)
    resolved = {}
    for message in candidates:
        try:
            resolved[message] = roots.root(message)
        except Refusal:
            # An unresolvable dossier cannot give the badge a reliable destination.
            continue
    # A timed aside also hides earlier replies until the dossier returns.
    hidden_through = dict(db.execute(
        "SELECT roots.value,(SELECT json_extract(a.value,'$.through') FROM message_acts a"
        " WHERE a.message_id=roots.value AND a.kind='aside' AND a.owner=:actor ORDER BY a.revision DESC LIMIT 1)"
        " FROM json_each(:roots) roots",
        {"actor": actor, "roots": _json(sorted(set(resolved.values())))}))
    result = {}
    for message, root in resolved.items():
        row = candidates[message]
        through = hidden_through[root]
        if through is not None and through >= row["seq"]:
            continue
        topic = row["topic_id"]
        match = (row["seq"], message)
        count, oldest = result.get(topic, (0, match))
        result[topic] = (count + 1, min(oldest, match))
    return result
