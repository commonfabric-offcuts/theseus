from __future__ import annotations

"""Atomic current dossier membership, with unchanged message identities (docs/dossier-move-774.md)."""

import json
import uuid

from .contract import READABLE, Refusal, _identifier, _json, _page_size
from .delivery import _now_ms
from .message_edit import edit_ask_rows
from .stacks import MEMBERS, StackRoots
from .operation_records import committed_result
from .reactions import answered_yes
from .stale_asks import silence_closed
from .whispers import VISIBLE, visible
from .removal import VISIBLE as NOT_UNSENT

MAX_MEMBERS = 1000
MAX_DELIVERIES = 4000
# Visibility is admission for a reader, never a definition of stored membership.
ALL_MEMBERS = MEMBERS.replace(VISIBLE, "1").replace("\n        )", "\n          LIMIT %d\n        )" % (MAX_MEMBERS + 1))
MESSAGE_COLUMNS = "seq,id,author_id,body,attachments,quotes,addressees,reply_to,exchange_id,operation_id,sent_ms,intent,private_to,about_id,go_ahead"


def _immutable_except_topic(table, trigger, columns, identity, also_allowed=None):
    unchanged = " AND ".join("NEW.%s IS OLD.%s" % (c, c) for c in columns.split(","))
    move = ("(%s) AND EXISTS "
            "(SELECT 1 FROM dossier_move_members p JOIN dossier_moves d ON d.id=p.move_id "
            "WHERE p.message_id=OLD.%s AND d.from_topic_id=OLD.topic_id AND d.topic_id=NEW.topic_id "
            "AND d.id=(SELECT max(q.move_id) FROM dossier_move_members q WHERE q.message_id=p.message_id))"
            % (unchanged, identity))
    allowed = move if also_allowed is None else "(%s) OR (%s)" % (also_allowed, move)
    return ("CREATE TRIGGER %s BEFORE UPDATE ON %s WHEN NOT (%s) "
            "BEGIN SELECT RAISE(ABORT, 'immutable content; membership needs a recorded move'); END"
            % (trigger, table, allowed))


MOVE_SCHEMA = [
    "CREATE TABLE dossier_moves (id INTEGER PRIMARY KEY AUTOINCREMENT, root_id TEXT NOT NULL REFERENCES messages(id), "
    "from_topic_id TEXT NOT NULL REFERENCES topics(id), topic_id TEXT NOT NULL REFERENCES topics(id), actor_id TEXT NOT NULL REFERENCES actors(id), "
    "operation_id TEXT NOT NULL, revision INTEGER NOT NULL, at_ms INTEGER NOT NULL, UNIQUE(root_id,revision))",
    "CREATE INDEX moves_from_topic ON dossier_moves(from_topic_id,id)",
    "CREATE INDEX moves_to_topic ON dossier_moves(topic_id,id)",
    "CREATE TABLE dossier_move_members (move_id INTEGER NOT NULL REFERENCES dossier_moves(id), message_id TEXT NOT NULL REFERENCES messages(id), PRIMARY KEY(move_id,message_id))",
    "CREATE INDEX member_moves ON dossier_move_members(message_id,move_id)",
    "DROP TRIGGER immutable_messages_update",
    _immutable_except_topic("messages", "immutable_messages_update", MESSAGE_COLUMNS, "id"),
    "DROP TRIGGER blocks_stay_u",
    _immutable_except_topic("message_blocks", "blocks_stay_u", "message_id,workspace_id,seq,kind,ref", "message_id"),
] + ["CREATE TRIGGER %s_%s BEFORE %s ON %s BEGIN SELECT RAISE(ABORT, 'immutable move'); END" %
     (table, suffix, action, table) for table in ("dossier_moves", "dossier_move_members")
     for suffix, action in (("kept_u", "UPDATE"), ("kept_d", "DELETE"))]
MOVE_DOWN = ["DROP TRIGGER immutable_messages_update",
             "CREATE TRIGGER immutable_messages_update BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT, 'immutable message'); END",
             "DROP TRIGGER blocks_stay_u",
             "CREATE TRIGGER blocks_stay_u BEFORE UPDATE ON message_blocks BEGIN SELECT RAISE(ABORT, 'a message keeps what it blocks'); END",
             "DROP TABLE dossier_move_members", "DROP TABLE dossier_moves"]
MOVE_OCCUPIED = "SELECT EXISTS(SELECT 1 FROM dossier_moves)"


# An image edit keeps every original descriptor in the same position.
_IMAGE_EDIT_COLUMNS = [column for column in MESSAGE_COLUMNS.split(",") if column != "attachments"] + ["writer_id", "topic_id"]
_IMAGE_APPEND = (
    " AND ".join("NEW.%s IS OLD.%s" % (column, column) for column in _IMAGE_EDIT_COLUMNS)
    + " AND CASE WHEN json_valid(NEW.attachments) AND json_valid(OLD.attachments) THEN "
      "json_type(NEW.attachments)='array' AND json_type(OLD.attachments)='array' "
      "AND json_array_length(NEW.attachments)>json_array_length(OLD.attachments) "
      "AND NOT EXISTS (SELECT 1 FROM json_each(OLD.attachments) old_attachment "
      "WHERE json_extract(NEW.attachments, '$[' || old_attachment.key || ']') IS NOT old_attachment.value) "
      "ELSE 0 END"
)
IMAGE_EDIT_UP = [
    "DROP TRIGGER immutable_messages_update",
    _immutable_except_topic("messages", "immutable_messages_update", MESSAGE_COLUMNS, "id", also_allowed=_IMAGE_APPEND),
]
IMAGE_EDIT_DOWN = [
    "DROP TRIGGER immutable_messages_update",
    _immutable_except_topic("messages", "immutable_messages_update", MESSAGE_COLUMNS, "id"),
]


def members(db, root):
    return db.execute(ALL_MEMBERS + " SELECT m.id,m.seq,m.topic_id,m.author_id,m.private_to,m.addressees,m.intent,m.sent_ms,m.go_ahead "
                      "FROM members p CROSS JOIN messages m ON m.id=p.id ORDER BY m.seq", {"root": root}).fetchall()


def revision(db, root):
    return db.execute("SELECT coalesce(max(revision),0) FROM dossier_moves WHERE root_id=?", (root,)).fetchone()[0]


def _move_scope(db, actor, row):
    """A topic-wide permission, or None when the first agent in each dossier decides."""
    closed = (db.execute("SELECT 1 FROM outcome_reached WHERE workspace_id=?", (row["workspace_id"],)).fetchone()
              or db.execute("SELECT state FROM outcome_ends WHERE workspace_id=? ORDER BY seq DESC LIMIT 1", (row["workspace_id"],)).fetchone())
    if (closed and closed[0] != "open") or row["archived"] or row["kind"] == "conversation" or row["replaced_by"] is not None:
        return False
    if row["owner_id"] == actor:
        return True
    if db.execute("SELECT kind FROM actors WHERE id=?", (actor,)).fetchone()[0] == "agent":
        return None
    return False


def moves_by_root(db, actor, roots):
    """Batch move fences and reuse the outcome checks only within each topic."""
    scopes, moves, agents = {}, {}, {}
    rows = db.execute(
        "SELECT m.id AS root,t.id,t.archived,t.kind,t.replaced_by,w.owner_id,w.id AS workspace_id,"
        "coalesce((SELECT max(revision) FROM dossier_moves WHERE root_id=m.id),0) AS revision "
        "FROM json_each(?) r CROSS JOIN messages m ON m.id=r.value "
        "JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id", (json.dumps(roots),))
    for row in rows:
        if row["id"] not in scopes:
            scopes[row["id"]] = _move_scope(db, actor, row)
        allowed = scopes[row["id"]]
        if allowed is None:
            found = members(db, row["root"])
            allowed = False
            if len(found) <= MAX_MEMBERS:
                for member in found:
                    author = member["author_id"]
                    if author not in agents:
                        agents[author] = db.execute("SELECT kind FROM actors WHERE id=?", (author,)).fetchone()[0] == "agent"
                    if agents[author]:
                        allowed = author == actor
                        break
        moves[row["root"]] = {"can_move": allowed, "move_revision": row["revision"]}
    return moves


def move_fields(db, actor, root):
    result = moves_by_root(db, actor, [root])
    if root in result:
        return result[root]
    return {"can_move": False, "move_revision": revision(db, root)}


def membership_revision(db, topic, actor):
    # Historical membership matters even when its current destination is unreadable:
    # a reader must remove formerly visible cards and reject late pre-move pages.
    # Whisper visibility is immutable; an invisible private move changes no fence.
    return db.execute("SELECT coalesce(max(d.id),0) FROM dossier_moves d "
                      "WHERE (d.from_topic_id=:topic OR d.topic_id=:topic) AND EXISTS "
                      "(SELECT 1 FROM dossier_move_members p JOIN messages m ON m.id=p.message_id "
                      "WHERE p.move_id=d.id AND " + VISIBLE + ")",
                      {"topic": topic, "actor": actor}).fetchone()[0]


def readers(db, topic):
    return {r[0] for r in db.execute("SELECT w.owner_id FROM topics t JOIN workspaces w ON w.id=t.workspace_id WHERE t.id=?1 "
                                   "UNION SELECT creator_id FROM topics WHERE id=?1 "
                                   "UNION SELECT m.actor_id FROM topics t JOIN workspace_members m ON m.workspace_id=t.workspace_id WHERE t.id=?1 "
                                   "UNION SELECT actor_id FROM topic_participants WHERE topic_id=?1 AND active=1", (topic,))}


def lift_people(db, actor, source, found):
    # Whispers and unsent words leave no public follower hints.
    public_ids = {row[0] for row in db.execute(
        "SELECT m.id FROM messages m WHERE m.id IN (SELECT value FROM json_each(?)) "
        "AND m.private_to IS NULL AND " + NOT_UNSENT,
        (_json([item["id"] for item in found]),),
    )}
    wrote, named = set(), {}
    for item in found:
        if item["id"] not in public_ids:
            continue
        wrote.add(item["author_id"])
        for who in json.loads(item["addressees"]):
            if item["intent"] == "ask":
                named[who] = "asked"
            else:
                named.setdefault(who, "told")
    named.update((row["recipient_id"], "asked") for row in edit_ask_rows(db, sorted(public_ids)))
    unread = {row[0] for row in db.execute(
        "SELECT DISTINCT d.recipient_id FROM json_each(?) ids "
        "CROSS JOIN deliveries d INDEXED BY ordinary_message_delivery "
        "ON d.message_id=ids.value AND d.answer_id IS NULL "
        "CROSS JOIN delivery_groups g ON g.id=d.group_id WHERE d.state IN ('pending','held') AND g.active=1",
        (_json(sorted(public_ids)),),
    )}
    followers, everyone = [], True
    for who, kind, on_team in db.execute(
        "SELECT p.actor_id,a.kind,p.actor_id=:owner OR EXISTS ("
        "SELECT 1 FROM workspace_members m WHERE m.workspace_id=:workspace AND m.actor_id=p.actor_id) "
        "FROM topic_participants p JOIN actors a ON a.id=p.actor_id "
        "WHERE p.topic_id=:topic AND p.active=1 AND a.enabled=1 ORDER BY p.actor_id",
        {"owner": source["owner_id"], "workspace": source["workspace_id"], "topic": source["id"]},
    ):
        if kind == "agent" and (who in wrote or who in named):
            everyone = False
        if who == actor:
            continue
        if not on_team:
            reason = "follows"
        elif kind == "human":
            reason = "person"
        elif who in wrote:
            reason = "wrote"
        else:
            reason = named.get(who, "unread" if who in unread else None)
        followers.append({"actor_id": who, "reason": reason})
    return {"followers": followers, "everyone": everyone}


def has_reply_paths(db, found, after):
    required = {item["author_id"] for item in found}
    for item in found:
        required.update(json.loads(item["addressees"]))
    missing = required - after
    # Retired agents cannot reply in any topic. Other missing reply paths still block moves.
    return not missing or db.execute(
        "SELECT 1 FROM json_each(?) missing WHERE NOT EXISTS (SELECT 1 FROM actors a "
        "WHERE a.id=missing.value AND a.kind='agent' AND a.enabled=0) LIMIT 1",
        (_json(sorted(missing)),),
    ).fetchone() is None


class DossierMove:
    def _move_root(self, db, actor, message_id):
        message, topic = self._acted_message(db, actor, {"message_id": message_id})
        self._dm_refused(topic)
        root = StackRoots(db, actor).root(message["id"])
        # Do not offer an operation on a partial/reader-relative root whose hidden parent could be left behind.
        first = db.execute("SELECT m.reply_to,(SELECT json_extract(value,'$.into') FROM message_acts a "
                           "WHERE a.message_id=m.id AND a.kind='join' AND a.owner='' ORDER BY revision DESC LIMIT 1) AS joined "
                           "FROM messages m WHERE m.id=?", (root,)).fetchone()
        parent = first["joined"] or first["reply_to"]
        if parent and db.execute("SELECT 1 FROM messages WHERE id=? AND topic_id=?", (parent, topic["id"])).fetchone():
            raise Refusal("STACK_CHANGED", "Read the whole dossier before moving it; nothing was moved")
        fields = move_fields(db, actor, root)
        if not fields["can_move"]:
            raise Refusal("FORBIDDEN", "Only the outcome's owner or this dossier's agent can move it")
        return message, topic, root, fields

    def _command_stack_move(self, db, actor, envelope):
        args = envelope["args"]
        if set(envelope["target"]) != {"message_id"} or set(args) not in ({"topic_id"}, {"new_topic"}, {"undo"}):
            raise Refusal("INVALID_ARGUMENT", "Name a dossier's first message and its new topic")
        message, source, root, fields = self._move_root(db, actor, envelope["target"]["message_id"])
        if message["id"] != root or envelope["expected"].get("source_topic_id") != source["id"]:
            raise Refusal("STACK_CHANGED", "This dossier moved or joined another; read it again before moving it")
        if envelope["expected"]["move_revision"] != fields["move_revision"]:
            raise Refusal("REVISION_CONFLICT", "This dossier moved since it was read; nothing was moved", {"move_revision": fields["move_revision"]})
        found = members(db, root)
        if len(found) > MAX_MEMBERS:
            raise Refusal("DOSSIER_TOO_LARGE", "This dossier is too large to move in one act; nothing was moved")
        omitted, affected = set(), []
        if "new_topic" in args:
            destination, omitted, affected = self._lift_topic(
                db, actor, envelope["operation_id"], message, source, found, args["new_topic"])
        elif "undo" in args:
            lift = committed_result(db, actor, args["undo"], "stack.move")
            if (not lift.get("opened") or lift.get("root_id") != root or lift.get("topic_id") != source["id"]
                    or lift.get("move_revision") != fields["move_revision"]):
                raise Refusal("FORBIDDEN", "This dossier moved again, or that was not your move to undo; nothing was moved")
            destination = self._topic(db, actor, lift["from_topic_id"])
        else:
            destination = self._topic(db, actor, args["topic_id"])
        self._dm_refused(destination)
        if destination["id"] == source["id"] or destination["workspace_id"] != source["workspace_id"]:
            raise Refusal("INVALID_ARGUMENT", "Choose another topic in this outcome")
        if any(t["archived"] or t["kind"] == "conversation" or t["replaced_by"] is not None for t in (source, destination)):
            raise Refusal("MOVE_TOPIC_UNAVAILABLE", "Choose an open topic in this outcome; nothing was moved")
        closed = self._closed(db, source["workspace_id"])
        if closed is not None:
            raise self._closed_refusal(db, actor, source["workspace_id"], closed)
        before, after = readers(db, source["id"]), readers(db, destination["id"])
        if not after <= before:
            raise Refusal("MOVE_WOULD_EXPAND_ACCESS", "People in that topic could not read this dossier here; nothing was moved")
        if not has_reply_paths(db, found, after):
            raise Refusal("MOVE_REPLY_PATH_UNAVAILABLE", "Someone in this dossier could not reply in that topic; nothing was moved")
        ids = [item["id"] for item in found]
        delivery_count = db.execute("SELECT count(*) FROM (SELECT 1 FROM deliveries WHERE message_id IN (%s) LIMIT ?)" % ",".join("?" * len(ids)), ids + [MAX_DELIVERIES + 1]).fetchone()[0]
        if delivery_count > MAX_DELIVERIES:
            raise Refusal("DOSSIER_TOO_LARGE", "This dossier has too many delivery records to move in one act; nothing was moved")
        from . import owner_signal
        for recipient, wait_source in owner_signal.wait_sources(db, source["id"]).items():
            if wait_source["message_id"] in ids:
                owner_signal.clear_said_wait(db, source["id"], recipient, wait_source["message_id"])
        waiting = db.execute("SELECT q.*,m.seq AS ask_seq FROM topic_waiting q JOIN messages m ON m.id=q.ask_message_id WHERE q.topic_id=?", (source["id"],)).fetchall()
        next_revision = fields["move_revision"] + 1
        move = db.execute("INSERT INTO dossier_moves(root_id,from_topic_id,topic_id,actor_id,operation_id,revision,at_ms) VALUES (?,?,?,?,?,?,?)",
                          (root, source["id"], destination["id"], actor, envelope["operation_id"], next_revision, _now_ms())).lastrowid
        db.executemany("INSERT INTO dossier_move_members VALUES (?,?)", [(move, item["id"]) for item in found])
        # Every following write is covered by Store's effect savepoint and BEGIN IMMEDIATE, including the receipt.
        ids = [item["id"] for item in found]
        marks = ",".join("?" * len(ids))
        removed = {row[0]: row[1] for row in db.execute(
            "SELECT message_id,kind FROM message_removals WHERE message_id IN (%s)" % marks, ids)}
        # Moving an outstanding mark changes both topic lists without
        # changing its revision. Only the mark owner needs those two reads.
        marked = {reader for reader, revision in db.execute(
            "UPDATE message_marks SET topic_id=? WHERE message_id IN (%s) RETURNING actor_id,revision" % marks,
            [destination["id"]] + ids) if revision % 2}
        for table, key in (("messages", "id"), ("message_acts", "message_id"),
                           ("message_blocks", "message_id"), ("message_reactions", "message_id"), ("message_addressees", "seq")):
            values = [item["seq"] for item in found] if key == "seq" else ids
            db.execute("UPDATE %s SET topic_id=? WHERE %s IN (%s)" % (table, key, marks), [destination["id"]] + values)
        from . import action_notices
        action_notices.move_replies(db, source["id"], destination["id"], found)
        # Preserve each reader's personal position with the dossier. The root
        # identity stays the same; a previous visit's dormant row is replaced.
        db.execute("INSERT INTO dossier_order SELECT actor_id,?,root_id,key,entry_key,tie FROM dossier_order "
                   "WHERE topic_id=? AND root_id IN (%s) "
                   "ON CONFLICT(actor_id,topic_id,root_id) DO UPDATE SET key=excluded.key,entry_key=excluded.entry_key,tie=excluded.tie" % marks,
                   [destination["id"], source["id"]] + ids)
        db.execute("DELETE FROM dossier_order WHERE topic_id=? AND root_id IN (%s)" % marks, [source["id"]] + ids)
        public_ids = {item["id"] for item in found if item["private_to"] is None} if omitted else set()
        self._move_deliveries(db, ids, destination, omitted, public_ids)
        self._move_reply_drafts(db, source["id"], destination["id"], ids, before)
        db.execute("UPDATE ask_cover_links SET topic_id=? WHERE ask_id IN (%s)" % marks,
                   [destination["id"]] + ids)
        # Cover waits follow their messages in this same transaction. Their
        # immutable cover acts remain the source for rebuilding the index.
        db.execute("UPDATE cover_waiting SET topic_id=?,workspace_id=? WHERE message_id IN (%s)" % marks,
                   [destination["id"], destination["workspace_id"]] + ids)
        db.execute("UPDATE target_tags SET topic_id=? WHERE target_kind='dossier' AND target_id IN (%s)" % marks,
                   [destination["id"]] + ids)
        self._refresh_dossier_tags(db, ids)
        self._refresh_files_on_messages(db, ids, topics=(source["id"], destination["id"]))
        if message["private_to"] is not None:
            self._announce_message_files(db, ids, from_topic=source["id"])
        self._move_waits(db, found, source, destination, waiting, removed, omitted)
        self._refresh_cover_wait_roots(db, self._cover_wait_roots(db, ids))
        # Membership retains unsent history, while shared summaries count only
        # readable public messages. Retractions remain readable original words.
        public = sum(item["private_to"] is None and removed.get(item["id"]) != "unsent" for item in found)
        for topic, delta in ((source, -public), (destination, public)):
            latest = db.execute("SELECT m.id,m.author_id FROM messages m WHERE m.topic_id=? AND m.private_to IS NULL AND " + NOT_UNSENT + " ORDER BY m.seq DESC LIMIT 1", (topic["id"],)).fetchone()
            other = db.execute("SELECT m.id FROM messages m WHERE m.topic_id=? AND m.private_to IS NULL AND m.author_id<>? AND " + NOT_UNSENT + " ORDER BY m.seq DESC LIMIT 1",
                               (topic["id"], latest["author_id"])).fetchone() if latest else None
            db.execute("UPDATE topic_summaries SET message_count=message_count+?,latest_message_id=?,other_message_id=? WHERE topic_id=?",
                       (delta, latest["id"] if latest else None, other[0] if other else None, topic["id"]))
            # A private dossier never advertises its move on a shared scope.
            if message["private_to"] is None:
                self._touch_topic(db, topic)
            for reader in before | after:
                if message["private_to"] is None or reader in (message["author_id"], message["private_to"]):
                    self._change(db, "actor", reader, "dossier_move", topic["id"], move)
                    if reader in marked and (topic is source or reader in after):
                        self._change(db, "actor", reader, "moved_marks", topic["id"], move)
        for item in found:
            if item["private_to"] is None or db.execute("SELECT kind FROM actors WHERE id=?", (item["author_id"],)).fetchone()[0] == "human":
                db.execute("INSERT INTO reply_horizons VALUES (?,?,?) ON CONFLICT(topic_id,actor_id) DO UPDATE SET seq=max(seq,excluded.seq)",
                           (destination["id"], item["author_id"], item["seq"] + 1))
        result = {"root_id": root, "from_topic_id": source["id"], "topic_id": destination["id"],
                  "move_revision": next_revision, "changed": True}
        if "new_topic" in args:
            result["opened"] = True
        if "undo" in args and not db.execute("SELECT 1 FROM messages WHERE topic_id=? LIMIT 1", (source["id"],)).fetchone():
            # Nothing else was said there, so the empty topic goes out of the way. Nothing is deleted.
            _, archive_changes = self._set_topic_state(
                db, source, actor, {"archived": True}, operation_id=envelope["operation_id"])
            affected.extend(archive_changes)
            result["emptied"] = True
        return result, affected

    def _lift_topic(self, db, actor, operation, message, source, found, new):
        if not isinstance(new, dict) or set(new) != {"title", "followers"}:
            raise Refusal("INVALID_ARGUMENT", "Give the new topic's title and who follows it")
        if message["private_to"] is not None:
            raise Refusal("MOVE_TOPIC_UNAVAILABLE", "A whisper stays in its topic: a new topic's name would show everyone it exists")
        offered = lift_people(db, actor, source, found)["followers"]
        people = {person["actor_id"] for person in offered}
        followers = new["followers"]
        if not isinstance(followers, list) or not all(isinstance(who, str) for who in followers) or set(followers) - people:
            raise Refusal("INVALID_ARGUMENT", "Choose followers of this topic")
        kept = [person["actor_id"] for person in offered if person["reason"] in ("follows", "person")]
        chosen = list(dict.fromkeys(kept + followers))
        topic_id = "t-" + uuid.uuid4().hex
        self._open_topic(db, actor, topic_id, source["workspace_id"], new["title"], chosen,
                         Refusal("INVALID_ARGUMENT", "A topic needs a title"))
        home = db.execute("SELECT folder_id FROM folder_entries WHERE topic_id=? AND alias=0", (source["id"],)).fetchone()
        affected = []
        if home is not None:
            _, affected = self._place_opened_topic(db, source["workspace_id"], topic_id, home["folder_id"], operation)
        return self._topic(db, actor, topic_id), people - set(chosen), affected

    def _settle_moved_copy(self, db, row):
        if row["state"] != "held" and not (row["state"] == "pending" and row["active"]):
            return
        # Dropping a public Ask before an agent receives it is not an
        # acknowledgment, even if the dossier later returns to this topic.
        if row["kind"] in ("subscription", "dossier", "direct") and db.execute(
                "SELECT 1 FROM messages m JOIN actors a ON a.id=? WHERE m.id=? "
                "AND a.kind='agent' AND m.intent='ask' AND m.private_to IS NULL",
                (row["recipient_id"], row["message_id"])).fetchone():
            self._cancel_delivery_copy(db, row)
        elif row["state"] == "pending":
            self._acknowledge(db, row["recipient_id"], row)
        else:
            db.execute("UPDATE deliveries SET state='acknowledged' WHERE id=?", (row["id"],))

    def _move_deliveries(self, db, ids, destination, omitted, public_ids):
        marks = ",".join("?" * len(ids))
        rows = db.execute("SELECT d.*,g.kind,g.active FROM deliveries d JOIN delivery_groups g ON g.id=d.group_id "
                          "WHERE d.message_id IN (%s)" % marks, ids).fetchall()
        for row in rows:
            group = row["group_id"]
            lost_copy = row['state'] in ('pending', 'held') and not self._retirement_copy_readable(db, row)
            removed_follower = row["recipient_id"] in omitted and row["message_id"] in public_ids
            if lost_copy:
                self._cancel_delivery_copy(db, row)
            elif removed_follower:
                self._settle_moved_copy(db, row)
            elif row["kind"] in ("subscription", "dossier"):
                recipient = row["recipient_id"]
                participant = None
                if row["kind"] == "subscription":
                    participant = db.execute("SELECT epoch FROM topic_participants WHERE topic_id=? AND actor_id=? AND active=1",
                                             (destination["id"], recipient)).fetchone()
                elif row["state"] in ("pending", "held"):
                    try:
                        self._topic(db, recipient, destination["id"])
                    except Refusal as error:
                        if error.code != "FORBIDDEN":
                            raise
                    else:
                        removed = db.execute("SELECT 1 FROM topic_participants WHERE topic_id=? AND actor_id=? AND active=0",
                                             (destination["id"], recipient)).fetchone()
                        if row["active"] and not removed:
                            group = self._dossier_delivery_group(db, recipient, destination["id"])
                if row["active"] and (participant or group != row["group_id"]):
                    if participant:
                        key = (recipient, destination["id"], participant[0])
                        db.execute("INSERT INTO delivery_groups(recipient_id,kind,topic_id,participant_epoch) VALUES (?,'subscription',?,?) ON CONFLICT DO NOTHING", key)
                        group = db.execute("SELECT id FROM delivery_groups WHERE recipient_id=? AND kind='subscription' AND topic_id=? AND participant_epoch=?", key).fetchone()[0]
                        db.execute("UPDATE delivery_reasons SET participant_epoch=? WHERE delivery_id=? AND reason='subscription'", (participant[0], row["id"]))
                    if row["state"] == "pending" and group != row["group_id"]:
                        db.execute("UPDATE deliveries SET group_id=? WHERE id=?", (group, row["id"]))
                        # One pending delivery crossed between these groups.
                        # Keep both heads current for later acknowledgements in this move.
                        db.execute("UPDATE delivery_groups SET pending_count=pending_count+CASE WHEN id=? THEN -1 ELSE 1 END,"
                                   "first_pending_seq=(SELECT seq FROM deliveries INDEXED BY pending_group_deliveries "
                                   "WHERE group_id=delivery_groups.id AND state='pending' ORDER BY seq LIMIT 1) WHERE id IN (?,?)",
                                   (row["group_id"], row["group_id"], group))
                else:
                    self._settle_moved_copy(db, row)
            if (not removed_follower and row["kind"] in ("correction", "answer") and row["state"] == "pending"
                    and row["active"] and not self._correction_readable(db, row["recipient_id"], row)):
                self._acknowledge(db, row["recipient_id"], row)
            db.execute("UPDATE deliveries SET topic_id=?,group_id=? WHERE id=?", (destination["id"], group, row["id"]))
            db.execute("UPDATE delivery_reasons SET topic_id=? WHERE delivery_id=?", (destination["id"], row["id"]))
            if lost_copy:
                continue
            if row["state"] != "retirement_held":
                self._change(db, "actor", row["recipient_id"], "delivery", row["id"], row["revision"])

    def _move_waits(self, db, found, source, destination, waiting, removed, omitted):
        ids = {item["id"] for item in found}
        open_questions = [item for item in found if item['intent'] == 'ask' and item['id'] not in removed
                          and not self._question_closed(db, item['id']) and not self._withdrawal_value(db, item['id'])]
        for row in waiting:
            member = row["actor_id"]
            candidates = [item for item in open_questions if item["seq"] >= row["ask_seq"]
                          and member != item["author_id"] and member in json.loads(item["addressees"])
                          and not silence_closed(db, item["id"], member)
                          and not self._answered_since(db, source, member, item)
                          and not answered_yes(self._reaction_row(db, member, item["id"], "thumb"))]
            # The original open wait is authoritative even for a held/go-ahead ask.
            original = next((item for item in open_questions if item['id'] == row['ask_message_id']), None)
            if original is not None and not silence_closed(db, original["id"], member):
                if not any(item["id"] == original["id"] for item in candidates): candidates.append(original)
            # Omitting a follower settles their public deliveries and their carried waits.
            carry_wait = bool(candidates) and member not in omitted
            if carry_wait:
                ask = min(candidates, key=lambda item: item["seq"])
                self._topic_ask_unthumbed(db, destination, member, ask)
            if row["ask_message_id"] in ids:
                following = self._next_open_ask(db, source, member, row["ask_seq"])
                if following:
                    self._wait_from(db, source, member, following)
                elif row["said"]:
                    db.execute("UPDATE topic_waiting SET ask_message_id=NULL WHERE topic_id=? AND actor_id=?", (source["id"], member))
                else:
                    db.execute("DELETE FROM topic_waiting WHERE topic_id=? AND actor_id=?", (source["id"], member))
            if carry_wait or row["ask_message_id"] in ids:
                for topic in (source, destination):
                    self._change(db, "actor", member, "waiting", topic["id"], topic["version"] + 1)

    def _view_dossier_move_targets(self, db, actor, args):
        _, source, root, fields = self._move_root(db, actor, _identifier(args.get("message_id")))
        # One owner of the rail's list, paging and personal order. Leave the raw
        # page intact; the picker omits its source after arranging the topics.
        found = members(db, root)
        answer = self._view_workspace_topics(db, actor, {
            "workspace_id": source["workspace_id"],
            **{key: args[key] for key in ("limit", "cursor", "build") if key in args}},
            move_context={"workspace_id": source["workspace_id"], "root_id": root, "topic_id": source["id"], **fields})
        public_root = any(item["id"] == root and item["private_to"] is None for item in found)
        if len(found) <= MAX_MEMBERS and public_root:
            from .file_tags import file_carrier_pairs

            readable = db.execute(
                "SELECT m.id,m.attachments FROM json_each(:ids) dossier "
                "CROSS JOIN messages m ON m.id=dossier.value WHERE " + VISIBLE,
                {"ids": _json([item["id"] for item in found]), "actor": actor},
            ).fetchall()
            pairs = [(row["id"], attachment["id"])
                     for row in readable for attachment in json.loads(row["attachments"])]
            files = file_carrier_pairs(db, actor, pairs)
            answer["new_topic"] = {
                "title": (self._act_value(db, root, "name", "") or {}).get("name"),
                "messages": len(readable), "files": sum(pair in files for pair in pairs),
                **lift_people(db, actor, source, found),
            }
        return answer

    def _view_topic_membership(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        ids = args.get("message_ids")
        if not isinstance(ids, list) or not 1 <= len(ids) <= 100 or any(not isinstance(mid, str) for mid in ids):
            raise Refusal("INVALID_ARGUMENT", "Name up to one page of messages")
        rows = db.execute("SELECT m.id FROM messages m WHERE m.topic_id=:topic AND m.id IN (%s) AND " % ",".join(":i%d" % n for n in range(len(ids))) + VISIBLE,
                          dict({"topic": topic["id"], "actor": actor}, **{"i%d" % n: mid for n, mid in enumerate(ids)})).fetchall()
        return {"instance_id": self.instance_id, "topic_id": topic["id"], "message_ids": [r[0] for r in rows], "membership_revision": membership_revision(db, topic["id"], actor)}

    def _view_dossier_moves(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        limit = _page_size(args)
        # Admission precedes paging: neither an empty page nor its cursor may reveal hidden moves.
        rows = db.execute("SELECT d.id,d.root_id,d.actor_id,d.at_ms,m.topic_id,m.seq,m.author_id,m.private_to,t.title,"
                          "(SELECT json_extract(a.value,'$.name') FROM message_acts a "
                          "WHERE a.message_id=d.root_id AND a.kind='name' AND a.owner='' "
                          "ORDER BY a.revision DESC LIMIT 1) AS name FROM dossier_moves d "
                          "JOIN messages m ON m.id=d.root_id JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
                          "WHERE (d.from_topic_id=:topic OR d.topic_id=:topic) AND d.id>:cursor "
                          "AND d.id=(SELECT max(q.id) FROM dossier_moves q WHERE q.root_id=d.root_id AND (q.from_topic_id=:topic OR q.topic_id=:topic)) "
                          "AND " + VISIBLE + " AND " + READABLE +
                          " ORDER BY d.id LIMIT :limit", {"topic": topic["id"], "cursor": args.get("cursor", 0), "limit": limit + 1, "actor": actor}).fetchall()
        items, arrivals = [], []
        for row in rows[:limit]:
            if not visible(row, actor):
                continue
            try:
                self._topic(db, actor, row["topic_id"])
                self._message_access(db, actor, row["root_id"])
            except Refusal:
                continue
            if row["topic_id"] == topic["id"]:
                arrivals.append({"root_id": row["root_id"], "seq": row["seq"]})
            else:
                # Metadata only: an unnamed root does not disclose its words through this pointer read.
                items.append({"id": row["id"], "root_id": row["root_id"], "topic_id": row["topic_id"], "title": row["title"],
                              "actor_id": row["actor_id"], "at_ms": row["at_ms"], "name": row["name"] or None})
        return {"instance_id": self.instance_id, "topic_id": topic["id"], "items": items, "arrivals": arrivals, "membership_revision": membership_revision(db, topic["id"], actor),
                "next_cursor": rows[limit - 1]["id"] if len(rows) > limit else None}
