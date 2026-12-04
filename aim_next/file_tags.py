from __future__ import annotations

import json

from .contract import READABLE, Refusal, _identifier
from .delivery import _now_ms
from .dossier_tags import _act_version
from .resource_tags import set_resource_tag, settle_resource_tag
from .whispers import VISIBLE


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
FILE_CARRIER_VISIBLE = VISIBLE + (
    " AND NOT EXISTS (SELECT 1 FROM message_edit_sessions h WHERE h.message_id=m.id "
    "AND h.state='open' AND h.released_ms IS NULL)"
)
FILE_AVAILABLE = (
    "i.state='ready' AND NOT EXISTS (SELECT 1 FROM attachment_removals r WHERE r.media_id=i.id)"
)


def visible_file_carrier(db, actor, topic, media):
    return db.execute(
        "SELECT m.seq FROM message_file_carriers s "
        "CROSS JOIN messages m ON m.id=s.message_id "
        "JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
        "JOIN media_intents i ON i.id=s.media_id "
        "WHERE s.media_id=:media AND s.topic_id=:topic AND m.topic_id=:topic AND "
        + READABLE + " AND " + FILE_CARRIER_VISIBLE + " AND " + FILE_AVAILABLE + " LIMIT 1",
        dict(media=media, topic=topic, actor=actor),
    ).fetchone()


class FileTags:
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

    def _refresh_file_tag_access(self, db, actor, *, workspace=None, topic=None):
        if self._actor_kind(db, actor) != "human":
            return
        if workspace is not None:
            self._settle_file_tags(db, "actor_id=? AND workspace_id=?", (actor, workspace))
        else:
            workspace = db.execute("SELECT workspace_id FROM topics WHERE id=?", (topic,)).fetchone()[0]
            self._settle_file_tags(db, "actor_id=? AND workspace_id=? AND topic_id=?", (actor, workspace, topic))
