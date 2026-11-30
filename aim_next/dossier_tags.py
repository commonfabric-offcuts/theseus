from __future__ import annotations

import unicodedata

from .contract import READABLE, Refusal, _json, _revision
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

MAX_TAGS = 20
MAX_NAMES = 1000
NAME_LENGTH = 40
PLACE_NAMES = {"star": "Starred", "starred": "Starred", "archive": "Archived",
               "archived": "Archived", "trash": "Trash"}
DOSSIER_LIMIT_WORDS = "A dossier holds up to 20 tags. Remove one to add another."
OUTCOME_LIMIT_WORDS = "{title} has 1,000 tags in use, the most it holds. Use one of them, or take one you no longer use off its dossiers."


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

    def _refresh_dossier_tags(self, db, roots, *, actor=None, version=None, unsent=None):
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
            delta = int(wanted == "applied") - int(state == "applied")
            held_delta = -int(wanted == "cleared")
            db.executemany("UPDATE tag_names SET dossier_count=dossier_count+?,holding_count=holding_count+? "
                           "WHERE actor_id=? AND workspace_id=? AND name_key=?",
                           [(delta, held_delta, reader, workspace, name) for workspace, name in updated])
            updated_roots.add(key)
            touched.add((reader, topic))
        for reader, root in sorted(updated_roots):
            _touch_dossier_tag_act(db, reader, root, version)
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

    def _command_stack_tag(self, db, actor, envelope):
        self._tag_reader(db, actor)
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"message_id"} or set(args) != {"name", "applied"} or type(args["applied"]) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Name one dossier and one tag to set or clear")
        message, topic = self._tag_root(db, actor, target["message_id"])
        name, key = _tag_name(args["name"])
        applied = args["applied"]
        root, workspace = message["id"], topic["workspace_id"]
        prior = db.execute("SELECT state,revision FROM target_tags WHERE target_kind='dossier' "
                           "AND target_id=? AND actor_id=? AND name_key=?", (root, actor, key)).fetchone()
        state, revision = (prior[0], prior[1]) if prior else ("cleared", 0)
        _revision(envelope["expected"], "tag_revision", revision)
        current_name = db.execute("SELECT name,holding_count FROM tag_names WHERE actor_id=? AND workspace_id=? AND name_key=?",
                                  (actor, workspace, key)).fetchone()
        result = {"message_id": root, "topic_id": topic["id"], "key": key,
                  "name": current_name["name"] if current_name else name, "applied": applied}
        if applied and not self._tag_dossier_is_visible(db, actor, root):
            raise Refusal("DOSSIER_UNAVAILABLE", "Put the dossier back before tagging it")
        if applied == (state != "cleared"):
            return dict(result, tag_revision=revision, changed=False), []

        if applied:
            count = db.execute("SELECT count(*) FROM target_tags WHERE target_kind='dossier' AND target_id=? "
                               "AND actor_id=? AND state!='cleared'", (root, actor)).fetchone()[0]
            if count >= MAX_TAGS:
                raise Refusal("DOSSIER_TAG_LIMIT", DOSSIER_LIMIT_WORDS)
            if (not current_name or not current_name["holding_count"]) and db.execute(
                    "SELECT count(*) FROM tag_names WHERE actor_id=? AND workspace_id=? AND holding_count>0",
                    (actor, workspace)).fetchone()[0] >= MAX_NAMES:
                title = db.execute("SELECT title FROM workspaces WHERE id=?", (workspace,)).fetchone()[0]
                raise Refusal("OUTCOME_TAG_LIMIT", OUTCOME_LIMIT_WORDS.format(title=title))

        now, version = _now_ms(), _act_version(db)
        if current_name is None:
            db.execute("INSERT INTO tag_names(actor_id,workspace_id,name_key,name,dossier_count,holding_count,used_ms) "
                       "VALUES (?,?,?,?,0,0,?)", (actor, workspace, key, name, now))
        db.execute("UPDATE tag_names SET dossier_count=dossier_count+?,holding_count=holding_count+?,used_ms=? "
                   "WHERE actor_id=? AND workspace_id=? AND name_key=?",
                   (int(applied) - int(state == "applied"), 1 if applied else -1, now, actor, workspace, key))
        db.execute("INSERT INTO target_tags(actor_id,workspace_id,name_key,target_kind,target_id,topic_id,target_seq,state,revision,changed_ms) "
                   "VALUES (?,?,?,'dossier',?,?,?,?,?,?) ON CONFLICT DO UPDATE SET state=excluded.state,"
                   "revision=excluded.revision,changed_ms=excluded.changed_ms",
                   (actor, workspace, key, root, topic["id"], message["seq"], "applied" if applied else "cleared", revision + 1, now))
        _touch_dossier_tag_act(db, actor, root, version, first_key=key)
        self._change(db, "actor", actor, "acts", topic["id"], version)
        return dict(result, tag_revision=revision + 1, acts_version=version, changed=True), [
            {"kind": "acts", "id": topic["id"], "version": version}]

    def _view_dossier_tag_names(self, db, actor, args):
        self._tag_reader(db, actor)
        workspace = self._workspace(db, actor, args.get("workspace_id"))
        root = args.get("message_id")
        if root is not None and self._tag_root(db, actor, root)[1]["workspace_id"] != workspace["id"]:
            raise Refusal("INVALID_ARGUMENT", "The dossier is in another outcome")
        limit = args.get("limit", 10)
        if type(limit) is not int or not 1 <= limit <= 10:
            raise Refusal("INVALID_ARGUMENT", "Read from 1 to 10 tag names")
        prefix = _normalize(args.get("prefix", ""))
        if len(prefix) > NAME_LENGTH:
            raise Refusal("INVALID_ARGUMENT", "A tag name is at most 40 characters")
        query = ("SELECT n.name_key AS key,n.name,n.dossier_count,n.used_ms,coalesce(g.revision,0) AS tag_revision,"
                 "coalesce(g.state='applied',0) AS applied FROM tag_names n LEFT JOIN target_tags g "
                 "ON g.target_kind='dossier' AND g.target_id=:root AND g.actor_id=n.actor_id AND g.name_key=n.name_key "
                 "WHERE n.actor_id=:actor AND n.workspace_id=:workspace")
        params = {"actor": actor, "workspace": workspace["id"], "root": root, "prefix": prefix.casefold(), "limit": limit}
        candidates = query + " AND n.dossier_count>0"
        if prefix:
            candidates += " AND n.name_key>=:prefix"
            params["upper"] = _prefix_end(params["prefix"])
            if params["upper"] is not None:
                candidates += " AND n.name_key<:upper"
            order = "n.name_key"
        else:
            order = "n.used_ms DESC,n.name_key"
        rows = db.execute(candidates + " ORDER BY " + order + " LIMIT :limit", params).fetchall()
        exact = db.execute(query + " AND n.name_key=:prefix", params).fetchone() if prefix else None
        return {"instance_id": self.instance_id, "workspace_id": workspace["id"],
                "items": [dict(row, applied=bool(row["applied"])) for row in rows],
                "exact": dict(exact, applied=bool(exact["applied"])) if exact else None}
