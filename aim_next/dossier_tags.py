from __future__ import annotations

import unicodedata

from .contract import READABLE, Refusal, _json, _revision
from .delivery import _now_ms
from .message_edit import words
from .whispers import VISIBLE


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

MAX_TAGS = 20
MAX_NAMES = 1000
NAME_LENGTH = 40
TAG_NAME_PAGE = 24
TAG_FOLD_HEADS = 6
TAG_FOLD_PAGE = 24
TAG_FOLD_COUNT = 100
TAGGED_ROOTS_SOURCE = (
    "target_tags g INDEXED BY target_tags_applied CROSS JOIN messages m ON m.id=g.target_id AND m.topic_id=g.topic_id"
)
TAGGED_ROOTS_SCOPE = (
    " AND g.actor_id=:actor AND g.workspace_id=:workspace AND g.topic_id=:topic "
    "AND g.target_kind='dossier' AND g.name_key=:tag AND g.state='applied' "
    "AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id)"
)
PLACE_NAMES = {"star": "Starred", "starred": "Starred", "archive": "Archived",
               "archived": "Archived", "trash": "Trash"}
DOSSIER_LIMIT_WORDS = "A dossier holds up to 20 tags. Remove one to add another."
OUTCOME_LIMIT_WORDS = "{title} has 1,000 tags in use, the most it holds. Use one of them, or take one you no longer use off its dossiers."

TOPIC_DOSSIER_ASSIGNMENTS = (
    "FROM target_tags INDEXED BY target_tags_scope WHERE actor_id=:actor AND workspace_id=:workspace "
    "AND name_key={key} AND target_kind='dossier' AND topic_id=:topic AND state!='cleared' AND state='applied'"
)


def _topic_tag_rollup(conversation):
    # Writers settle reachability before a tag is applied. The ordinary topic
    # has each such dossier in either Open or Archived. A Conversation only
    # counts its currently archived roots, determined once per tagged root.
    dossiers = (
        "WITH dossiers AS MATERIALIZED ("
        " SELECT target_id,name_key,changed_ms FROM target_tags INDEXED BY target_tags_scope"
        " WHERE actor_id=:actor AND workspace_id=:workspace AND topic_id=:topic"
        " AND target_kind='dossier' AND state='applied' AND state!='cleared'),"
    )
    archived = ""
    dossier_scope = ""
    if conversation:
        from .stacks import dossier_members

        archived = (
            "archived AS MATERIALIZED ("
            " SELECT d.target_id FROM (SELECT DISTINCT target_id FROM dossiers) d"
            " CROSS JOIN message_acts a ON a.message_id=d.target_id"
            " WHERE a.kind='aside' AND a.owner=:actor AND a.topic_id=:topic"
            " AND a.revision=(SELECT max(b.revision) FROM message_acts b"
            " WHERE b.message_id=a.message_id AND b.kind='aside' AND b.owner=:actor)"
            " AND json_extract(a.value,'$.through') IS NOT NULL"
            " AND NOT EXISTS (" + dossier_members("SELECT a.message_id") +
            " SELECT 1 FROM members p CROSS JOIN messages reply ON reply.id=p.id"
            " WHERE reply.author_id<>:actor AND reply.seq>json_extract(a.value,'$.through'))),"
        )
        dossier_scope = " WHERE target_id IN (SELECT target_id FROM archived)"
    return (
        dossiers + archived +
        " assignments AS (SELECT name_key,changed_ms FROM dossiers" + dossier_scope +
        " UNION ALL SELECT name_key,changed_ms FROM resource_tags INDEXED BY resource_tags_shown"
        " WHERE actor_id=:actor AND workspace_id=:workspace AND topic_id=:topic AND state='applied'"
        " UNION ALL SELECT name_key,changed_ms FROM resource_tags INDEXED BY resource_tags_shown"
        " WHERE actor_id=:actor AND workspace_id=:workspace AND topic_id IS NULL AND state='applied'),"
        " counts AS MATERIALIZED (SELECT name_key,count(*) AS amount,max(changed_ms) AS last_used"
        " FROM assignments GROUP BY name_key)"
    )


def change_tag_counts(db, actor, workspace, key, before, after, *, dossier=False, used_ms=None):
    shown = int(after == "applied") - int(before == "applied")
    held = int(after != "cleared") - int(before != "cleared")
    db.execute("UPDATE tag_names SET dossier_count=dossier_count+?,resource_shown_count=resource_shown_count+?,"
               "holding_count=holding_count+?,used_ms=coalesce(?,used_ms) "
               "WHERE actor_id=? AND workspace_id=? AND name_key=?",
               (shown if dossier else 0, 0 if dossier else shown, held, used_ms, actor, workspace, key))


def _normalize(value):
    if not isinstance(value, str):
        raise Refusal("INVALID_ARGUMENT", "A tag needs a name")
    return unicodedata.normalize("NFC", " ".join(value.split()))


def _tag_name(value):
    name = _normalize(value)
    if not name or len(name) > NAME_LENGTH or any(ord(char) < 32 or 127 <= ord(char) <= 159 for char in name):
        raise Refusal("INVALID_ARGUMENT", "A tag name is 1 to 40 characters")
    key = name.casefold()
    if key in PLACE_NAMES:
        raise Refusal("TAG_IS_A_PLACE", "Choose a tag name that is not a place")
    return name, key


def _prefix_end(prefix):
    for index in range(len(prefix) - 1, -1, -1):
        point = ord(prefix[index])
        if point < 0x10FFFF:
            return prefix[:index] + chr(0xE000 if point == 0xD7FF else point + 1)
    return None


def _tag_cursor(value, error):
    if value is None:
        return None, ""
    if (not isinstance(value, list) or len(value) != 2 or type(value[0]) is not int
            or not 0 <= value[0] < 2**63 or not isinstance(value[1], str)
            or not 1 <= len(value[1]) <= 3 * NAME_LENGTH):
        raise Refusal("INVALID_ARGUMENT", error)
    return value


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


def _touch_dossier_tag_act(db, actor, root, version, first_key=None):
    # One assignment carries the dossier's act clock even after that tag clears.
    values = (version, root, actor)
    found = db.execute("UPDATE target_tags INDEXED BY target_tags_act_owner SET act_version=? WHERE target_kind='dossier' "
                       "AND target_id=? AND actor_id=? AND act_version IS NOT NULL", values).rowcount
    if not found and first_key is not None:
        db.execute("UPDATE target_tags SET act_version=? WHERE target_kind='dossier' "
                   "AND target_id=? AND actor_id=? AND name_key=?", (*values, first_key))


def shown_tags(db, actor, message_ids):
    rows = db.execute(
        "SELECT g.target_id,g.name_key,n.name,g.revision FROM json_each(?) i "
        "CROSS JOIN target_tags g INDEXED BY target_tags_visible_dossier "
        "ON g.target_kind='dossier' AND g.target_id=i.value AND g.actor_id=? "
        "JOIN tag_names n USING(actor_id,workspace_id,name_key) "
        "WHERE g.state='applied' AND EXISTS (SELECT 1 FROM actors WHERE id=? AND kind='human') "
        "ORDER BY g.target_id,g.name_key", (_json(message_ids), actor, actor))
    found = {}
    for target, key, name, revision in rows:
        found.setdefault(target, []).append({"key": key, "name": name, "tag_revision": revision})
    return found


class DossierTags:
    def _tag_reader(self, db, actor):
        if self._actor_kind(db, actor) != "human":
            raise Refusal("FORBIDDEN", "Dossier tags belong to their reader")

    def _topic_tag_folds(self, db, actor, topic, cursor=None, limit=TAG_FOLD_HEADS, *, selected=None):
        last_used, last_key = _tag_cursor(cursor, "Invalid tag fold cursor")
        params = {"actor": actor, "workspace": topic["workspace_id"], "topic": topic["id"],
                  "last": last_used, "key": last_key, "limit": limit + TAG_FOLD_PAGE,
                  "selected": selected}
        extra = ",count(*) OVER () AS total" if cursor is None else ""
        if selected is not None:
            extra += ",coalesce((SELECT amount FROM counts WHERE name_key=:selected),0) AS selected_amount"
        rows = db.execute(
            _topic_tag_rollup(topic["kind"] == "conversation") +
            " SELECT c.name_key AS key,n.name,c.last_used,c.amount" + extra +
            " FROM counts c CROSS JOIN tag_names n ON n.name_key=c.name_key"
            " AND n.actor_id=:actor AND n.workspace_id=:workspace"
            " WHERE (:last IS NULL OR c.last_used<:last OR (c.last_used=:last AND c.name_key>:key))"
            " ORDER BY c.last_used DESC,c.name_key LIMIT :limit", params).fetchall()
        items = [dict(key=row["key"], name=row["name"], last_used=row["last_used"],
                      count=min(row["amount"], TAG_FOLD_COUNT), count_more=row["amount"] > TAG_FOLD_COUNT)
                 for row in rows[:limit]]
        next_cursor = [items[-1]["last_used"], items[-1]["key"]] if len(rows) > limit else None
        result = {"items": items, "next_cursor": next_cursor, "next_count": len(rows) - len(items)}
        if cursor is None:
            result["total"] = rows[0]["total"] if rows else 0
        if selected is not None:
            amount = rows[0]["selected_amount"] if rows else 0
            result["selected_count"] = {"key": selected, "count": min(amount, TAG_FOLD_COUNT),
                                        "count_more": amount > TAG_FOLD_COUNT}
        return result

    def _view_dossier_topic_tags(self, db, actor, args):
        self._tag_reader(db, actor)
        topic = self._topic(db, actor, args.get("topic_id"))
        return dict(self._topic_tag_folds(db, actor, topic, args.get("cursor"), TAG_FOLD_PAGE),
                    instance_id=self.instance_id, topic_id=topic["id"])

    def _birth_examples(self, db, actor, workspace, root):
        """The current owner's two newest readable examples for a first responder."""
        rows = db.execute(
            "WITH examples AS MATERIALIZED ("
            " SELECT m.id AS message_id,g.target_seq AS seq,t.title AS topic_title"
            " FROM workspaces w CROSS JOIN target_tags g INDEXED BY target_tags_applied"
            " ON g.workspace_id=w.id AND g.actor_id=w.owner_id"
            " CROSS JOIN topics t ON t.id=g.topic_id AND t.workspace_id=w.id"
            " CROSS JOIN messages m ON m.id=g.target_id AND m.topic_id=t.id"
            " WHERE w.id=:workspace AND g.target_kind='dossier' AND g.name_key='example' AND g.state='applied'"
            " AND m.id<>:root AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id)"
            f" AND {VISIBLE} AND {READABLE}"
            " ORDER BY g.target_seq DESC,g.target_id LIMIT 2)"
            " SELECT e.message_id,e.topic_title,(SELECT json_extract(n.value,'$.name') FROM message_acts n"
            " WHERE n.message_id=e.message_id AND n.kind='name' AND n.owner='' ORDER BY n.revision DESC LIMIT 1) AS name"
            " FROM examples e ORDER BY e.seq DESC,e.message_id",
            {"actor": actor, "workspace": workspace, "root": root},
        ).fetchall()
        return [dict(row) for row in rows]

    def _view_dossier_tagged(self, db, actor, args):
        from .dossier_feed import open_list_items

        self._tag_reader(db, actor)
        topic = self._topic(db, actor, args.get("topic_id"))
        _, key = _tag_name(args.get("name"))
        cursor = args.get("cursor", 2**63 - 1)
        if type(cursor) is not int or not 0 < cursor < 2**63:
            raise Refusal("INVALID_ARGUMENT", "Invalid tagged dossier cursor")
        rows = db.execute(
            "WITH tagged AS MATERIALIZED (SELECT g.target_id,g.target_seq"
            " FROM target_tags g INDEXED BY target_tags_applied"
            " CROSS JOIN messages m ON m.id=g.target_id AND m.topic_id=g.topic_id"
            " JOIN topics t ON t.id=g.topic_id JOIN workspaces w ON w.id=g.workspace_id"
            " WHERE g.actor_id=:actor AND g.workspace_id=:workspace AND g.topic_id=:topic"
            " AND g.target_kind='dossier' AND g.name_key=:key AND g.state='applied' AND g.target_seq<:cursor"
            f" AND {VISIBLE} AND {READABLE} ORDER BY g.target_seq DESC,g.target_id LIMIT :limit),"
            " page AS MATERIALIZED (SELECT * FROM tagged ORDER BY target_seq DESC,target_id LIMIT :page_size)"
            " SELECT t.target_id AS id,t.target_seq AS seq,m.author_id,a.kind AS author_kind,"
            + words("m", chars=160) + " AS excerpt,"
            " coalesce((SELECT json_extract(n.value,'$.name') FROM message_acts n"
            " WHERE n.message_id=m.id AND n.kind='name' AND n.owner='' ORDER BY n.revision DESC LIMIT 1),'') AS name,"
            " (SELECT count(*) FROM tagged) AS sampled"
            " FROM page t CROSS JOIN messages m ON m.id=t.target_id AND m.topic_id=:topic"
            " JOIN actors a ON a.id=m.author_id ORDER BY t.target_seq DESC,t.target_id",
            {"actor": actor, "workspace": topic["workspace_id"], "topic": topic["id"], "key": key,
             "cursor": cursor, "limit": 2 * TAG_FOLD_PAGE, "page_size": TAG_FOLD_PAGE}).fetchall()
        next_count = max(0, rows[0]["sampled"] - TAG_FOLD_PAGE) if rows else 0
        metadata = open_list_items(db, actor, topic, rows, self._dossier_wait_kinds(db, actor, topic["id"]) if rows else {}, include_archive_state=True)
        items = []
        for row, fields in zip(rows, metadata):
            item = dict(row, **fields)
            item["message_id"] = item.pop("id")
            del item["sampled"]
            items.append(item)
        return {"instance_id": self.instance_id, "topic_id": topic["id"], "key": key, "items": items,
                "commit_seq": self._commit_seq(db),
                "next_cursor": items[-1]["seq"] if next_count else None, "next_count": next_count}

    def _view_topic_open_dossiers_by_tag(self, db, actor, args):
        self._tag_reader(db, actor)
        topic = self._topic(db, actor, args.get("topic_id"))
        _, key = _tag_name(args.get("name"))
        page = self._open_dossier_page(db, actor, topic, args, tag=(topic["workspace_id"], key))
        return dict(page, key=key)

    def _view_dossier_archive_by_tag(self, db, actor, args):
        from .archive_projection import archive_page

        self._tag_reader(db, actor)
        topic = self._topic(db, actor, args.get("topic_id"))
        _, key = _tag_name(args.get("name"))
        page = archive_page(db, actor, topic["id"], self.instance_id, args,
                            keep_starred=topic["kind"] == "topic", tag=(topic["workspace_id"], key))
        if args.get("cursor") is None:
            page["tag_folds"] = self._topic_tag_folds(db, actor, topic, selected=key)
        return dict(page, key=key)

    def _tag_root(self, db, actor, message_id):
        from .stacks import StackRoots
        message, topic = self._acted_message(db, actor, {"message_id": message_id})
        if StackRoots(db, actor).root(message_id) != message_id:
            raise Refusal("STACK_CHANGED", "This is not the first message of its dossier now; read it again")
        return message, topic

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

    def _command_stack_tag(self, db, actor, envelope):
        self._tag_reader(db, actor)
        target, args = envelope["target"], envelope["args"]
        if set(args) != {"name", "applied"} or type(args["applied"]) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Name one tag and whether to set it or clear it")
        if set(target) == {"page_id", "topic_id"}:
            return self._command_page_tag(db, actor, envelope)
        if set(target) == {"media_id", "topic_id"}:
            return self._command_file_tag(db, actor, envelope)
        if set(target) == {"workspace_id", "link_seq"}:
            return self._command_link_tag(db, actor, envelope)
        if set(target) != {"message_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name one dossier, Notebook page, file or saved Link")
        message, topic = self._tag_root(db, actor, target["message_id"])
        name, key = _tag_name(args["name"])
        applied = args["applied"]
        root, workspace = message["id"], topic["workspace_id"]
        current_name = self._dossier_tag_name(db, actor, workspace, key)
        result = {"message_id": root, "topic_id": topic["id"], "key": key,
                  "name": current_name["name"] if current_name else name, "applied": applied}
        state, revision, changed = self._preflight_dossier_tag(
            db, actor, root, key, applied, envelope["expected"]["tag_revision"])
        if not changed:
            return dict(result, tag_revision=revision, changed=False), []
        if applied and (refusal := self._dossier_tag_name_limit(db, actor, workspace, current_name)):
            raise refusal

        version = _act_version(db)
        self._write_dossier_tag(db, actor, topic, message, name, key, "applied" if applied else "cleared",
                                state, revision, version)
        self._change(db, "actor", actor, "acts", topic["id"], version)
        return dict(result, tag_revision=revision + 1, acts_version=version, changed=True), [
            {"kind": "acts", "id": topic["id"], "version": version}]

    def _dossier_tag_name(self, db, actor, workspace, key):
        return db.execute("SELECT name,holding_count FROM tag_names WHERE actor_id=? AND workspace_id=? AND name_key=?",
                          (actor, workspace, key)).fetchone()

    def _dossier_tag_name_limit(self, db, actor, workspace, current_name):
        if (not current_name or not current_name["holding_count"]) and db.execute(
                "SELECT count(*) FROM tag_names WHERE actor_id=? AND workspace_id=? AND holding_count>0",
                (actor, workspace)).fetchone()[0] >= MAX_NAMES:
            title = db.execute("SELECT title FROM workspaces WHERE id=?", (workspace,)).fetchone()[0]
            return Refusal("OUTCOME_TAG_LIMIT", OUTCOME_LIMIT_WORDS.format(title=title))
        return None

    def _dossier_tag_state(self, db, actor, root, key):
        prior = db.execute("SELECT state,revision FROM target_tags WHERE target_kind='dossier' "
                           "AND target_id=? AND actor_id=? AND name_key=?", (root, actor, key)).fetchone()
        return (prior[0], prior[1]) if prior else ("cleared", 0)

    def _dossier_tag_room(self, db, actor, root):
        count = db.execute("SELECT count(*) FROM target_tags WHERE target_kind='dossier' AND target_id=? "
                           "AND actor_id=? AND state!='cleared'", (root, actor)).fetchone()[0]
        if count >= MAX_TAGS:
            raise Refusal("DOSSIER_TAG_LIMIT", DOSSIER_LIMIT_WORDS)

    def _preflight_dossier_tag(self, db, actor, root, key, applied, expected):
        state, revision = self._dossier_tag_state(db, actor, root, key)
        _revision({"tag_revision": expected}, "tag_revision", revision)
        if applied and not self._tag_dossier_is_visible(db, actor, root):
            raise Refusal("DOSSIER_UNAVAILABLE", "Put the dossier back before tagging it")
        if applied == (state != "cleared"):
            return state, revision, False

        if applied:
            self._dossier_tag_room(db, actor, root)
        return state, revision, True

    def _write_dossier_tag(self, db, actor, topic, message, name, key, wanted, state, revision, version):
        now, root, workspace = _now_ms(), message["id"], topic["workspace_id"]
        if wanted != "cleared":
            db.execute("INSERT INTO tag_names(actor_id,workspace_id,name_key,name,dossier_count,holding_count,used_ms) "
                       "VALUES (?,?,?,?,0,0,?) ON CONFLICT DO NOTHING", (actor, workspace, key, name, now))
        change_tag_counts(db, actor, workspace, key, state, wanted, dossier=True, used_ms=now)
        db.execute("INSERT INTO target_tags(actor_id,workspace_id,name_key,target_kind,target_id,topic_id,target_seq,state,revision,changed_ms) "
                   "VALUES (?,?,?,'dossier',?,?,?,?,?,?) ON CONFLICT DO UPDATE SET state=excluded.state,"
                   "revision=excluded.revision,changed_ms=excluded.changed_ms",
                   (actor, workspace, key, root, topic["id"], message["seq"], wanted, revision + 1, now))
        _touch_dossier_tag_act(db, actor, root, version, first_key=key)

    def _view_dossier_tag_names(self, db, actor, args):
        self._tag_reader(db, actor)
        workspace = args.get("workspace_id")
        root = args.get("message_id")
        include_applied = args.get("include_applied", False)
        if type(include_applied) is not bool or include_applied and (
                not {"workspace_id", "topic_id", "media_id"} <= args.keys() or args.get("prefix", "") != "" or "cursor" in args):
            raise Refusal("INVALID_ARGUMENT", "Read applied marks with the first page of names for one file")
        file_topic = None
        if "link_seq" in args:
            if root is not None or {"page_id", "media_id", "topic_id"} & args.keys():
                raise Refusal("INVALID_ARGUMENT", "Choose one saved Link in its outcome")
            row = self._tag_link(db, actor, workspace, args["link_seq"])
            join = ("LEFT JOIN resource_tags g ON g.target_kind='link' AND g.target_id=:root "
                    "AND g.file_topic_id='' AND g.workspace_id=n.workspace_id "
                    "AND g.actor_id=n.actor_id AND g.name_key=n.name_key ")
            root = str(row["seq"])
        elif "media_id" in args:
            if "page_id" in args:
                raise Refusal("INVALID_ARGUMENT", "Choose one file or page in its current topic")
            if root is not None or not {"media_id", "topic_id"} <= args.keys():
                raise Refusal("INVALID_ARGUMENT", "Choose one file in its current topic")
            _, topic = self._tag_file(db, actor, args["topic_id"], args["media_id"])
            if workspace != topic["workspace_id"]:
                raise Refusal("INVALID_ARGUMENT", "The file is in another outcome")
            join = ("LEFT JOIN resource_tags g ON g.target_kind='file' AND g.target_id=:root "
                    "AND g.file_topic_id=:file_topic AND g.workspace_id=n.workspace_id "
                    "AND g.actor_id=n.actor_id AND g.name_key=n.name_key ")
            root, file_topic = args["media_id"], topic["id"]
        elif {"page_id", "topic_id"} & args.keys():
            if root is not None or not {"page_id", "topic_id"} <= args.keys():
                raise Refusal("INVALID_ARGUMENT", "Choose one page in its current topic")
            page, topic = self._tag_page(db, actor, args["topic_id"], args["page_id"])
            if workspace != topic["workspace_id"]:
                raise Refusal("INVALID_ARGUMENT", "The page is in another outcome")
            join = ("LEFT JOIN resource_tags g ON g.target_kind='page' AND g.target_id=:root "
                    "AND g.file_topic_id='' AND g.workspace_id=n.workspace_id "
                    "AND g.actor_id=n.actor_id AND g.name_key=n.name_key ")
            root = page["id"]
        else:
            workspace = self._workspace(db, actor, workspace)["id"]
            if root is not None and self._tag_root(db, actor, root)[1]["workspace_id"] != workspace:
                raise Refusal("INVALID_ARGUMENT", "The dossier is in another outcome")
            join = ("LEFT JOIN target_tags g ON g.target_kind='dossier' AND g.target_id=:root "
                    "AND g.actor_id=n.actor_id AND g.name_key=n.name_key ")
        cursor = args.get("cursor")
        last_used, last_key = _tag_cursor(cursor, "Invalid tag name cursor")
        limit = args.get("limit", 10 if cursor is None else TAG_NAME_PAGE)
        if type(limit) is not int or not 1 <= limit <= TAG_NAME_PAGE:
            raise Refusal("INVALID_ARGUMENT", "Read from 1 to 24 tag names")
        prefix = _normalize(args.get("prefix", ""))
        if len(prefix) > NAME_LENGTH:
            raise Refusal("INVALID_ARGUMENT", "A tag name is at most 40 characters")
        query = ("SELECT n.name_key AS key,n.name,n.dossier_count,n.shown_count,n.used_ms,coalesce(g.revision,0) AS tag_revision,"
                 "coalesce(g.state='applied',0) AS applied FROM tag_names n " + join
                 + "WHERE n.actor_id=:actor AND n.workspace_id=:workspace")
        params = {"actor": actor, "workspace": workspace, "root": root, "file_topic": file_topic, "prefix": prefix.casefold(),
                  "last_used": last_used, "last_key": last_key, "limit": limit + 1}
        candidates = query + " AND n.shown_count>0"
        if prefix:
            candidates += " AND n.name_key>=:prefix"
            params["upper"] = _prefix_end(params["prefix"])
            if params["upper"] is not None:
                candidates += " AND n.name_key<:upper"
            if cursor is not None:
                candidates += " AND n.name_key>:last_key"
            order = "n.name_key"
        else:
            if cursor is not None:
                candidates += (" AND n.used_ms<=:last_used"
                               " AND (n.used_ms<:last_used OR n.name_key>:last_key)")
            order = "n.used_ms DESC,n.name_key"
        rows = db.execute(candidates + " ORDER BY " + order + " LIMIT :limit", params).fetchall()
        exact = db.execute(query + " AND n.name_key=:prefix", params).fetchone() if prefix else None
        items = [dict(row, applied=bool(row["applied"])) for row in rows[:limit]]
        next_cursor = [items[-1]["used_ms"], items[-1]["key"]] if len(rows) > limit else None
        answer = {"instance_id": self.instance_id, "workspace_id": workspace,
                  "items": items, "next_cursor": next_cursor,
                  "exact": dict(exact, applied=bool(exact["applied"])) if exact else None}
        if include_applied:
            from .file_tags import file_marks
            answer["applied_tags"] = file_marks(db, actor, file_topic, [root]).get(root, [])
        return answer
