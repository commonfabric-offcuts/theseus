from __future__ import annotations

import json

from . import image_dimensions
from .contract import READABLE, Refusal, _bounded_page, _identifier, _page_size
from .delivery import _now_ms
from .dossier_tags import _act_version
from .resource_tags import settle_resource_tag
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


# A release (including a lapse observed by a writer) changes the carrier
# and the tag counts together. The ordinary message keeps its attachment.
FILE_CARRIER_UNHELD = ("NOT EXISTS (SELECT 1 FROM message_edit_sessions h WHERE h.message_id=m.id "
                       "AND h.state='open' AND h.released_ms IS NULL)")
FILE_CARRIER_VISIBLE = VISIBLE + " AND " + FILE_CARRIER_UNHELD
FILE_AVAILABLE = (
    "i.state='ready' AND NOT EXISTS (SELECT 1 FROM attachment_removals r WHERE r.media_id=i.id)"
)
TOPIC_FILE_WINDOW = 1000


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


def file_carrier_pairs(db, actor, pairs):
    """Check just the attachment/message pairs in an already bounded read."""
    if not pairs:
        return set()
    rows = db.execute(
        "SELECT m.id,i.id FROM json_each(:pairs) a CROSS JOIN messages m ON m.id=json_extract(a.value,'$[0]') "
        "JOIN media_intents i ON i.id=json_extract(a.value,'$[1]') "
        "JOIN message_file_carriers s ON s.media_id=i.id AND s.topic_id=m.topic_id AND s.message_id=m.id "
        "WHERE " + FILE_CARRIER_VISIBLE + " AND " + FILE_AVAILABLE,
        dict(pairs=json.dumps(pairs), actor=actor),
    )
    return {tuple(row) for row in rows}


def file_cursor(value):
    if value is None:
        return None, None
    if (not isinstance(value, list) or len(value) != 2 or type(value[0]) is not int
            or not 0 < value[0] < 2**63):
        raise Refusal("INVALID_ARGUMENT", "Invalid Files cursor")
    if value[1] is None:
        return value[0], None
    return value[0], _identifier(value[1], "media_id")


def file_item(topic_id, row, attachment):
    return {"attachment": attachment,
            "download": not attachment.get("inline") and attachment.get("content_type") != "application/pdf",
            "source_ref": {"kind": "message", "id": row["id"]},
            "topic_id": topic_id, "author_id": row["author_id"], "sent_ms": row["sent_ms"]}


class FileTags:
    def _view_topic_files(self, db, actor, args):
        topic_id = self._topic(db, actor, args.get("topic_id"))["id"]
        before_seq, before_media = file_cursor(args.get("cursor"))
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
        visible = file_carrier_pairs(db, actor, [(message["id"], a["id"]) for message, a in carriers])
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

        answer = dict(instance_id=self.instance_id, topic_id=topic_id)
        if before_seq is None:
            answer["total_at_least" if has_older else "total"] = len(rows)

        def project(row):
            message, attachment = row
            media = attachment["id"]
            return dict(file_item(topic_id, message, attachment),
                        cursor=[message["seq"], media])

        def pack(page):
            # Include the window's continuation in the byte budget, even when
            # all files in the window fit or the window has no files.
            if page["next_cursor"] is None and has_older:
                page["next_cursor"] = [messages[-1]["seq"], None]
            return page

        image_dimensions.project(db, (a for _, a in rows[:limit]))
        return _bounded_page(answer, rows, limit, project, "cursor", pack=pack)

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

    def _announce_file_carriers(self, db, messages):
        touched = set()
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
            touched.update((actor, topic) for (actor,) in readers)
        if touched:
            version = _act_version(db)
            for actor, topic in sorted(touched):
                self._change(db, "actor", actor, "file_carriers", topic, version)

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
