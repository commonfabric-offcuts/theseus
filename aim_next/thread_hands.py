from __future__ import annotations

"""Reader-specific handoffs, derived from the visible members of one page."""

from collections import defaultdict
import json

from . import delivery
from .blocking import ASK_COLUMNS, ask_waits
from .message_edit import withheld
from .operation_records import NOT_RUN_NOTICE
from .removal import ACTIVE


QUIET_MS = 20 * 60 * 1000


def _state(hands, message=None, *, reason=None, sign=None, who=None, count=0, since=None):
    return dict(hands=hands, message_id=message, reason=reason, sign=sign, who=who, agent_count=count, since=since)


def _cards(db, ids):
    # The caller has already checked membership and whisper visibility.
    # A visible removal marker is not an answer. A partial response can
    # keep the wait active but cannot settle it.
    if not ids:
        return {}
    return {row["id"]: row for row in db.execute(f"""
        SELECT {ASK_COLUMNS},a.kind AS author_kind,
          EXISTS (SELECT 1 FROM conversation_takes t INDEXED BY item_takes
                  WHERE t.item_id=m.reply_to AND t.kind='answer' AND t.ref=m.id AND t.part=1) AS part
        FROM json_each(?) wanted CROSS JOIN messages m ON m.id=wanted.value
        JOIN actors a ON a.id=m.author_id
        WHERE {ACTIVE} AND {NOT_RUN_NOTICE.format(m="m")}
          AND NOT EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id=m.id)
        """, (json.dumps(ids),)) if not withheld(row["id"])}


def add_hands(db, actor, topic, rows, sends, unread):
    """Use the list's own membership and unread walk, including replies outside the preview."""
    needed = []
    for row in rows:
        members = sends[row["root_id"]]
        first = min((seq for seq, _, author, _ in members if author == actor), default=None)
        if first is not None:
            needed.extend(mid for seq, mid, _, intent in members if seq >= first or intent == "ask")
    cards = _cards(db, needed)
    pending = {}
    for row in rows:
        members = [cards[mid] for _, mid, _, _ in sorted(sends[row["root_id"]]) if mid in cards]
        mine = next((m for m in reversed(members) if m["author_id"] == actor), None)
        if mine is None:
            row.update(_state("none"))
            continue
        public = [m for m in members if m["author_kind"] == "agent" and m["private_to"] is None]
        ask = next((m for m in public if m["intent"] == "ask" and ask_waits(db, topic, m, actor)), None)
        # Writing a follow-up does not read an earlier reply. Until it has
        # been read, that reply outranks a quiet wait on the newer message.
        first = next(m["seq"] for m in members if m["author_id"] == actor)
        answers = [m for m in public if m["seq"] > first and not m["part"]]
        fresh = next((m for m in reversed(answers) if m["id"] in unread), None)
        if ask or fresh or (answers and answers[-1]["seq"] > mine["seq"]):
            source = ask or fresh or answers[-1]
            reason = "ask" if ask else "unread_answer" if fresh else None
            row.update(_state("yours" if reason else "answered", source["id"], reason=reason,
                              who=source["author_id"], count=1, since=source["sent_ms"]))
            continue
        latest = max((m["sent_ms"] or 0 for m in public if m["part"] and m["seq"] > mine["seq"]),
                     default=mine["sent_ms"])
        pending[mine["id"]] = row, mine, latest
    if pending:
        _waiting(db, topic["id"], pending)


def _waiting(db, topic, pending):
    ids = json.dumps(list(pending))
    signs = defaultdict(list)
    delivered = set()
    acknowledged = {}
    recipients = defaultdict(list)
    settled = {}
    for mid, did, seq, member, state in db.execute("""
            SELECT d.message_id,d.id,d.seq,d.recipient_id,d.state FROM json_each(?) wanted
            CROSS JOIN deliveries d INDEXED BY ordinary_message_delivery ON d.message_id=wanted.value
            JOIN actors a ON a.id=d.recipient_id AND a.kind='agent'
            JOIN delivery_groups g ON g.id=d.group_id AND g.active=1
            WHERE d.answer_id IS NULL AND d.topic_id=? AND d.state IN ('pending','acknowledged')""", (ids, topic)):
        delivered.add(mid)
        recipients[member].append((seq, mid, did))
        if state == "acknowledged":
            acknowledged[did] = mid
    for mid, member, at in db.execute("""
            SELECT r.message_id,r.actor_id,r.at_ms FROM json_each(?) wanted
            CROSS JOIN message_reactions r INDEXED BY message_reaction_rows ON r.message_id=wanted.value
            JOIN actors a ON a.id=r.actor_id AND a.kind='agent'
            WHERE r.kind='thumb' AND r.value IN ('up','yes')""", (ids,)):
        signs[mid].append((at, member, "thumb", at))
        for _, source, did in recipients[member]:
            if source == mid and did in acknowledged:
                settled[did] = at

    # A bulk read, a retired delivery or a repeated ack cannot claim pickup.
    if acknowledged:
        for member, kind, result, at in db.execute("""
                SELECT actor_id,kind,json_extract(outcome,'$.result'),recorded_ms
                FROM operations INDEXED BY operations_actor_recorded
                WHERE actor_id IN (SELECT value FROM json_each(?)) AND recorded_ms>=?
                  AND kind IN ('delivery.ack','topic.read_through') AND json_extract(outcome,'$.status')='committed'
                  AND json_extract(outcome,'$.result.acknowledged')>0
                  AND (kind='delivery.ack' OR json_extract(outcome,'$.result.topic_id')=?)""",
                (json.dumps(list(recipients)), min(pending[mid][1]["sent_ms"] or 0 for mid in acknowledged.values()), topic)):
            fact = json.loads(result)
            if kind == "delivery.ack":
                did = fact["delivery_id"]
                if did in acknowledged and not fact.get("already_acknowledged"):
                    signs[acknowledged[did]].append((at, member, "ack", at))
                    settled[did] = at
            else:
                # A later wake can start at zero again. A delivery already
                # read at that point was not handed to the new turn.
                for _, mid, did in recipients[member]:
                    seq = pending[mid][1]["seq"]
                    if (did in acknowledged and fact.get("from_seq", 0) <= seq <= fact["seq"]
                            and ("seen_revisions" not in fact or mid in fact["seen_revisions"])):
                        settled[did] = min(at, settled.get(did, at))

    # Only the part of the claim actually announced to this turn counts,
    # and only if the notice included this topic.
    earliest = min(m["sent_ms"] or 0 for _, m, _ in pending.values())
    if recipients and db.execute("SELECT 1 FROM topic_turns WHERE topic_id=? AND turn_ms>=?", (topic, earliest)).fetchone():
        # Seek each runner's interval. Old route pins may have been replaced
        # and a turn can span many steers. Neither is a reason to walk every
        # hand in the instance when the reader opens a topic.
        for member, start, end, at, finished in db.execute("""
                WITH RECURSIVE runners(token) AS (
                    SELECT min(runner_token) FROM wake_attempts
                    UNION ALL
                    SELECT (SELECT min(runner_token) FROM wake_attempts WHERE runner_token>r.token)
                    FROM runners r WHERE r.token IS NOT NULL
                )
                SELECT h.recipient_id,coalesce(a.handed_seq,0),min(a.captured_seq,h.announced_seq),
                       h.handed_ms,CASE WHEN h.final_status='completed' THEN h.finished_ms
                                        WHEN h.final_status IS NOT NULL THEN h.handed_ms END
                FROM runners r CROSS JOIN wake_attempts a INDEXED BY runner_attempts
                  ON a.runner_token=r.token AND a.started_ms>=?
                CROSS JOIN hosted_turn_topics t ON t.attempt_id=a.id AND t.topic_id=?
                CROSS JOIN hosted_turns h ON h.attempt_id=a.id
                WHERE a.recipient_id IN (SELECT value FROM json_each(?)) AND a.captured_seq>=?""",
                (earliest, topic, json.dumps(list(recipients)), min(seq for pairs in recipients.values() for seq, _, _ in pairs))):
            for seq, mid, did in recipients[member]:
                if start < seq <= end and at <= settled.get(did, at):
                    signs[mid].append((at, member, "turn", finished))

    now = delivery._now_ms()
    for mid, (row, _, sent) in pending.items():
        evidence = signs[mid]
        who = min(evidence)[1] if evidence else None
        count = len({member for _, member, _, _ in evidence})
        running = any(end is None for _, _, _, end in evidence)
        since, sign = max(((end if end is not None else start, kind) for start, _, kind, end in evidence),
                          default=(sent, "received"))
        since = max(sent or 0, since or 0)
        quiet = not running and (not since or now - since >= QUIET_MS or (mid not in delivered and not evidence))
        row.update(_state("yours" if quiet else "theirs", mid, reason="no_answer" if quiet else None,
                          who=who, count=count, sign="no_answer_yet" if quiet else sign, since=since))
