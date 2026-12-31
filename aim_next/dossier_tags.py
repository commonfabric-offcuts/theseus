from __future__ import annotations


from .contract import READABLE, Refusal, _json
from .delivery import _now_ms


TAG_SCHEMA = [
    # Resting assignments reserve their name so putting a dossier back cannot
    # exceed the limit. Only reachable dossiers contribute to displayed counts.
    """CREATE TABLE tag_names (
        actor_id TEXT NOT NULL REFERENCES actors(id),
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),
        name_key TEXT NOT NULL,
        name TEXT NOT NULL,
        dossier_count INTEGER NOT NULL CHECK (dossier_count >= 0),
        holding_count INTEGER NOT NULL CHECK (holding_count >= dossier_count),
        used_ms INTEGER NOT NULL,
        PRIMARY KEY (actor_id, workspace_id, name_key)
    ) WITHOUT ROWID""",
    """CREATE TABLE target_tags (
        actor_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        name_key TEXT NOT NULL,
        target_kind TEXT NOT NULL,
        target_id TEXT NOT NULL,
        topic_id TEXT NOT NULL REFERENCES topics(id),
        target_seq INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('applied', 'resting', 'cleared')),
        revision INTEGER NOT NULL CHECK (revision > 0),
        changed_ms INTEGER NOT NULL,
        act_version INTEGER,
        PRIMARY KEY (target_kind, target_id, actor_id, name_key),
        FOREIGN KEY (actor_id, workspace_id, name_key)
            REFERENCES tag_names(actor_id, workspace_id, name_key)
    ) WITHOUT ROWID""",
    """CREATE INDEX tag_names_recent ON tag_names (actor_id, workspace_id, used_ms DESC, name_key)
        WHERE dossier_count > 0""",
    """CREATE INDEX tag_names_prefix ON tag_names (actor_id, workspace_id, name_key)
        WHERE dossier_count > 0""",
    """CREATE INDEX tag_names_in_use ON tag_names (actor_id, workspace_id)
        WHERE holding_count > 0""",
    """CREATE INDEX target_tags_applied ON target_tags
        (actor_id, workspace_id, target_kind, name_key, topic_id, target_seq DESC, target_id)
        WHERE state = 'applied'""",
    """CREATE INDEX target_tags_visible_dossier ON target_tags (target_id, actor_id, name_key)
        WHERE target_kind='dossier' AND state='applied'""",
    """CREATE INDEX target_tags_held_dossier ON target_tags (target_id, actor_id)
        WHERE target_kind='dossier' AND state!='cleared'""",
    """CREATE UNIQUE INDEX target_tags_act_owner ON target_tags (target_kind, target_id, actor_id)
        WHERE act_version IS NOT NULL""",
    """CREATE INDEX target_tags_reader_acts ON target_tags (actor_id, topic_id, act_version DESC)
        WHERE target_kind='dossier' AND act_version IS NOT NULL""",
    """CREATE INDEX target_tags_topic_acts ON target_tags (actor_id, topic_id, target_seq DESC, target_id)
        WHERE target_kind='dossier' AND act_version IS NOT NULL""",
    """CREATE INDEX target_tags_scope ON target_tags
        (actor_id, workspace_id, topic_id, state, name_key, changed_ms DESC)
        WHERE target_kind='dossier' AND state!='cleared'""",
]
TAG_DOWN = ("DROP TABLE target_tags", "DROP TABLE tag_names")
TAG_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM target_tags) OR EXISTS (SELECT 1 FROM tag_names)"


# Saved links belong to the outcome. A Notebook page keeps its assignment
# identity as it moves between topics in that outcome. A file is the
# attachment within its carrying topic, so its topic is part of the key.
RESOURCE_TAG_SCHEMA = [
    """CREATE TABLE resource_tags (
        actor_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        name_key TEXT NOT NULL,
        target_kind TEXT NOT NULL CHECK (target_kind IN ('link', 'page', 'file')),
        target_id TEXT NOT NULL,
        topic_id TEXT REFERENCES topics(id),
        file_topic_id TEXT NOT NULL DEFAULT '',
        target_seq INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('applied', 'resting', 'cleared')),
        revision INTEGER NOT NULL CHECK (revision > 0),
        changed_ms INTEGER NOT NULL,
        PRIMARY KEY (target_kind, target_id, file_topic_id, actor_id, workspace_id, name_key),
        FOREIGN KEY (actor_id, workspace_id, name_key)
            REFERENCES tag_names(actor_id, workspace_id, name_key),
        CHECK ((target_kind = 'link' AND topic_id IS NULL)
               OR (target_kind IN ('page', 'file') AND topic_id IS NOT NULL)),
        CHECK (file_topic_id = CASE WHEN target_kind = 'file' THEN topic_id ELSE '' END)
    ) WITHOUT ROWID""",
]
RESOURCE_TAG_DOWN = ("DROP TABLE resource_tags",)
RESOURCE_TAG_OCCUPIED = ("SELECT EXISTS (SELECT 1 FROM resource_tags) "
                         "OR EXISTS (SELECT 1 FROM target_tags WHERE target_kind != 'dossier')")

TAG_COUNTS_UP = [
    # Backfill the visible total using the existing dossier count. The zero
    # default keeps the migration from rewriting a single held name.
    "ALTER TABLE tag_names ADD COLUMN resource_shown_count INTEGER NOT NULL DEFAULT 0 "
    "CHECK (resource_shown_count >= 0 AND dossier_count + resource_shown_count <= holding_count)",
    "ALTER TABLE tag_names ADD COLUMN shown_count INTEGER "
    "GENERATED ALWAYS AS (dossier_count + resource_shown_count) VIRTUAL",
    "DROP INDEX tag_names_recent",
    "DROP INDEX tag_names_prefix",
    "CREATE INDEX tag_names_recent ON tag_names (actor_id,workspace_id,used_ms DESC,name_key) WHERE shown_count>0",
    "CREATE INDEX tag_names_prefix ON tag_names (actor_id,workspace_id,name_key) WHERE shown_count>0",
    "CREATE INDEX resource_tags_shown ON resource_tags "
    "(actor_id,workspace_id,topic_id,name_key,changed_ms DESC) WHERE state='applied'",
    "CREATE INDEX resource_tags_held_scope ON resource_tags "
    "(actor_id,workspace_id,topic_id,target_kind,target_id) WHERE state!='cleared'",
    "CREATE INDEX resource_tags_held_target ON resource_tags "
    "(target_kind,target_id,file_topic_id,actor_id) WHERE state!='cleared'",
]
TAG_COUNTS_DOWN = (
    "DROP INDEX resource_tags_held_target", "DROP INDEX resource_tags_held_scope", "DROP INDEX resource_tags_shown",
    "DROP INDEX tag_names_prefix", "DROP INDEX tag_names_recent", "ALTER TABLE tag_names DROP COLUMN shown_count",
    "ALTER TABLE tag_names DROP COLUMN resource_shown_count",
    "CREATE INDEX tag_names_recent ON tag_names (actor_id, workspace_id, used_ms DESC, name_key) WHERE dossier_count > 0",
    "CREATE INDEX tag_names_prefix ON tag_names (actor_id, workspace_id, name_key) WHERE dossier_count > 0",
)
TAG_COUNTS_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM tag_names WHERE resource_shown_count!=0)"


# Maintain existing assignments for rollback only. Ordinary reads use just the indexed clock.
def change_tag_counts(db, actor, workspace, key, before, after, *, dossier=False):
    shown = int(after == "applied") - int(before == "applied")
    held = int(after != "cleared") - int(before != "cleared")
    db.execute("UPDATE tag_names SET dossier_count=dossier_count+?,resource_shown_count=resource_shown_count+?,"
               "holding_count=holding_count+? "
               "WHERE actor_id=? AND workspace_id=? AND name_key=?",
               (shown if dossier else 0, 0 if dossier else shown, held, actor, workspace, key))


def _act_version(db):
    # Tag acts share the existing act clock without adding an append-only
    # message_acts row. Ordinary acts continue at the next reserved id.
    row = db.execute("UPDATE sqlite_sequence SET seq=seq+1 WHERE name='message_acts' RETURNING seq").fetchone()
    if row is None:
        db.execute("INSERT INTO sqlite_sequence(name,seq) VALUES ('message_acts',1)")
        return 1
    return row[0]


def last_seen_act(db, actor, topic):
    row = db.execute("SELECT act_version FROM target_tags WHERE actor_id=? AND topic_id=? "
                     "AND target_kind='dossier' AND act_version IS NOT NULL "
                     "ORDER BY act_version DESC LIMIT 1", (actor, topic)).fetchone()
    return row[0] if row else 0


def _touch_dossier_tag_act(db, actor, root, version):
    # One assignment carries the dossier's act clock even after that tag clears.
    values = (version, root, actor)
    db.execute("UPDATE target_tags INDEXED BY target_tags_act_owner SET act_version=? WHERE target_kind='dossier' "
               "AND target_id=? AND actor_id=? AND act_version IS NOT NULL", values)



class DossierTags:
    def _tag_dossier_is_visible(self, db, actor, root):
        from .stacks import StackRoots
        row = db.execute(
            "SELECT 1 FROM messages m JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
            "WHERE m.id=:root AND (m.private_to IS NULL OR :actor IN (m.author_id,m.private_to)) "
            "AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id) AND " + READABLE,
            {"actor": actor, "root": root},
        ).fetchone()
        if not row or (self._act_value(db, root, "trash", actor) or {}).get("trashed"):
            return False
        try:
            return StackRoots(db, actor).root(root) == root
        except Refusal as error:
            if error.code != "STACK_CHANGED":
                raise
            return False

    def _refresh_dossier_tags(self, db, roots, *, actor=None, version=None, unsent=None, tell=True):
        """Rest or wake assignments after their dossier or its reader's access changes."""
        params = {"roots": _json(roots)}
        owner = ""
        if actor is not None:
            params["actor"] = actor
            owner = " AND actor_id=:actor"
        targets = db.execute(
            "SELECT DISTINCT target_id,topic_id,actor_id,state FROM target_tags "
            "WHERE target_kind='dossier' AND target_id IN (SELECT value FROM json_each(:roots)) "
            "AND state!='cleared'" + owner, params).fetchall()
        states, touched, updated_roots = {}, set(), set()
        for target, topic, reader, state in targets:
            key = (reader, target)
            if key not in states:
                if target == unsent:
                    states[key] = "cleared"
                else:
                    states[key] = "applied" if self._tag_dossier_is_visible(db, reader, target) else "resting"
            wanted = states[key]
            if state == wanted:
                continue
            if version is None:
                version = _act_version(db)
            updated = db.execute(
                "UPDATE target_tags SET state=?,revision=revision+1,changed_ms=? "
                "WHERE target_kind='dossier' AND target_id=? AND actor_id=? AND state=? "
                "RETURNING workspace_id,name_key",
                (wanted, _now_ms(), target, reader, state),
            ).fetchall()
            for workspace, name in updated:
                change_tag_counts(db, reader, workspace, name, state, wanted, dossier=True)
            updated_roots.add(key)
            touched.add((reader, topic))
        for reader, root in sorted(updated_roots):
            _touch_dossier_tag_act(db, reader, root, version)
        if tell:
            for reader, topic in sorted(touched):
                self._change(db, "actor", reader, "acts", topic, version)

    def _refresh_tag_access(self, db, actor, *, workspace=None, topic=None):
        # Only this reader's existing assignments can change.
        scope = "workspace_id" if workspace is not None else "topic_id"
        roots = [row[0] for row in db.execute(
            "SELECT DISTINCT target_id FROM target_tags WHERE actor_id=? AND " + scope + "=? "
            "AND target_kind='dossier' AND state!='cleared'",
            (actor, workspace if workspace is not None else topic))]
        if roots:
            self._refresh_dossier_tags(db, roots, actor=actor)
        self._refresh_file_tag_access(db, actor, workspace=workspace, topic=topic)
        self._refresh_page_tag_access(db, actor, workspace=workspace, topic=topic)
        if workspace is not None:
            self._refresh_link_tags(db, workspace, actor=actor)
