from __future__ import annotations

"""Read the owner's answer to the writer's Ask as a preview acceptance."""

from collections import defaultdict
import json

from .message_edit import withheld
from .outcome_asks import record_ask, record_ask_ids
from .questions import QUESTION_BACK, exact_reply_start
from .removal import ACTIVE
from .stacks import MEMBERS, dossier_members
from .whispers import VISIBLE, visible


_ASK_ROWS = (
    "SELECT {extra}m.id,m.author_id,m.go_ahead,m.seq,link.value,closure.at_ms AS closed_ms,"
    "CASE WHEN thumb.value='yes' THEN coalesce("
    "(SELECT r.at_ms FROM answer_receipts r WHERE r.message_id=m.id AND r.actor_id=:owner AND r.kind='thumb' "
    "ORDER BY r.revision DESC LIMIT 1),thumb.at_ms) END AS thumb_ms "
    "FROM members d CROSS JOIN messages m ON m.id=d.id "
    "JOIN message_addressees a ON a.topic_id=m.topic_id AND a.seq=m.seq AND a.actor_id=:owner "
    "LEFT JOIN ask_cover_links link ON link.ask_id=m.id AND link.actor_id=:owner "
    "LEFT JOIN message_reactions thumb ON thumb.message_id=m.id AND thumb.actor_id=:owner AND thumb.kind='thumb' "
    "LEFT JOIN question_closures closure ON closure.message_id=m.id "
    "WHERE m.author_id={writer} AND m.intent='ask' AND m.private_to IS NULL AND link.active IS NOT 1 "
    "{source_check}"
    "AND NOT EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id=m.id) AND " + ACTIVE
)


_ASKS = MEMBERS + _ASK_ROWS.format(extra="", writer=":writer",
                                   source_check="AND EXISTS (SELECT 1 FROM members WHERE id=:payload_id) ")

# Apply the same direct-reply fences for single cards and timer batches.
# Only the already validated decision in a write may precede its operation.
_REPLIES = (
    "SELECT m.reply_to,m.id,m.seq,m.author_id,m.private_to,m.sent_ms,"
    "{go_ahead} AND (o.kind='message.answer' OR m.id=:decision) AS explicit "
    "FROM {source}messages m INDEXED BY message_reply_links "
    "LEFT JOIN operations o ON o.actor_id=m.author_id AND o.id=m.operation_id "
    "WHERE m.reply_to={ask} AND m.author_id=:owner AND o.kind IS NOT 'action.run' "
    "AND (m.private_to IS NULL OR m.private_to={writer}) "
    "AND ({closed_ms} IS NULL OR m.sent_ms<{closed_ms}) "
    "AND (m.intent IS NOT 'ask' OR NOT EXISTS (SELECT 1 FROM metadata WHERE key=:question_back||m.id)) "
    "AND (m.seq<:start OR NOT EXISTS (SELECT 1 FROM conversation_takes k WHERE k.item_id=m.reply_to "
    "AND k.kind='answer' AND k.ref=m.id AND k.part=1)) "
    "AND (NOT {go_ahead} OR m.seq<:start OR o.kind IN ('message.answer','message.close_stale') OR m.id=:decision) "
    "AND " + ACTIVE + " ORDER BY m.sent_ms,m.seq"
)


def _answer_reply(db, ask, owner, start, decision_id):
    return db.execute(
        _REPLIES.format(source="", ask=":ask", writer=":writer", go_ahead=":go_ahead", closed_ms=":closed_ms"),
        dict(ask=ask["id"], owner=owner, writer=ask["author_id"], closed_ms=ask["closed_ms"],
             question_back=QUESTION_BACK, start=start, go_ahead=ask["go_ahead"], decision=decision_id),
    )


def _answer_value(reader, ask, owner, since, replies):
    base = {"how": "answer", "by": owner}
    thumb_ms = ask["thumb_ms"]
    thumb = None if thumb_ms is None or thumb_ms < since else (
        thumb_ms, ask["seq"], dict(base, at_ms=thumb_ms, ask_id=ask["id"], thumb=True))
    choice = (json.loads(ask["value"]).get("choice") if ask["value"] else None) or {}
    first_reply = True
    for reply in replies:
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
                replies = _answer_reply(db, ask, owner, start, decision_id)
                answer = _answer_value(reader, ask, owner, since, replies)
                if (answer is not None and (earliest is None or answer[:2] < earliest[:2])
                        and not record_ask(db, ask["id"], source["workspace_id"], topic)):
                    earliest = answer
            if earliest is not None:
                settled[root] = earliest[2]
    return settled


def settled_timer_previews(db, reader, requested):
    """Batch the same answer test for the owner's already verified timer sources.

    _payload_waits has checked visibility, source membership in the current
    root and outcome ownership. Carry that root and writer through the walk.
    """
    if not requested:
        return set()
    sources = {root: payload["message_id"] for group in requested.values() for root, payload in group.items()}
    members = dossier_members(
        "SELECT s.key,s.key,m.author_id,m.sent_ms,t.workspace_id FROM json_each(:sources) s "
        "CROSS JOIN messages m ON m.id=s.value CROSS JOIN topics t ON t.id=m.topic_id WHERE m.author_id<>:owner",
        carried=("root", "writer", "since", "workspace"))
    query = members + _ASK_ROWS.format(extra="d.root,d.since,d.workspace,", writer="d.writer", source_check="")
    asks = {row["id"]: row for row in db.execute(query, dict(actor=reader, owner=reader, sources=json.dumps(sources)))
            if not withheld(row["id"])}
    if not asks:
        return set()
    replies = defaultdict(list)
    query = _REPLIES.format(source="json_each(:asks) q CROSS JOIN ", ask="q.key",
                            writer="json_extract(q.value,'$[0]')", go_ahead="json_extract(q.value,'$[1]')",
                            closed_ms="json_extract(q.value,'$[2]')")
    params = {mid: [r["author_id"], r["go_ahead"], r["closed_ms"]] for mid, r in asks.items()}
    for row in db.execute(query, dict(asks=json.dumps(params), owner=reader, start=exact_reply_start(db),
                                      question_back=QUESTION_BACK, decision=None)):
        replies[row["reply_to"]].append(row)
    answered = {mid: ask for mid, ask in asks.items()
                if _answer_value(reader, ask, reader, ask["since"], replies[mid]) is not None}
    records = record_ask_ids(db, {mid: ask["workspace"] for mid, ask in answered.items()})
    return {ask["root"] for mid, ask in answered.items() if mid not in records}
