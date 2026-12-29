from __future__ import annotations

from .contract import READABLE
from .delivery import _now_ms
from .dossier_tags import _act_version, change_tag_counts


PAGE_TAG_UP = [
    "CREATE INDEX resource_page_marks ON resource_tags (target_id,actor_id,topic_id,name_key) "
    "WHERE target_kind='page' AND state='applied'",
]
PAGE_TAG_DOWN = ("DROP INDEX resource_page_marks",)
# Earlier writers cannot settle these assignments when a page becomes hidden.
PAGE_TAG_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM resource_tags WHERE target_kind='page')"


class PageTags:
    def _settle_page_tags(self, db, predicate, params, *, moved=False):
        # The caller has already changed the page or access in this transaction.
        # A move retargets held assignments in the destination outcome. Held
        # assignments in other outcomes keep their original scope.
        rows = db.execute(
            "SELECT g.*,t.id AS destination,(r.deleted=0 AND t.id IS NOT NULL AND "
            + READABLE.replace(":actor", "g.actor_id") + ") AS shown "
            "FROM resource_tags g CROSS JOIN memory_items i ON i.id=g.target_id "
            "JOIN memory_revisions r ON r.item_id=i.id AND r.revision=i.current_revision "
            "LEFT JOIN topics t ON i.scope_kind='topic' AND t.id=i.scope_id AND t.workspace_id=g.workspace_id "
            "AND (t.id=g.topic_id OR ?) LEFT JOIN workspaces w ON w.id=t.workspace_id "
            "WHERE g.target_kind='page' AND g.file_topic_id='' AND g.state!='cleared' AND " + predicate,
            (moved, *params)).fetchall()
        touched = set()
        now = _now_ms()
        for row in rows:
            wanted = "applied" if row["shown"] else "resting"
            topic = row["destination"] or row["topic_id"]
            was_applied = row["state"] == "applied"
            if wanted == row["state"] and topic == row["topic_id"]:
                continue
            db.execute("UPDATE resource_tags SET topic_id=?,state=?,revision=revision+1,changed_ms=? WHERE target_kind='page' "
                       "AND target_id=? AND file_topic_id='' AND actor_id=? AND workspace_id=? AND name_key=?",
                       (topic, wanted, now, row["target_id"], row["actor_id"], row["workspace_id"], row["name_key"]))
            if wanted != row["state"]:
                change_tag_counts(db, row["actor_id"], row["workspace_id"], row["name_key"], row["state"], wanted)
            if was_applied:
                touched.add((row["actor_id"], row["topic_id"]))
            if row["shown"]:
                touched.add((row["actor_id"], topic))
        if touched:
            version = _act_version(db)
            for actor, topic_id in sorted(touched):
                self._change(db, "actor", actor, "memory_tags", topic_id, version)

    def _refresh_page_tags(self, db, page_id, *, moved=False):
        self._settle_page_tags(db, "g.target_id=?", (page_id,), moved=moved)

    def _refresh_page_tag_access(self, db, actor, *, workspace=None, topic=None):
        if self._actor_kind(db, actor) != "human":
            return
        if workspace is not None:
            self._settle_page_tags(db, "g.actor_id=? AND g.workspace_id=?", (actor, workspace))
        else:
            workspace = db.execute("SELECT workspace_id FROM topics WHERE id=?", (topic,)).fetchone()[0]
            self._settle_page_tags(db, "g.actor_id=? AND g.workspace_id=? AND g.topic_id=?", (actor, workspace, topic))
