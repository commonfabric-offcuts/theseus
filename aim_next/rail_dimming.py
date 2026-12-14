from __future__ import annotations

"""One actor's two Dim views: Core authority, bounded IDs, monotonic revision."""

import json

from .contract import LIMITS, READABLE, Refusal, _identifier, _json


DIM_SCHEMA = [
    "CREATE TABLE rail_dimming (actor_id TEXT PRIMARY KEY REFERENCES actors(id), "
    "value TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0))",
]
DIM_DOWN = ("DROP TABLE rail_dimming",)
DIM_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM rail_dimming)"


def fresh():
    return {"version": 2, "selected": 0,
            "sets": [{"focus": None, "outcomes": [], "topics": [], "folders": []},
                     {"focus": None, "outcomes": [], "topics": [], "folders": []}]}


def versioned(value, version):
    sets = [{"focus": choice["focus"], "outcomes": choice["outcomes"], "topics": choice["topics"]}
            for choice in value["sets"]]
    if version == 2:
        for choice, source in zip(sets, value["sets"]):
            choice["folders"] = source.get("folders", [])
    return {"version": version, "selected": value["selected"], "sets": sets}


def checked(value):
    if (not isinstance(value, dict) or set(value) != {"version", "selected", "sets"}
            or type(value["version"]) is not int or value["version"] not in (1, 2)
            or type(value["selected"]) is not int or value["selected"] not in (0, 1, 2)
            or not isinstance(value["sets"], list) or len(value["sets"]) != 2):
        raise Refusal("INVALID_ARGUMENT", "Dim holds a level and two bounded views")
    sizes = {"outcomes": 2, "topics": 3}
    if value["version"] == 2:
        sizes["folders"] = 3
    for choice in value["sets"]:
        if not isinstance(choice, dict) or set(choice) != {"focus", *sizes}:
            raise Refusal("INVALID_ARGUMENT", "Each Dim view holds focus and the choices for its version")
        focus = choice["focus"]
        if focus is not None:
            if not isinstance(focus, list) or len(focus) != 2:
                raise Refusal("INVALID_ARGUMENT", "A Dim focus names an outcome and optional topic")
            _identifier(focus[0])
            if focus[1] is not None:
                _identifier(focus[1])
        for name, length in sizes.items():
            rows, seen = choice[name], set()
            if not isinstance(rows, list) or len(rows) > LIMITS["rail_dim_choices"]:
                raise Refusal("INVALID_ARGUMENT", "Each Dim view holds at most %d %s" % (LIMITS["rail_dim_choices"], name))
            for row in rows:
                if not isinstance(row, list) or len(row) != length or type(row[-1]) is not bool:
                    raise Refusal("INVALID_ARGUMENT", "A Dim choice names its place and a boolean")
                for identifier in row[:-1]:
                    _identifier(identifier)
                key = tuple(row[:-1])
                if key in seen:
                    raise Refusal("INVALID_ARGUMENT", "A place occurs once in each Dim view")
                seen.add(key)
    return json.loads(_json(value))


class RailDimming:
    def _dim_row(self, db, actor):
        return db.execute("SELECT value,revision FROM rail_dimming WHERE actor_id=?", (actor,)).fetchone()

    def _dim_places(self, db, actor, value, current=None):
        """Bounded indexed joins over only this preference's explicitly named places."""
        outcomes, topics, folders = set(), set(), set()
        for index, choice in enumerate(value["sets"]):
            if choice["focus"] is not None:
                workspace, topic = choice["focus"]
                outcomes.add(workspace)
                if topic is not None:
                    topics.add((workspace, topic))
            outcomes.update(row[0] for row in choice["outcomes"])
            for workspace, topic, _ in choice["topics"]:
                outcomes.add(workspace)
                topics.add((workspace, topic))
            folder_choices = choice.get("folders", [])
            if folder_choices:
                # An open tab can still carry an unchanged choice for a folder
                # deleted since its last read. Validate only its new choices.
                kept = {tuple(row) for row in current["sets"][index]["folders"]} if current else set()
                for workspace, folder, on in folder_choices:
                    if (workspace, folder, on) not in kept:
                        outcomes.add(workspace)
                        folders.add((workspace, folder))
        allowed_outcomes = {row[0] for row in db.execute(
            "SELECT w.id FROM json_each(:ids) j JOIN workspaces w ON w.id=j.value "
            "WHERE w.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members m "
            "WHERE m.workspace_id=w.id AND m.actor_id=:actor)", {"ids": _json(sorted(outcomes)), "actor": actor})}
        allowed_topics = {(row[0], row[1]) for row in db.execute(
            "SELECT t.workspace_id,t.id FROM json_each(:ids) j JOIN topics t "
            "ON t.id=json_extract(j.value,'$[1]') AND t.workspace_id=json_extract(j.value,'$[0]') "
            "JOIN workspaces w ON w.id=t.workspace_id WHERE " + READABLE,
            {"ids": _json(sorted(topics)), "actor": actor})}
        allowed_folders = set()
        if folders:
            matches = db.execute(
                "SELECT f.workspace_id,f.id FROM json_each(?) j JOIN topic_folders f "
                "ON f.id=json_extract(j.value,'$[1]') AND f.workspace_id=json_extract(j.value,'$[0]')",
                (_json(sorted(folders)),))
            allowed_folders = {(workspace, folder) for workspace, folder in matches if workspace in allowed_outcomes}
        return (outcomes, topics, folders), (allowed_outcomes, allowed_topics, allowed_folders)

    def _dim_readable(self, db, actor, value):
        _, (outcomes, topics, folders) = self._dim_places(db, actor, value)
        for choice in value["sets"]:
            focus = choice["focus"]
            if focus is not None and (focus[0] not in outcomes or focus[1] is not None and tuple(focus) not in topics):
                choice["focus"] = None
            choice["outcomes"] = [r for r in choice["outcomes"] if r[0] in outcomes]
            choice["topics"] = [r for r in choice["topics"] if r[0] in outcomes and tuple(r[:2]) in topics]
            if "folders" in choice:
                choice["folders"] = [r for r in choice["folders"] if tuple(r[:2]) in folders]
        return value

    def _view_rail_dimming(self, db, actor, args):
        version = args.get("version", 1)
        if type(version) is not int or version not in (1, 2):
            raise Refusal("INVALID_ARGUMENT", "Choose Dim version 1 or 2")
        candidate = checked(args["candidate"]) if "candidate" in args else None
        row = self._dim_row(db, actor)
        if row is not None:
            value = versioned(json.loads(row["value"]), version)
            return {"instance_id": self.instance_id, "value": self._dim_readable(db, actor, value),
                    "dim_revision": row["revision"]}
        answer = {"instance_id": self.instance_id, "value": versioned(fresh(), version), "dim_revision": 0}
        if candidate is not None:
            answer["candidate"] = self._dim_readable(db, actor, versioned(candidate, version))
        return answer

    def _command_rail_dimming_set(self, db, actor, envelope):
        if envelope["target"] or set(envelope["args"]) != {"value"}:
            raise Refusal("INVALID_ARGUMENT", "Dim changes only the authenticated reader's views")
        value = checked(envelope["args"]["value"])
        row = self._dim_row(db, actor)
        revision = row["revision"] if row else 0
        if envelope["expected"].get("dim_revision") != revision:
            raise Refusal("REVISION_CONFLICT", "Dim changed on another device; read it again", {"dim_revision": revision})
        current = versioned(json.loads(row["value"]), 2) if row else None
        places, allowed = self._dim_places(db, actor, value, current)
        if places != allowed:
            raise Refusal("FORBIDDEN", "Dim choices must name places you can read")
        saved = versioned(value, 2)
        if value["version"] == 1 and current is not None:
            # Old tabs cannot see or modify the stored lists, even if a folder
            # in one has since become unreadable.
            for choice, prior in zip(saved["sets"], current["sets"]):
                choice["folders"] = prior["folders"]
        if saved == current:
            return {"value": value, "dim_revision": revision, "changed": False}, []
        # Even an explicit empty choice establishes Core authority over a legacy
        # device cache. Revision0 means absence, not a saved empty preference.
        revision += 1
        db.execute("INSERT INTO rail_dimming(actor_id,value,revision) VALUES (?,?,?) "
                   "ON CONFLICT(actor_id) DO UPDATE SET value=excluded.value,revision=excluded.revision",
                   (actor, _json(saved), revision))
        self._change(db, "actor", actor, "rail_dimming", actor, revision)
        return {"value": value, "dim_revision": revision, "changed": True}, [{"kind": "rail_dimming", "id": actor, "version": revision}]
