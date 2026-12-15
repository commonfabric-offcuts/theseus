from __future__ import annotations

import json

from .contract import _prefix
from .invite import name_key
from .message_edit import words


IMAGE_TYPES = ("image/png", "image/jpeg", "image/gif", "image/webp")
NAME_BYTES = 160


def sender_name(raw):
    name, truncated = _prefix(raw, NAME_BYTES)
    return name.strip() + ("…" if truncated else "")


def first_name(name):
    parts = (name or "").split(maxsplit=1)
    return parts[0] if parts else ""


def sender_label(actor, name, members):
    name = name or actor
    given = first_name(name)
    key = name_key(given)
    return name if any(other != actor and name_key(first_name(label)) == key
                       for other, label in members.items()) else given


def title_fields(actor, sent_ms, attachments, sender):
    if not attachments:
        return {}
    file = next((item for item in attachments if item.get("content_type") not in IMAGE_TYPES), None)
    if file is not None:
        return {"attachment_name": file.get("name") or "A file"}
    return {"title_from": {
        "author_id": actor, "sender": sender(), "sent_ms": sent_ms, "pictures": len(attachments),
    }}


def wordless_sql(alias="m"):
    # Only inspect full words when there is an attachment. In particular, a
    # bounded opening excerpt may end in whitespace before the writer's text.
    whitespace = "char(9,10,11,12,13,28,29,30,31,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288)"
    return ("CASE WHEN " + alias + ".attachments <> '[]' THEN trim("
            + words(alias, plain=True) + "," + whitespace + ")='' ELSE 0 END")


class AttachmentTitles:
    """Project the wordless attachment titles of already-admitted messages."""

    def __init__(self, db, groups):
        self.db = db
        self.members = {}
        self.names = {}
        ids = {item["id"] for attachments in groups for item in attachments if "id" in item}
        self.removed = {row[0] for row in db.execute(
            "SELECT removal.media_id FROM json_each(?) requested"
            " CROSS JOIN attachment_removals removal ON removal.media_id=requested.value",
            (json.dumps(sorted(ids)),))} if ids else set()

    def sender(self, workspace, actor):
        if workspace not in self.members:
            names = {member: sender_name(raw) for member, raw in self.db.execute(
                "SELECT a.id,substr(CAST(a.name AS BLOB),1,?) FROM workspace_members member"
                " CROSS JOIN actors a ON a.id=member.actor_id WHERE member.workspace_id=?",
                (NAME_BYTES + 1, workspace))}
            self.members[workspace] = names
            self.names.update(names)
        names = self.members[workspace]
        if actor not in self.names:
            raw = self.db.execute("SELECT substr(CAST(name AS BLOB),1,?) FROM actors WHERE id=?",
                                  (NAME_BYTES + 1, actor)).fetchone()[0]
            self.names[actor] = sender_name(raw)
        return sender_label(actor, self.names[actor], names)

    def fields(self, workspace, actor, sent_ms, attachments):
        return title_fields(actor, sent_ms, self.available(attachments), lambda: self.sender(workspace, actor))

    def available(self, attachments):
        return [item for item in attachments if item.get("id") not in self.removed]
