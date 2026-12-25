from __future__ import annotations

"""A person's own order of outcomes, folders and topics
(docs/outline-order.md).

The outline lists outcomes in the order Core gives them and each outcome's
topics newest stable position first. A person may move a row up or down; what they
placed is kept here, not in a browser, so it follows them to every page and
device, and nobody else sees it. One order for their outcomes, and one at
each outline level of an outcome they can read.

An order is a list of rows. Reading it, Core leaves out what the person can no
longer place (an outcome they left, an entry gone from its level), so a client
never sends back what it would be refused. What a client shows is worked out
there: the ids placed keep their order, and anything the person never placed
follows its stable position relative to them (web/outline-order.mjs).

An order changes no message, topic, outcome, count or light: it writes one
actor-scoped change, and nothing to a topic's or outcome's scope. Its revision
only grows and rows are never deleted, so a late request never undoes a newer
order made on another device.
"""

import json

from .contract import LIMITS, Refusal, _identifier, _json


ORDER_SCHEMA = [
    "CREATE TABLE outline_orders (actor_id TEXT NOT NULL REFERENCES actors(id), within TEXT NOT NULL, "
    "ids TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0), PRIMARY KEY(actor_id,within))",
]
ORDER_DOWN = ("DROP TABLE outline_orders",)
# Any row, an emptied one included: dropping it would restart its revisions at 0.
ORDER_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM outline_orders)"
# The outcomes' own order is kept under the empty name; an outcome's id is never empty.
OUTCOMES = ""


def _level_key(workspace_id, folder_id):
    # The reserved prefixes distinguish levels from the legacy workspace row
    # even when a workspace and a folder happen to have the same ID.
    return "\x1froot:" + workspace_id if folder_id is None else "\x1ffolder:" + folder_id


def _entry_key(entry):
    if (not isinstance(entry, dict) or set(entry) != {"kind", "id"}
            or entry["kind"] not in ("folder", "topic")):
        raise Refusal("INVALID_ARGUMENT", "Each entry must name a folder or topic by kind and id")
    return entry["kind"], _identifier(entry["id"], "id")


# Derive the default order from the first recorded topic change. Future topics get a monotonic position in
# their creation transaction, never from activity or a browser's observations.
TOPIC_POSITION_SCHEMA = [
    "ALTER TABLE topics ADD COLUMN list_position INTEGER NOT NULL DEFAULT 0",
    "WITH ranked AS (SELECT t.id,row_number() OVER (ORDER BY coalesce((SELECT c.seq FROM changes c "
    "WHERE c.scope_kind='topic' AND c.scope_id=t.id AND c.resource_kind='topic' AND c.resource_id=t.id ORDER BY c.seq LIMIT 1),0),t.id) AS position FROM topics t) "
    "UPDATE topics SET list_position=(SELECT position FROM ranked WHERE ranked.id=topics.id)",
    "CREATE TABLE topic_position_clock (singleton INTEGER PRIMARY KEY CHECK(singleton=1), value INTEGER NOT NULL)",
    "INSERT INTO topic_position_clock SELECT 1,coalesce(max(list_position),0) FROM topics",
    "CREATE TRIGGER topic_position_insert AFTER INSERT ON topics BEGIN "
    "UPDATE topic_position_clock SET value=value+1 WHERE singleton=1; "
    "UPDATE topics SET list_position=(SELECT value FROM topic_position_clock WHERE singleton=1) WHERE id=NEW.id; END",
    "DROP INDEX workspace_topic_order",
    "CREATE INDEX workspace_topic_order ON topics(workspace_id,archived,state='done',list_position DESC,id DESC)",
]
TOPIC_POSITION_DOWN = (
    "DROP TRIGGER topic_position_insert", "DROP TABLE topic_position_clock", "DROP INDEX workspace_topic_order",
    "ALTER TABLE topics DROP COLUMN list_position",
    "CREATE INDEX workspace_topic_order ON topics(workspace_id,archived,state='done',activity_ms DESC,id DESC)",
)
TOPIC_POSITION_OCCUPIED = None  # Rebuilt from the retained creation changes; saved orders are separate records.


class OutlineOrder:
    def _order_row(self, db, actor, within):
        """The person's own row for one scope, or None while they have placed nothing there."""
        return db.execute("SELECT ids,revision FROM outline_orders WHERE actor_id=? AND within=?", (actor, within)).fetchone()

    def _outline_order(self, db, actor, within=OUTCOMES):
        """{ids, revision}: the person's order, without what they can no longer place, in order."""
        row = self._order_row(db, actor, within)
        if row is None:
            return {"ids": [], "revision": 0}
        if within == OUTCOMES:
            ids = db.execute("SELECT j.value FROM json_each(?) AS j JOIN workspace_members AS m ON m.workspace_id=j.value AND m.actor_id=? "
                             "ORDER BY j.key", (row["ids"], actor)).fetchall()
        else:
            ids = db.execute("SELECT j.value FROM json_each(?) AS j JOIN topics AS t ON t.id=j.value AND t.workspace_id=? "
                             "ORDER BY j.key", (row["ids"], within)).fetchall()
        return {"ids": [value for (value,) in ids], "revision": row["revision"]}

    def _level_order_entries(self, db, workspace_id, folder_id, saved, *, inherited=False):
        if folder_id is None:
            placement = "NOT EXISTS (SELECT 1 FROM folder_entries e WHERE e.topic_id=t.id AND e.alias=0)"
        else:
            placement = "EXISTS (SELECT 1 FROM folder_entries e WHERE e.folder_id=:folder AND e.topic_id=t.id)"
        # Legacy ids always designate topics, even when a folder has the same id.
        fields = ("j.value AS id, 'topic' AS kind" if inherited
                  else "json_extract(j.value,'$.id') AS id, json_extract(j.value,'$.kind') AS kind")
        rows = db.execute(
            "WITH requested AS (SELECT j.key AS ordinal, " + fields + " FROM json_each(:saved) j) "
            "SELECT r.kind,r.id FROM requested r "
            "WHERE (r.kind='folder' AND EXISTS (SELECT 1 FROM topic_folders f "
            "WHERE f.id=r.id AND f.workspace_id=:workspace AND f.parent_id IS :folder)) "
            "OR (r.kind='topic' AND EXISTS (SELECT 1 FROM topics t "
            "WHERE t.id=r.id AND t.workspace_id=:workspace AND t.kind='topic' AND " + placement + ")) "
            "ORDER BY r.ordinal", {"saved": saved, "workspace": workspace_id, "folder": folder_id})
        return [{"kind": kind, "id": entry_id} for kind, entry_id in rows]

    def _outline_level_order(self, db, actor, workspace_id, folder_id):
        row = self._order_row(db, actor, _level_key(workspace_id, folder_id))
        inherited = row is None and folder_id is None
        if inherited:
            # Until first saved, the root inherits the old topics and their fence.
            row = self._order_row(db, actor, workspace_id)
        if row is None:
            return {"entries": [], "revision": 0}
        entries = self._level_order_entries(db, workspace_id, folder_id, row["ids"], inherited=inherited)
        return {"entries": entries, "revision": row["revision"]}

    def _command_outline_order_set(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) not in (set(), {"workspace_id"}, {"workspace_id", "scope"}, {"workspace_id", "folder_id"}):
            raise Refusal("INVALID_ARGUMENT", "Name the outcomes, an outcome's topics, or one outline level")
        if "scope" in target and target["scope"] != "root":
            raise Refusal("INVALID_ARGUMENT", "Use root for the outcome's top level")
        level = "scope" in target or "folder_id" in target
        field = "entries" if level else "ids"
        if set(args) != {field} or not isinstance(args[field], list):
            raise Refusal("INVALID_ARGUMENT", "Name the %s in order" % field)
        places = args[field]
        if len(places) > LIMITS["order_ids"]:
            raise Refusal("INVALID_ARGUMENT", "An order holds at most %d places" % LIMITS["order_ids"])
        keys = [_entry_key(place) for place in places] if level else [_identifier(place, "id") for place in places]
        if len(set(keys)) != len(places):
            raise Refusal("INVALID_ARGUMENT", "Each place in an order is named once")
        encoded = _json(places)
        # An order inherited from the legacy path must still fit as entries.
        id_json = _json([place["id"] for place in places]) if level else encoded
        if len(id_json.encode("utf-8")) > LIMITS["order_utf8_bytes"]:
            raise Refusal("INVALID_ARGUMENT", "An order holds at most %d bytes" % LIMITS["order_utf8_bytes"])

        workspace_id = folder_id = None
        within = OUTCOMES
        if "workspace_id" in target:
            workspace_id = self._workspace(db, actor, target["workspace_id"])["id"]
            if "folder_id" in target:
                folder_id = self._folder(db, workspace_id, target["folder_id"])["id"]
            within = _level_key(workspace_id, folder_id) if level else workspace_id
            if level:
                if len(self._level_order_entries(db, workspace_id, folder_id, encoded)) != len(places):
                    raise Refusal("INVALID_ARGUMENT", "Each place must be a folder or topic in this level")
            else:
                known = {value for (value,) in db.execute(
                    "SELECT t.id FROM json_each(?) AS j JOIN topics AS t ON t.id=j.value AND t.workspace_id=?",
                    (encoded, workspace_id))}
                if len(known) != len(places):
                    raise Refusal("INVALID_ARGUMENT", "Each topic in this order must be one of this outcome's")
        else:
            ids = places
            on = {value for (value,) in db.execute("SELECT m.workspace_id FROM json_each(?) AS j JOIN workspace_members AS m "
                                                   "ON m.workspace_id=j.value AND m.actor_id=?", (encoded, actor))}
            if len(on) != len(ids):
                # The same words for an outcome that does not exist, so a refusal tells nobody it does.
                raise Refusal("FORBIDDEN", "You can only place the outcomes you are on")
        row = self._order_row(db, actor, within)
        current, revision = (json.loads(row["ids"]), row["revision"]) if row else ([], 0)
        if row is None and "scope" in target:
            inherited = self._outline_level_order(db, actor, workspace_id, None)
            current, revision = inherited["entries"], inherited["revision"]
        # Fenced on the revision its sender read, so a late request never undoes a newer order.
        expected = envelope["expected"].get("order_revision")
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise Refusal("INVALID_ARGUMENT", "An explicit order_revision is required")
        if expected != revision:
            raise Refusal("REVISION_CONFLICT", "This order changed since it was read; nothing was changed", {"order_revision": revision})
        result = {"workspace_id": workspace_id, field: places}
        if folder_id is not None:
            result["folder_id"] = folder_id
        if places == current:
            return dict(result, order_revision=revision, changed=False), []
        revision += 1
        affected = self._write_outline_order(db, actor, within, workspace_id, encoded, revision)
        return dict(result, order_revision=revision, changed=True), affected

    def _write_outline_order(self, db, actor, within, workspace_id, encoded, revision):
        db.execute("INSERT INTO outline_orders(actor_id,within,ids,revision) VALUES (?,?,?,?) "
                   "ON CONFLICT(actor_id,within) DO UPDATE SET ids=excluded.ids,revision=excluded.revision",
                   (actor, within, encoded, revision))
        kind, key = ("topic_order", workspace_id) if workspace_id else ("outcome_order", actor)
        self._change(db, "actor", actor, kind, key, revision)
        return [{"kind": kind, "id": key, "version": revision}]
