from __future__ import annotations

"""One private result pointer per scheduled action. No new messages or waits."""

import json

from .contract import READABLE, Refusal, _identifier, _json
from .message_edit import revision
from .removal import ACTIVE


def _prefix(actor):
    # Keep actor IDs containing the delimiter out of another reader's range.
    return "action-notice:" + actor.replace("%", "%25").replace(":", "%3A") + ":"


# One reply can be the result of only one run. Keep its setter by immutable
# message ID so an edit can re-arm it, and index only *unseen* replies by
# reader, topic and padded sequence. Settled history is never walked on read.
WATCH = "action-sight:"


def _prefix_for_read(topic, actor):
    return "action-unseen:" + topic.encode().hex().upper() + ":" + actor.encode().hex().upper() + ":"


def _key(topic, actor, seq):
    return _prefix_for_read(topic, actor) + f"{seq:019d}"


def _watch(db, topic, actor, seq, reply, *, at_result=False):
    if db.execute("INSERT OR IGNORE INTO metadata(key,value) VALUES (?,?)", (WATCH + reply, actor)).rowcount:
        if at_result and _read_before_tracking(db, actor, seq, reply):
            return
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (_key(topic, actor, seq), reply))


def _read_before_tracking(db, actor, seq, reply):
    # Only for a reply already posted at upgrade, once, on action.result.
    # Consult the setter's committed reads since the post or last edit. The
    # operation order distinguishes a prior high-water mark in the same ms.
    rows = db.execute(
        "SELECT r.outcome," + revision() + ","
        # A range belongs to the topic containing the reply at read time.
        "coalesce((SELECT d.from_topic_id FROM dossier_move_members p "
        "CROSS JOIN dossier_moves d ON d.id=p.move_id "
        "CROSS JOIN operations o ON o.actor_id=d.actor_id AND o.id=d.operation_id "
        "WHERE p.message_id=m.id AND o.rowid>r.rowid ORDER BY p.move_id LIMIT 1),m.topic_id) "
        "FROM messages m "
        "LEFT JOIN message_revisions e ON e.message_id=m.id AND e.revision=" + revision() +
        " CROSS JOIN operations sent ON sent.actor_id=m.author_id AND sent.id=coalesce(e.operation_id,m.operation_id) "
        "CROSS JOIN operations r INDEXED BY operations_actor_recorded "
        "WHERE m.id=? AND r.actor_id=? AND r.recorded_ms>=sent.recorded_ms AND r.rowid>sent.rowid "
        "AND r.kind='topic.read_through' AND r.writer_id IS NULL "
        "AND json_extract(r.outcome,'$.status')='committed'", (reply, actor))
    for outcome, current, topic in rows:
        read = json.loads(outcome)["result"]
        if "seen_revisions" in read:
            if read["seen_revisions"].get(reply) == current:
                return True
        elif (read["topic_id"] == topic and read.get("from_seq", 0) <= seq <= read["seq"]
              and ("from_seq" not in read or current == 1)):
            return True
    return False


def watch_reply(store, db, parent, seq, reply, *, reader=None):
    # A public direct reply may be read before action.result names it. Only
    # follow outstanding scheduled runs with notification enabled at launch.
    cover = store._act_value(db, parent["reply_to"], "cover", "") or {}
    for action in cover.get("actions", ()):
        run = action.get("open") or {}
        if run.get("run_message_id") != parent["id"]:
            run = action.get("superseded_runs", {}).get(parent["id"], {})
        if reader is not None and reader != run.get("set_by"):
            continue
        if run.get("tell_when_done") and run.get("set_by"):
            _watch(db, parent["topic_id"], run["set_by"], seq, reply)
            return


def edited(db, message, seq):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (WATCH + message["id"],)).fetchone()
    if row:
        db.execute("INSERT OR IGNORE INTO metadata(key,value) VALUES (?,?)",
                   (_key(message["topic_id"], row[0], seq), message["id"]))


def move_replies(db, source, destination, members):
    # Drive the move from the bounded member list, including only watched replies.
    rows = db.execute("SELECT p.value,w.value FROM json_each(?) p CROSS JOIN metadata w ON w.key=?||p.key",
                      (_json({m["id"]: m["seq"] for m in members}), WATCH))
    db.executemany("UPDATE metadata SET key=? WHERE key=?",
                   [(_key(destination, actor, seq), _key(source, actor, seq)) for seq, actor in rows])


def read_through(store, db, actor, topic, start, through, versions=None, *, original_only=False):
    # A subscription copy can start settled, or there may be no delivery.
    # Explicit sightings have already passed the current revision and scope
    # check in topic.read_through. Older ranges prove first revisions only.
    if versions is not None and not versions:
        return []
    args = dict(prefix=_prefix_for_read(topic, actor), lo=_key(topic, actor, start), hi=_key(topic, actor, through),
                topic=topic, actor=actor)
    if versions is None and start == through and not original_only:
        # An explicit ack, reaction or reply can also precede action.result
        # across an upgrade. Locate just that message and its outstanding Run.
        parent = db.execute(
            "SELECT run.id,run.reply_to,run.topic_id,m.id AS reply FROM messages m "
            "CROSS JOIN messages run ON run.id=m.reply_to AND run.topic_id=m.topic_id "
            "CROSS JOIN operations op ON op.actor_id=run.author_id AND op.id=run.operation_id "
            "CROSS JOIN topics t ON t.id=m.topic_id CROSS JOIN workspaces w ON w.id=t.workspace_id "
            "WHERE m.seq=:seq AND m.topic_id=:topic AND m.private_to IS NULL AND op.kind='action.run' "
            "AND NOT EXISTS (SELECT 1 FROM metadata WHERE key=:watch||m.id) AND " + READABLE + " AND " + ACTIVE,
            dict(seq=through, topic=topic, watch=WATCH, actor=actor)).fetchone()
        if parent:
            watch_reply(store, db, parent, through, parent["reply"], reader=actor)
    if versions is None:
        source = "metadata s CROSS JOIN messages m ON m.id=s.value "
    else:
        args["seen"] = _json(versions)
        source = ("json_each(:seen) v CROSS JOIN messages m ON m.id=v.key CROSS JOIN metadata s "
                  "ON s.key=:prefix||printf('%019d',m.seq) AND s.value=m.id ")
    rows = db.execute(
        "SELECT s.key,m.id," + revision() + " FROM " + source +
        "CROSS JOIN topics t ON t.id=m.topic_id CROSS JOIN workspaces w ON w.id=t.workspace_id "
        "WHERE s.key BETWEEN :lo AND :hi AND m.topic_id=:topic AND m.private_to IS NULL AND " +
        READABLE + " AND " + ACTIVE, args).fetchall()
    affected = []
    for key, reply, current in rows:
        if original_only and current != 1:
            continue
        db.execute("DELETE FROM metadata WHERE key=?", (key,))
        store._change(db, "actor", actor, "action_notice", reply, current)
        affected.append(dict(kind="action_notice", id=reply, version=current))
    return affected


def _forget(db, actor, reply):
    row = db.execute("SELECT topic_id,seq FROM messages WHERE id=?", (reply,)).fetchone()
    if row:
        db.execute("DELETE FROM metadata WHERE key IN (?,?)", (_key(row[0], actor, row[1]), WATCH + reply))


def forget_candidates(db, run, keep=None):
    if not run.get("tell_when_done") or not run.get("set_by"):
        return
    rows = db.execute("SELECT id,topic_id,seq FROM messages INDEXED BY message_reply_links "
                      "WHERE reply_to=? AND id IS NOT ?", (run["run_message_id"], keep))
    db.executemany("DELETE FROM metadata WHERE key IN (?,?)",
                   [(_key(topic, run["set_by"], seq), WATCH + reply) for reply, topic, seq in rows])


def completed(db, root, action, active, result):
    if not active.get("tell_when_done") or not active.get("set_by"):
        return
    key = _prefix(active["set_by"]) + root + ":" + action
    prior = db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
    if prior:
        _forget(db, active["set_by"], json.loads(prior[0])["reply_id"])
    forget_candidates(db, active, result["reply_message_id"])
    # The owner may have posted before sighting tracking was deployed.
    # Keep an earlier read if this reply already has one.
    topic, seq = db.execute("SELECT topic_id,seq FROM messages WHERE id=?", (result["reply_message_id"],)).fetchone()
    _watch(db, topic, active["set_by"], seq, result["reply_message_id"], at_result=True)
    notice = dict(reply_id=result["reply_message_id"], outcome=result["outcome"], at_ms=result["at_ms"])
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, _json(notice)))


def pending(db, actor, workspaces_json, excluded_workspace, excluded_root, *, quiet=()):
    # Seek this reader's pending keys, then check the exact reply, sighting
    # and current topic access. Never walk the topic or its cover history.
    prefix = _prefix(actor)
    upper = prefix[:-1] + ";"
    # Keep the common empty read to a single covering-index seek.
    if not db.execute("SELECT 1 FROM metadata WHERE key>=? AND key<? LIMIT 1", (prefix, upper)).fetchone():
        return []
    rows = db.execute(
        "SELECT n.value,m.topic_id,t.workspace_id,m.author_id,run.reply_to,"
        "json_extract(op.outcome,'$.result.action_id'),json_extract(op.outcome,'$.result.cover_revision') "
        "FROM metadata n CROSS JOIN messages m ON m.id=json_extract(n.value,'$.reply_id') "
        "CROSS JOIN messages run ON run.id=m.reply_to AND run.topic_id=m.topic_id "
        "CROSS JOIN operations op ON op.actor_id=run.author_id AND op.id=run.operation_id AND op.kind='action.run' "
        "CROSS JOIN topics t ON t.id=m.topic_id CROSS JOIN workspaces w ON w.id=t.workspace_id "
        "WHERE n.key>=:prefix AND n.key<:upper AND t.replaced_by IS NULL AND m.private_to IS NULL "
        "AND run.reply_to IS NOT :excluded_root AND w.id IS NOT :excluded AND " +
        ("w.id IN (SELECT value FROM json_each(:workspaces)) AND " if workspaces_json is not None else "") +
        ("w.id NOT IN (SELECT value FROM json_each(:quiet)) AND " if quiet else "") +
        READABLE +
        " AND " + ACTIVE + " AND EXISTS (SELECT 1 FROM metadata s WHERE s.key="
        "'action-unseen:'||hex(m.topic_id)||':'||hex(:actor)||':'||printf('%019d',m.seq) "
        "AND s.value=m.id) "
        "ORDER BY json_extract(n.value,'$.at_ms') DESC,n.key LIMIT 20",
        dict(prefix=prefix, upper=upper, actor=actor, workspaces=workspaces_json, excluded=excluded_workspace,
             excluded_root=excluded_root, quiet=_json(list(quiet))))
    items = []
    for value, topic, outcome, author, root, action, launched in rows:
        # Read at most twenty exact launch revisions. A later rename or
        # replacement must not put a different title on this result.
        row = db.execute("SELECT value FROM message_acts WHERE message_id=? AND kind='cover' AND owner='' "
                         "AND revision=?", (root, launched)).fetchone()
        actions = json.loads(row[0]).get("actions", ()) if row else ()
        text = next((a["text"] for a in actions if a["id"] == action), None)
        items.append(dict(json.loads(value), root_id=root, action_id=action, text=text, owner=author,
                          topic_id=topic, workspace_id=outcome))
    return items


def seen(store, db, actor, envelope):
    target, args = envelope["target"], envelope["args"]
    if set(target) != {"message_id"} or set(args) != {"action_id", "reply_id"}:
        raise Refusal("INVALID_ARGUMENT", "Name the root, action and displayed reply")
    if store._actor_kind(db, actor) != "human":
        raise Refusal("FORBIDDEN", "Only the person receiving a notice can dismiss it")
    root = _identifier(target["message_id"], "message_id")
    action = _identifier(args["action_id"], "action_id")
    reply = _identifier(args["reply_id"], "reply_id")
    key = _prefix(actor) + root + ":" + action
    changed = db.execute("DELETE FROM metadata WHERE key=? AND json_extract(value,'$.reply_id')=?",
                         (key, reply)).rowcount
    if changed:
        _forget(db, actor, reply)
        store._change(db, "actor", actor, "action_notice", reply, 1)
    return dict(root_id=root, action_id=action, reply_id=reply, changed=bool(changed)), []
