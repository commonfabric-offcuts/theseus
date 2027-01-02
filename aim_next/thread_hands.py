from __future__ import annotations

"""Reader-specific handoffs, derived from the visible members of one page."""

from collections import defaultdict
import json

from . import delivery
from .blocking import ASK_COLUMNS, waiting_timer_asks
from .message_edit import withheld
from .operation_records import NOT_RUN_NOTICE
from .removal import ACTIVE


QUIET_MS = 20 * 60 * 1000
OPEN_END = 2**63 - 1


def _state(hands, message=None, *, reason=None, sign=None, who=None, count=0, since=None):
    return dict(hands=hands, message_id=message, reason=reason, sign=sign, who=who, agent_count=count, since=since)


def _cards(db, topic, ids):
    # The caller has already checked membership and whisper visibility.
    # A visible removal marker is not an answer. A partial response can
    # keep the wait active but cannot settle it.
    if not ids:
        return {}
    return {row["id"]: row for row in db.execute(f"""
        SELECT {ASK_COLUMNS},a.kind AS author_kind,:workspace AS workspace_id,
          (:conversation AND EXISTS (SELECT 1 FROM conversation_takes t INDEXED BY item_takes
                  WHERE t.item_id=m.reply_to AND t.kind='answer' AND t.ref=m.id AND t.part=1)) AS part
        FROM json_each(:ids) wanted CROSS JOIN messages m ON m.id=wanted.value
        JOIN actors a ON a.id=m.author_id
        WHERE {ACTIVE} AND {NOT_RUN_NOTICE.format(m="m")}
          AND NOT EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id=m.id)
        """, dict(ids=json.dumps(ids), workspace=topic["workspace_id"],
                  conversation=topic["kind"] == "conversation")) if not withheld(row["id"])}


def page_hands(db, actor, topic, sends, unread):
    """Use the list's own membership and unread walk, including replies outside the preview."""
    cards = _cards(db, topic, [mid for ids in sends.values() for mid in ids])
    asks = waiting_timer_asks(db, actor, cards)
    states, pending = {}, {}
    for root, ids in sends.items():
        # An Ask can be the reader's first invitation into the thread.
        open_asks = asks.intersection(ids) if asks else None
        if open_asks:
            ask = min((cards[mid] for mid in open_asks), key=lambda m: m["seq"])
            agent = ask["author_id"] if ask["author_kind"] == "agent" else None
            states[root] = _state("yours", ask["id"], reason="ask", who=agent,
                                  count=int(agent is not None), since=ask["sent_ms"])
            continue
        members = sorted((cards[mid] for mid in ids if mid in cards), key=lambda m: m["seq"])
        mine = next((m for m in reversed(members) if m["author_id"] == actor), None)
        if mine is None:
            states[root] = _state("none")
            continue
        public = [m for m in members if m["author_kind"] == "agent" and m["private_to"] is None]
        # Writing a follow-up does not read an earlier reply. Until it has
        # been read, that reply outranks a quiet wait on the newer message.
        first = next(m["seq"] for m in members if m["author_id"] == actor)
        answers = [m for m in public if m["seq"] > first and not m["part"]]
        fresh = next((m for m in reversed(answers) if m["id"] in unread), None)
        if fresh or (answers and answers[-1]["seq"] > mine["seq"]):
            source = fresh or answers[-1]
            states[root] = _state("yours" if fresh else "answered", source["id"],
                                  reason="unread_answer" if fresh else None,
                                  who=source["author_id"], count=1, since=source["sent_ms"])
            continue
        latest = max((m["sent_ms"] or 0 for m in public if m["part"] and m["seq"] > mine["seq"]),
                     default=mine["sent_ms"])
        states[root] = {}
        pending[mine["id"]] = states[root], mine, latest
    if pending:
        _waiting(db, topic["id"], pending)
    return states


def _waiting(db, topic, pending):
    ids = json.dumps(list(pending))
    signs = defaultdict(list)
    delivered = set()
    acknowledged = {}
    recipients = defaultdict(list)
    settled = {}
    released = {}
    for mid, did, seq, member, state, revision, release in db.execute("""
            SELECT d.message_id,d.id,d.seq,d.recipient_id,d.state,d.revision,e.released_ms FROM json_each(?) wanted
            CROSS JOIN deliveries d INDEXED BY ordinary_message_delivery ON d.message_id=wanted.value
            JOIN actors a ON a.id=d.recipient_id AND a.kind='agent'
            JOIN delivery_groups g ON g.id=d.group_id AND g.active=1
            LEFT JOIN message_edit_sessions e ON e.message_id=d.message_id
            WHERE d.answer_id IS NULL AND d.topic_id=? AND d.state IN ('pending','acknowledged')""", (ids, topic)):
        delivered.add(mid)
        if release is not None:
            released[mid] = release
        recipients[member].append((seq, mid, did))
        if state == "acknowledged":
            acknowledged[did] = revision
    for mid, member, at in db.execute("""
            SELECT r.message_id,r.actor_id,r.at_ms FROM json_each(?) wanted
            CROSS JOIN message_reactions r INDEXED BY message_reaction_rows ON r.message_id=wanted.value
            JOIN actors a ON a.id=r.actor_id AND a.kind='agent'
            WHERE r.kind='thumb' AND r.value IN ('up','yes')""", (ids,)):
        signs[mid].append((at, member, "thumb", at))
        for _, source, did in recipients.get(member, ()):
            if source == mid and acknowledged.get(did) == 1:
                settled[did] = at

    # Scan each recipient's receipts in order only until these deliveries
    # settled. A bulk read closes the interval without claiming pickup.
    for member, pairs in recipients.items():
        left = {did: mid for _, mid, did in pairs if did in acknowledged}
        if not left:
            continue
        earliest = min(pending[mid][1]["sent_ms"] or 0 for mid in left.values())
        latest = max(settled.get(did, OPEN_END) for did in left)
        for kind, result, at in db.execute("""
                SELECT kind,json_extract(outcome,'$.result'),recorded_ms
                FROM operations INDEXED BY operations_actor_recorded
                WHERE actor_id=? AND recorded_ms BETWEEN ? AND ?
                  AND kind IN ('delivery.ack','topic.read_through') AND json_extract(outcome,'$.status')='committed'
                  AND json_extract(outcome,'$.result.acknowledged')>0
                  AND (kind='delivery.ack' OR json_extract(outcome,'$.result.topic_id')=?)
                ORDER BY recorded_ms""", (member, earliest, latest, topic)):
            fact = json.loads(result)
            if kind == "delivery.ack":
                did = fact["delivery_id"]
                if did in left and not fact.get("already_acknowledged"):
                    signs[left.pop(did)].append((at, member, "ack", at))
                    settled[did] = at
            else:
                for did, mid in list(left.items()):
                    seq = pending[mid][1]["seq"]
                    if (acknowledged[did] == 1 and fact.get("from_seq", 0) <= seq <= fact["seq"]
                            and ("seen_revisions" not in fact or mid in fact["seen_revisions"])):
                        settled[did] = min(at, settled.get(did, at))
                        del left[did]
            if not left:
                break

    # Public turns leave a topic record. A whisper-only turn deliberately
    # leaves none, so its sender must use the private delivery's own range.
    earliest = min(m["sent_ms"] or 0 for _, m, _ in pending.values())
    private = any(m["private_to"] for _, m, _ in pending.values())
    if recipients and (private or db.execute("SELECT 1 FROM topic_turns WHERE topic_id=? AND turn_ms>=?",
                                             (topic, earliest)).fetchone()):
        # Seek each runner's interval. Old route pins may have been replaced
        # and a turn can span many steers. Neither is a reason to walk every
        # hand in the instance when the reader opens a topic.
        deliveries = [(seq, did) for pairs in recipients.values() for seq, _, did in pairs]
        last = max(settled.get(did, OPEN_END) for _, did in deliveries)
        for member, start, end, began, public, at, finished in db.execute("""
                WITH RECURSIVE runners(token) AS (
                    SELECT min(runner_token) FROM wake_attempts
                    UNION ALL
                    SELECT (SELECT min(runner_token) FROM wake_attempts WHERE runner_token>r.token)
                    FROM runners r WHERE r.token IS NOT NULL
                )
                SELECT h.recipient_id,coalesce(a.handed_seq,0),min(a.captured_seq,h.announced_seq),
                       a.started_ms,t.topic_id,h.handed_ms,CASE WHEN h.final_status='completed' THEN h.finished_ms
                                        WHEN h.final_status IS NOT NULL THEN h.handed_ms END
                FROM runners r CROSS JOIN wake_attempts a INDEXED BY runner_attempts
                  ON a.runner_token=r.token AND a.started_ms BETWEEN ? AND ?
                CROSS JOIN hosted_turns h ON h.attempt_id=a.id
                LEFT JOIN hosted_turn_topics t ON t.attempt_id=a.id AND t.topic_id=?
                WHERE a.recipient_id IN (SELECT value FROM json_each(?)) AND a.captured_seq>=?""",
                (earliest, last, topic, json.dumps(list(recipients)), min(deliveries)[0])):
            for seq, mid, did in recipients[member]:
                # Releasing an edit restores the old sequence. A claim made
                # while it was held could not announce it, even in this topic.
                if released.get(mid, -1) >= began or (not public and pending[mid][1]["private_to"] != member):
                    continue
                if start < seq <= end and at <= settled.get(did, at):
                    signs[mid].append((at, member, "turn", finished))

    now = delivery._now_ms()
    for mid, (row, _, sent) in pending.items():
        evidence = signs[mid]
        who = min(evidence, key=lambda sign: sign[:2])[1] if evidence else None
        count = len({member for _, member, _, _ in evidence})
        running = any(end is None for _, _, _, end in evidence)
        since, sign = max(((end if end is not None else start, kind) for start, _, kind, end in evidence),
                          default=(sent, "received"))
        since = max(sent or 0, since or 0)
        quiet = not running and (not since or now - since >= QUIET_MS or (mid not in delivered and not evidence))
        row.update(_state("yours" if quiet else "theirs", mid, reason="no_answer" if quiet else None,
                          who=who, count=count, sign="no_answer_yet" if quiet else sign, since=since))
