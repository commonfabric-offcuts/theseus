from __future__ import annotations

from .contract import READABLE, Refusal, _identifier, _revision
from .delivery import _now_ms
from .dossier_tags import MAX_TAGS, _act_version, _tag_name, change_tag_counts


PAGE_TAG_UP = [
    "CREATE INDEX resource_page_marks ON resource_tags (target_id,actor_id,topic_id,name_key) "
    "WHERE target_kind='page' AND state='applied'",
]
PAGE_TAG_DOWN = ("DROP INDEX resource_page_marks",)
# Earlier writers cannot settle these assignments when a page becomes hidden.
PAGE_TAG_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM resource_tags WHERE target_kind='page')"

PAGE_MARKS = """, (SELECT json_group_array(json_object('key',g.name_key,'name',g.name,'tag_revision',g.revision))
 FROM (SELECT r.name_key,n.name,r.revision FROM resource_tags r INDEXED BY resource_page_marks
       JOIN tag_names n USING (actor_id,workspace_id,name_key)
       WHERE r.target_kind='page' AND r.state='applied' AND r.target_id=i.id
         AND r.actor_id=:actor AND r.topic_id=:scope ORDER BY r.name_key) g) AS tag_marks"""


class PageTags:
    def _tag_page(self, db, actor, topic_id, page_id):
        topic = self._topic(db, actor, topic_id)
        page = db.execute("SELECT i.id,i.seq,r.deleted FROM memory_items i JOIN memory_revisions r "
                          "ON r.item_id=i.id AND r.revision=i.current_revision "
                          "WHERE i.id=? AND i.scope_kind='topic' AND i.scope_id=?",
                          (_identifier(page_id, "page_id"), topic_id)).fetchone()
        if page is None:
            raise Refusal("FORBIDDEN", "No readable Notebook page in this topic")
        if page["deleted"]:
            raise Refusal("PAGE_DELETED", "Put the Notebook page back before changing its tags")
        return page, topic

    def _command_page_tag(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        page, topic = self._tag_page(db, actor, target["topic_id"], target["page_id"])
        name, key = _tag_name(args["name"])
        page_id, topic_id, workspace = page["id"], topic["id"], topic["workspace_id"]
        current_name = self._dossier_tag_name(db, actor, workspace, key)
        prior = db.execute("SELECT state,revision FROM resource_tags WHERE target_kind='page' AND target_id=? "
                           "AND file_topic_id='' AND actor_id=? AND workspace_id=? AND name_key=?",
                           (page_id, actor, workspace, key)).fetchone()
        state, revision = prior if prior else ("cleared", 0)
        _revision(envelope["expected"], "tag_revision", revision)
        wanted = "applied" if args["applied"] else "cleared"
        result = dict(page_id=page_id, topic_id=topic_id, key=key, applied=args["applied"],
                      name=current_name["name"] if current_name else name)
        if wanted == state:
            return dict(result, tag_revision=revision, changed=False), []
        if wanted == "applied":
            if limit := self._dossier_tag_name_limit(db, actor, workspace, current_name):
                raise limit
            if state == "cleared" and db.execute(
                "SELECT count(*) FROM resource_tags WHERE target_kind='page' AND target_id=? AND file_topic_id='' "
                "AND actor_id=? AND workspace_id=? AND state!='cleared'", (page_id, actor, workspace),
            ).fetchone()[0] >= MAX_TAGS:
                raise Refusal("PAGE_TAG_LIMIT", "A Notebook page holds up to 20 tags. Remove one to add another.")

        now = _now_ms()
        if wanted == "applied":
            db.execute("INSERT INTO tag_names(actor_id,workspace_id,name_key,name,dossier_count,holding_count,used_ms) "
                       "VALUES (?,?,?,?,0,0,?) ON CONFLICT DO NOTHING", (actor, workspace, key, name, now))
        db.execute("INSERT INTO resource_tags(actor_id,workspace_id,name_key,target_kind,target_id,topic_id,target_seq,"
                   "state,revision,changed_ms) VALUES (?,?,?,'page',?,?,?,?,?,?) ON CONFLICT DO UPDATE SET "
                   "topic_id=excluded.topic_id,state=excluded.state,revision=excluded.revision,changed_ms=excluded.changed_ms",
                   (actor, workspace, key, page_id, topic_id, page["seq"], wanted, revision + 1, now))
        change_tag_counts(db, actor, workspace, key, state, wanted, used_ms=now)
        version = _act_version(db)
        self._change(db, "actor", actor, "memory_tags", topic_id, version)
        return dict(result, tag_revision=revision + 1, changed=True), [
            {"kind": "memory_tags", "id": topic_id, "version": version}]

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
