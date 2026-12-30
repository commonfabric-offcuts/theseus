from __future__ import annotations

"""The shared folder tree and each topic's home and aliases."""

import json
import uuid

from .contract import (LIMITS, Refusal, _body, _identifier, _json, _revision,
                       manages_topic, topic_management_roles)
from .delivery import _now_ms
from .outline_order import _level_key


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
PLACEMENT_REVISION = "folder_placement:"
DELETION_INVERSE = "folder_deletion_inverse:"
# An Ungroup-only reader would restore just the root and consume the inverse.
ARCHIVE_DELETION_INVERSE = "folder_archive_deletion_inverse:"
POSITIONED_ORDER_INVERSE = "folder_positioned_order:"
ADVANCE_REVISION = " ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1"


def _folder_name(value):
    name = _body(value).strip()
    if not name or len(name.encode("utf-8")) > LIMITS["folder_name_utf8_bytes"]:
        raise Refusal("INVALID_ARGUMENT", "A folder needs a nonempty name within the folder name limit")
    return name


def _merge_row_ranks(listed, saved):
    # Match placeIn in web/outline-order.mjs, keeping unranked runs with
    # the row immediately before them in the default order.
    runs = {key: [key] for key in saved}
    first = []
    run = first
    for key in listed:
        if key in runs:
            run = runs[key]
        else:
            run.append(key)
    return first + [key for rank in saved for key in runs[rank]]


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

    def _view_folder_topic_count(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))["id"]
        folder = self._folder(db, workspace, args.get("folder_id"))
        folder_limit, placement_limit = LIMITS["folder_tree_rows"], 10000
        folders, entries, topics = db.execute(
            "WITH RECURSIVE subtree(id) AS ("
            " SELECT ? UNION ALL SELECT f.id FROM subtree s CROSS JOIN topic_folders f"
            " ON f.workspace_id=? AND f.parent_id=s.id LIMIT ?"
            "), placements AS ("
            " SELECT e.topic_id FROM subtree s CROSS JOIN folder_entries e ON e.folder_id=s.id LIMIT ?"
            ") SELECT (SELECT count(*) FROM subtree),count(*),count(DISTINCT topic_id) FROM placements",
            (folder["id"], workspace, folder_limit + 1, placement_limit + 1)).fetchone()
        return {"instance_id": self.instance_id, "workspace_id": workspace, "folder_id": folder["id"],
                "revision": folder["revision"], "topic_count": topics
                if folders <= folder_limit and entries <= placement_limit else None}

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

    def _folder_counts(self, db, workspace_id, rail, ask_topics):
        # Membership was checked for the whole requested page. Match the
        # outline's tree row limit before looking up any placements.
        limit = LIMITS["folder_tree_rows"]
        parents = dict(db.execute("SELECT id,parent_id FROM topic_folders WHERE workspace_id=? LIMIT ?",
                                  (workspace_id, limit + 1)))
        if len(parents) > limit:
            return None
        topics = rail.by_workspace[workspace_id]
        if not parents or not topics:
            return {}
        reached = {}
        for topic, folder in db.execute(
                "SELECT t.id,e.folder_id FROM json_each(?) counted "
                "CROSS JOIN topics t ON t.id=counted.value "
                "CROSS JOIN folder_entries e ON e.topic_id=t.id "
                "WHERE t.workspace_id=? AND t.kind='topic' AND t.archived=0 AND t.state<>'done'",
                (_json(list(topics)), workspace_id)):
            folders = reached.setdefault(topic, set())
            while folder in parents and folder not in folders:
                folders.add(folder)
                folder = parents[folder]
        folder_topics = {}
        for topic, folders in reached.items():
            for folder in folders:
                folder_topics.setdefault(folder, []).append(topic)
        # Reuse the very same placements and reader waits. Include unfiled
        # Asks too, so a retained topic row can't spend another topic's Ask.
        if any(topic in rail.waits for topic in reached):
            remaining = limit
            for topic in topics:
                if topic not in rail.waits:
                    continue
                folders = reached.get(topic, ())
                remaining -= 1 + len(folders)
                if remaining < 0:
                    ask_topics.clear()  # Never send a partial breakdown.
                    break
                ask_topics[topic] = {"asks": sum(rail.waits[topic].values()), "folders": sorted(folders)}
        return {folder: rail.outline_totals(topics) for folder, topics in folder_topics.items()}

    def _folder_ancestors(self, db, workspace_id, folder_id):
        seen = set()
        while folder_id is not None:
            if folder_id in seen:
                raise Refusal("FOLDER_CYCLE", "This folder's parent chain contains a cycle")
            if len(seen) == LIMITS["folder_depth"]:
                raise Refusal("FOLDER_DEPTH", "Folders can be nested at most eight levels deep")
            seen.add(folder_id)
            folder_id = self._folder(db, workspace_id, folder_id)["parent_id"]
        return seen

    def _folder_depth(self, db, workspace_id, folder_id):
        return len(self._folder_ancestors(db, workspace_id, folder_id))

    def _last_folder_position(self, db, workspace_id, parent):
        return db.execute("SELECT coalesce(max(position),0) FROM topic_folders WHERE workspace_id=? AND parent_id IS ?",
                          (workspace_id, parent)).fetchone()[0]

    def _check_folder_move_depth(self, db, workspace, folder_id, parent):
        ancestors = self._folder_ancestors(db, workspace, parent)
        if folder_id in ancestors:
            raise Refusal("FOLDER_CYCLE", "A folder cannot move into itself or one of its descendants")
        self._check_folder_subtrees(db, workspace, [(folder_id, len(ancestors) + 1)])

    def _check_folder_subtrees(self, db, workspace, roots):
        depth_limit, row_limit = LIMITS["folder_depth"], LIMITS["folder_tree_rows"]
        level = dict(roots)
        seen = dict(level)
        while level:
            if max(level.values()) > depth_limit:
                raise Refusal("FOLDER_DEPTH", "The folder and its descendants must fit within eight levels")
            remaining = row_limit - len(seen)
            # Each read stops at the remaining room, even when one parent
            # has far more children than can fit in the operation.
            children = db.execute(
                "SELECT id,parent_id FROM topic_folders WHERE workspace_id=? "
                "AND parent_id IN (SELECT value FROM json_each(?)) "
                "AND id NOT IN (SELECT value FROM json_each(?)) LIMIT ?",
                (workspace, _json(list(level)), _json(list(seen)), remaining + 1)).fetchall()
            if len(children) > remaining:
                raise Refusal("INVALID_ARGUMENT", "The selection has too many folders and descendants to move at once")
            level = {child["id"]: level[child["parent_id"]] + 1 for child in children}
            seen.update(level)
        return seen  # Breadth-first insertion order puts each parent before its children.

    def _write_folder_moves(self, db, workspace, moves):
        changes, affected = [], []
        for folder, parent, position in moves:
            revision = folder["revision"] + 1
            db.execute("UPDATE topic_folders SET parent_id=?,position=?,revision=? WHERE id=?",
                       (parent, position, revision, folder["id"]))
            changes.append({"folder_id": folder["id"], "revision": revision,
                            "before": {"parent_id": folder["parent_id"], "position": folder["position"]},
                            "after": {"parent_id": parent, "position": position}})
            affected.extend(self._folder_change(db, workspace, folder["id"], revision))
        return changes, affected

    def _command_folder_move(self, db, actor, envelope):
        args = envelope["args"]
        if "parent_id" not in args or set(args) - {"parent_id", "before_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name the destination parent and optionally a sibling to move before")
        folder = self._folder_write_target(db, actor, envelope)
        workspace, folder_id, parent = folder["workspace_id"], folder["id"], args["parent_id"]
        self._refuse_if_closed(db, actor, workspace)
        self._check_folder_move_depth(db, workspace, folder_id, parent)
        before = self._folder(db, workspace, args["before_id"]) if "before_id" in args else None
        if before is not None and before["parent_id"] != parent:
            raise Refusal("INVALID_ARGUMENT", "The folder to move before must be a child of the destination parent")
        if parent == folder["parent_id"]:
            successor = db.execute(
                "SELECT id FROM topic_folders WHERE workspace_id=? AND parent_id IS ? AND (position,id)>(?,?) "
                "ORDER BY position,id LIMIT 1", (workspace, parent, folder["position"], folder_id)).fetchone()
            before_id = before["id"] if before else None
            if before_id == folder_id or before_id == (successor["id"] if successor else None):
                raise Refusal("INVALID_ARGUMENT", "The folder is already in that position")
        shifted = []
        if before is None:
            position = self._last_folder_position(db, workspace, parent) + 1
        else:
            original = before["position"]
            tied_predecessor = db.execute(
                "SELECT 1 FROM topic_folders WHERE workspace_id=? AND parent_id IS ? AND position=? "
                "AND id<? AND id<>? LIMIT 1", (workspace, parent, original, before["id"], folder_id)).fetchone()
            # If the insertion splits a tie, leave its preceding siblings at
            # the old position and open an integer slot immediately after it.
            padding = int(tied_predecessor is not None)
            position = original + padding
            siblings = db.execute(
                "SELECT id,parent_id,position,revision FROM topic_folders WHERE workspace_id=? "
                "AND parent_id IS ? AND (position,id)>=(?,?) AND id<>? ORDER BY position,id LIMIT ?",
                (workspace, parent, original, before["id"], folder_id, LIMITS["folder_tree_rows"])).fetchall()
            if len(siblings) == LIMITS["folder_tree_rows"]:
                raise Refusal("INVALID_ARGUMENT", "Too many destination siblings would have to move")
            shifted = [(sibling, parent, sibling["position"] + 1 + padding) for sibling in siblings]
        changes, affected = self._write_folder_moves(db, workspace, [(folder, parent, position), *shifted])
        return {"workspace_id": workspace, "folder": dict(self._folder(db, workspace, folder_id)),
                "changes": changes, "undo": {"operation_id": envelope["operation_id"]}}, affected

    def _command_folder_move_undo(self, db, actor, envelope):
        target = envelope["target"]
        if set(target) != {"workspace_id", "operation_id"} or envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Name one outcome and the folder move to undo")
        workspace = self._workspace(db, actor, target["workspace_id"])["id"]
        self._refuse_if_closed(db, actor, workspace)
        forward_id = _identifier(target["operation_id"], "operation_id")
        row = db.execute("SELECT outcome FROM operations WHERE actor_id=? AND id=? AND kind='folder.move'",
                         (actor, forward_id)).fetchone()
        receipt = json.loads(row["outcome"]) if row else {}
        forward = receipt.get("result") or {}
        if receipt.get("status") != "committed" or forward.get("workspace_id") != workspace:
            raise Refusal("FORBIDDEN", "No committed folder move of yours in this outcome")
        moves = []
        try:
            for change in forward["changes"]:
                current = self._folder(db, workspace, change["folder_id"])
                if current["revision"] != change["revision"]:
                    raise Refusal("REVISION_CONFLICT", "A folder changed after the move. Nothing was restored.")
                moves.append((current, change["before"]["parent_id"], change["before"]["position"]))
            folder, parent, _ = moves[0]
            self._check_folder_move_depth(db, workspace, folder["id"], parent)
        except Refusal as error:
            if error.code in ("FOLDER_NOT_FOUND", "FOLDER_CYCLE", "FOLDER_DEPTH", "INVALID_ARGUMENT"):
                raise Refusal("REVISION_CONFLICT", "The original folder placement is no longer available. Nothing was restored.") from error
            raise
        changes, affected = self._write_folder_moves(db, workspace, moves)
        return {"workspace_id": workspace, "folder": dict(self._folder(db, workspace, folder["id"])),
                "changes": changes, "undo_of": forward_id}, affected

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

    def _folder_selection_rows(self, db, workspace, args):
        topics, folders = args.get("topic_ids", []), args.get("folder_ids", [])
        if (not isinstance(topics, list) or not isinstance(folders, list)
                or len(topics) + len(folders) > LIMITS["folder_topic_ids"]):
            raise Refusal("INVALID_ARGUMENT", "Choose a bounded list of topics and folders")
        folder_ids = [_identifier(folder, "folder_id") for folder in folders]
        if len(folder_ids) != len(set(folder_ids)):
            raise Refusal("INVALID_ARGUMENT", "Choose each folder only once")
        homes = self._folder_topic_homes(db, workspace, topics)
        return homes, [self._folder(db, workspace, folder_id) for folder_id in folder_ids]

    def _place_selected_folders(self, db, workspace, dest, folders):
        if not folders:
            return [], []
        selected = {folder["id"] for folder in folders}
        ancestors = self._folder_ancestors(db, workspace, dest)
        if selected & ancestors:
            raise Refusal("FOLDER_CYCLE", "A folder cannot move into itself or one of its descendants")
        moving = [folder for folder in folders if folder["parent_id"] != dest
                  and not selected & self._folder_ancestors(db, workspace, folder["parent_id"])]
        self._check_folder_subtrees(db, workspace, [(folder["id"], len(ancestors) + 1) for folder in moving])
        start = self._last_folder_position(db, workspace, dest) + 1
        return self._write_folder_moves(db, workspace,
                                        [(folder, dest, position) for position, folder in enumerate(moving, start)])

    def _folder_change(self, db, workspace_id, folder_id, revision):
        self._change(db, "workspace", workspace_id, "folder", folder_id, revision)
        return [{"kind": "folder", "id": folder_id, "version": revision}]

    def _command_folder_create(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if (set(target) != {"workspace_id"} or "name" not in args
                or set(args) - {"name", "parent_id", "topic_ids", "folder_ids"}):
            raise Refusal("INVALID_ARGUMENT",
                          "Choose one outcome, a folder name, and optionally a parent, topics and folders")
        workspace = self._workspace(db, actor, target["workspace_id"])["id"]
        name = _folder_name(args["name"])
        parent = args.get("parent_id")
        if parent is not None:
            _identifier(parent, "parent_id")
        if self._folder_depth(db, workspace, parent) >= LIMITS["folder_depth"]:
            raise Refusal("FOLDER_DEPTH", "Folders can be nested at most eight levels deep")
        previous_homes, folders = self._folder_selection_rows(db, workspace, args)
        folder_id = "f-" + uuid.uuid4().hex
        position = self._last_folder_position(db, workspace, parent) + 1
        db.execute("INSERT INTO topic_folders(id,workspace_id,parent_id,name,position,revision,created_by,created_ms) "
                   "VALUES (?,?,?,?,?,1,?,?)", (folder_id, workspace, parent, name, position, actor, _now_ms()))
        affected = self._folder_change(db, workspace, folder_id, 1)
        folder_changes, folder_affected = self._place_selected_folders(db, workspace, folder_id, folders)
        db.executemany("INSERT INTO folder_entries(folder_id,topic_id,alias) VALUES (?,?,0) "
                       "ON CONFLICT(topic_id) WHERE alias=0 DO UPDATE SET folder_id=excluded.folder_id",
                       [(folder_id, home["topic_id"]) for home in previous_homes])
        topic_ids = [home["topic_id"] for home in previous_homes]
        self._advance_folder_placements(db, topic_ids)
        revisions = self._folder_placement_revisions(db, topic_ids) if topic_ids else {}
        changes = [{"topic_id": home["topic_id"], "revision": revisions[home["topic_id"]],
                    "before": {"home": home["folder_id"], "alias": False},
                    "after": {"home": folder_id, "alias": False}} for home in previous_homes]
        result = {"folder": dict(self._folder(db, workspace, folder_id)), "previous_homes": previous_homes,
                  "workspace_id": workspace, "dest": folder_id, "changes": changes,
                  "undo": {"operation_id": envelope["operation_id"]}}
        if folder_changes:
            result["folder_changes"] = folder_changes
        return result, affected + folder_affected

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
        workspace = folder["workspace_id"]
        result = {"workspace_id": workspace, "folder": dict(folder, name=name, revision=revision),
                  "previous_name": folder["name"], "undo": {"operation_id": envelope["operation_id"]}}
        return result, self._folder_change(db, workspace, folder["id"], revision)

    def _folder_slot_occupants(self, db, folder):
        return [row["id"] for row in db.execute(
            "SELECT id FROM topic_folders WHERE workspace_id=? AND parent_id IS ? AND position=? AND id<>? ORDER BY id",
            (folder["workspace_id"], folder["parent_id"], folder["position"], folder["id"]))]

    def _set_folder_topics_archived(self, db, workspace, actor, topic_ids, *, archived):
        roles = topic_management_roles(db, actor, [workspace])
        changed = set()
        for topic_id in topic_ids:
            topic = self._topic(db, actor, topic_id)
            if topic["workspace_id"] != workspace:
                raise Refusal("FOLDER_TOPIC_NOT_FOUND", "Choose topics from this outcome")
            if bool(topic["archived"]) == archived:
                continue
            if topic["kind"] == "conversation" or not manages_topic(db, topic, actor, roles=roles):
                if archived:
                    continue  # Keep the home one level above the deleted tree.
                raise Refusal("FORBIDDEN", "You can no longer restore all the archived topics")
            self._set_topic_state(db, topic, actor, {"archived": archived})
            changed.add(topic_id)
        return changed

    def _command_folder_delete(self, db, actor, envelope):
        args = envelope["args"]
        archive = args.get("archive_topics", False)
        if set(args) - {"archive_topics"} or type(archive) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Folder deletion takes only an optional archive_topics boolean")
        folder = self._folder_write_target(db, actor, envelope)
        workspace, folder_id, parent = folder["workspace_id"], folder["id"], folder["parent_id"]
        depth = self._folder_depth(db, workspace, folder_id)
        deleting = [folder_id]
        descendants, children = [], []
        if archive:
            # Only the root slot can have surviving occupants. Every lower
            # slot belongs to a parent being removed and restored with it.
            deleting = list(self._check_folder_subtrees(db, workspace, [(folder_id, depth)]))
            descendants = [dict(row) for row in db.execute(
                "SELECT f.* FROM json_each(?) ids CROSS JOIN topic_folders f ON f.id=ids.value ORDER BY ids.key",
                (_json(deleting[1:]),))]
        else:
            children = db.execute("SELECT id,position,revision FROM topic_folders "
                                  "WHERE workspace_id=? AND parent_id=? ORDER BY position,id",
                                  (workspace, folder_id)).fetchall()

        entries = db.execute(
            "SELECT entry.folder_id,entry.topic_id,entry.alias,coalesce(parent.alias,0) AS parent_alias "
            "FROM folder_entries entry LEFT JOIN folder_entries parent ON parent.folder_id=? "
            "AND parent.topic_id=entry.topic_id AND entry.alias=0 AND parent.alias=1 "
            "WHERE entry.folder_id IN (SELECT value FROM json_each(?))", (parent, _json(deleting))).fetchall()
        homes = [entry["topic_id"] for entry in entries if not entry["alias"]]
        archived = self._set_folder_topics_archived(db, workspace, actor, homes, archived=True) if archive else set()
        # A topic may have a home and several shortcuts in the deleted tree.
        topic_ids = list(dict.fromkeys(entry["topic_id"] for entry in entries))
        self._advance_folder_placements(db, topic_ids)
        revisions = self._folder_placement_revisions(db, topic_ids)
        db.execute("DELETE FROM folder_entries WHERE folder_id IN (SELECT value FROM json_each(?))",
                   (_json(deleting),))
        moved = len(homes) - len(archived)
        if parent is not None:
            db.executemany("INSERT INTO folder_entries(folder_id,topic_id,alias) VALUES (?,?,0) "
                           "ON CONFLICT(folder_id,topic_id) DO UPDATE SET alias=0",
                           [(parent, topic) for topic in homes if topic not in archived])
        if children:
            position = self._last_folder_position(db, workspace, parent)
            db.executemany("UPDATE topic_folders SET parent_id=?,position=?,revision=revision+1 WHERE id=?",
                           [(parent, order, child["id"]) for order, child in enumerate(children, position + 1)])
        db.executemany("DELETE FROM topic_folders WHERE id=?", [(ident,) for ident in reversed(deleting)])
        revision = folder["revision"] + 1
        operation_id = envelope["operation_id"]
        # A folder can contain many topics. Keep the inverse in Core and the receipt compact.
        inverse = {"folder": dict(folder), "children": [dict(child) for child in children],
                   "slot_occupants": self._folder_slot_occupants(db, folder),
                   "entries": [dict(entry, revision=revisions[entry["topic_id"]]) for entry in entries]}
        result = {"workspace_id": workspace, "folder_id": folder_id, "folder_name": folder["name"],
                  "parent_id": parent, "revision": revision, "topics_moved": moved,
                  "children_moved": len(children), "undo": {"operation_id": operation_id}}
        if archive:
            inverse.update(descendants=descendants, archived_topics=sorted(archived))
            result.update(folders_deleted=len(deleting), topics_archived=len(archived), topics_kept=moved)
        prefix = ARCHIVE_DELETION_INVERSE if archive else DELETION_INVERSE
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?)",
                   (prefix + _json([actor, operation_id]), _json(inverse)))
        return result, self._folder_change(db, workspace, folder_id, revision)

    def _command_folder_edit_undo(self, db, actor, envelope):
        target = envelope["target"]
        if set(target) != {"workspace_id", "operation_id"} or envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Name one outcome and the folder rename or deletion to undo")
        workspace = self._workspace(db, actor, target["workspace_id"])["id"]
        self._refuse_if_closed(db, actor, workspace)
        forward_id = _identifier(target["operation_id"], "operation_id")
        row = db.execute("SELECT outcome,kind FROM operations WHERE actor_id=? AND id=? "
                         "AND kind IN ('folder.rename','folder.delete')", (actor, forward_id)).fetchone()
        receipt = json.loads(row["outcome"]) if row else {}
        forward = receipt.get("result") or {}
        if receipt.get("status") != "committed" or forward.get("workspace_id") != workspace or not forward.get("undo"):
            raise Refusal("FORBIDDEN", "No reversible folder rename or deletion of yours in this outcome")
        conflict = Refusal("REVISION_CONFLICT", "The folder or its placements changed. Nothing was restored.")
        if row["kind"] == "folder.rename":
            folder_id = forward["folder"]["id"]
            folder = db.execute("SELECT revision FROM topic_folders WHERE workspace_id=? AND id=?",
                                (workspace, folder_id)).fetchone()
            if folder is None or folder["revision"] != forward["folder"]["revision"]:
                raise conflict
            revision = folder["revision"] + 1
            db.execute("UPDATE topic_folders SET name=?,revision=? WHERE id=?",
                       (forward["previous_name"], revision, folder_id))
        else:
            folder_id, revision = forward["folder_id"], forward["revision"] + 1
            self._restore_deleted_folder(db, workspace, actor, forward_id, conflict)
        return {"workspace_id": workspace, "folder": dict(self._folder(db, workspace, folder_id)),
                "undo_of": forward_id}, self._folder_change(db, workspace, folder_id, revision)

    def _restore_deleted_folder(self, db, workspace, actor, forward_id, conflict):
        suffix = _json([actor, forward_id])
        saved = db.execute("SELECT key,value FROM metadata WHERE key IN (?,?)",
                           (DELETION_INVERSE + suffix, ARCHIVE_DELETION_INVERSE + suffix)).fetchall()
        if len(saved) != 1:
            raise conflict
        key, value = saved[0]
        inverse = json.loads(value)
        folder, children, entries = inverse["folder"], inverse["children"], inverse["entries"]
        folder_id, parent = folder["id"], folder["parent_id"]
        try:
            depth = self._folder_depth(db, workspace, parent) + 1
        except Refusal as error:
            raise conflict from error
        if depth > LIMITS["folder_depth"] or self._folder_slot_occupants(db, folder) != inverse["slot_occupants"]:
            raise conflict
        child_ids = _json([child["id"] for child in children])
        lifted = dict(db.execute(
            "SELECT id,revision FROM topic_folders WHERE workspace_id=? AND parent_id IS ? "
            "AND id IN (SELECT value FROM json_each(?))", (workspace, parent, child_ids)))
        topic_ids = list(dict.fromkeys(entry["topic_id"] for entry in entries))
        placements = self._folder_placement_revisions(db, topic_ids)
        if (any(lifted.get(child["id"]) != child["revision"] + 1 for child in children)
                or any(placements[entry["topic_id"]] != entry["revision"] for entry in entries)):
            raise conflict

        # Old Ungroup inverses have only the root. Its descendants were lifted
        # and retain their IDs. A subtree deletion instead saved every row.
        deleted = [folder] + inverse.get("descendants", [])
        if db.execute("SELECT 1 FROM topic_folders WHERE id IN (SELECT value FROM json_each(?)) LIMIT 1",
                      (_json([row["id"] for row in deleted]),)).fetchone():
            raise conflict
        db.executemany("INSERT INTO topic_folders(id,workspace_id,parent_id,name,position,revision,created_by,created_ms) "
                       "VALUES (?,?,?,?,?,?,?,?)",
                       [(row["id"], workspace, row["parent_id"], row["name"], row["position"],
                         row["revision"] + 2, row["created_by"], row["created_ms"]) for row in deleted])
        db.executemany("UPDATE topic_folders SET parent_id=?,position=?,revision=revision+1 WHERE id=?",
                       [(folder_id, child["position"], child["id"]) for child in children])
        too_deep = db.execute(
            "WITH RECURSIVE subtree(id,depth) AS (VALUES (?,?) UNION ALL "
            "SELECT child.id,subtree.depth+1 FROM topic_folders child JOIN subtree ON child.parent_id=subtree.id "
            "WHERE child.workspace_id=? AND subtree.depth<=?) SELECT 1 FROM subtree WHERE depth>? LIMIT 1",
            (folder_id, depth, workspace, LIMITS["folder_depth"], LIMITS["folder_depth"])).fetchone()
        if too_deep:
            raise conflict

        archived = set(inverse.get("archived_topics", []))
        # Only homes that moved up could have replaced a surviving parent alias.
        lifted_homes = [entry for entry in entries if not entry["alias"] and entry["topic_id"] not in archived]
        if parent is not None:
            db.executemany("DELETE FROM folder_entries WHERE folder_id=? AND topic_id=? AND alias=0",
                           [(parent, entry["topic_id"]) for entry in lifted_homes])
        restored = [(entry.get("folder_id", folder_id), entry["topic_id"], entry["alias"]) for entry in entries]
        restored.extend((parent, entry["topic_id"], 1) for entry in lifted_homes if entry["parent_alias"])
        db.executemany("INSERT INTO folder_entries(folder_id,topic_id,alias) VALUES (?,?,?)", restored)
        if archived:
            self._set_folder_topics_archived(db, workspace, actor, inverse["archived_topics"], archived=False)
        self._advance_folder_placements(db, topic_ids)
        db.execute("DELETE FROM metadata WHERE key=?", (key,))

    def _advance_folder_placements(self, db, topic_ids):
        # These write revisions fence Undo even when a later move left the
        # topic looking as it did after the original placement.
        db.executemany("INSERT INTO metadata(key,value) VALUES (?,'1')" + ADVANCE_REVISION,
                       [(PLACEMENT_REVISION + topic_id,) for topic_id in topic_ids])

    def _folder_placement_revisions(self, db, topic_ids):
        return dict(db.execute(
            "SELECT ids.value,COALESCE(CAST(m.value AS INTEGER),0) FROM json_each(?) ids "
            "LEFT JOIN metadata m ON m.key=?||ids.value", (_json(topic_ids), PLACEMENT_REVISION)).fetchall())

    def _write_folder_placements(self, db, workspace, dest, changes):
        if not changes:
            return []
        removed, placed = [], []
        for row in changes:
            topic = row["topic_id"]
            before, after = row["before"], row["after"]
            if before["home"] != after["home"]:
                if before["home"] is not None:
                    removed.append((before["home"], topic))
                if after["home"] is not None:
                    placed.append((after["home"], topic, 0))
            if before["alias"] and not after["alias"]:
                removed.append((dest, topic))
            if after["alias"] and not before["alias"]:
                placed.append((dest, topic, 1))
        # Remove old homes and any promoted aliases before inserting. A
        # selection can contain both kinds of transition in one transaction.
        db.executemany("DELETE FROM folder_entries WHERE folder_id=? AND topic_id=?", removed)
        db.executemany("INSERT INTO folder_entries(folder_id,topic_id,alias) VALUES (?,?,?)", placed)
        self._advance_folder_placements(db, [row["topic_id"] for row in changes])
        key = "folder_placements:" + workspace
        db.execute("INSERT INTO metadata(key,value) VALUES (?,'1')" + ADVANCE_REVISION, (key,))
        revision = int(db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()[0])
        return self._folder_change(db, workspace, "placements", revision)

    def _inherit_folder_home(self, db, actor, workspace, topic, source):
        # The source has already passed message access checks. A new topic
        # can only take a home in its own outcome.
        home = db.execute(
            "SELECT home.folder_id FROM messages m "
            "JOIN topics parent ON parent.id=m.topic_id AND parent.workspace_id=? "
            "JOIN folder_entries home ON home.topic_id=parent.id AND home.alias=0 "
            "WHERE m.id=? AND EXISTS (SELECT 1 FROM actors WHERE id=? AND kind='agent')",
            (workspace, source, actor)).fetchone()
        if home is None:
            return []
        dest = home["folder_id"]
        return self._write_folder_placements(db, workspace, dest, [
            {"topic_id": topic, "before": {"home": None, "alias": False}, "after": {"home": dest, "alias": False}}])

    def _place_opened_topic(self, db, workspace, topic, dest, operation):
        self._folder(db, workspace, dest)
        # The new topic has no placement yet. Undo returns it to that state.
        changes = [{"topic_id": topic, "revision": 1, "before": {"home": None, "alias": False},
                    "after": {"home": dest, "alias": False}}]
        result = {"workspace_id": workspace, "dest": dest, "changes": changes, "unchanged": [],
                  "undo": {"operation_id": operation}}
        return result, self._write_folder_placements(db, workspace, dest, changes)

    def _folder_drop_rows(self, db, workspace, dest, saved):
        limit = LIMITS["order_ids"] + 1
        folders = [("folder", row["id"]) for row in db.execute(
            "SELECT id FROM topic_folders WHERE workspace_id=? AND parent_id IS ? ORDER BY position,id LIMIT ?",
            (workspace, dest, limit))]
        if dest is None:
            source = "topics t INDEXED BY workspace_topic_order"
            membership = "NOT EXISTS (SELECT 1 FROM folder_entries e WHERE e.topic_id=t.id AND e.alias=0)"
            values = (workspace, limit)
        else:
            source = "folder_entries e CROSS JOIN topics t ON t.id=e.topic_id"
            membership = "e.folder_id=?"
            values = (workspace, dest, limit)
        topics = [("topic", row["id"]) for row in db.execute(
            "SELECT t.id FROM " + source + " WHERE t.workspace_id=? AND " + membership +
            " AND t.kind='topic' AND t.archived=0 AND (t.state='done')=0"
            " ORDER BY t.list_position DESC,t.id DESC LIMIT ?", values)]
        present = set(folders + topics)
        ranks = [key for key in saved if key in present]
        ranked = set(ranks)
        # Match the rail's leading arrivals when at least one folder has a rank.
        leading = (next((i for i, key in enumerate(topics) if key in ranked), len(topics))
                   if any(key in ranked for key in folders) else 0)
        return _merge_row_ranks(topics[:leading] + folders + topics[leading:], ranks)

    def _position_folder_selection(self, db, actor, workspace, dest, side, anchor, held, order, operation,
                                   membership_changed):
        saved = [(entry["kind"], entry["id"]) for entry in order["entries"]]
        shown = self._folder_drop_rows(db, workspace, dest, saved)
        if anchor not in shown or anchor in held:
            raise Refusal("INVALID_ARGUMENT", "Choose an unselected sibling in the destination's open rows")
        if not held:
            return None, []
        rest = [key for key in shown if key not in held]
        index = rest.index(anchor) + (side == "after")
        ordered = rest[:index] + held + rest[index:]
        if ordered == shown and not membership_changed:
            return None, []
        # Keep ranks for Done and Archived rows while the main rail is open.
        saved_set = set(saved)
        ranked = _merge_row_ranks(saved + [key for key in ordered if key not in saved_set], ordered)
        if (len(ranked) > LIMITS["order_ids"]
                or len(_json([key[1] for key in ranked]).encode("utf-8")) > LIMITS["order_utf8_bytes"]):
            raise Refusal("INVALID_ARGUMENT", "The positioned drop exceeds the destination order limit")
        within = _level_key(workspace, dest)
        previous = self._order_row(db, actor, within)
        if previous is None and dest is None:
            legacy = self._order_row(db, actor, workspace)
            inverse = [{"kind": "topic", "id": topic} for topic in json.loads(legacy["ids"])] if legacy else []
        else:
            inverse = json.loads(previous["ids"]) if previous else []
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?)",
                   (POSITIONED_ORDER_INVERSE + _json([actor, operation]), _json(inverse)))
        entries = [{"kind": kind, "id": row_id} for kind, row_id in ranked]
        revision = order["revision"] + 1
        affected = self._write_outline_order(db, actor, within, workspace, _json(entries), revision)
        return {"entries": entries, "revision": revision}, affected

    def _command_folder_place(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if (set(target) != {"workspace_id"} or not {"dest", "mode"} <= set(args)
                or set(args) - {"topic_ids", "folder_ids", "dest", "mode", "before", "after"}
                or args["mode"] not in ("move", "alias", "unalias")):
            raise Refusal("INVALID_ARGUMENT", "Choose a selection, a destination and Move, Alias or Remove alias")
        workspace = self._workspace(db, actor, target["workspace_id"])["id"]
        self._refuse_if_closed(db, actor, workspace)
        dest, mode = args["dest"], args["mode"]
        position = {"before", "after"} & args.keys()
        expected = envelope["expected"]
        if len(position) > 1 or (position and mode == "unalias") or ("order_revision" in expected and not position):
            raise Refusal("INVALID_ARGUMENT", "Use before or after for a positioned move or alias")
        if mode != "move" and args.get("folder_ids"):
            raise Refusal("INVALID_ARGUMENT", "Aliases are for topics")
        if dest is not None:
            self._folder(db, workspace, dest)
        elif mode != "move":
            raise Refusal("INVALID_ARGUMENT", "Choose a folder for the alias")
        homes, folders = self._folder_selection_rows(db, workspace, args)
        if not homes and not folders:
            raise Refusal("INVALID_ARGUMENT", "Choose at least one topic or folder")
        if "folder_revision" in expected:
            if homes or len(folders) != 1:
                raise Refusal("INVALID_ARGUMENT", "A folder revision applies to a move of one folder")
            _revision(expected, "folder_revision", folders[0]["revision"])
        if position:
            side, = position
            key = args[side]
            kind, _, row_id = key.partition(":") if isinstance(key, str) else ("", "", "")
            if kind not in ("topic", "folder"):
                raise Refusal("INVALID_ARGUMENT", "The position must name a topic or folder row key")
            anchor = kind, _identifier(row_id, "position")
            order = self._outline_level_order(db, actor, workspace, dest)
            if "order_revision" in expected:
                _revision(expected, "order_revision", order["revision"])
        topic_ids = [row["topic_id"] for row in homes]
        aliases = {row[0] for row in db.execute(
            "SELECT topic_id FROM folder_entries WHERE folder_id=? AND alias=1 "
            "AND topic_id IN (SELECT value FROM json_each(?))", (dest, _json(topic_ids)))}
        revisions = self._folder_placement_revisions(db, topic_ids)
        changes, unchanged = [], []
        for row in homes:
            topic, home = row["topic_id"], row["folder_id"]
            before = {"home": home, "alias": topic in aliases}
            after = {"home": dest, "alias": False} if mode == "move" else {
                "home": home, "alias": mode == "alias" and home != dest}
            if before == after:
                unchanged.append(topic)
            else:
                changes.append({"topic_id": topic, "revision": revisions[topic] + 1, "before": before, "after": after})
        folder_changes, affected = self._place_selected_folders(db, workspace, dest, folders)
        affected.extend(self._write_folder_placements(db, workspace, dest, changes))
        operation = envelope["operation_id"]
        result = {"workspace_id": workspace, "dest": dest, "changes": changes, "unchanged": unchanged}
        if folder_changes:
            result["folder_changes"] = folder_changes
        if position:
            moved_folders = {change["folder_id"] for change in folder_changes}
            held = [("folder", folder["id"]) for folder in folders
                    if folder["parent_id"] == dest or folder["id"] in moved_folders]
            open_topics = {row[0] for row in db.execute(
                "SELECT id FROM topics WHERE id IN (SELECT value FROM json_each(?))"
                " AND archived=0 AND state<>'done'", (_json(topic_ids),))}
            held.extend(("topic", row["topic_id"]) for row in homes
                        if row["topic_id"] in open_topics and (mode == "move" or row["folder_id"] != dest))
            placed_order, order_affected = self._position_folder_selection(
                db, actor, workspace, dest, side, anchor, held, order, operation, bool(affected))
            if placed_order is not None:
                result["order"] = placed_order
                affected.extend(order_affected)
        result["undo"] = {"operation_id": operation} if affected else None
        return result, affected

    def _undo_selected_folders(self, db, workspace, changes):
        if not changes:
            return [], []
        conflict = Refusal("REVISION_CONFLICT", "A folder or its original placement changed. Nothing was restored.")
        try:
            moves = []
            for change in changes:
                folder = self._folder(db, workspace, change["folder_id"])
                if folder["revision"] != change["revision"]:
                    raise conflict
                before = change["before"]
                if before["parent_id"] is not None:
                    self._folder(db, workspace, before["parent_id"])
                moves.append((folder, before["parent_id"], before["position"]))
            result = self._write_folder_moves(db, workspace, moves)
            # Check the restored tree as a whole. Several individually valid
            # parent changes can form a cycle together.
            self._check_folder_subtrees(db, workspace, [
                (folder["id"], self._folder_depth(db, workspace, folder["id"])) for folder, _, _ in moves])
        except Refusal as error:
            if error.code in ("FOLDER_NOT_FOUND", "FOLDER_CYCLE", "FOLDER_DEPTH", "INVALID_ARGUMENT"):
                raise conflict from error
            raise
        return result

    def _command_folder_place_undo(self, db, actor, envelope):
        target = envelope["target"]
        if set(target) != {"workspace_id", "operation_id"} or envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Name one outcome and the placement to undo")
        workspace = self._workspace(db, actor, target["workspace_id"])["id"]
        self._refuse_if_closed(db, actor, workspace)
        forward_id = _identifier(target["operation_id"], "operation_id")
        row = db.execute("SELECT outcome,kind FROM operations WHERE actor_id=? AND id=? "
                         "AND kind IN ('folder.place','folder.create','topic.create_and_send','opening.publish')",
                         (actor, forward_id)).fetchone()
        receipt = json.loads(row["outcome"]) if row else {}
        forward = receipt.get("result") or {}
        if row and row["kind"] in ("topic.create_and_send", "opening.publish"):
            forward = forward.get("placement", {})
        if receipt.get("status") != "committed" or forward.get("workspace_id") != workspace:
            raise Refusal("FORBIDDEN", "No committed folder placement of yours in this outcome")
        old_changes, old_folder_changes = forward["changes"], forward.get("folder_changes", [])
        old_order = forward.get("order")
        if not old_changes and not old_folder_changes and not old_order and row["kind"] != "folder.create":
            raise Refusal("INVALID_ARGUMENT", "This placement left every topic and folder where it was")
        topic_ids = [row["topic_id"] for row in old_changes]
        self._folder_topic_homes(db, workspace, topic_ids)
        revisions = self._folder_placement_revisions(db, topic_ids)
        if any(revisions[row["topic_id"]] != row["revision"] for row in old_changes):
            raise Refusal("REVISION_CONFLICT", "The topic placement changed. Nothing was restored.")
        dest = forward["dest"]
        if old_order:
            within = _level_key(workspace, dest)
            current = self._order_row(db, actor, within)
            inverse_key = POSITIONED_ORDER_INVERSE + _json([actor, forward_id])
            inverse = db.execute("SELECT value FROM metadata WHERE key=?", (inverse_key,)).fetchone()
            if current is None or inverse is None or current["revision"] != old_order["revision"]:
                raise Refusal("REVISION_CONFLICT", "The destination order changed. Nothing was restored.")
        folders = {row["before"]["home"] for row in old_changes} | {dest}
        folders.discard(None)
        if folders and db.execute(
                "SELECT count(*) FROM topic_folders WHERE workspace_id=? AND id IN (SELECT value FROM json_each(?))",
                (workspace, _json(sorted(folders)))).fetchone()[0] != len(folders):
            raise Refusal("REVISION_CONFLICT", "A folder needed for Undo is gone. Nothing was restored.")
        changes = [dict(row, revision=row["revision"] + 1, before=row["after"], after=row["before"])
                   for row in old_changes]
        created = self._folder(db, workspace, dest) if row["kind"] == "folder.create" else None
        moved = [change["folder_id"] for change in old_folder_changes]
        if created and (
                db.execute("SELECT 1 FROM topic_folders WHERE workspace_id=? AND parent_id=? "
                           "AND id NOT IN (SELECT value FROM json_each(?)) LIMIT 1",
                           (workspace, dest, _json(moved))).fetchone()
                or db.execute("SELECT 1 FROM folder_entries WHERE folder_id=? "
                              "AND (alias=1 OR topic_id NOT IN (SELECT value FROM json_each(?))) LIMIT 1",
                              (dest, _json(topic_ids))).fetchone()):
            raise Refusal("REVISION_CONFLICT", "This folder now holds other topics or folders. Nothing was restored.")
        result = {"workspace_id": workspace, "dest": dest, "changes": changes, "undo_of": forward_id}
        affected = self._write_folder_placements(db, workspace, dest, changes)
        folder_changes, folder_affected = self._undo_selected_folders(db, workspace, old_folder_changes)
        if folder_changes:
            result["folder_changes"] = folder_changes
            affected.extend(folder_affected)
        if old_order:
            affected.extend(self._write_outline_order(
                db, actor, within, workspace, inverse["value"], current["revision"] + 1))
            db.execute("DELETE FROM metadata WHERE key=?", (inverse_key,))
            result["order"] = self._outline_level_order(db, actor, workspace, dest)
        if created:
            db.execute("DELETE FROM topic_folders WHERE id=?", (dest,))
            affected.extend(self._folder_change(db, workspace, dest, created["revision"] + 1))
        return result, affected
