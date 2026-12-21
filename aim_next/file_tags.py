from __future__ import annotations

import json

from .contract import READABLE, Refusal, _bounded_page, _identifier, _json, _page_size
from .delivery import _now_ms
from .dossier_tags import _act_version, _tag_name
from .resource_tags import set_resource_tag, settle_resource_tag
from .whispers import NOT_UNSENT, VISIBLE


FILE_TAG_UP = [
    """CREATE TABLE message_file_carriers (
           media_id TEXT NOT NULL REFERENCES media_intents(id),
           topic_id TEXT NOT NULL REFERENCES topics(id),
           message_id TEXT NOT NULL REFERENCES messages(id),
           PRIMARY KEY (media_id,topic_id,message_id)
       ) WITHOUT ROWID""",
    """INSERT INTO message_file_carriers
       SELECT s.media_id,m.topic_id,m.id FROM attachment_sources s
       CROSS JOIN messages m ON m.id=s.source_id WHERE s.source_kind='message'""",
    """CREATE TRIGGER index_message_file_carriers AFTER INSERT ON messages WHEN NEW.attachments!='[]'
       BEGIN
           INSERT OR IGNORE INTO message_file_carriers
           SELECT i.id,NEW.topic_id,NEW.id FROM json_each(NEW.attachments) a
           JOIN media_intents i ON i.id=json_extract(a.value,'$.id');
       END""",
    """CREATE TRIGGER move_message_file_carriers AFTER UPDATE OF topic_id ON messages
       WHEN OLD.topic_id!=NEW.topic_id AND NEW.attachments!='[]'
       BEGIN
           UPDATE message_file_carriers SET topic_id=NEW.topic_id
           WHERE topic_id=OLD.topic_id AND message_id=OLD.id
             AND media_id IN (SELECT json_extract(value,'$.id') FROM json_each(NEW.attachments));
       END""",
    "CREATE INDEX resource_file_marks ON resource_tags (topic_id,actor_id,target_id,name_key) "
    "WHERE target_kind='file' AND state='applied'",
]
FILE_TAG_DOWN = (
    "DROP INDEX resource_file_marks", "DROP TRIGGER move_message_file_carriers",
    "DROP TRIGGER index_message_file_carriers", "DROP TABLE message_file_carriers",
)
# Older writers cannot settle file tags on their carriers' changes.
FILE_TAG_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM resource_tags WHERE target_kind='file')"

FILE_SET_ASIDE_UP = [
    """CREATE TABLE file_set_asides (
           topic_id TEXT NOT NULL,
           media_id TEXT NOT NULL,
           message_id TEXT NOT NULL,
           actor_id TEXT NOT NULL REFERENCES actors(id),
           set_aside_at_ms INTEGER NOT NULL,
           operation_id TEXT NOT NULL,
           PRIMARY KEY (topic_id,media_id,message_id),
           FOREIGN KEY (media_id,topic_id,message_id)
               REFERENCES message_file_carriers(media_id,topic_id,message_id) ON UPDATE CASCADE ON DELETE CASCADE
       ) WITHOUT ROWID""",
]
FILE_SET_ASIDE_DOWN = ("DROP TABLE file_set_asides",)
FILE_SET_ASIDE_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM file_set_asides)"


# A release (including a lapse observed by a writer) changes the carrier
# and the tag counts together. The ordinary message keeps its attachment.
FILE_CARRIER_UNHELD = ("NOT EXISTS (SELECT 1 FROM message_edit_sessions h WHERE h.message_id=m.id "
                       "AND h.state='open' AND h.released_ms IS NULL)")
FILE_CARRIER_VISIBLE = VISIBLE + " AND " + FILE_CARRIER_UNHELD
FILE_AVAILABLE = (
    "i.state='ready' AND NOT EXISTS (SELECT 1 FROM attachment_removals r WHERE r.media_id=i.id)"
)
FILE_ON_SHELF = (
    "NOT EXISTS (SELECT 1 FROM file_set_asides hidden WHERE hidden.topic_id=s.topic_id"
    " AND hidden.media_id=s.media_id AND hidden.message_id=s.message_id)"
)
FILE_MARK_PREVIEW = 2
TOPIC_FILE_WINDOW = 1000


def add_image_file_marks(items, marks_by_topic, remaining):
    """Spend optional mark bytes only after every image descriptor is in the answer."""
    marks = [marks_by_topic[item["topic_id"]].get(item["attachment"]["id"], []) for item in items]

    def cost(fields):
        # Replacing the outside braces with a separator adds this many bytes
        # to the existing, nonempty descriptor object.
        return len(_json(fields).encode("utf-8")) - 1

    if sum(cost({"tags": tags}) for tags in marks) <= remaining:
        for item, tags in zip(items, marks):
            item["tags"] = tags
        return

    for index, (item, tags) in enumerate(zip(items, marks)):
        budget = remaining // (len(items) - index)
        fields = {"tags": tags[:FILE_MARK_PREVIEW]}
        if len(tags) > FILE_MARK_PREVIEW:
            fields["tag_count"] = len(tags)
        if cost(fields) > budget and tags:
            fields = {"tag_count": len(tags)}
        added = cost(fields)
        if added <= budget:
            item.update(fields)
            remaining -= added


def visible_file_carrier(db, actor, topic, media):
    scope = "AND s.topic_id=:topic " if topic is not None else ""
    return db.execute(
        "SELECT m.seq,m.id FROM message_file_carriers s "
        "CROSS JOIN messages m ON m.id=s.message_id AND m.topic_id=s.topic_id "
        "JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
        "JOIN media_intents i ON i.id=s.media_id "
        "WHERE s.media_id=:media " + scope + "AND " + READABLE + " AND "
        + FILE_CARRIER_VISIBLE + " AND " + FILE_AVAILABLE + " LIMIT 1",
        dict(media=media, topic=topic, actor=actor),
    ).fetchone()


def file_carrier_pairs(db, actor, pairs, *, on_shelf=False):
    """Check just the attachment/message pairs in an already bounded read."""
    if not pairs:
        return set()
    rows = db.execute(
        "SELECT m.id,i.id FROM json_each(:pairs) a CROSS JOIN messages m ON m.id=json_extract(a.value,'$[0]') "
        "JOIN media_intents i ON i.id=json_extract(a.value,'$[1]') "
        "JOIN message_file_carriers s ON s.media_id=i.id AND s.topic_id=m.topic_id AND s.message_id=m.id "
        "WHERE " + FILE_CARRIER_VISIBLE + " AND " + FILE_AVAILABLE
        + (" AND " + FILE_ON_SHELF if on_shelf else ""),
        dict(pairs=json.dumps(pairs), actor=actor),
    )
    return {tuple(row) for row in rows}


def file_marks(db, actor, topic, media_ids):
    if not media_ids:
        return {}
    marks = {}
    for target, key, name, revision in db.execute(
        "SELECT g.target_id,g.name_key,n.name,g.revision FROM json_each(?) a "
        "CROSS JOIN resource_tags g INDEXED BY resource_file_marks ON g.target_id=a.value "
        "JOIN tag_names n USING(actor_id,workspace_id,name_key) "
        "WHERE g.target_kind='file' AND g.state='applied' AND g.topic_id=? AND g.actor_id=? "
        "ORDER BY g.name_key",
        (json.dumps(sorted(set(media_ids))), topic, actor),
    ):
        marks.setdefault(target, []).append(dict(key=key, name=name, tag_revision=revision))
    return marks


def file_cursor(value, *, message_boundary=False):
    if value is None:
        return None, None
    if (not isinstance(value, list) or len(value) != 2 or type(value[0]) is not int
            or not 0 < value[0] < 2**63):
        raise Refusal("INVALID_ARGUMENT", "Invalid Files cursor")
    if message_boundary and value[1] is None:
        return value[0], None
    return value[0], _identifier(value[1], "media_id")


def file_item(topic_id, row, attachment, tags):
    return {"attachment": attachment, "tags": tags,
            "download": not attachment.get("inline") and attachment.get("content_type") != "application/pdf",
            "source_ref": {"kind": "message", "id": row["id"]},
            "topic_id": topic_id, "author_id": row["author_id"], "sent_ms": row["sent_ms"]}


class FileTags:
    def _command_file_set_aside(self, db, actor, envelope):
        return self._write_file_set_aside(db, actor, envelope, restore=False)

    def _command_file_restore(self, db, actor, envelope):
        return self._write_file_set_aside(db, actor, envelope, restore=True)

    def _write_file_set_aside(self, db, actor, envelope, *, restore):
        target, args = envelope["target"], envelope["args"]
        restore_fields = {"set_aside_actor_id", "set_aside_operation_id"}
        if (set(target) != {"topic_id", "media_id", "message_id"}
                or set(args) != (restore_fields if restore else set())):
            raise Refusal("INVALID_ARGUMENT", "Name the file and its carrier, with the set-aside receipt for Undo")
        if restore:
            for field in restore_fields:
                _identifier(args[field], field)
        topic = self._topic(db, actor, target["topic_id"])
        self._refuse_if_closed(db, actor, topic["workspace_id"])
        values = dict(actor=actor, topic=topic["id"], media=_identifier(target["media_id"], "media_id"),
                      message=_identifier(target["message_id"], "message_id"))
        carrier = db.execute(
            "SELECT m.author_id,m.private_to,h.actor_id,h.operation_id,h.set_aside_at_ms"
            " FROM message_file_carriers s CROSS JOIN messages m ON m.id=s.message_id"
            " JOIN media_intents i ON i.id=s.media_id"
            " LEFT JOIN file_set_asides h ON h.topic_id=s.topic_id AND h.media_id=s.media_id"
            " AND h.message_id=s.message_id"
            " WHERE s.topic_id=:topic AND s.media_id=:media AND s.message_id=:message AND "
            + FILE_CARRIER_VISIBLE + ("" if restore else " AND " + FILE_AVAILABLE),
            values,
        ).fetchone()
        if carrier is None:
            raise Refusal("FORBIDDEN", "No readable file on this message in this topic")
        mark = None
        if carrier["actor_id"] is not None:
            mark = {field: carrier[field] for field in ("actor_id", "operation_id", "set_aside_at_ms")}

        changed = False
        if restore and mark is not None:
            if (mark["actor_id"], mark["operation_id"]) != (args["set_aside_actor_id"], args["set_aside_operation_id"]):
                raise Refusal("REVISION_CONFLICT", "The file was set aside again. Review the current mark before restoring it.")
            db.execute("DELETE FROM file_set_asides WHERE topic_id=:topic AND media_id=:media AND message_id=:message",
                       values)
            mark, changed = None, True
        if not restore and mark is None:
            mark = dict(actor_id=actor, operation_id=envelope["operation_id"], set_aside_at_ms=_now_ms())
            db.execute("INSERT INTO file_set_asides(topic_id,media_id,message_id,actor_id,set_aside_at_ms,operation_id)"
                       " VALUES (:topic,:media,:message,:actor_id,:set_aside_at_ms,:operation_id)",
                       dict(values, **mark))
            changed = True
        if changed:
            self._announce_file_carriers(db, [(topic["id"], carrier["author_id"], carrier["private_to"])],
                                         tagged_media=values["media"])
        return dict(target, set_aside=mark, changed=changed), []

    def _view_topic_files(self, db, actor, args):
        topic_id = self._topic(db, actor, args.get("topic_id"))["id"]
        before_seq, before_media = file_cursor(args.get("cursor"), message_boundary=True)
        limit = min(50, _page_size(dict(args, limit=args.get("limit", 24))))

        # Only visible messages can affect the first-page total and the
        # continuation. The window ends even if none of them carries a file.
        upper_seq = (1 << 63) - 1 if before_seq is None else before_seq - (before_media is None)
        params = dict(actor=actor, topic=topic_id, upper=upper_seq, window=TOPIC_FILE_WINDOW)
        messages = db.execute(
            "SELECT m.id,m.seq,m.author_id,m.sent_ms,m.attachments FROM messages m INDEXED BY topic_messages"
            " WHERE m.topic_id=:topic AND m.seq<=:upper AND " + FILE_CARRIER_VISIBLE
            + " ORDER BY m.seq DESC LIMIT :window",
            params,
        ).fetchall()
        has_older = len(messages) == TOPIC_FILE_WINDOW and db.execute(
            "SELECT 1 FROM messages m INDEXED BY topic_messages WHERE m.topic_id=:topic AND m.seq<:oldest AND "
            + FILE_CARRIER_VISIBLE + " LIMIT 1",
            dict(params, oldest=messages[-1]["seq"]),
        ).fetchone() is not None
        carriers = [(message, attachment) for message in messages if message["attachments"] != "[]"
                    for attachment in sorted(json.loads(message["attachments"]), key=lambda a: a["id"], reverse=True)]
        visible = file_carrier_pairs(db, actor, [(message["id"], a["id"]) for message, a in carriers],
                                     on_shelf=True)
        seen = set()
        rows = []
        for message, attachment in carriers:
            media = attachment["id"]
            if media in seen or (message["id"], media) not in visible:
                continue
            seen.add(media)
            if before_media is None or (message["seq"], media) < (before_seq, before_media):
                rows.append((message, attachment))
                if before_seq is not None and len(rows) > limit:
                    break

        marks = file_marks(db, actor, topic_id, [attachment["id"] for _, attachment in rows[:limit]])
        answer = dict(instance_id=self.instance_id, topic_id=topic_id)
        if before_seq is None:
            answer["total_at_least" if has_older else "total"] = len(rows)

        def project(row):
            message, attachment = row
            media = attachment["id"]
            return dict(file_item(topic_id, message, attachment, marks.get(media, [])),
                        cursor=[message["seq"], media])

        result = _bounded_page(answer, rows, limit, project, "cursor")
        if result["next_cursor"] is None and has_older:
            result["next_cursor"] = [messages[-1]["seq"], None]
        return result

    def _view_topic_files_by_tag(self, db, actor, args):
        self._tag_reader(db, actor)
        topic = self._topic(db, actor, args.get("topic_id"))
        _, tag = _tag_name(args.get("name"))
        before_seq, before_media = file_cursor(args.get("cursor"))
        limit = min(50, _page_size(dict(args, limit=args.get("limit", 24))))
        rows = db.execute(
            "WITH carriers AS MATERIALIZED ("
            " SELECT g.target_id AS media_id,(SELECT m.seq FROM message_file_carriers s "
            " CROSS JOIN messages m ON m.id=s.message_id"
            " WHERE s.media_id=g.target_id AND s.topic_id=:topic AND m.topic_id=s.topic_id AND "
            + FILE_CARRIER_VISIBLE + " AND " + FILE_ON_SHELF + " ORDER BY m.seq DESC LIMIT 1) AS seq"
            " FROM resource_tags g INDEXED BY resource_tags_shown"
            " CROSS JOIN media_intents i ON i.id=g.target_id"
            " WHERE g.actor_id=:actor AND g.workspace_id=:workspace AND g.topic_id=:topic"
            " AND g.name_key=:tag AND g.target_kind='file' AND g.state='applied' AND " + FILE_AVAILABLE + "),"
            " page AS MATERIALIZED (SELECT media_id,seq FROM carriers WHERE seq IS NOT NULL"
            " AND (:before IS NULL OR (seq,media_id)<(:before,:media)) ORDER BY seq DESC,media_id DESC LIMIT :limit)"
            " SELECT p.media_id,p.seq,m.id,m.author_id,m.sent_ms,a.value AS attachment,"
            " (SELECT count(*) FROM carriers WHERE seq IS NOT NULL) AS total"
            " FROM page p CROSS JOIN messages m ON m.seq=p.seq"
            " CROSS JOIN json_each(m.attachments) a WHERE json_extract(a.value,'$.id')=p.media_id"
            " GROUP BY p.seq,p.media_id ORDER BY p.seq DESC,p.media_id DESC",
            dict(actor=actor, workspace=topic["workspace_id"], topic=topic["id"], tag=tag,
                 before=before_seq, media=before_media, limit=limit + 1),
        ).fetchall()
        marks = file_marks(db, actor, topic["id"], [row["media_id"] for row in rows])

        def project(row):
            attachment = json.loads(row["attachment"])
            item = file_item(topic["id"], row, attachment, marks.get(row["media_id"], []))
            return dict(item, cursor=[row["seq"], row["media_id"]])

        answer = {"instance_id": self.instance_id, "topic_id": topic["id"], "key": tag}
        if before_seq is None:
            answer["total"] = rows[0]["total"] if rows else 0
        answer = _bounded_page(answer, rows, limit, project, "cursor")
        for item in answer["items"]:
            del item["cursor"]
        return answer

    def _tag_file(self, db, actor, topic_id, media_id):
        topic = self._topic(db, actor, topic_id)
        carrier = visible_file_carrier(db, actor, topic_id, _identifier(media_id, "media_id"))
        if carrier is None:
            raise Refusal("FORBIDDEN", "No readable file in this topic")
        return carrier, topic

    def _command_file_tag(self, db, actor, envelope):
        target = envelope["target"]
        carrier, topic = self._tag_file(db, actor, target["topic_id"], target["media_id"])
        return set_resource_tag(
            self, db, actor, envelope, kind="file", target_id=target["media_id"], workspace=topic["workspace_id"],
            topic=topic["id"], seq=carrier["seq"], event="file_tags",
            limit_words="A file holds up to 20 tags in a topic. Remove one to add another.",
        )

    def _settle_file_tags(self, db, predicate, params, *, removed=False):
        rows = db.execute(
            "SELECT * FROM resource_tags WHERE target_kind='file' AND state!='cleared' AND " + predicate, params,
        ).fetchall()
        now = _now_ms()
        eligibility, touched = {}, set()
        for row in rows:
            actor, topic, media = row["actor_id"], row["file_topic_id"], row["target_id"]
            target = (actor, topic, media)
            if target not in eligibility:
                eligibility[target] = not removed and visible_file_carrier(db, actor, topic, media) is not None
            if settle_resource_tag(db, row, "applied" if eligibility[target] else "resting", now):
                touched.add((actor, topic))
        if touched:
            version = _act_version(db)
            for actor, topic in sorted(touched):
                self._change(db, "actor", actor, "file_tags", topic, version)

    def _refresh_file_tags(self, db, media_ids, *, topics=None, removed=False):
        if not media_ids:
            return
        params = (json.dumps(sorted(set(media_ids))),)
        predicate = "target_id IN (SELECT value FROM json_each(?))"
        if topics is not None:
            predicate += " AND file_topic_id IN (SELECT value FROM json_each(?))"
            params += (json.dumps(list(topics)),)
        self._settle_file_tags(db, predicate, params, removed=removed)

    def _refresh_files_on_messages(self, db, message_ids, topics=None):
        rows = db.execute(
            "SELECT json_extract(a.value,'$.id') AS media_id,m.topic_id "
            "FROM json_each(?) selected CROSS JOIN messages m ON m.id=selected.value "
            "CROSS JOIN json_each(m.attachments) a", (json.dumps(list(message_ids)),),
        ).fetchall()
        self._refresh_file_tags(db, [row["media_id"] for row in rows],
                                topics=topics if topics is not None else {row["topic_id"] for row in rows})

    def _announce_file_carriers(self, db, messages, *, tagged_media=None):
        touched = {}
        for topic, author, recipient in messages:
            if recipient is None:
                readers = db.execute(
                    "SELECT a.id FROM ("
                    "SELECT w.owner_id AS id FROM topics t JOIN workspaces w ON w.id=t.workspace_id WHERE t.id=:topic "
                    "UNION SELECT creator_id FROM topics WHERE id=:topic "
                    "UNION SELECT m.actor_id FROM topics t JOIN workspace_members m ON m.workspace_id=t.workspace_id "
                    "WHERE t.id=:topic UNION SELECT actor_id FROM topic_participants WHERE topic_id=:topic AND active=1"
                    ") r CROSS JOIN actors a ON r.id=a.id WHERE a.kind='human'", {"topic": topic},
                )
            else:
                readers = db.execute(
                    "SELECT a.id FROM actors a JOIN topics t ON t.id=:topic JOIN workspaces w ON w.id=t.workspace_id "
                    "WHERE a.id IN (:author,:recipient) AND a.kind='human' AND " + READABLE.replace(":actor", "a.id"),
                    dict(topic=topic, author=author, recipient=recipient),
                )
            tagged = set()
            if tagged_media is not None:
                # The tag event also refreshes the reader's tag counts.
                tagged = {row[0] for row in db.execute(
                    "SELECT actor_id FROM resource_tags WHERE target_kind='file' AND target_id=?"
                    " AND file_topic_id=? AND state!='cleared' AND state='applied'",
                    (tagged_media, topic),
                )}
            for actor, in readers:
                touched[actor, topic] = "file_tags" if actor in tagged else "file_carriers"
        if touched:
            version = _act_version(db)
            for (actor, topic), event in sorted(touched.items()):
                self._change(db, "actor", actor, event, topic, version)

    def _announce_message_files(self, db, message_ids, *, from_topic=None):
        # A hold changes eligibility even though the carrier is held by the
        # time this runs. A private move only changes the visible inventory.
        moved = " AND m.private_to IS NOT NULL AND " + FILE_CARRIER_UNHELD if from_topic is not None else ""
        messages = db.execute(
            "SELECT DISTINCT m.topic_id,m.author_id,m.private_to FROM json_each(?) selected "
            "CROSS JOIN messages m ON m.id=selected.value WHERE " + NOT_UNSENT + moved +
            " AND EXISTS (SELECT 1 FROM json_each(m.attachments) a "
            "JOIN media_intents i ON i.id=json_extract(a.value,'$.id') "
            "JOIN message_file_carriers s ON s.media_id=i.id AND s.topic_id=m.topic_id AND s.message_id=m.id "
            "WHERE " + FILE_AVAILABLE + ")", (json.dumps(message_ids),),
        ).fetchall()
        if from_topic is not None:
            messages += [(from_topic, author, recipient) for _, author, recipient in messages]
        self._announce_file_carriers(db, messages)

    def _announce_removed_files(self, db, ids):
        self._announce_file_carriers(db, db.execute(
            "SELECT DISTINCT m.topic_id,CASE WHEN m.private_to IS NOT NULL THEN m.author_id END,m.private_to "
            "FROM json_each(?) a "
            "CROSS JOIN message_file_carriers s ON s.media_id=a.value CROSS JOIN messages m ON m.id=s.message_id "
            "WHERE NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id AND r.kind='unsent')",
            (json.dumps(ids),),
        ))

    def _refresh_file_tag_access(self, db, actor, *, workspace=None, topic=None):
        if self._actor_kind(db, actor) != "human":
            return
        if workspace is not None:
            self._settle_file_tags(db, "actor_id=? AND workspace_id=?", (actor, workspace))
        else:
            workspace = db.execute("SELECT workspace_id FROM topics WHERE id=?", (topic,)).fetchone()[0]
            self._settle_file_tags(db, "actor_id=? AND workspace_id=? AND topic_id=?", (actor, workspace, topic))
