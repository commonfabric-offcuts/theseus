from __future__ import annotations

"""Read the choice record only through the public Ask and its matching reply."""

import json

from .contract import READABLE
from .message_edit import mark, revision, withheld
from .outcome_asks import record_ask


ANSWERED = "active=0 AND json_type(value,'$.choice')='object'"
CHOICE_INDEX_UP = [
    "CREATE INDEX cover_choice_answers ON ask_cover_links(root_id, ask_seq DESC, actor_id) WHERE " + ANSWERED,
]
CHOICE_INDEX_DOWN = ("DROP INDEX cover_choice_answers",)
MAX_COVER_ANSWERS = 8
COVER_ANSWERS = ("SELECT ask_id,actor_id,value,active FROM ask_cover_links WHERE root_id=? AND " + ANSWERED +
                 " ORDER BY ask_seq DESC,actor_id LIMIT %d" % MAX_COVER_ANSWERS)


def _public_message(db, reader, message_id):
    if withheld(message_id):
        return None
    return db.execute(
        "SELECT m.id,m.topic_id,m.author_id,m.reply_to,m.intent,m.go_ahead,m.sent_ms," + revision() + " AS revision,"
        "t.workspace_id,t.archived,t.replaced_by," + READABLE + " AS topic_readable "
        "FROM messages m JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
        "WHERE m.id=:id AND m.private_to IS NULL "
        "AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id) AND (" + READABLE +
        " OR EXISTS (SELECT 1 FROM deliveries d JOIN delivery_reasons dr ON dr.delivery_id=d.id "
        "WHERE d.message_id=m.id AND d.recipient_id=:actor AND dr.reason='addressed'))",
        {"id": message_id, "actor": reader}).fetchone()


def _answer(db, reader, ask, link, question):
    choice = question.get("choice")
    if link["active"] or not isinstance(choice, dict):
        return None
    reply = _public_message(db, reader, choice["reply_id"])
    if (reply is None or reply["reply_to"] != ask["id"] or reply["author_id"] != link["actor_id"]
            or reply["topic_id"] != ask["topic_id"]):
        return None
    return {
        "kind": "choice", "ask_id": ask["id"], "question_revision": question["revision"],
        "actor_id": link["actor_id"], "reply_id": reply["id"], "option": mark(reply["id"], 1, choice["option"]),
        "ordinal": choice["ordinal"], "at_ms": reply["sent_ms"],
    }


def _row(question, answer, can_choose):
    return dict({key: question[key] for key in ("ask_id", "actor_id", "revision", "text", "options", "default", "reason")},
                answer=answer, can_choose=can_choose)


def _can_choose(db, reader, ask, question):
    if (reader != question["actor_id"] or not ask["topic_readable"] or ask["archived"] or ask["go_ahead"]
            or ask["replaced_by"] is not None or ask["revision"] != question["revision"]
            or record_ask(db, ask["id"], ask["workspace_id"], ask["topic_id"])):
        return False
    return db.execute(
        "SELECT EXISTS (SELECT 1 FROM topic_waiting WHERE topic_id=? AND actor_id=? AND archived=0 AND ask_message_id IS NOT NULL) "
        "AND NOT EXISTS (SELECT 1 FROM outcome_reached WHERE workspace_id=?) "
        "AND NOT EXISTS (SELECT 1 FROM outcome_ends WHERE workspace_id=? AND state<>'open')",
        (ask["topic_id"], reader, ask["workspace_id"], ask["workspace_id"])).fetchone()[0] == 1


def reply_choice(db, reader, reply_id, ask_id, author_id):
    if not ask_id:
        return None
    link = db.execute("SELECT ask_id,actor_id,value,active FROM ask_cover_links WHERE ask_id=? AND actor_id=? AND " + ANSWERED,
                      (ask_id, author_id)).fetchone()
    if link is None:
        return None
    question = json.loads(link["value"])
    if question["choice"]["reply_id"] != reply_id:
        return None
    ask = _public_message(db, reader, ask_id)
    return _answer(db, reader, ask, link, question) if ask is not None and ask["intent"] == "ask" else None


def ask_rows(db, reader, ask_id, waiting_on):
    links = db.execute("SELECT ask_id,actor_id,value,active FROM ask_cover_links WHERE ask_id=? ORDER BY actor_id LIMIT 4",
                       (ask_id,)).fetchall()
    if not links:
        return []
    ask = _public_message(db, reader, ask_id)
    if ask is None:
        return []
    rows = []
    for link in links:
        question = json.loads(link["value"])
        if link["active"] and link["actor_id"] in waiting_on and question["options"]:
            rows.append(_row(question, None, _can_choose(db, reader, ask, question)))
        else:
            answer = _answer(db, reader, ask, link, question)
            if answer is not None:
                rows.append(_row(question, answer, False))
    return rows


def cover_wait_choice(db, reader, wait):
    if not wait.get("ask_id") or not wait.get("options"):
        return None
    ask = _public_message(db, reader, wait["ask_id"])
    return _can_choose(db, reader, ask, wait) if ask is not None else None


def cover_answers(db, reader, root_id):
    rows = []
    for link in db.execute(COVER_ANSWERS, (root_id,)):
        ask = _public_message(db, reader, link["ask_id"])
        if ask is not None and ask["intent"] == "ask":
            question = json.loads(link["value"])
            answer = _answer(db, reader, ask, link, question)
            if answer is not None:
                rows.append(_row(question, answer, False))
    return rows
