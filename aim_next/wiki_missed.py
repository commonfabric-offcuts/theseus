"""A missed scheduled Wiki run is a normal owner Ask with a Core-owned Retry."""

from __future__ import annotations

import json

from .contract import Refusal, _json
from .health import HEALTH_ACTOR

PREFIX = "wiki-missed.v1:"


def _operation(wiki_id, tell):
    return f"wiki-missed:{wiki_id}:{tell['told_ms']}"


def notice(db, ask):
    if ask["author_id"] != HEALTH_ACTOR:
        return None
    row = db.execute("SELECT value FROM metadata WHERE key=?", (PREFIX + ask["id"],)).fetchone()
    return json.loads(row[0]) if row else None


def check(store, db, wiki, deadline):
    from .wiki_done import summary

    keeper = store._wiki_message_keeper(db, wiki)
    if keeper is None or store._closed(db, wiki["workspace_id"]):
        return
    tell = store._wiki_keeper_tell(db, wiki["id"], keeper["id"])
    if (not tell or not tell.get("scheduled") or tell.get("deadline_ms") != deadline
            or (wiki["last_run_ms"] or 0) >= tell["told_ms"]):
        return
    operation = _operation(wiki["id"], tell)
    if db.execute("SELECT 1 FROM messages WHERE author_id=? AND operation_id=?",
                  (HEALTH_ACTOR, operation)).fetchone():
        return
    # Changing access between a Tell and its deadline must neither leak the
    # Wiki nor roll back another Wiki's check or the runner's lease.
    db.execute("SAVEPOINT wiki_missed")
    try:
        topic = store._wiki_topic(db, keeper["id"], wiki["topic_id"])
        owner = topic["owner_id"]
        if topic["archived"] or topic["replaced_by"] or not store._health_author(db):
            return
        store._wiki_topic(db, owner, topic["id"], manage=True)
        body = summary(wiki["name"], " didn't finish.**")
        question = dict(actor_id=owner, text=body, options=["Retry", "Skip this run"], default="Retry", reason=None)
        snapshot = store._writing(dict(body=body, intent="ask", addressees=[owner],
                                       ask_wait=dict(root_id=None, cover_revision=0, questions=[question])))
        result, _ = store._publish(db, HEALTH_ACTOR, operation, topic["id"], snapshot, topic=topic,
                                   settled_for=(keeper["id"],), supersede_questions=False)
        receipt = dict(wiki_id=wiki["id"], keeper_id=keeper["id"], tell_id=tell["message_id"])
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (PREFIX + result["message_id"], _json(receipt)))
    except Refusal:
        # Consume a refused notice once, just like a refused scheduled action.
        db.execute("ROLLBACK TO wiki_missed")
    finally:
        db.execute("RELEASE wiki_missed")


def retire(store, db, topic, wiki_id, tell):
    """Withdraw only the still-open system notice for this specific Tell."""
    if not tell or not tell.get("scheduled"):
        return []
    ask = db.execute(
        "SELECT m.id,m.topic_id,m.seq,m.author_id,m.intent,m.addressees,m.private_to FROM messages m "
        "JOIN ask_cover_links l ON l.ask_id=m.id AND l.actor_id=? AND l.active=1 "
        "WHERE m.author_id=? AND m.operation_id=? AND m.topic_id=?",
        (topic["owner_id"], HEALTH_ACTOR, _operation(wiki_id, tell), topic["id"])).fetchone()
    if not ask or (notice(db, ask) or {}).get("tell_id") != tell["message_id"]:
        return []
    _, affected = store._record_withdrawal(db, HEALTH_ACTOR, topic, ask)
    return affected


def retry(store, db, actor, topic, reply_id, missed):
    """The choice and any new Tell commit together. Never retarget a Retry."""
    wiki = store._wiki(db, actor, missed["wiki_id"])
    tell = store._wiki_keeper_tell(db, wiki["id"], missed["keeper_id"])
    if (topic["id"] != wiki["topic_id"] or actor != topic["owner_id"] or not tell
            or not tell.get("scheduled") or tell["message_id"] != missed["tell_id"]
            or (wiki["last_run_ms"] or 0) >= tell["told_ms"]):
        raise Refusal("REVISION_CONFLICT", "This Wiki run changed. Check the Wiki before retrying.")
    _, affected = store._command_wiki_tell_keeper(db, actor, {
        "operation_id": "wiki-retry:" + reply_id, "target": {"wiki_id": wiki["id"]},
        "args": {"keeper_id": missed["keeper_id"], "ask_again": True},
    }, missed_run=True)
    return affected
