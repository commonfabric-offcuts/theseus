"""What one page of a topic's messages says of how the reader stands with each.

Two facts per message, both read for the page's own messages only, through
indexes keyed by message, so a page never reads the topic's history:

- `unread`: the message waits in one of the reader's unread groups (the
  topic's subscription group while they take part in it, or their direct
  group: `SUBSCRIBED` and `ADDRESSED`), as the counts and the New line read it. Marks are the page's own
  (`marks`), so they are not folded in here.
- `replied`: the reader's newest reply to the message, `{id, sent_ms}`, or
  null. A reply is always in its parent's topic and the reader always sees
  their own messages, whispers included, so it never names a message the
  reader cannot read.

`yours` says what the reader has written privately on each message (item 127),
from their own rows only, keyed by the message as a source:

- `note`: the reader's private note on the message holds words.
- `reply`: the reader has a reply from the message that is not sent: a saved
  reply holding words or an image, or the newest reply they prepared from it
  while its send has not been accepted (preparing empties the draft, so a
  send refused after it would otherwise leave the reply unsent and unmarked).
  A send is accepted when it made its message, which carries the send's
  operation id; a reply prepared again from a refused one and accepted
  answers for it.
- `version`: grows with every save of either, every preparation and every
  accepted send (writing_version), so a page keeps the newer of two reads.
"""
from __future__ import annotations

import json

from .contract import _json
from .delegation import SUBMISSION_AUTHOR


# What is unread for a reader is one rule (docs/attention.md, "In the browser"; item 613): a delivery pending in one
# of their groups that is active, or a mark (marks.MARKED). The groups are the subscription group of a topic they take
# part in, which their leaving deactivates, and their one direct group. Each is read with delivery_groups g and the
# reader for its ?. The counts (Delivery._unread), the oldest unread message a count leads to (Delivery._oldest_unread)
# and a page's unread cards (unread_groups below) all read them, so a count above nought always leads to a message the
# reader's pages of the topic hold, and nothing the reader cannot reach is counted.
SUBSCRIBED = "g.recipient_id=? AND g.kind='subscription' AND g.active=1"
ADDRESSED = "g.recipient_id=? AND g.kind='direct' AND g.topic_id='' AND g.participant_epoch=0 AND g.active=1"


def unread_groups(db, actor, topic_id):
    """The groups whose pending deliveries are unread for actor in one topic, by the counts' own rule."""
    return [row[0] for row in db.execute(
        "SELECT g.id FROM delivery_groups g INDEXED BY sqlite_autoindex_delivery_groups_1 WHERE " + SUBSCRIBED + " AND g.topic_id=? "
        "UNION ALL SELECT g.id FROM delivery_groups g INDEXED BY sqlite_autoindex_delivery_groups_1 WHERE " + ADDRESSED,
        (actor, topic_id, actor))]


def reading_fields(db, actor, groups, items):
    """Add `unread` and `replied` to every item of one page."""
    ids = [item["id"] for item in items]
    unread, replied = set(), {}
    if ids:
        marks = ",".join("?" * len(ids))
        if groups:
            unread = {row[0] for row in db.execute(
                "SELECT message_id FROM deliveries WHERE recipient_id=? AND state='pending' AND message_id IN (%s) AND group_id IN (%s)"
                % (marks, ",".join("?" * len(groups))), [actor] + ids + groups)}
        for row in db.execute("SELECT reply_to,id,sent_ms FROM messages m INDEXED BY message_reply_links "
                              "WHERE reply_to IN (%s) AND author_id=? AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id) ORDER BY seq" % marks, ids + [actor]):
            replied[row["reply_to"]] = {"id": row["id"], "sent_ms": row["sent_ms"]}
    for item in items:
        item["unread"] = item["id"] in unread and item["author_id"] != actor
        item["replied"] = replied.get(item["id"])


def message_key(message_id):
    """A message's key as a source of private writing (drafts._source_key)."""
    return _json(["message", message_id])


# Whether a prepared reply's send was accepted: its message is the author's with the send's operation id.
SENT = "EXISTS(SELECT 1 FROM messages m WHERE m.author_id=" + SUBMISSION_AUTHOR + " AND m.operation_id=s.send_operation_id)"
DISCARDED_OPS = ("a.actor_id=s.actor_id AND a.id>='discarded:'||s.id||':' AND a.id<'discarded:'||s.id||';'"
                 " AND a.kind='submission.keep_discarded_reply' AND json_type(a.outcome,'$.result.writing')='object'"
                 " AND json_extract(a.outcome,'$.result.submission_id')=s.id")
DISCARDED_COUNT = ("CASE WHEN json_type(s.metadata,'$.reply_through')='integer' THEN"
                   " (SELECT COUNT(*) FROM operations a WHERE " + DISCARDED_OPS + ") ELSE 0 END")
DISCARDED_SAVED = "json_type(s.metadata,'$.discarded_reply')='object'"


def writing_fields(db, actor, items):
    """Add `yours` to every item of one page."""
    keys = {message_key(item["id"]): item["id"] for item in items}
    found = {mid: {"note": False, "reply": False, "version": 0} for mid in keys.values()}
    if keys:
        marks = ",".join("?" * len(keys))
        for table, field in (("notes", "note"), ("drafts", "reply")):
            for row in db.execute("SELECT source_key,revision,payload FROM %s WHERE actor_id=? AND source_key IN (%s)" % (table, marks), [actor] + list(keys)):
                payload, yours = json.loads(row["payload"]), found[keys[row["source_key"]]]
                yours["version"] += row["revision"]
                # A note is its words; a reply is its words and its images.
                if payload.get("body", "").strip() or field == "reply" and payload.get("attachments"):
                    yours[field] = True
        # The replies prepared from each message, oldest first: every accepted send raises the version, and the newest
        # one's send not accepted (under way, refused or never made) is a reply not sent. The read goes by the page's
        # messages (editor_submissions), never by the reader's whole send history (actor_submissions, which ORDER BY
        # seq alone would choose), so a page costs the same however many replies they prepared elsewhere.
        newest = {}
        for row in db.execute("SELECT s.source_key,s.topic_id,%s AS sent,%s AS kept,%s AS saved"
                              " FROM submissions s INDEXED BY editor_submissions"
                              " WHERE s.actor_id=? AND s.source_key IN (%s) ORDER BY s.seq"
                              % (SENT, DISCARDED_COUNT, DISCARDED_SAVED, marks), [actor] + list(keys)):
            yours = found[keys[row["source_key"]]]
            yours["version"] += row["sent"] + row["kept"]
            if row["sent"] and (row["kept"] or row["saved"]):
                topics = yours.setdefault("discarded_reply_topics", [])
                if row["topic_id"] not in topics:
                    topics.append(row["topic_id"])
            newest[row["source_key"]] = row["sent"]
        for key, sent in newest.items():
            if not sent:
                found[keys[key]]["reply"] = True
    for item in items:
        item["yours"] = found[item["id"]]


def writing_version(db, actor, message_id):
    """The version grows on a save, preparation, accepted send or retained discarded reply.
    As in the page's read, every lookup is scoped to this person and source message."""
    key = message_key(message_id)
    return db.execute("SELECT COALESCE((SELECT revision FROM notes WHERE actor_id=? AND source_key=?),0)+"
                      "COALESCE((SELECT SUM(revision) FROM drafts WHERE actor_id=? AND source_key=?),0)+"
                      "(SELECT COALESCE(SUM(" + SENT + "+" + DISCARDED_COUNT + "),0)"
                      " FROM submissions s INDEXED BY editor_submissions WHERE s.actor_id=? AND s.source_key=?)",
                      (actor, key, actor, key, actor, key)).fetchone()[0]
