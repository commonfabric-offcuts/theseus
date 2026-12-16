"""What one page of a topic's messages says of how the reader stands with each.

Two facts per message, both read for the page's own messages only, through
indexes keyed by message, so a page never reads the topic's history:

- `unread`: an eligible pending delivery in the reader's topic subscription
  or direct group, as the counts and the New line read it. Marks are the page's own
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
- `version`: grows with saves, preparations, accepted sends and Draft history
  changes (writing_version), so a page keeps the newer of two reads.
"""
from __future__ import annotations

import json

from . import reply_draft_history
from .contract import _json
from .delegation import SUBMISSION_AUTHOR
from .whispers import VISIBLE


# New reads an eligible pending delivery in an active subscription or direct
# group, or a personal mark (marks.MARKED). Leaving the topic deactivates its
# subscription. A person's New is limited to messages for them.
SUBSCRIBED = "g.recipient_id=? AND g.kind='subscription' AND g.active=1"
LISTENING = "g.recipient_id=? AND g.kind IN ('subscription','dossier') AND g.active=1"
ADDRESSED = "g.recipient_id=? AND g.kind='direct' AND g.topic_id='' AND g.participant_epoch=0 AND g.active=1"


def unjoined_grandparent(reader, message, parent, unjoined):
    """Resolve shallow unjoined chains, leaving the rest for a batch read."""
    parent_visible = VISIBLE.replace("m.", f"{parent}.").replace(":actor", reader)
    grandparent_visible = VISIBLE.replace("m.", "ancestor.").replace(":actor", reader)
    return (
        f"CASE WHEN NOT ({unjoined}) THEN NULL "
        f"WHEN NOT ({parent_visible}) OR {parent}.topic_id<>{message}.topic_id THEN 0 "
        f"ELSE nullif(coalesce((SELECT CASE WHEN NOT ({grandparent_visible}) THEN 0 "
        f"WHEN ancestor.reply_to IS NULL THEN ancestor.author_id={reader} ELSE -1 END "
        f"FROM messages ancestor WHERE ancestor.id={parent}.reply_to "
        f"AND ancestor.topic_id={message}.topic_id),0),-1) END"
    )


def sent_to_person(reader, *, message="m", root=None, creator=None, parent=None, simple_ancestry=None,
                   starter_test=None):
    """SQL for a named recipient, a reply to their post, or their own space's broadcast.

    The bulk callers can provide a starter test that defers unresolved rows with NULL.
    """
    if creator is None:
        creator = f"(SELECT creator_id FROM topics WHERE id={message}.topic_id)"
    if root is None:
        ordinary = (
            f"dossier_author({reader},{message}.id,(SELECT value FROM metadata WHERE key='commit_seq'))"
            f"={reader}"
        )
        if starter_test is not None:
            ordinary = starter_test
        if simple_ancestry is None:
            simple_ancestry = (
                f"NOT EXISTS (SELECT 1 FROM message_acts a WHERE a.message_id={message}.id "
                "AND a.kind='join' AND a.owner='')"
            )
            plain_parent = (
                "EXISTS (SELECT 1 FROM messages p "
                f"WHERE p.id={message}.reply_to AND p.reply_to IS NULL "
                "AND NOT EXISTS (SELECT 1 FROM message_acts a "
                "WHERE a.message_id=p.id AND a.kind='join' AND a.owner=''))"
            )
        else:
            plain_parent = f"{parent}.reply_to IS NULL"
        # A top-level message from another person and a direct reply to
        # their unjoined root cannot be rooted in the reader's dossier.
        root_author = (
            f"CASE WHEN ({message}.reply_to IS NULL OR {plain_parent}) AND {simple_ancestry} "
            f"THEN 0 ELSE {ordinary} END"
        )
    else:
        root_author = f"EXISTS (SELECT 1 FROM messages r WHERE r.id={root} AND r.author_id={reader})"
    replies_to_reader = (f"{parent}.author_id={reader}" if parent else
                         f"EXISTS (SELECT 1 FROM messages p WHERE p.id={message}.reply_to AND p.author_id={reader})")
    return (
        f"(CASE WHEN {message}.author_id={reader} THEN 0 "
        f"WHEN {message}.addressees<>'[]' AND EXISTS "
        f"(SELECT 1 FROM message_addressees a WHERE a.topic_id={message}.topic_id "
        f"AND a.actor_id={reader} AND a.seq={message}.seq) THEN 1 "
        f"WHEN {replies_to_reader} THEN 1 "
        f"WHEN {message}.addressees<>'[]' THEN 0 "
        f"WHEN {creator}={reader} THEN 1 ELSE {root_author} END)"
    )


def unread_delivery(reader, *, human=None, message="m", root=None, creator=None):
    """Additional SQL condition for a pending row in an unread group."""
    if human is False:
        return ""
    sent_to = sent_to_person(reader, message=message, root=root, creator=creator)
    if human is None:
        sent_to = f"(CASE WHEN (SELECT kind FROM actors WHERE id={reader})='human' THEN {sent_to} ELSE 1 END)"
    return " AND " + sent_to


def unread_groups(db, actor, topic_id):
    """The groups whose pending deliveries are unread for actor in one topic, by the counts' own rule."""
    return [row[0] for row in db.execute(
        "SELECT g.id FROM delivery_groups g INDEXED BY sqlite_autoindex_delivery_groups_1 WHERE " + LISTENING + " AND g.topic_id=? "
        "UNION ALL SELECT g.id FROM delivery_groups g INDEXED BY sqlite_autoindex_delivery_groups_1 WHERE " + ADDRESSED,
        (actor, topic_id, actor))]


def reading_fields(db, actor, groups, items, *, human):
    """Add `unread` and `replied` to every item of one page."""
    ids = [item["id"] for item in items]
    unread, replied = set(), {}
    if ids:
        marks = ",".join("?" * len(ids))
        if groups:
            delivery = unread_delivery("d.recipient_id", human=human)
            unread = {row[0] for row in db.execute(
                ("SELECT d.message_id FROM deliveries d JOIN messages m ON m.id=d.message_id "
                 "WHERE d.recipient_id=? AND d.state='pending' AND d.message_id IN (%s) AND d.group_id IN (%s)")
                % (marks, ",".join("?" * len(groups))) + delivery, [actor] + ids + groups)}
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
SENT_MESSAGE = "m.author_id=" + SUBMISSION_AUTHOR + " AND m.operation_id=s.send_operation_id"
SENT = "EXISTS(SELECT 1 FROM messages m WHERE " + SENT_MESSAGE + ")"
DISCARDED_OPS = ("a.actor_id=s.actor_id AND a.id>='discarded:'||s.id||':' AND a.id<'discarded:'||s.id||';'"
                 " AND a.kind='submission.keep_discarded_reply' AND json_type(a.outcome,'$.result.writing')='object'"
                 " AND json_extract(a.outcome,'$.result.submission_id')=s.id")
DISCARDED_COUNT = ("CASE WHEN json_type(s.metadata,'$.reply_through')='integer' THEN"
                   " (SELECT COUNT(*) FROM operations a WHERE " + DISCARDED_OPS + ") ELSE 0 END")
DISCARDED_SAVED = "json_type(s.metadata,'$.discarded_reply')='object'"


def writing_fields(db, actor, items, *, reply_topic=None):
    """Add `yours` to every item of one page."""
    keys = {message_key(item["id"]): item["id"] for item in items}
    found = {mid: {"note": False, "reply": False, "version": 0} for mid in keys.values()}
    if keys:
        history = reply_draft_history.marks_for_sources(db, actor, keys)
        for key, destinations in history.items():
            found[keys[key]]["version"] += sum(mark.revision for mark in destinations.values())
        marks = ",".join("?" * len(keys))
        for table, field in (("notes", "note"), ("drafts", "reply")):
            scope = " AND topic_id=?" if field == "reply" and reply_topic is not None else ""
            binds = [actor] + list(keys) + ([reply_topic] if scope else [])
            for row in db.execute("SELECT source_key,revision,payload FROM %s WHERE actor_id=? AND source_key IN (%s)%s" %
                                  (table, marks, scope), binds):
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
        scope = " AND s.topic_id=?" if reply_topic is not None else ""
        binds = [actor] + list(keys) + ([reply_topic] if scope else [])
        for row in db.execute("SELECT s.source_key,s.topic_id,s.seq,m.seq AS published,%s AS kept,%s AS saved"
                              " FROM submissions s INDEXED BY editor_submissions"
                              " LEFT JOIN messages m ON %s"
                              " WHERE s.actor_id=? AND s.source_key IN (%s)%s ORDER BY s.seq"
                              % (DISCARDED_COUNT, DISCARDED_SAVED, SENT_MESSAGE, marks, scope), binds):
            yours = found[keys[row["source_key"]]]
            sent = row["published"] is not None
            yours["version"] += sent + row["kept"]
            if sent and (row["kept"] or row["saved"]):
                mark = history.get(row["source_key"], {}).get(row["topic_id"])
                if mark is None or row["seq"] > mark.cleared_through or row["published"] > mark.published_through:
                    topics = yours.setdefault("discarded_reply_topics", [])
                    if row["topic_id"] not in topics:
                        topics.append(row["topic_id"])
            newest[row["source_key"]] = sent
        for key, sent in newest.items():
            if not sent:
                found[keys[key]]["reply"] = True
    for item in items:
        item["yours"] = found[item["id"]]


def writing_version(db, actor, message_id):
    """The version grows on writing and Draft history changes.
    As in the page's read, every lookup is scoped to this person and source message."""
    key = message_key(message_id)
    history = reply_draft_history.marks_for_sources(db, actor, [key])
    history_version = sum(mark.revision for mark in history.get(key, {}).values())
    return history_version + db.execute("SELECT COALESCE((SELECT revision FROM notes WHERE actor_id=? AND source_key=?),0)+"
                      "COALESCE((SELECT SUM(revision) FROM drafts WHERE actor_id=? AND source_key=?),0)+"
                      "(SELECT COALESCE(SUM(" + SENT + "+" + DISCARDED_COUNT + "),0)"
                      " FROM submissions s INDEXED BY editor_submissions WHERE s.actor_id=? AND s.source_key=?)",
                      (actor, key, actor, key, actor, key)).fetchone()[0]
