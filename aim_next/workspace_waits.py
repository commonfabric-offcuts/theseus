from __future__ import annotations

"""Shared, reader-local inputs to an outcome's rail counts and light."""

import json

from .blocking import ASK_COLUMNS, WAITS_FROM_AN_ASK, order, waiting_timer_asks
from .contract import READABLE
from .dossier_feed import VisibleWaitDossiers
from .message_edit import revision, withheld
from .no_response import closed_cover_ids
from .removal import ACTIVE
from .stale_asks import closure_key
from .whispers import VISIBLE


class WorkspaceWaits:
    """Waits for one outcome, or all readable outcomes for For you, within one snapshot."""

    def __init__(self, db, actor, workspace, snoozed, *, payloads=None):
        self.payloads = payloads
        self.visibility = VisibleWaitDossiers(db, actor)
        self.roots = self.visibility.roots
        self.covers = []
        self.sources = None
        self.asks = {}
        self.blocking = []
        self.root_rows = {}
        # Only examine addressed messages in places still waiting on this
        # reader. The topic's one pointer need not name the oldest open Ask.
        if workspace is None and not db.execute(
                "SELECT 1 FROM topic_waiting INDEXED BY reader_waiting WHERE actor_id=? AND " +
                WAITS_FROM_AN_ASK + " LIMIT 1", (actor,)).fetchone():
            return
        scope = (" AND t.workspace_id=:workspace " if workspace is not None else
                 " AND t.archived=0 AND t.replaced_by IS NULL "
                 "AND a.seq>=CASE WHEN t.kind='conversation' THEN coalesce("
                 "(SELECT seq FROM messages WHERE id=topic_waiting.ask_message_id),1) ELSE 1 END "
                 "AND NOT EXISTS (SELECT 1 FROM question_closures WHERE message_id=m.id) ")
        rows = db.execute(
            "SELECT " + ASK_COLUMNS + ",t.workspace_id,b.kind AS block_kind "
            "FROM topic_waiting INDEXED BY reader_waiting CROSS JOIN topics t ON t.id=topic_waiting.topic_id "
            "CROSS JOIN workspaces w ON w.id=t.workspace_id "
            "CROSS JOIN message_addressees a INDEXED BY sqlite_autoindex_message_addressees_1 "
            "ON a.topic_id=t.id AND a.actor_id=:actor "
            "CROSS JOIN messages m ON m.seq=a.seq LEFT JOIN message_blocks b ON b.message_id=m.id "
            "WHERE topic_waiting.actor_id=:actor AND " + WAITS_FROM_AN_ASK + scope +
            "AND m.intent='ask' AND " + READABLE + " AND " + VISIBLE + " AND " + ACTIVE +
            " AND NOT EXISTS (SELECT 1 FROM message_withdrawals WHERE message_id=m.id) "
            "AND NOT EXISTS (SELECT 1 FROM ask_cover_links l WHERE l.ask_id=m.id AND l.actor_id=:actor AND l.active=0) "
            "AND (t.kind<>'conversation' OR EXISTS (SELECT 1 FROM conversation_waits c "
            "WHERE c.actor_id=:actor AND c.ask_id=m.id)) ORDER BY m.seq",
            {"actor": actor, "workspace": workspace})
        shown = {row["id"]: row for row in rows if row["id"] not in snoozed}
        waiting = waiting_timer_asks(db, actor, shown)
        if not waiting:
            return
        self.roots.prefetch(waiting, minimum=1)
        self.visibility.prefetch(waiting)
        for mid, row in shown.items():
            if mid in waiting and self.visibility.includes(row["topic_id"], mid):
                self.asks.setdefault(row["topic_id"], []).append(row)
                if row["block_kind"]:
                    self.blocking.append(row)
        roots = sorted({self.roots.root(mid) for mid in waiting})
        self.root_rows = {row["message_id"]: row for row in db.execute(
            "SELECT m.id AS message_id,m.topic_id,t.workspace_id,m.seq,m.private_to "
            "FROM json_each(?) r CROSS JOIN messages m ON m.id=r.value CROSS JOIN topics t ON t.id=m.topic_id",
            (json.dumps(roots),))}

    def light_blockers(self):
        # The outline consumes only the leading block kind. The detailed
        # outcome card still reads the exact block, words and destination.
        if not self.blocking:
            return []
        first = min(self.blocking, key=lambda row: order(row["block_kind"], row))
        return [{"message_id": first["id"], "blocks": {"kind": first["block_kind"]}}]


class CoverSources:
    """Evidence for cover_wait_open and _waiting_cover_sources across the visible covers."""

    def __init__(self, db, actor, covers, roots):
        self.sources, self.writers = {}, {}
        self.closed, self.inactive, self.withdrawn, self.read = set(), set(), set(), set()
        self.no_response = set()
        ids, links, writers = set(), set(), set()
        for row, cover in covers:
            root, owner = row["message_id"], row["owner_id"]
            for wait in cover["waiting"]:
                if (wait.get("actor_id") or owner) != actor:
                    continue
                source = wait.get("ask_id") or wait.get("message_id") or root
                ids.add(source)
                if not wait.get("ask_id"):
                    writers.add(root)
                    if wait.get("message_id"):
                        links.add(source)
            if actor == owner and cover["payload"] and cover["payload"]["kind"] != "release":
                ids.add(cover["payload"]["message_id"])
        if not ids:
            return
        roots.prefetch(ids, minimum=1)
        keys = {mid: closure_key(mid, actor) for mid in ids}
        for mid, closed, inactive, withdrawn in db.execute(
                "SELECT s.key,EXISTS(SELECT 1 FROM question_closures WHERE message_id=s.key) "
                "OR EXISTS(SELECT 1 FROM metadata WHERE key=s.value),"
                "EXISTS(SELECT 1 FROM ask_cover_links WHERE ask_id=s.key AND actor_id=:actor AND active=0),"
                "EXISTS(SELECT 1 FROM message_withdrawals WHERE message_id=s.key) FROM json_each(:keys) s",
                {"keys": json.dumps(keys), "actor": actor}):
            if closed or withdrawn:
                self.closed.add(mid)
            if inactive:
                self.inactive.add(mid)
            if withdrawn:
                self.withdrawn.add(mid)
        self.sources = {row["id"]: row for row in db.execute(
            "SELECT m.id,m.topic_id,m.author_id,m.seq,m.sent_ms,m.private_to," + revision() + " AS revision "
            "FROM json_each(:keys) s CROSS JOIN messages m ON m.id=s.key WHERE " + VISIBLE + " AND " + ACTIVE,
            {"keys": json.dumps(keys), "actor": actor}) if not withheld(row["id"])}
        if writers:
            self.writers = dict(db.execute(
                "SELECT message_id,actor_id FROM cover_writers WHERE message_id IN (SELECT value FROM json_each(?))",
                (json.dumps(sorted(writers)),)))
        if links:
            revisions = {mid: self.sources[mid]["revision"] for mid in links if mid in self.sources}
            self.no_response = closed_cover_ids(db, actor, links)
            self.read = {mid for mid, in db.execute(
                "SELECT s.key FROM json_each(:links) s WHERE EXISTS (SELECT 1 FROM deliveries INDEXED BY ordinary_message_delivery "
                "WHERE message_id=s.key AND recipient_id=:actor AND revision=s.value AND answer_id IS NULL "
                "AND state='acknowledged') OR EXISTS (SELECT 1 FROM messages m INDEXED BY message_reply_links "
                "WHERE m.reply_to=s.key AND m.author_id=:actor AND " + ACTIVE + ")",
                {"links": json.dumps(revisions), "actor": actor})}

    def preview_in(self, mid, row, roots):
        source = self.sources.get(mid)
        return (source is not None and mid not in self.withdrawn and source["topic_id"] == row["topic_id"]
                and roots.root(mid) == row["message_id"])

    def open(self, wait):
        ask = wait.get("ask_id")
        if ask:
            return ask not in self.closed and not (wait.get("actor_id") and ask in self.inactive)
        mid = wait.get("message_id")
        return mid not in self.closed and mid not in self.no_response
