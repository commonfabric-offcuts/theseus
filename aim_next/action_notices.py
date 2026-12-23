from __future__ import annotations

"""One private result pointer per scheduled action. No new messages or waits."""

import json

from .contract import READABLE, Refusal, _identifier, _json
from .removal import ACTIVE


def _prefix(actor):
    # Keep actor IDs containing the delimiter out of another reader's range.
    return "action-notice:" + actor.replace("%", "%25").replace(":", "%3A") + ":"


def completed(db, root, action, active, result):
    if not active.get("tell_when_done") or not active.get("set_by"):
        return
    key = _prefix(active["set_by"]) + root + ":" + action
    notice = dict(reply_id=result["reply_message_id"], outcome=result["outcome"], at_ms=result["at_ms"])
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, _json(notice)))


def pending(db, actor, workspace, excluded_workspace, excluded_root, *, quiet=()):
    # Seek this reader's pending keys, then check the exact reply, delivery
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
        "AND run.reply_to IS NOT :excluded_root AND (:workspace IS NULL OR w.id=:workspace) "
        "AND w.id IS NOT :excluded AND " + ("w.id NOT IN (SELECT value FROM json_each(:quiet)) AND " if quiet else "") +
        READABLE +
        " AND " + ACTIVE + " AND NOT EXISTS (SELECT 1 FROM deliveries d INDEXED BY ordinary_message_delivery "
        # A person's ordinary delivery is reused when edited words become unread again.
        "WHERE d.message_id=m.id AND d.recipient_id=:actor AND d.answer_id IS NULL AND d.revision=1 "
        "AND d.state='acknowledged') ORDER BY json_extract(n.value,'$.at_ms') DESC,n.key LIMIT 20",
        dict(prefix=prefix, upper=upper, actor=actor, workspace=workspace, excluded=excluded_workspace,
             excluded_root=excluded_root, quiet=_json(list(quiet))))
    items = []
    for value, topic, outcome, author, root, action, revision in rows:
        # Read at most twenty exact launch revisions. A later rename or
        # replacement must not put a different title on this result.
        row = db.execute("SELECT value FROM message_acts WHERE message_id=? AND kind='cover' AND owner='' "
                         "AND revision=?", (root, revision)).fetchone()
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
        store._change(db, "actor", actor, "action_notice", reply, 1)
    return dict(root_id=root, action_id=action, reply_id=reply, changed=bool(changed)), []
