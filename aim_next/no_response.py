from __future__ import annotations

"""Quiet closure of one person's plain Ask. Only the generating operation is proof."""

import json

from .message_edit import withheld
from .outcome_asks import record_ask
from .reactions import answered_since, answered_yes, reaction_row
from .stale_asks import ask_actions_available


def plain_ask(db, ask, member):
    return (ask["intent"] == "ask" and ask["private_to"] is None and not ask["go_ahead"]
            and member != ask["author_id"] and member in json.loads(ask["addressees"])
            and db.execute("SELECT 1 FROM actors WHERE id=? AND kind='human' AND NOT EXISTS "
                           "(SELECT 1 FROM ask_cover_links WHERE ask_id=? AND actor_id=?)",
                           (ask["author_id"], ask["id"], member)).fetchone() is not None)


def close_fields(db, reader, ask, topic):
    """Caller has established that this exact public Ask still waits on the reader."""
    if (withheld(ask["id"]) or not plain_ask(db, ask, reader)
            or not ask_actions_available(db, reader, ask["topic_id"])
            or record_ask(db, ask["id"], topic["workspace_id"], topic["id"])):
        return {}
    # A list in another tab may never see the reply's removal event. Its read
    # must distinguish a reopened wait from an old page predating the close.
    previous = db.execute(
        "SELECT json_extract(o.outcome,'$.result.reply_commit_seq') FROM messages m INDEXED BY message_reply_links "
        "CROSS JOIN operations o ON o.actor_id=m.author_id AND o.id=m.operation_id "
        "WHERE m.reply_to=? AND m.author_id=? AND o.kind='message.no_response' "
        "AND EXISTS (SELECT 1 FROM message_removals WHERE message_id=m.id) ORDER BY m.seq DESC LIMIT 1",
        (ask["id"], reader)).fetchone()
    fields = {"can_close_no_response": True}
    if previous:
        fields["no_response_retracted_through"] = previous[0]
    return fields


_CLOSINGS = (
    "SELECT m.id AS reply_id,m.author_id AS by,m.sent_ms AS at_ms "
    "FROM messages m INDEXED BY message_reply_links "
    "CROSS JOIN operations o ON o.actor_id=m.author_id AND o.id=m.operation_id "
    "WHERE m.reply_to={source} AND m.private_to IS NULL AND o.kind='message.no_response' "
    "AND NOT EXISTS (SELECT 1 FROM message_removals WHERE message_id=m.id) "
)
CLOSINGS = _CLOSINGS.format(source="?")
UNCHANGED = CLOSINGS + (
    "AND m.topic_id=? "
    "AND NOT EXISTS (SELECT 1 FROM message_revisions WHERE message_id=m.id AND revision>1) "
)


def closed_cover_ids(db, member, messages):
    """The same operation evidence as cover_closed for one reader's linked prompts."""
    return {mid for mid, in db.execute(
        "SELECT s.value FROM json_each(:links) s WHERE EXISTS (" +
        _CLOSINGS.format(source="s.value") + "AND m.author_id=:actor)",
        {"links": json.dumps(sorted(messages)), "actor": member})}


def cover_closed(db, message_id, member):
    # An edit blocks retraction, but the edited reply still answers its parent.
    return db.execute(CLOSINGS + "AND m.author_id=? LIMIT 1", (message_id, member)).fetchone() is not None


def generated(db, ask, member, reply_id):
    return db.execute(UNCHANGED + "AND m.author_id=? AND m.id=?",
                      (ask["id"], ask["topic_id"], member, reply_id)).fetchone() is not None


def closed_fields(db, reader, ask, topic, waiting, *, only=None):
    members = set(json.loads(ask["addressees"])) - set(waiting) - {ask["author_id"]}
    if only is not None:
        members.intersection_update({only})
    if (not members or ask["go_ahead"] or reader != ask["author_id"] and reader not in members
            or withheld(ask["id"]) or not ask_actions_available(db, reader, ask["topic_id"])
            or record_ask(db, ask["id"], topic["workspace_id"], topic["id"])):
        return {}
    entries = []
    for row in db.execute(UNCHANGED + "ORDER BY m.seq DESC", (ask["id"], ask["topic_id"])):
        member, reply_id = row["by"], row["reply_id"]
        if member not in members or reader not in (member, ask["author_id"]) or withheld(reply_id):
            continue
        can_reopen = (not db.execute("SELECT 1 FROM message_edit_sessions WHERE message_id=? AND state='open'",
                                     (reply_id,)).fetchone()
                      and not answered_yes(reaction_row(db, member, ask["id"], "thumb"))
                      and not answered_since(db, topic, member, ask, excluding=reply_id))
        entries.append(dict(row, can_reopen=can_reopen))
    if not entries:
        return {}
    latest = dict(entries[0])
    fields = dict(can_reopen=latest.pop("can_reopen"), no_response=latest)
    if len(entries) > 1:
        fields["no_responses"] = entries
    return fields


def cover_action(db, actor, message_id, *, closed_by=None):
    """A hand-written wait can point directly to a person's public Ask."""
    from .blocking import ASK_COLUMNS, ask_waits
    from .message_edit import revision
    ask = db.execute("SELECT " + ASK_COLUMNS + "," + revision() + " AS revision,t.kind,t.workspace_id "
                     "FROM messages m JOIN topics t ON t.id=m.topic_id "
                     "WHERE m.id=? AND m.intent='ask' AND m.private_to IS NULL "
                     "AND NOT EXISTS (SELECT 1 FROM message_removals WHERE message_id=m.id) "
                     "AND NOT EXISTS (SELECT 1 FROM message_withdrawals WHERE message_id=m.id) "
                     "AND NOT EXISTS (SELECT 1 FROM question_closures WHERE message_id=m.id)",
                     (message_id,)).fetchone()
    if ask:
        topic = dict(id=ask["topic_id"], kind=ask["kind"], workspace_id=ask["workspace_id"])
        if closed_by:
            fields = closed_fields(db, actor, ask, topic, (), only=closed_by)
            if fields:
                return dict(fields["no_response"], ask_id=message_id, can_reopen=fields["can_reopen"])
        elif ask_waits(db, topic, ask, actor):
            fields = close_fields(db, actor, ask, topic)
            if fields:
                return dict(fields, ask_id=message_id, actor_id=actor, ask_seq=ask["seq"], revision=ask["revision"])
    return {}
