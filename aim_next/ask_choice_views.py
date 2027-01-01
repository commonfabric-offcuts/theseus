from __future__ import annotations

"""Read the choice record only through the public Ask and its matching reply."""

import json

from .ask_cover import has_stale_choices
from .contract import READABLE
from .message_edit import held_refusal, is_held, mark, revision, withheld
from .outcome_asks import record_ask
from .reactions import answered_since, answered_yes, reaction_row


ANSWERED = "active=0 AND json_type(value,'$.choice')='object'"
MAX_COVER_ANSWERS = 8
DECISION_RECENCY_MS = 10 * 60 * 1000
COVER_ANSWERS = ("SELECT l.ask_id,l.actor_id,l.value,l.active FROM messages root "
                 "CROSS JOIN ask_cover_links l ON l.topic_id=root.topic_id AND l.root_id=root.id "
                 "CROSS JOIN messages m ON m.id=json_extract(l.value,'$.choice.reply_id') "
                 "WHERE root.id=? AND " + ANSWERED +
                 " ORDER BY m.sent_ms DESC,m.seq DESC LIMIT %d" % MAX_COVER_ANSWERS)


def _public_message(db, reader, message_id):
    if withheld(message_id):
        return None
    return db.execute(
        "SELECT m.id,m.topic_id,m.author_id,m.reply_to,m.intent,m.go_ahead,m.sent_ms,m.seq," + revision() + " AS revision,"
        "t.workspace_id,t.archived,t.replaced_by,t.kind AS topic_kind," + READABLE + " AS topic_readable "
        "FROM messages m CROSS JOIN topics t ON t.id=m.topic_id "
        "CROSS JOIN workspaces w INDEXED BY sqlite_autoindex_workspaces_1 ON w.id=t.workspace_id "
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
        "kind": choice.get("kind", "choice"), "ask_id": ask["id"], "question_revision": question["revision"],
        "actor_id": link["actor_id"], "reply_id": reply["id"], "option": mark(reply["id"], 1, choice["option"]),
        "ordinal": choice["ordinal"], "at_ms": reply["sent_ms"],
    }


def _row(question, answer, actions):
    row = dict({key: question[key] for key in ("ask_id", "actor_id", "revision", "text", "options", "default", "reason")},
               answer=answer, **actions)
    if "closes" in question:
        row["closes"] = question["closes"]
    if not answer and question.get("record_undone"):
        row["record_undone"] = True
    if answer and answer["kind"] == "stale":
        row["stale_generation"] = question.get("stale_generation", 0)
    return row


def _reopen_actions(db, reader, ask, answer):
    result = {"can_choose": False}
    if (answer["kind"] != "stale" or reader not in (ask["author_id"], answer["actor_id"])
            or not ask["topic_readable"] or ask["archived"] or ask["replaced_by"] is not None):
        return result
    can_reopen = db.execute(
        "SELECT NOT EXISTS (SELECT 1 FROM question_closures WHERE message_id=:ask) "
        "AND NOT EXISTS (SELECT 1 FROM message_withdrawals WHERE message_id=:ask) "
        "AND NOT EXISTS (SELECT 1 FROM message_revisions WHERE message_id=:reply AND revision>1) "
        "AND NOT EXISTS (SELECT 1 FROM message_edit_sessions WHERE message_id=:reply AND state='open') "
        "AND NOT EXISTS (SELECT 1 FROM outcome_reached WHERE workspace_id=:workspace) "
        "AND NOT EXISTS (SELECT 1 FROM outcome_ends WHERE workspace_id=:workspace AND state<>'open')",
        {"ask": ask["id"], "reply": answer["reply_id"], "workspace": ask["workspace_id"]}).fetchone()[0]
    member = answer["actor_id"]
    topic = {"id": ask["topic_id"], "kind": ask["topic_kind"]}
    if (can_reopen and not record_ask(db, ask["id"], ask["workspace_id"], ask["topic_id"])
            and not answered_yes(reaction_row(db, member, ask["id"], "thumb"))
            and not answered_since(db, topic, member, ask, excluding=answer["reply_id"])):
        result["can_reopen_stale"] = True
    return result


def _actions(db, reader, ask, question):
    if (reader != question["actor_id"] or not ask["topic_readable"] or ask["archived"]
            or ask["replaced_by"] is not None
            or record_ask(db, ask["id"], ask["workspace_id"], ask["topic_id"])):
        return {"can_choose": False}
    active = db.execute(
        "SELECT EXISTS (SELECT 1 FROM topic_waiting WHERE topic_id=? AND actor_id=? AND archived=0 AND ask_message_id IS NOT NULL) "
        "AND NOT EXISTS (SELECT 1 FROM outcome_reached WHERE workspace_id=?) "
        "AND NOT EXISTS (SELECT 1 FROM outcome_ends WHERE workspace_id=? AND state<>'open')",
        (ask["topic_id"], reader, ask["workspace_id"], ask["workspace_id"])).fetchone()[0] == 1
    if active and not ask["go_ahead"] and ask["revision"] > question["revision"]:
        return {"can_choose": False, "can_reply_after_edit": True}
    current = active and ask["revision"] == question["revision"]
    actions = {"can_choose": current and not ask["go_ahead"] and bool(question["options"])}
    if current and question["options"] in (["Read this chat", "Not now"], ["Dismiss"]):
        from .imessage_chats import ASK, _metadata
        if _metadata(db, ASK + ask["id"]):
            return {"can_choose": True, "group_chat": True}
    if current and has_stale_choices(ask, question):
        actions["can_close_stale"] = True
        actions["stale_generation"] = question.get("stale_generation", 0)
    return actions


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
        if link["active"] and link["actor_id"] in waiting_on and (question["options"] or has_stale_choices(ask, question)):
            rows.append(_row(question, None, _actions(db, reader, ask, question)))
        else:
            answer = _answer(db, reader, ask, link, question)
            if answer is not None:
                rows.append(_row(question, answer, _reopen_actions(db, reader, ask, answer)))
    return rows


def cover_wait_actions(db, reader, wait):
    if not wait.get("ask_id") or not (wait.get("options") or wait.get("default")):
        return {}
    # A historical manual wait can link to a message without carrying an
    # answerable question. Never infer a choice or a recipient from the link.
    if not {"actor_id", "revision", "options"} <= wait.keys():
        return {}
    ask = _public_message(db, reader, wait["ask_id"])
    return _actions(db, reader, ask, wait) if ask is not None and ask["intent"] == "ask" else {}


def cover_answer_links(db, roots):
    """Scan linked waits once per requested topic. Keep the same per-cover
    cutoff before applying the reader's visibility and reopening rules."""
    links = {}
    rows = db.execute(
        "WITH wanted AS (SELECT m.id,m.topic_id FROM json_each(?) r CROSS JOIN messages m ON m.id=r.value), "
        "ranked AS (SELECT l.root_id,l.ask_id,l.actor_id,l.value,l.active,"
        " row_number() OVER (PARTITION BY l.root_id ORDER BY m.sent_ms DESC,m.seq DESC) AS n "
        " FROM (SELECT DISTINCT topic_id FROM wanted) t "
        " CROSS JOIN ask_cover_links l INDEXED BY linked_topic_waits ON l.topic_id=t.topic_id "
        " CROSS JOIN messages m ON m.id=json_extract(l.value,'$.choice.reply_id') "
        " WHERE (l.root_id,l.topic_id) IN (SELECT id,topic_id FROM wanted) AND " + ANSWERED +
        ") SELECT * FROM ranked WHERE n<=? ORDER BY root_id,n", (json.dumps(roots), MAX_COVER_ANSWERS))
    for row in rows:
        links.setdefault(row["root_id"], []).append(row)
    return links


def cover_answers(db, reader, root_id, *, links=None):
    rows = []
    for link in db.execute(COVER_ANSWERS, (root_id,)) if links is None else links.get(root_id, ()):
        ask = _public_message(db, reader, link["ask_id"])
        if ask is not None and ask["intent"] == "ask":
            question = json.loads(link["value"])
            answer = _answer(db, reader, ask, link, question)
            if answer is not None:
                rows.append(_row(question, answer, _reopen_actions(db, reader, ask, answer)))
    return rows


def cover_decision_words(db, reader, root_id, reply_id, cover_ms, *, decision_only_revision=None, agent_now=None):
    """Validate the one recorded choice named by a cover quotation."""
    link = db.execute(
        "SELECT l.ask_id,l.actor_id,l.value,l.active FROM messages m "
        "JOIN ask_cover_links l ON l.ask_id=m.reply_to AND l.actor_id=m.author_id "
        "WHERE m.id=? AND l.root_id=? AND l.active=0", (reply_id, root_id),
    ).fetchone()
    if link is None:
        return None
    ask = _public_message(db, reader, link["ask_id"])
    if ask is None or ask["intent"] != "ask":
        return None
    question = json.loads(link["value"])
    answer = _answer(db, reader, ask, link, question)
    if answer is None or answer["kind"] != "choice" or answer["reply_id"] != reply_id:
        return None
    age = cover_ms - answer["at_ms"]
    if age < (0 if decision_only_revision is not None else DECISION_RECENCY_MS):
        return None
    if age == 0:
        # The answer and the act clearing its wait can share a timestamp.
        # Walk only this timestamp and its preceding revision so another
        # wait clearing in the same tick cannot hide or antedate this one.
        preceding = db.execute(
            "WITH RECURSIVE recent(revision,at_ms,value) AS ("
            "SELECT revision,at_ms,value FROM message_acts "
            "WHERE message_id=:root AND kind='cover' AND owner='' AND revision=:revision "
            "UNION ALL SELECT p.revision,p.at_ms,p.value FROM recent r "
            "JOIN message_acts p ON p.message_id=:root AND p.kind='cover' AND p.owner='' AND p.revision=r.revision-1 "
            "WHERE r.at_ms=:at_ms) "
            "SELECT 1 FROM recent r, json_each(r.value,'$.waiting') w WHERE r.revision<:revision "
            "AND json_extract(w.value,'$.ask_id')=:ask AND json_extract(w.value,'$.actor_id')=:actor LIMIT 1",
            {"root": root_id, "revision": decision_only_revision, "at_ms": cover_ms,
             "ask": ask["id"], "actor": link["actor_id"]}).fetchone()
        if preceding is None:
            return None
    if agent_now is not None:
        for message_id in (ask["id"], reply_id):
            if is_held(db, message_id, agent_now):
                raise held_refusal(message_id)
    return f"{question['text']} → {answer['option']}"
