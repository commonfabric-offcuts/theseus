"""Reader-visible context for the message that asked for a choice."""

import json

from . import reply_passages
from .contract import READABLE
from .message_edit import revision, withheld, words
from .removal import ACTIVE
from .whispers import VISIBLE


_CHOICE_CONTEXT_CHARS = 8192


def choice_context(db, actor, message_id, *, ask=False):
    if withheld(message_id):
        return None
    source = db.execute(
        "SELECT " + words(chars=_CHOICE_CONTEXT_CHARS + 1) + " AS body," + revision() + " AS revision,m.addressees,"
        "json_extract(o.outcome,'$.result.reply_basis') AS basis "
        "FROM messages m JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
        "LEFT JOIN operations o ON o.actor_id=m.author_id AND o.id=m.operation_id "
        "WHERE m.id=:id AND m.private_to IS NULL AND (NOT :ask OR m.intent='ask') AND "
        + READABLE + " AND " + VISIBLE + " AND " + ACTIVE +
        " AND NOT EXISTS (SELECT 1 FROM message_withdrawals WHERE message_id=m.id)",
        {"id": message_id, "actor": actor, "ask": ask},
    ).fetchone()
    if source is None or (ask and actor not in json.loads(source["addressees"])):
        return None
    body = source["body"]
    truncated = len(body) > _CHOICE_CONTEXT_CHARS
    body = body[:_CHOICE_CONTEXT_CHARS]
    if source["basis"]:
        prefix = reply_passages.prefix(json.loads(source["basis"]))
        if prefix.startswith(body) and truncated:
            body = ""
        else:
            body = body.removeprefix(prefix)
    return {"body": body, "revision": source["revision"], "truncated": truncated}
