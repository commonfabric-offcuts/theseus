from __future__ import annotations

"""Prepare the private daily Health notice using the reader's current waits."""

from .contract import LIMITS
from .query_links import query_link
from .unfollow import Routes

DAY_MS = 24 * 60 * 60_000
DUE_KEY = "health_owner_waits_due_ms"


def deadline(db):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (DUE_KEY,)).fetchone()
    return int(row[0]) if row is not None else None


def schedule(db, due_ms):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) "
               "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (DUE_KEY, str(due_ms)))


def _cover_since(db, root, wait, payload):
    """An actionable cover field ages across revisions that leave that field in place."""
    from .cover_values import stored_value

    since = None
    for value, written in db.execute(
            "SELECT value,at_ms FROM message_acts WHERE message_id=? AND kind='cover' AND owner='' "
            "ORDER BY revision DESC", (root,)):
        cover = stored_value(value)
        if payload is not None:
            saved = cover["payload"] or {}
            present = (saved.get("message_id") == payload["message_id"]
                       and saved.get("kind") == payload.get("kind") and not saved.get("done"))
        else:
            present = wait in cover["waiting"]
        if not present:
            break
        since = written
    return since


def _old_waits(store, db, owner, workspace_id, cutoff, routes=None):
    routes = routes or Routes(db, owner)
    for row, authors, _ in store._counted_waiting_dossiers(db, owner, workspace_id=workspace_id):
        root = row["message_id"]
        older = []
        for source, wait, payload in routes.entries(workspace_id, authors):
            since = source["sent_ms"] if wait.get("ask_id") else _cover_since(db, root, wait, payload)
            if since is not None and since < cutoff:
                kind = "to_accept" if payload is not None else "questions"
                older.append((since, source["id"], kind))
        if older:
            since, message_id, kind = min(older)
            yield since, row["topic_id"], message_id, kind


def draft(store, db, now):
    """Read only. Check the snapshot again before recording a notice."""
    due = deadline(db)
    if due is None or due > now:
        return None
    drafts, readers = {}, {}
    for owner, outcome in db.execute(
            "SELECT w.owner_id,w.id FROM workspaces w JOIN actors a ON a.id=w.owner_id "
            "WHERE a.kind='human' AND a.enabled=1 ORDER BY w.owner_id,w.id"):
        if store._closed(db, outcome) is not None:
            continue
        conversation = store._conversation_of(db, outcome)
        if conversation is None:
            continue
        if owner not in readers:
            readers[owner] = Routes(db, owner)
        waits = list(_old_waits(store, db, owner, outcome, now - DAY_MS, readers[owner]))
        if waits:
            drafts.setdefault(owner, (conversation, []))[1].extend(waits)
    return due, [(owner, conversation, _body(waits, now)) for owner, (conversation, waits) in drafts.items()]


def _body(waits, now):
    plural = "dossier" if len(waits) == 1 else "dossiers"
    heading = f"Health: {len(waits)} {plural} have waits on you older than one day."
    if len(waits) == 1:
        heading = "Health: 1 dossier has a wait on you older than one day."
    lines = [heading, ""]
    trailer = "More open waits are listed under For you."
    remaining = LIMITS["body_utf8_bytes"] - len((heading + "\n\n" + trailer + "\n").encode())
    for since, topic_id, message_id, kind in sorted(waits):
        label = "Open question" if kind == "questions" else "Open item to accept"
        hours = (now - since) // (60 * 60_000)
        path = query_link({"topic": topic_id, "message": message_id})
        line = f"- [{label}]({path}) · {hours} hours"
        remaining -= len(line.encode()) + 1
        if remaining < 0:
            lines.append(trailer)
            break
        lines.append(line)
    return "\n".join(lines)
