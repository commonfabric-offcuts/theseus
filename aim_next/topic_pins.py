from __future__ import annotations

"""The signed-in reader's ordered pins and the summary shown above a topic feed."""

import json
from collections import Counter

from .contract import READABLE, Refusal, _identifier, _json
from .delivery import _now_ms
from .message_edit import words
from .stacks import ARCHIVE_RETURN, StackRoots, dossier_members, dossier_unread_for_roots, dossier_unread_rows
from .topic_preview import opening
from .whispers import VISIBLE

MAX_PINS = 50
KINDS = {"dossier", "cover", "message"}
# _identifier limits characters. Allow the escaped form of 50 maximum-length IDs.
MAX_BYTES = 96_000
PREFIX = "topic_pins.v1:"


def _key(actor, topic):
    return PREFIX + _json([actor, topic])


def _saved(db, key):
    row = db.execute("SELECT substr(CAST(value AS BLOB),1,?) FROM metadata WHERE key=?",
                     (MAX_BYTES + 1, key)).fetchone()
    if row is None:
        return []
    try:
        if len(row[0]) > MAX_BYTES:
            raise ValueError()
        pins = json.loads(row[0])
        if not isinstance(pins, list) or len(pins) > MAX_PINS:
            raise ValueError()
        identities = set()
        for pin in pins:
            if (not isinstance(pin, dict) or set(pin) != {"kind", "id", "pinned_ms"}
                    or not isinstance(pin["kind"], str) or pin["kind"] not in KINDS
                    or type(pin["pinned_ms"]) is not int or pin["pinned_ms"] < 0):
                raise ValueError()
            identity = pin["kind"], _identifier(pin["id"], "pin target")
            if identity in identities:
                raise ValueError()
            identities.add(identity)
        return pins
    except (ValueError, TypeError, Refusal, RecursionError) as error:
        raise Refusal("PIN_STORE_INVALID", "The saved pins could not be read") from error


def _act_value(kind, owner):
    return ("(SELECT a.value FROM message_acts a WHERE a.message_id=m.id AND a.kind='"
            + kind + "' AND a.owner=" + owner + " ORDER BY a.revision DESC LIMIT 1)")


def _targets(db, actor, topic, ids):
    """Look up pin targets and their own scope in a single indexed query."""
    if not ids:
        return {}
    return {row["id"]: row for row in db.execute(
        "SELECT m.id,m.topic_id,m.author_id,r.kind AS removal,x.message_id IS NOT NULL AS withdrawn,"
        "CASE WHEN m.topic_id=:topic AND r.kind IS NULL AND x.message_id IS NULL THEN "
        + words(chars=512, plain=True) + " END AS excerpt,"
        "CASE WHEN m.topic_id=:topic OR " + READABLE + " THEN t.title END AS destination,"
        "CASE WHEN m.topic_id=:topic OR " + READABLE + " THEN t.workspace_id END AS destination_workspace,"
        "actors.name AS author_name,"
        "json_extract(" + _act_value("name", "''") + ",'$.name') AS name,"
        "json_extract(" + _act_value("trash", ":actor") + ",'$.trashed') AS trashed,"
        "json_extract(" + _act_value("aside", ":actor") + ",'$.through') AS through_seq "
        "FROM json_each(:ids) wanted CROSS JOIN messages m ON m.id=wanted.value "
        "JOIN actors ON actors.id=m.author_id JOIN topics t ON t.id=m.topic_id "
        "JOIN workspaces w ON w.id=t.workspace_id LEFT JOIN message_removals r ON r.message_id=m.id "
        "LEFT JOIN message_withdrawals x ON x.message_id=m.id "
        "WHERE " + VISIBLE + " AND r.kind IS NOT 'unsent'",
        {"actor": actor, "topic": topic, "ids": _json(sorted(ids))})}


def _kept_ids(db, actor, ids):
    # A move or Trash may be reversible. Keep those identities even when the
    # destination is unreadable. Drop unsent messages and inaccessible whispers.
    return {row[0] for row in db.execute(
        "SELECT m.id FROM json_each(:ids) wanted CROSS JOIN messages m ON m.id=wanted.value "
        "LEFT JOIN message_removals r ON r.message_id=m.id WHERE r.kind IS NOT 'unsent' AND " + VISIBLE,
        {"actor": actor, "ids": _json(sorted(ids))})}


_PIN_MEMBERS = dossier_members(
    "SELECT json_extract(value,'$.id'),json_extract(value,'$.id'),json_extract(value,'$.through') "
    "FROM json_each(:branches)", carried=("branch", "through"))


def _reply_counts(db, actor, branches, unread):
    if not branches:
        return {}
    return {row["branch"]: row for row in db.execute(
        _PIN_MEMBERS +
        ", unread(id,amount) AS MATERIALIZED (SELECT key,value FROM json_each(:unread)) "
        "SELECT p.branch,count(CASE WHEN m.id<>p.branch AND r.kind IS NOT 'unsent' THEN 1 END) AS replies,"
        "max(CASE WHEN r.kind IS NOT 'unsent' THEN m.sent_ms END) AS last_ms,"
        "sum(CASE WHEN m.id<>p.branch AND r.kind IS NOT 'unsent' THEN coalesce(u.amount,0) ELSE 0 END) AS unread,"
        "max(CASE WHEN " + ARCHIVE_RETURN.replace(":through", "p.through")
        + " THEN 1 ELSE 0 END) AS reopened "
        "FROM members p CROSS JOIN messages m ON m.id=p.id "
        "LEFT JOIN unread u ON u.id=m.id LEFT JOIN message_removals r ON r.message_id=m.id GROUP BY p.branch",
        {"actor": actor, "branches": _json(branches), "unread": _json(unread)})}


class TopicPins:
    def _pin_topic(self, db, actor, topic_id):
        if self._actor(db, actor)["kind"] != "human":
            raise Refusal("FORBIDDEN", "Only a signed-in person can keep topic pins")
        topic = self._topic(db, actor, topic_id)
        if topic["kind"] != "topic":
            raise Refusal("INVALID_ARGUMENT", "Pin from a topic's feed")
        return topic["id"]

    def _command_topic_pin_set(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if (set(target) != {"topic_id", "message_id"} or set(args) != {"kind", "pinned"}
                or not isinstance(args["kind"], str) or args["kind"] not in KINDS or type(args["pinned"]) is not bool):
            raise Refusal("INVALID_ARGUMENT", "Choose a dossier, cover card or reply and set whether it is pinned")
        if "for_actor" in envelope:
            raise Refusal("FORBIDDEN", "Topic pins belong to the signed-in reader")
        topic = self._pin_topic(db, actor, target["topic_id"])
        message, kind, pinned = _identifier(target["message_id"], "message_id"), args["kind"], args["pinned"]
        key = _key(actor, topic)
        pins = _saved(db, key)
        present = any(p["id"] == message and p["kind"] == kind for p in pins)
        if pinned != present:
            if pinned:
                access = self._message_access(db, actor, message)
                if access["topic_id"] != topic:
                    raise Refusal("FORBIDDEN", "Pin a readable message in this topic")
                root = StackRoots(db, actor).root(message)
                if (message == root) == (kind == "message"):
                    raise Refusal("INVALID_ARGUMENT", "Pin the dossier opening or one of its replies")
                if (self._act_value(db, root, "trash", actor) or {}).get("trashed"):
                    raise Refusal("INVALID_ARGUMENT", "Restore this dossier before pinning it")
                if len(pins) >= MAX_PINS:
                    keep = _kept_ids(db, actor, {pin["id"] for pin in pins})
                    pins = [pin for pin in pins if pin["id"] in keep]
                    if len(pins) >= MAX_PINS:
                        raise Refusal("PIN_LIMIT", "Unpin a row before adding another. This topic can hold 50 pins.")
                pins.append({"id": message, "kind": kind, "pinned_ms": _now_ms()})
            else:
                pins = [p for p in pins if (p["id"], p["kind"]) != (message, kind)]
            if pins:
                db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                           (key, _json(pins)))
            else:
                db.execute("DELETE FROM metadata WHERE key=?", (key,))
        return {"topic_id": topic, "message_id": message, "kind": kind, "pinned": pinned, "changed": pinned != present}, []

    def _view_topic_pins(self, db, actor, args):
        topic = self._pin_topic(db, actor, args.get("topic_id"))
        pins = _saved(db, _key(actor, topic))
        answer = {"instance_id": self.instance_id, "topic_id": topic, "pins": [], "has_trashed_pins": False}
        if not pins:
            return answer
        targets = _targets(db, actor, topic, {pin["id"] for pin in pins})
        local = {mid for mid, row in targets.items() if row["topic_id"] == topic}
        roots = StackRoots(db, actor)
        eligible = list(dossier_unread_rows(db, actor, topic, roots=roots)) if local else []
        roots.prefetch(local | {row["id"] for row in eligible}, minimum=1)
        root_ids = {mid: roots.root(mid) for mid in local}
        root_rows = {**targets, **_targets(db, actor, topic, set(root_ids.values()) - local)}
        wanted = set(root_ids.values()) & root_rows.keys()
        unread = dossier_unread_for_roots(db, actor, topic, roots, wanted, eligible=eligible)
        branches = {root: root_rows[root]["through_seq"] for root in wanted if root_rows[root]["through_seq"] is not None}
        branches.update({pin["id"]: branches.get(pin["id"]) for pin in pins if pin["kind"] == "message" and pin["id"] in local})
        counts = _reply_counts(db, actor, [{"id": mid, "through": through} for mid, through in branches.items()],
                               Counter(row["id"] for row in eligible if roots.root(row["id"]) in wanted))

        for pin in pins:
            mid, kind = pin["id"], pin["kind"]
            row = targets.get(mid)
            if row is None:
                continue
            if row["trashed"]:
                answer["has_trashed_pins"] = True
                continue
            if row["topic_id"] != topic:
                destination = ({"id": row["topic_id"], "title": row["destination"], "workspace_id": row["destination_workspace"]}
                               if row["destination_workspace"] is not None else None)
                answer["pins"].append(dict(pin, moved=True, destination=destination))
                continue
            root = root_ids[mid]
            root_row = root_rows.get(root)
            if root_row is None:
                continue
            if root_row["trashed"]:
                answer["has_trashed_pins"] = True
                continue
            source = row if kind == "message" else root_row
            if source["removal"]:
                title = "Retracted message"
            elif source["withdrawn"]:
                title = "Withdrawn message"
            elif kind != "message" and source["name"]:
                title = source["name"]
            else:
                title = opening(source["excerpt"] or "")[0] or ("Message" if kind == "message" else "Untitled dossier")
            summary = dict(pin, root_id=root, title=title,
                           dimmed=root_row["through_seq"] is not None and not counts[root]["reopened"],
                           unread=counts[mid]["unread"] if kind == "message" else unread[root]["unread"])
            if kind == "message":
                summary.update(author_id=row["author_id"], author_name=row["author_name"], replies=counts[mid]["replies"])
            answer["pins"].append(summary)
        return answer
