from __future__ import annotations

"""Read the owner's answer to the writer's Ask as a preview acceptance."""

import json

from .message_edit import withheld
from .outcome_asks import record_ask
from .questions import QUESTION_BACK, exact_reply_start
from .removal import ACTIVE
from .stacks import MEMBERS
from .whispers import VISIBLE, visible


_ASKS = MEMBERS + (
    "SELECT m.id,m.author_id,m.go_ahead,m.seq,link.value,closure.at_ms AS closed_ms,"
    "CASE WHEN thumb.value='yes' THEN coalesce("
    "(SELECT r.at_ms FROM answer_receipts r WHERE r.message_id=m.id AND r.actor_id=:owner AND r.kind='thumb' "
    "ORDER BY r.revision DESC LIMIT 1),thumb.at_ms) END AS thumb_ms "
    "FROM members d CROSS JOIN messages m ON m.id=d.id "
    "JOIN message_addressees a ON a.topic_id=m.topic_id AND a.seq=m.seq AND a.actor_id=:owner "
    "LEFT JOIN ask_cover_links link ON link.ask_id=m.id AND link.actor_id=:owner "
    "LEFT JOIN message_reactions thumb ON thumb.message_id=m.id AND thumb.actor_id=:owner AND thumb.kind='thumb' "
    "LEFT JOIN question_closures closure ON closure.message_id=m.id "
    "WHERE m.author_id=:writer AND m.intent='ask' AND m.private_to IS NULL AND link.active IS NOT 1 "
    "AND EXISTS (SELECT 1 FROM members WHERE id=:payload_id) "
    "AND NOT EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id=m.id) AND " + ACTIVE
)


def _answer_reply(db, ask, owner, start, decision_id):
    # Apply the same direct-reply fences as answered_since. A written reply
    # to a human go-ahead needs its answer act. Only the already validated
    # decision in this write can arrive before its operation row.
    return db.execute(
        "SELECT m.id,m.seq,m.author_id,m.private_to,m.sent_ms,"
        ":go_ahead AND (o.kind='message.answer' OR m.id=:decision) AS explicit "
        "FROM messages m INDEXED BY message_reply_links "
        "LEFT JOIN operations o ON o.actor_id=m.author_id AND o.id=m.operation_id "
        "WHERE m.reply_to=:ask AND m.author_id=:owner AND o.kind IS NOT 'action.run' "
        "AND (m.private_to IS NULL OR m.private_to=:writer) "
        "AND (:closed_ms IS NULL OR m.sent_ms<:closed_ms) "
        "AND (m.intent IS NOT 'ask' OR NOT EXISTS (SELECT 1 FROM metadata WHERE key=:question_back||m.id)) "
        "AND (m.seq<:start OR NOT EXISTS (SELECT 1 FROM conversation_takes k WHERE k.item_id=m.reply_to "
        "AND k.kind='answer' AND k.ref=m.id AND k.part=1)) "
        "AND (NOT :go_ahead OR m.seq<:start OR o.kind IN ('message.answer','message.close_stale') OR m.id=:decision) "
        "AND " + ACTIVE + " ORDER BY m.sent_ms,m.seq",
        dict(ask=ask["id"], owner=owner, writer=ask["author_id"], closed_ms=ask["closed_ms"],
             question_back=QUESTION_BACK, start=start, go_ahead=ask["go_ahead"], decision=decision_id),
    )


def _answer_value(db, reader, ask, owner, since, start, decision_id):
    base = {"how": "answer", "by": owner}
    thumb_ms = ask["thumb_ms"]
    thumb = None if thumb_ms is None or thumb_ms < since else (
        thumb_ms, ask["seq"], dict(base, at_ms=thumb_ms, ask_id=ask["id"], thumb=True))
    choice = (json.loads(ask["value"]).get("choice") if ask["value"] else None) or {}
    first_reply = True
    for reply in _answer_reply(db, ask, owner, start, decision_id):
        if withheld(reply["id"]):
            continue
        # A follow-up to an already answered Ask doesn't answer it again.
        # The explicit go-ahead control can record a changed decision.
        at_ms = reply["sent_ms"]
        settling = reply["explicit"] or (first_reply and (thumb_ms is None or at_ms < thumb_ms))
        first_reply = False
        if not settling or at_ms < since:
            continue
        done = dict(base, at_ms=at_ms)
        if visible(reply, reader):
            done.update(message_id=reply["id"], seq=reply["seq"])
            if choice.get("reply_id") == reply["id"]:
                if choice.get("kind") == "stale":
                    done["stale"] = True
                else:
                    done["option"] = choice["option"]
        words = (at_ms, reply["seq"], done)
        return min(thumb, words, key=lambda answer: answer[:2]) if thumb else words
    return thumb


def preview_answers(db, reader, requested, *, decision_id=None):
    """Project acceptance only for the supplied pending preview/page covers."""
    if not requested:
        return {}
    start = exact_reply_start(db)
    settled = {}
    for topic, payloads in requested.items():
        for root, payload in payloads.items():
            source = db.execute(
                "SELECT m.sent_ms,m.author_id,w.owner_id,t.workspace_id FROM messages m "
                "JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
                "WHERE m.id=:id AND m.topic_id=:topic AND " + VISIBLE + " AND " + ACTIVE +
                " AND NOT EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id=m.id)",
                dict(id=payload["message_id"], topic=topic, actor=reader),
            ).fetchone()
            if source is None or source["author_id"] == source["owner_id"] or withheld(payload["message_id"]):
                continue
            owner, since = source["owner_id"], source["sent_ms"]
            rows = db.execute(_ASKS, dict(root=root, writer=source["author_id"], owner=owner, actor=reader,
                                         payload_id=payload["message_id"]))
            earliest = None
            for ask in rows:
                if withheld(ask["id"]):
                    continue
                answer = _answer_value(db, reader, ask, owner, since, start, decision_id)
                if (answer is not None and (earliest is None or answer[:2] < earliest[:2])
                        and not record_ask(db, ask["id"], source["workspace_id"], topic)):
                    earliest = answer
            if earliest is not None:
                settled[root] = earliest[2]
    return settled
