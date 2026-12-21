from __future__ import annotations

"""The signed-in reader's ordered pins and the summary shown above a topic feed."""

import json
from collections import Counter

from .contract import READABLE, Refusal, _identifier, _json
from .delivery import _now_ms
from .dossier_attachment_titles import IMAGE_TYPES
from .file_tags import FILE_AVAILABLE, FILE_CARRIER_VISIBLE
from .message_edit import revision, words
from .operation_records import NOT_RUN_NOTICE
from .stacks import ARCHIVE_RETURN, StackRoots, dossier_members, dossier_unread_for_roots, dossier_unread_rows
from .topic_preview import opening
from .whispers import VISIBLE

MAX_PINS = 50
MESSAGE_KINDS = {"dossier", "cover", "message"}
KINDS = MESSAGE_KINDS | {"picture", "page"}
# Even 50 pairs of 200 four-byte characters plus their fields fit.
MAX_BYTES = 96_000
PREFIX = "topic_pins.v1:"


def _key(actor, topic):
    return PREFIX + _json([actor, topic])


def _identity(pin):
    return pin["kind"], pin["id"], pin.get("attachment_id")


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
            if (not isinstance(pin, dict) or not isinstance(pin.get("kind"), str) or pin["kind"] not in KINDS
                    or type(pin.get("pinned_ms")) is not int or pin["pinned_ms"] < 0):
                raise ValueError()
            fields = {"kind", "id", "pinned_ms"}
            if pin["kind"] == "picture":
                fields.add("attachment_id")
                _identifier(pin.get("attachment_id"), "attachment_id")
                # Older pins have no baseline. They always show the chosen image.
                if "image_count_at_pin" in pin:
                    fields.add("image_count_at_pin")
                    if type(pin["image_count_at_pin"]) is not int or pin["image_count_at_pin"] < 1:
                        raise ValueError()
            if set(pin) != fields:
                raise ValueError()
            _identifier(pin["id"], "pin target")
            identity = _identity(pin)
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
        "(SELECT cw.actor_id FROM cover_writers cw JOIN actors writer ON writer.id=cw.actor_id "
        "WHERE cw.message_id=m.id AND writer.kind='agent') AS agent_writer,"
        "json_extract(" + _act_value("name", "''") + ",'$.name') AS name,"
        "json_extract(" + _act_value("trash", ":actor") + ",'$.trashed') AS trashed,"
        "json_extract(" + _act_value("aside", ":actor") + ",'$.through') AS through_seq "
        "FROM json_each(:ids) wanted CROSS JOIN messages m ON m.id=wanted.value "
        "JOIN actors ON actors.id=m.author_id JOIN topics t ON t.id=m.topic_id "
        "JOIN workspaces w ON w.id=t.workspace_id LEFT JOIN message_removals r ON r.message_id=m.id "
        "LEFT JOIN message_withdrawals x ON x.message_id=m.id "
        "WHERE " + VISIBLE + " AND r.kind IS NOT 'unsent'",
        {"actor": actor, "topic": topic, "ids": _json(sorted(ids))})}


def _pictures(db, actor, pins, *, keep_held=False):
    """Verified images in message order, once per distinct picture carrier."""
    ids = {p["id"] for p in pins if p["kind"] == "picture"}
    if not ids:
        return {}
    # Editing temporarily hides a carrier in Files. Never evict it for that.
    visible = VISIBLE if keep_held else FILE_CARRIER_VISIBLE
    rows = db.execute(
        "SELECT m.id,i.id,f.value FROM json_each(:ids) wanted "
        "CROSS JOIN messages m ON m.id=wanted.value "
        "JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
        "CROSS JOIN json_each(m.attachments) f "
        "CROSS JOIN media_intents i ON i.id=json_extract(f.value,'$.id') "
        "JOIN message_file_carriers s ON s.media_id=i.id AND s.topic_id=m.topic_id AND s.message_id=m.id "
        "WHERE " + READABLE + " AND " + visible + " AND " + FILE_AVAILABLE +
        " AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id) "
        "AND NOT EXISTS (SELECT 1 FROM message_withdrawals x WHERE x.message_id=m.id) "
        "ORDER BY m.id,f.key",
        {"ids": _json(sorted(ids)), "actor": actor})
    pictures = {}
    for mid, aid, raw in rows:
        file = json.loads(raw)
        if file.get("inline") is True and file.get("content_type") in IMAGE_TYPES:
            pictures.setdefault(mid, {})[aid] = file
    return pictures


def _picture_updates(db, ids):
    """Only the update controls for already admitted local images. Never fetch message bodies."""
    if not ids:
        return {}
    rows = db.execute(
        "SELECT m.id,m.author_id," + revision() + " AS revision,a.revision AS act_revision,a.value "
        "FROM json_each(?) wanted CROSS JOIN messages m ON m.id=wanted.value "
        "JOIN actors author ON author.id=m.author_id AND author.kind='agent' "
        "LEFT JOIN message_acts a ON a.message_id=m.id AND a.kind='message_refresh' AND a.owner='' "
        "AND a.revision=(SELECT max(b.revision) FROM message_acts b WHERE b.message_id=m.id "
        "AND b.kind='message_refresh' AND b.owner='') "
        "WHERE " + NOT_RUN_NOTICE.format(m="m"), (_json(sorted(ids)),))
    return {mid: dict(id=mid, author_id=author, author_kind="agent", revision=rev,
                      acts=dict(message_refresh=json.loads(value), message_refresh_revision=act_rev) if value else {})
            for mid, author, rev, act_rev, value in rows}


def _kept_ids(db, actor, ids):
    if not ids:
        return set()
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
        return topic

    def _pin_pages(self, db, actor, topic, pins):
        ids = [p["id"] for p in pins if p["kind"] == "page"]
        if not ids:
            return {}
        # The two possible Notebook scopes require independent admission.
        # _pin_topic already admitted this topic, including topic-only guests.
        workspace = topic["workspace_id"]
        try:
            self._workspace(db, actor, workspace)
        except Refusal as error:
            if error.code != "FORBIDDEN":
                raise
            workspace = None
        return {row["id"]: row for row in db.execute(
            "SELECT i.id,i.scope_kind,i.scope_id,i.current_revision,substr(r.title,1,513) AS title,"
            "substr(r.body,1,160) AS excerpt,o.recorded_ms AS edited_ms "
            "FROM json_each(:ids) wanted CROSS JOIN memory_items i ON i.id=wanted.value "
            "JOIN memory_revisions r ON r.item_id=i.id AND r.revision=i.current_revision "
            "LEFT JOIN operations o ON o.actor_id=r.author_id AND o.id=r.operation_id "
            "WHERE r.deleted=0 AND ((i.scope_kind='topic' AND i.scope_id=:topic) "
            "OR (i.scope_kind='workspace' AND i.scope_id=:workspace))",
            {"ids": _json(ids), "topic": topic["id"], "workspace": workspace})}

    def _check_new_pin(self, db, actor, topic, pin):
        kind = pin["kind"]
        if kind == "page":
            if pin["id"] not in self._pin_pages(db, actor, topic, [pin]):
                raise Refusal("FORBIDDEN", "No readable Notebook page in this topic or outcome")
            return
        mid = pin["id"]
        access = self._message_access(db, actor, mid)
        if access["topic_id"] != topic["id"]:
            raise Refusal("FORBIDDEN", "Pin a readable message in this topic")
        root = StackRoots(db, actor).root(mid)
        if kind == "picture":
            images = _pictures(db, actor, [pin]).get(mid, {})
            if pin["attachment_id"] not in images:
                raise Refusal("FORBIDDEN", "No readable picture")
            pin["image_count_at_pin"] = len(images)
        elif kind in ("dossier", "cover") and mid != root:
            raise Refusal("INVALID_ARGUMENT", "Pin a dossier or cover from its opening card")
        if (self._act_value(db, root, "trash", actor) or {}).get("trashed"):
            raise Refusal("INVALID_ARGUMENT", "Restore this dossier before pinning it")

    def _keep_pins(self, db, actor, topic, pins):
        messages = _kept_ids(db, actor, {p["id"] for p in pins if p["kind"] in MESSAGE_KINDS})
        pictures = _pictures(db, actor, pins, keep_held=True)
        pages = self._pin_pages(db, actor, topic, pins)
        return [p for p in pins if (p["kind"] in MESSAGE_KINDS and p["id"] in messages)
                or (p["kind"] == "picture" and p["attachment_id"] in pictures.get(p["id"], {}))
                or (p["kind"] == "page" and p["id"] in pages)]

    def _command_topic_pin_set(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        kind, pinned = args.get("kind"), args.get("pinned")
        if (set(args) != {"kind", "pinned"} or not isinstance(kind, str) or kind not in KINDS
                or type(pinned) is not bool):
            raise Refusal("INVALID_ARGUMENT", "Choose a pin kind and whether it is pinned")
        field = "item_id" if kind == "page" else "message_id"
        fields = {"topic_id", field}
        if kind == "picture":
            fields.add("attachment_id")
        if set(target) != fields:
            raise Refusal("INVALID_ARGUMENT", "Choose a target for this kind of pin")
        if "for_actor" in envelope:
            raise Refusal("FORBIDDEN", "Topic pins belong to the signed-in reader")
        topic = self._pin_topic(db, actor, target["topic_id"])
        pin = {"kind": kind, "id": _identifier(target[field], field)}
        if kind == "picture":
            pin["attachment_id"] = _identifier(target["attachment_id"], "attachment_id")
        key = _key(actor, topic["id"])
        pins = _saved(db, key)
        identity = _identity(pin)
        present = any(_identity(p) == identity for p in pins)
        # Preserve the original no-op on message pins. A picture or page
        # can become unavailable while the containing topic remains readable.
        if pinned and (not present or kind not in MESSAGE_KINDS):
            self._check_new_pin(db, actor, topic, pin)
        if pinned != present:
            if pinned:
                if len(pins) >= MAX_PINS:
                    pins = self._keep_pins(db, actor, topic, pins)
                    if len(pins) >= MAX_PINS:
                        raise Refusal("PIN_LIMIT", "Unpin a row before adding another. This topic can hold 50 pins.")
                pins.append(dict(pin, pinned_ms=_now_ms()))
            else:
                pins = [p for p in pins if _identity(p) != identity]
            if pins:
                db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                           (key, _json(pins)))
            else:
                db.execute("DELETE FROM metadata WHERE key=?", (key,))
        return dict(target, kind=kind, pinned=pinned, changed=pinned != present), []

    def _view_topic_pins(self, db, actor, args):
        scope = self._pin_topic(db, actor, args.get("topic_id"))
        topic = scope["id"]
        pins = _saved(db, _key(actor, topic))
        answer = {"instance_id": self.instance_id, "topic_id": topic, "pins": [], "has_trashed_pins": False}
        if not pins:
            return answer
        pages = self._pin_pages(db, actor, scope, pins)
        pictures = _pictures(db, actor, pins)
        picture_ids = {p["id"] for p in pins if p["kind"] == "picture"
                       and p["attachment_id"] in pictures.get(p["id"], {})}
        messages = {p["id"] for p in pins if p["kind"] in MESSAGE_KINDS}
        targets = _targets(db, actor, topic, messages | picture_ids)
        updates = _picture_updates(db, {mid for mid in picture_ids if mid in targets and targets[mid]["topic_id"] == topic})
        # Pictures share root resolution and Trash with message pins, but
        # need no unread counts or branch traversal, even after a move.
        local = {mid for mid in messages if mid in targets and targets[mid]["topic_id"] == topic}
        roots = StackRoots(db, actor)
        eligible = list(dossier_unread_rows(db, actor, topic, roots=roots)) if local else []
        roots.prefetch(local | picture_ids | {row["id"] for row in eligible}, minimum=1)
        root_ids = {mid: roots.root(mid) for mid in local | picture_ids}
        root_rows = {**targets, **_targets(db, actor, topic, set(root_ids.values()) - targets.keys())}
        wanted = {root_ids[mid] for mid in local} & root_rows.keys()
        unread = dossier_unread_for_roots(db, actor, topic, roots, wanted, eligible=eligible)
        branches = {root: root_rows[root]["through_seq"] for root in wanted if root_rows[root]["through_seq"] is not None}
        branches.update({pin["id"]: branches.get(pin["id"]) for pin in pins if pin["kind"] == "message" and pin["id"] in local})
        counts = _reply_counts(db, actor, [{"id": mid, "through": through} for mid, through in branches.items()],
                               Counter(row["id"] for row in eligible if roots.root(row["id"]) in wanted))

        for pin in pins:
            mid, kind = pin["id"], pin["kind"]
            if kind == "page":
                page = pages.get(mid)
                if page is not None:
                    answer["pins"].append(dict(pin, title=page["title"][:512], title_cut=len(page["title"]) > 512,
                                               revision=page["current_revision"],
                                               excerpt=page["excerpt"], edited_ms=page["edited_ms"],
                                               scope_kind=page["scope_kind"], scope_id=page["scope_id"]))
                continue
            if kind == "picture" and pin["attachment_id"] not in pictures.get(mid, {}):
                continue
            row = targets.get(mid)
            if row is None:
                continue
            if row["trashed"]:
                answer["has_trashed_pins"] = True
                continue
            moved = row["topic_id"] != topic
            if not moved or kind == "picture":
                root = root_ids[mid]
                root_row = root_rows.get(root)
                if root_row is None:
                    continue
                if root_row["trashed"]:
                    answer["has_trashed_pins"] = True
                    continue
            if moved:
                destination = ({"id": row["topic_id"], "title": row["destination"], "workspace_id": row["destination_workspace"]}
                               if row["destination_workspace"] is not None else None)
                answer["pins"].append(dict(pin, moved=True, destination=destination))
                continue
            if kind == "picture":
                images = pictures[mid]
                file = images[pin["attachment_id"]]
                summary = dict(pin, root_id=root, title=file["name"], mime_type=file["content_type"],
                               source_ref={"kind": "message", "id": mid}, attachment=file)
                if mid in updates:
                    summary["update_message"] = updates[mid]
                if "image_count_at_pin" in pin and len(images) > pin["image_count_at_pin"]:
                    summary["latest_attachment"] = next(reversed(images.values()))
                answer["pins"].append(summary)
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
            if kind == "cover" and source["agent_writer"]:
                summary["agent_writer"] = source["agent_writer"]
            if kind == "message":
                summary.update(author_id=row["author_id"], author_name=row["author_name"], replies=counts[mid]["replies"])
            answer["pins"].append(summary)
        return answer
