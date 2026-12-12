from __future__ import annotations

"""The shared folder tree and each topic's home and aliases."""

import uuid

from .contract import LIMITS, Refusal, _body, _identifier, _json, _revision
from .delivery import _now_ms


FOLDER_SCHEMA = [
    "CREATE TABLE topic_folders ("
    "id TEXT NOT NULL PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),"
    " parent_id TEXT, name TEXT NOT NULL, position INTEGER NOT NULL,"
    " revision INTEGER NOT NULL CHECK(revision>0), created_by TEXT NOT NULL REFERENCES actors(id),"
    " created_ms INTEGER NOT NULL, UNIQUE(workspace_id,id),"
    " FOREIGN KEY(workspace_id,parent_id) REFERENCES topic_folders(workspace_id,id))",
    "CREATE INDEX topic_folder_children ON topic_folders(workspace_id,parent_id,position,id)",
    "CREATE TABLE folder_entries ("
    "folder_id TEXT NOT NULL REFERENCES topic_folders(id), topic_id TEXT NOT NULL REFERENCES topics(id),"
    " alias INTEGER NOT NULL CHECK(alias IN (0,1)), PRIMARY KEY(folder_id,topic_id))",
    "CREATE INDEX topic_folder_entries ON folder_entries(topic_id)",
    "CREATE UNIQUE INDEX topic_home_folder ON folder_entries(topic_id) WHERE alias=0",
]
FOLDER_DOWN = ("DROP TABLE folder_entries", "DROP TABLE topic_folders")
FOLDER_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM topic_folders) OR EXISTS (SELECT 1 FROM folder_entries)"


def _folder_name(value):
    name = _body(value).strip()
    if not name or len(name.encode("utf-8")) > LIMITS["folder_name_utf8_bytes"]:
        raise Refusal("INVALID_ARGUMENT", "A folder needs a nonempty name within the folder name limit")
    return name


class TopicFolders:
    def _folder(self, db, workspace_id, folder_id):
        row = db.execute("SELECT * FROM topic_folders WHERE workspace_id=? AND id=?",
                         (workspace_id, _identifier(folder_id, "folder_id"))).fetchone()
        if row is None:
            raise Refusal("FOLDER_NOT_FOUND", "No such folder in this outcome")
        return row

    def _folder_tree(self, db, workspace_id, available):
        # Take one level at a time so the cap never leaves a child without its parent.
        folders = []
        room = min(available, LIMITS["summary_utf8_bytes"]) - 2  # JSON array brackets.
        limit = LIMITS["folder_tree_rows"]
        query = ("SELECT id,parent_id,name,position,revision FROM topic_folders WHERE workspace_id=? "
                 "AND parent_id %s ORDER BY parent_id,position,id LIMIT ?")
        rows = db.execute(query % "IS NULL", (workspace_id, limit + 1)).fetchall()
        while rows:
            parents = []
            for row in rows:
                folder = dict(row)
                room -= len(_json(folder).encode("utf-8")) + bool(folders)
                if len(folders) == limit or room < 0:
                    return {"folders": folders, "folders_truncated": True}
                parents.append(folder["id"])
                folders.append(folder)
            rows = db.execute(query % "IN (SELECT value FROM json_each(?))",
                              (workspace_id, _json(parents), limit - len(folders) + 1)).fetchall()
        return {"folders": folders, "folders_truncated": False}

    def _add_topic_placements(self, db, workspace_id, items):
        placements = {item["id"]: {"home": None, "aliases": []} for item in items}
        if not placements:
            return
        for entry in db.execute(
                "SELECT e.topic_id,e.folder_id,e.alias FROM folder_entries e "
                "JOIN topic_folders f ON f.id=e.folder_id AND f.workspace_id=? "
                "WHERE e.topic_id IN (SELECT value FROM json_each(?)) ORDER BY e.topic_id,e.folder_id",
                (workspace_id, _json(list(placements)))):
            placement = placements[entry["topic_id"]]
            if entry["alias"]:
                placement["aliases"].append(entry["folder_id"])
            else:
                placement["home"] = entry["folder_id"]
        for item in items:
            item.update(placements[item["id"]])

    def _folder_depth(self, db, workspace_id, folder_id):
        seen = set()
        while folder_id is not None:
            if folder_id in seen:
                raise Refusal("FOLDER_CYCLE", "This folder's parent chain contains a cycle")
            if len(seen) == LIMITS["folder_depth"]:
                raise Refusal("FOLDER_DEPTH", "Folders can be nested at most eight levels deep")
            seen.add(folder_id)
            folder_id = self._folder(db, workspace_id, folder_id)["parent_id"]
        return len(seen)

    def _last_folder_position(self, db, workspace_id, parent):
        return db.execute("SELECT coalesce(max(position),0) FROM topic_folders WHERE workspace_id=? AND parent_id IS ?",
                          (workspace_id, parent)).fetchone()[0]

    def _folder_topic_homes(self, db, workspace_id, raw):
        if not isinstance(raw, list) or len(raw) > LIMITS["folder_topic_ids"]:
            raise Refusal("INVALID_ARGUMENT", "Choose a bounded list of topics")
        ids = [_identifier(topic, "topic_id") for topic in raw]
        if len(ids) != len(set(ids)):
            raise Refusal("INVALID_ARGUMENT", "Choose each topic only once")
        if not ids:
            return []
        topics = db.execute(
            "SELECT t.id,t.state,a.kind,home.folder_id FROM topics t JOIN actors a ON a.id=t.creator_id "
            "LEFT JOIN folder_entries home ON home.topic_id=t.id AND home.alias=0 "
            "WHERE t.id IN (SELECT value FROM json_each(?)) AND t.workspace_id=? AND t.kind='topic'",
            (_json(ids), workspace_id)).fetchall()
        if len(topics) != len(ids):
            raise Refusal("FOLDER_TOPIC_NOT_FOUND", "Choose topics from this outcome")
        agent_topics = [row["id"] for row in topics if row["kind"] == "agent" and row["state"] != "done"]
        if agent_topics and db.execute(
                "SELECT 1 FROM pipeline_stage_entries e INDEXED BY open_entries "
                "JOIN pipeline_pieces p ON p.id=e.piece_id "
                "JOIN pipelines ON pipelines.workspace_id=e.workspace_id AND pipelines.enabled=1 "
                "WHERE e.workspace_id=? AND e.left_ms IS NULL AND p.topic_id IN (SELECT value FROM json_each(?)) LIMIT 1",
                (workspace_id, _json(agent_topics))).fetchone():
            raise Refusal("BUILD_TOPIC", "Build topics file themselves when their item ships")
        homes = {row["id"]: row["folder_id"] for row in topics}
        return [{"topic_id": topic, "folder_id": homes[topic]} for topic in ids]

    def _folder_change(self, db, workspace_id, folder_id, revision):
        self._change(db, "workspace", workspace_id, "folder", folder_id, revision)
        return [{"kind": "folder", "id": folder_id, "version": revision}]

    def _command_folder_create(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"workspace_id"} or "name" not in args or set(args) - {"name", "parent_id", "topic_ids"}:
            raise Refusal("INVALID_ARGUMENT", "Choose one outcome, a folder name, and optionally a parent and topics")
        workspace = self._workspace(db, actor, target["workspace_id"])["id"]
        name = _folder_name(args["name"])
        parent = args.get("parent_id")
        if parent is not None:
            _identifier(parent, "parent_id")
        if self._folder_depth(db, workspace, parent) >= LIMITS["folder_depth"]:
            raise Refusal("FOLDER_DEPTH", "Folders can be nested at most eight levels deep")
        previous_homes = self._folder_topic_homes(db, workspace, args.get("topic_ids", []))
        folder_id = "f-" + uuid.uuid4().hex
        position = self._last_folder_position(db, workspace, parent) + 1
        db.execute("INSERT INTO topic_folders(id,workspace_id,parent_id,name,position,revision,created_by,created_ms) "
                   "VALUES (?,?,?,?,?,1,?,?)", (folder_id, workspace, parent, name, position, actor, _now_ms()))
        db.executemany("INSERT INTO folder_entries(folder_id,topic_id,alias) VALUES (?,?,0) "
                       "ON CONFLICT(topic_id) WHERE alias=0 DO UPDATE SET folder_id=excluded.folder_id",
                       [(folder_id, home["topic_id"]) for home in previous_homes])
        return {"folder": dict(self._folder(db, workspace, folder_id)), "previous_homes": previous_homes}, self._folder_change(
            db, workspace, folder_id, 1)

    def _folder_write_target(self, db, actor, envelope):
        target = envelope["target"]
        if set(target) != {"workspace_id", "folder_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name one folder in its outcome")
        workspace = self._workspace(db, actor, target["workspace_id"])["id"]
        folder = self._folder(db, workspace, target["folder_id"])
        _revision(envelope["expected"], "folder_revision", folder["revision"])
        return folder

    def _command_folder_rename(self, db, actor, envelope):
        args = envelope["args"]
        if set(args) != {"name"}:
            raise Refusal("INVALID_ARGUMENT", "Give the folder a name")
        folder = self._folder_write_target(db, actor, envelope)
        name, revision = _folder_name(args["name"]), folder["revision"] + 1
        db.execute("UPDATE topic_folders SET name=?,revision=? WHERE id=?", (name, revision, folder["id"]))
        return {"folder": dict(folder, name=name, revision=revision)}, self._folder_change(
            db, folder["workspace_id"], folder["id"], revision)

    def _command_folder_delete(self, db, actor, envelope):
        if envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Folder deletion takes no arguments")
        folder = self._folder_write_target(db, actor, envelope)
        workspace, folder_id, parent = folder["workspace_id"], folder["id"], folder["parent_id"]
        self._folder_depth(db, workspace, folder_id)
        db.execute("DELETE FROM folder_entries WHERE folder_id=? AND alias=1", (folder_id,))
        if parent is None:
            moved = db.execute("DELETE FROM folder_entries WHERE folder_id=?", (folder_id,)).rowcount
        else:
            db.execute("DELETE FROM folder_entries WHERE folder_id=? AND alias=1 "
                       "AND topic_id IN (SELECT topic_id FROM folder_entries WHERE folder_id=?)", (parent, folder_id))
            moved = db.execute("UPDATE folder_entries SET folder_id=? WHERE folder_id=?", (parent, folder_id)).rowcount
        children = db.execute("SELECT id FROM topic_folders WHERE workspace_id=? AND parent_id=? ORDER BY position,id",
                              (workspace, folder_id)).fetchall()
        if children:
            position = self._last_folder_position(db, workspace, parent)
            db.executemany("UPDATE topic_folders SET parent_id=?,position=?,revision=revision+1 WHERE id=?",
                           [(parent, order, child["id"]) for order, child in enumerate(children, position + 1)])
        db.execute("DELETE FROM topic_folders WHERE id=?", (folder_id,))
        revision = folder["revision"] + 1
        return {"folder_id": folder_id, "parent_id": parent, "revision": revision,
                "topics_moved": moved, "children_moved": len(children)}, self._folder_change(db, workspace, folder_id, revision)
