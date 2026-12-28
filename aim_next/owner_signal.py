from __future__ import annotations

"""Recipient-bound notices for Asks, person-to-person mentions and host alerts."""

import json
import uuid
from urllib.parse import urlencode

from .contract import ACTOR_SEAT_ENDED, READABLE, _json
from .message_edit import words
from .owner_signal_transport import DEFAULT_RECIPIENT, configured_senders, sender_settings
from .whispers import VISIBLE
from .unfollow import Routes


RECIPIENT = DEFAULT_RECIPIENT
BATCH_MS = 60_000
MAX_NOTICE_AGE_MS = 24 * 60 * 60 * 1000
SIGNAL_LIMIT = 650  # The board account's signal-fyi.sh limit.
NOTICE = "owner_signal.notice."
PENDING = "owner_signal.pending."
PERSON_PENDING = "owner_signal.person_pending."
ACTIVE = "owner_signal.active."
SENT = "owner_signal.sent."
MACHINE_ID_PREFIX = "machine:"
WAKE_CURRENT = "owner_signal.wake_current."
WAIT_SOURCE = "owner_signal.wait_source."
PERSON_WAIT_SOURCE = "owner_signal.person_wait_source."


def _range(prefix):
    return prefix, prefix[:-1] + "/"


def _write(db, key, value):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, _json(value)))


def _pending_prefix(recipient):
    if recipient == RECIPIENT:
        return PENDING
    return PERSON_PENDING + recipient.encode().hex() + "."


def _pending_key(notice):
    prefix = _pending_prefix(notice.get("recipient", RECIPIENT))
    return f"{prefix}{notice['queued_ms']:019d}.{notice['id']}"


def _record(db, kind, topic_id, message_id, author, recipient, now, *, wake=False):
    source = f"{kind}:{message_id}"
    if wake:
        # A fresh intent must never reuse a sent notice or an in-flight batch.
        source = f"wake:{now}:{source}"
    if kind == "ask" and recipient == RECIPIENT and db.execute(
            "SELECT 1 FROM metadata WHERE key=?", (NOTICE + source,)).fetchone():
        return
    notice_id = f"{source}:{recipient}"
    value = dict(id=notice_id, topic_id=topic_id, message_id=message_id, author_id=author,
                 recipient=recipient, queued_ms=now)
    _enqueue(db, value)


def _enqueue(db, notice):
    notice_id = notice["id"]
    if db.execute("INSERT OR IGNORE INTO metadata(key,value) VALUES (?,?)",
                  (NOTICE + notice_id, _json(notice))).rowcount:
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (_pending_key(notice), notice_id))


def record_machine_alerts(db, alerts, now, *, db_path, instance_id, sender_revision):
    if not alerts or not enabled_recipient(db) or not matching_sender(db_path, instance_id, sender_revision):
        return
    for condition, words in alerts.items():
        _enqueue(db, dict(id=f"{MACHINE_ID_PREFIX}{condition}:{now}", recipient=RECIPIENT,
                          queued_ms=now, machine_alert=words))


def advance_wake(db, agent, notice_id):
    # Fence even while a channel is down. Never rewrite a sending or unknown batch.
    _write(db, WAKE_CURRENT + agent, notice_id)


def current_wake(db, agent, notice_id):
    return db.execute("SELECT 1 FROM metadata WHERE key=? AND value=?",
                      (WAKE_CURRENT + agent, _json(notice_id))).fetchone() is not None


def _unsent_alert(db, notice_id, recipient, cutoff):
    """Only an unclaimed or definitively refused alert may accompany recovery."""
    row = db.execute("SELECT value FROM metadata WHERE key=?", (NOTICE + notice_id,)).fetchone()
    notice = json.loads(row[0]) if row else {}
    if notice.get("recipient") != recipient or notice.get("queued_ms", -1) < cutoff:
        return None
    if db.execute("SELECT 1 FROM metadata WHERE key=?", (_pending_key(notice),)).fetchone():
        return notice["wake_alert"]
    if db.execute("SELECT 1 FROM metadata b CROSS JOIN json_each(b.value,'$.notice_ids') i "
                  "WHERE b.key>=? AND b.key<? AND json_extract(b.value,'$.state')='retry' "
                  "AND i.value=? LIMIT 1", (*_range(ACTIVE), notice_id)).fetchone():
        return notice["wake_alert"]
    return None


def record_wake_alert(db, notice_id, words, agent, recipient, now, *, db_path, instance_id, prior=None):
    """Only the configured sender for this recipient may drain the intent."""
    if not enabled_recipient(db, recipient):
        return False
    sender = active_sender(db_path, instance_id, recipient=recipient)
    if not sender:
        return False
    if prior:
        alert = _unsent_alert(db, prior, recipient, notice_cutoff(sender, now))
        # Keep the complete Health link even with the longest allowed sender origin.
        if alert:
            combined = alert + "\n" + words
            if len(combined) + 160 + len("\n/?health=") <= SIGNAL_LIMIT:
                words = combined
    _enqueue(db, dict(id=notice_id, recipient=recipient, queued_ms=now, wake_alert=words, agent=agent))
    return True


def record_connector_alert(db, notice_id, words, agent, recipient, now):
    if enabled_recipient(db, recipient):
        _enqueue(db, dict(id=notice_id, recipient=recipient, queued_ms=now,
                          connector_alert=words, agent=agent))


def retire_connector_alert(db, notice_id):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (NOTICE + notice_id,)).fetchone()
    notice = json.loads(row[0]) if row else {}
    if "connector_alert" in notice:
        db.execute("DELETE FROM metadata WHERE key=?", (_pending_key(notice),))
        _retire(db, notice_id)
        # A definite refusal left a retry we can cancel if none of its sources
        # are still live. An in-flight or uncertain send keeps its receipt.
        db.execute(
            "DELETE FROM metadata AS batch WHERE key>=? AND key<? "
            "AND json_extract(batch.value,'$.state')='retry' "
            "AND EXISTS (SELECT 1 FROM json_each(batch.value,'$.notice_ids') WHERE value=?) "
            "AND NOT EXISTS (SELECT 1 FROM json_each(batch.value,'$.notice_ids') i "
            "JOIN metadata n ON n.key=?||i.value WHERE json_extract(n.value,'$.retired') IS NOT 1)",
            (*_range(ACTIVE), notice_id, NOTICE),
        )


def active_sender(db_path, instance_id, *, recipient=RECIPIENT):
    try:
        return sender_settings(db_path, instance_id, recipient=recipient)
    except (OSError, ValueError):
        return None


def matching_sender(db_path, instance_id, revision, *, recipient=RECIPIENT):
    if revision is None:
        return None
    sender = (active_sender(db_path, instance_id) if recipient == RECIPIENT
              else active_sender(db_path, instance_id, recipient=recipient))
    return sender if sender and sender.revision == revision else None


def matching_senders(db_path, instance_id, revisions):
    return {recipient: sender for recipient, revision in revisions.items()
            if (sender := matching_sender(db_path, instance_id, revision, recipient=recipient)) is not None}


def enabled_recipient(db, recipient=RECIPIENT):
    return db.execute("SELECT 1 FROM actors WHERE id=? AND kind='human' AND enabled=1", (recipient,)).fetchone() is not None


def cancel_ask(db, recipient, message_id, woke_ms):
    source = f"ask:{message_id}"
    ids = [f"{source}:{recipient}"]
    if recipient == RECIPIENT:
        ids.append(source)
    if woke_ms is not None:
        ids.append(f"wake:{woke_ms}:{source}:{recipient}")
    for notice_id in ids:
        row = db.execute("SELECT value FROM metadata WHERE key=?", (NOTICE + notice_id,)).fetchone()
        if row:
            notice = json.loads(row[0])
            if not notice.get("retired"):
                db.execute("DELETE FROM metadata WHERE key=?", (_pending_key(notice),))
                _retire(db, notice_id)


def record_ask(db, topic_id, message_id, author, recipients, now, *, db_path, instance_id, wake=False, wait_kind="ask"):
    # Preview wakes share the Ask notice ID for cancellation, but only an
    # actual question can bypass Unfollow if nobody covers it.
    _record_addressed(db, "ask", topic_id, message_id, author, recipients, now, db_path, instance_id,
                      wake=wake, ask_id=message_id if wait_kind == "ask" else None)


def record_mention(db, topic_id, message_id, author, recipients, now, *, db_path, instance_id):
    _record_addressed(db, "mention", topic_id, message_id, author, recipients, now, db_path, instance_id)


def _record_addressed(db, kind, topic_id, message_id, author, recipients, now, db_path, instance_id, *,
                      wake=False, ask_id=None):
    eligible = [recipient for recipient in recipients if recipient != author and enabled_recipient(db, recipient)]
    if eligible:
        workspace = db.execute("SELECT workspace_id FROM topics WHERE id=?", (topic_id,)).fetchone()[0]
        eligible = [reader for reader in eligible if Routes(db, reader).shows(workspace, ask_id)]
    if eligible:
        for recipient in _configured_senders(db_path, instance_id, eligible):
            _record(db, kind, topic_id, message_id, author, recipient, now, wake=wake)


def _wait_prefix(topic_id):
    return PERSON_WAIT_SOURCE + topic_id.encode().hex() + "."


def _wait_key(topic_id, recipient):
    return _wait_prefix(topic_id) + recipient.encode().hex()


def wait_source(db, topic_id, recipient):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (_wait_key(topic_id, recipient),)).fetchone()
    if row is None and recipient == RECIPIENT:
        row = db.execute("SELECT value FROM metadata WHERE key=?", (WAIT_SOURCE + topic_id,)).fetchone()
    return json.loads(row[0]) if row else None


def wait_sources(db, topic_id):
    sources = {}
    legacy = db.execute("SELECT value FROM metadata WHERE key=?", (WAIT_SOURCE + topic_id,)).fetchone()
    if legacy:
        sources[RECIPIENT] = json.loads(legacy[0])
    for row in db.execute("SELECT value FROM metadata WHERE key>=? AND key<?", _range(_wait_prefix(topic_id))):
        source = json.loads(row[0])
        sources[source["recipient"]] = source
    return sources


def bind_wait_source(db, topic_id, recipient, message_id, *, generated, by):
    _write(db, _wait_key(topic_id, recipient),
           {"message_id": message_id, "recipient": recipient, "generated": generated, "by": by})


def clear_wait_source(db, topic_id, recipient):
    db.execute("DELETE FROM metadata WHERE key=?", (_wait_key(topic_id, recipient),))
    if recipient == RECIPIENT:
        db.execute("DELETE FROM metadata WHERE key=?", (WAIT_SOURCE + topic_id,))


def wait_recipients(db, db_path, instance_id, members):
    eligible = [member for member in members if enabled_recipient(db, member)]
    others = [member for member in eligible if member != RECIPIENT]
    configured = _configured_senders(db_path, instance_id, others) if others else {}
    # Tony's existing board questions also work without a Signal sender.
    return [member for member in eligible if member == RECIPIENT or member in configured]


def clear_said_wait(db, topic_id, recipient, message_id):
    """Resolving or moving the bound question clears its explicit wait."""
    source = wait_source(db, topic_id, recipient)
    if source is None or source["message_id"] != message_id:
        return False
    clear_wait_source(db, topic_id, recipient)
    db.execute("UPDATE topic_waiting SET said=0,state_ms=(SELECT sent_ms FROM messages WHERE id=ask_message_id) "
               "WHERE topic_id=? AND actor_id=?", (topic_id, recipient))
    return True


def format_batch(notices, origin, *, ask_text=True):
    """Fit consecutive notices in one Signal, preserving every source link."""
    entries, used = [], 0
    separator = " | "
    connector_link = ""
    for notice in notices:
        # Keep these short operational notices whole with a shared Health link.
        connector = "connector_alert" in notice or "wake_alert" in notice
        if "machine_alert" in notice or connector:
            first = next(notice[key] for key in ("wake_alert", "connector_alert", "machine_alert") if key in notice)
            prefix = "" if connector else "Health: "
            link = f"{origin.rstrip('/')}/?health="
        else:
            first = next(
                (" ".join(line.split()) for line in (notice.get("body") or "").splitlines()
                 if line.strip() and not line.lstrip().startswith(">")),
                "",
            ) if ask_text else ""
            author = " ".join((notice.get("author_name") or notice["author_id"]).split())[:80]
            if notice["id"].startswith("mention:"):
                prefix = f"{author} mentioned you" + (": " if first else " ")
            else:
                prefix = f"{author} needs you: " if ask_text else f"{author} asks you "
            query = {"topic": notice["topic_id"], "message": notice["message_id"]}
            link = f"{origin.rstrip('/')}/?{urlencode(query)}"
        previous_connector = bool(entries and entries[-1][4])
        boundary = (1 if connector or previous_connector else len(separator)) if entries else 0
        if connector:
            required = boundary + len(first) + (0 if connector_link else 1 + len(link))
        else:
            required = boundary + len(prefix) + len(link) + bool(first)
        if used + required > SIGNAL_LIMIT:
            break
        entries.append((notice["id"], prefix, first, link, connector))
        used += required
        if connector:
            connector_link = link
    if not entries:
        raise ValueError("A Signal notice needs a source link that fits")
    lines = []
    for index, (_, prefix, first, link, connector) in enumerate(entries):
        if index:
            lines.append("\n" if connector or entries[index - 1][4] else separator)
        if connector:
            lines.append(first)
            continue
        allowance = (SIGNAL_LIMIT - used) // (len(entries) - index)
        if len(first) > allowance:
            first = first[:allowance - 1] + "…" if allowance else ""
        used += len(first)
        lines.append(prefix + (first + " " if first else "") + link)
    if connector_link:
        lines.extend(("\n", connector_link))
    return [entry[0] for entry in entries], "".join(lines)


def oldest_notice(db, recipient):
    prefix = _pending_prefix(recipient)
    row = db.execute(
        "SELECT key FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT 1", _range(prefix),
    ).fetchone()
    return int(row[0][len(prefix):].split(".", 1)[0]) if row else None


def _active(db):
    return [json.loads(row[0]) for row in db.execute(
        "SELECT value FROM metadata WHERE key>=? AND key<?", _range(ACTIVE))]


def notice_cutoff(sender, now):
    return max(sender.activated_ms, now - MAX_NOTICE_AGE_MS)


def _pending_deadlines(db, now, senders):
    for recipient, sender in senders.items():
        first = oldest_notice(db, recipient)
        if first is not None:
            yield (now if first < notice_cutoff(sender, now) else first + BATCH_MS, first, recipient)


def next_due(db, now, senders):
    deadlines = [now if b["state"] == "sending" else b["due_ms"] for b in _active(db)
                 if b["state"] == "sending" or (b["state"] == "retry" and b.get("recipient", RECIPIENT) in senders)]
    deadlines.extend(due for due, _, _ in _pending_deadlines(db, now, senders))
    return min(deadlines, default=None)


def _visible_notices(db, ids, is_actionable, cutoff, recipient=RECIPIENT):
    """Read the current, actionable sources in original batch order."""
    if not enabled_recipient(db, recipient):
        return []
    rows = db.execute(
        "SELECT m.id,m.topic_id,m.seq,m.intent,m.addressees,m.author_id,m.go_ahead,m.private_to,"
        "a.name AS author_name,t.kind AS topic_kind,t.workspace_id,n.value AS notice,i.value LIKE 'wake:%' AS snooze_wake,"
        + words("m", chars=SIGNAL_LIMIT, plain=True) + " AS current_body "
        "FROM json_each(:ids) i JOIN metadata n ON n.key=:notice||i.value "
        "JOIN messages m ON m.id=json_extract(n.value,'$.message_id') JOIN actors a ON a.id=m.author_id "
        "JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
        "WHERE coalesce(json_extract(n.value,'$.recipient'), :legacy_recipient)=:actor "
        "AND m.private_to IS NULL AND t.archived=0 AND t.replaced_by IS NULL AND " + READABLE
        + " AND " + VISIBLE + " AND json_extract(n.value,'$.queued_ms')>=:cutoff ORDER BY i.key",
        {"ids": _json(ids), "notice": NOTICE, "actor": recipient, "legacy_recipient": RECIPIENT, "cutoff": cutoff},
    )
    routes = Routes(db, recipient)
    visible = [
        dict(json.loads(row["notice"]), topic_id=row["topic_id"], author_id=row["author_id"],
             author_name=row["author_name"], body=row["current_body"])
        for row in rows if routes.shows(row["workspace_id"], row["id"] if row["intent"] == "ask" else None)
        and is_actionable(
            {"id": row["topic_id"], "kind": row["topic_kind"], "workspace_id": row["workspace_id"],
             "unfollowed": row["workspace_id"] in routes.quiet}, row)
    ]
    alert_ids = [notice_id for notice_id in ids
                 if notice_id.startswith(("connector:", "hosted-wake:"))
                 or recipient == RECIPIENT and notice_id.startswith(MACHINE_ID_PREFIX)]
    if not alert_ids:
        return visible
    rows = db.execute(
        "SELECT n.value FROM json_each(?) i JOIN metadata n ON n.key=?||i.value "
        "LEFT JOIN actors a ON a.id=json_extract(n.value,'$.agent') "
        "WHERE json_extract(n.value,'$.recipient')=? AND json_extract(n.value,'$.queued_ms')>=? "
        "AND ((i.value LIKE 'machine:%' AND json_type(n.value,'$.machine_alert')='text') "
        "OR (((i.value LIKE 'connector:%' AND json_type(n.value,'$.connector_alert')='text') "
        "OR (i.value LIKE 'hosted-wake:%' AND json_type(n.value,'$.wake_alert')='text')) "
        "AND a.kind='agent' AND a.enabled=1 AND NOT "
        + ACTOR_SEAT_ENDED + "))",
        (_json(alert_ids), NOTICE, recipient, cutoff),
    )
    by_id = {notice["id"]: notice for notice in visible}
    for row in rows:
        notice = json.loads(row[0])
        if "wake_alert" in notice and (not current_wake(db, notice["agent"], notice["id"])
                                      or not _still_owner(db, notice["agent"], recipient)):
            continue
        by_id[notice["id"]] = notice
    return [by_id[notice_id] for notice_id in ids if notice_id in by_id]


def _still_owner(db, agent, recipient):
    from .hosted_control import PREFIX

    row = db.execute("SELECT value FROM metadata WHERE key=?", (PREFIX + agent,)).fetchone()
    if row is None:
        return recipient == RECIPIENT
    try:
        control = json.loads(row[0])
    except (TypeError, ValueError, RecursionError):
        return False
    return isinstance(control, dict) and control.get("owner_id") == recipient


def _current_body(db, batch, sender, is_actionable, cutoff):
    notices = _visible_notices(db, batch["notice_ids"], is_actionable, cutoff, batch.get("recipient", RECIPIENT))
    if notices:
        ids, body = format_batch(notices, sender.origin, ask_text=sender.ask_text)
        if (ids, body) == (batch["notice_ids"], batch["body"]):
            return body
    return None


def startable_body(db, batch_id, attempt, sender, is_actionable, cutoff, *, recipient=RECIPIENT):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (ACTIVE + batch_id,)).fetchone()
    batch = json.loads(row[0]) if row else None
    if (batch and batch["state"] == "sending" and batch["attempt"] == attempt
            and batch.get("recipient", RECIPIENT) == recipient
            and batch.get("sender_revision") == sender.revision):
        return _current_body(db, batch, sender, is_actionable, cutoff)
    return None


def _retire(db, notice_id):
    # Keep the key as a deduplication receipt. It contains no captured words.
    _write(db, NOTICE + notice_id, {"id": notice_id, "retired": True})


def claim(db, now, senders, is_actionable):
    """Resume the captured attempt or transactionally bind a new batch."""
    active = _active(db)
    batch = next((b for b in active if b["state"] == "sending"), None)
    if batch:
        recipient = batch.get("recipient", RECIPIENT)
        sender = senders.get(recipient)
        # The old worker may already own this attempt. Preserve its immutable
        # payload for reconciliation. Launch only with the captured settings and words.
        if (sender is None or batch.get("sender_revision") != sender.revision
                or _current_body(db, batch, sender, lambda topic, msg: is_actionable(topic, msg, recipient),
                                 notice_cutoff(sender, now)) is None):
            return dict(batch, allow_start=False), False
        return batch, False
    batch = min((b for b in active if b["state"] == "retry" and b["due_ms"] <= now
                 and b.get("recipient", RECIPIENT) in senders),
                key=lambda b: (b["due_ms"], b["id"]), default=None)
    if batch:
        recipient = batch.get("recipient", RECIPIENT)
        sender = senders[recipient]
        cutoff = notice_cutoff(sender, now)
        notice_ids = batch["notice_ids"]
    else:
        pending = min(_pending_deadlines(db, now, senders), default=None)
        if pending is None or pending[0] > now:
            return None, False
        _, oldest, recipient = pending
        sender = senders[recipient]
        cutoff = notice_cutoff(sender, now)
        prefix = _pending_prefix(recipient)
        # Drain expired entries in bounded batches so an old timestamp
        # cannot start the grouping window for fresh notices.
        end = cutoff if oldest < cutoff else oldest + BATCH_MS
        upper = f"{prefix}{end:019d}."
        queued = db.execute("SELECT key,value FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT 32",
                            (prefix, upper)).fetchall()
        notice_ids = [row[1] for row in queued]

    notices = _visible_notices(db, notice_ids, lambda topic, msg: is_actionable(topic, msg, recipient),
                               cutoff, recipient)
    retired = set(notice_ids) - {notice["id"] for notice in notices}
    for notice_id in retired:
        _retire(db, notice_id)
    if not notices:
        if batch:
            db.execute("DELETE FROM metadata WHERE key=?", (ACTIVE + batch["id"],))
        else:
            db.executemany("DELETE FROM metadata WHERE key=?", [(row[0],) for row in queued])
        return None, True

    ids, body = format_batch(notices, sender.origin, ask_text=sender.ask_text)
    if batch:
        # A moved message can have a longer URL. Preserve any excess sources in
        # the queue rather than dropping a link that no longer fits this batch.
        for notice in notices[len(ids):]:
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (_pending_key(notice), notice["id"]))
    else:
        batch = dict(id=uuid.uuid4().hex, attempt=0, sent_ms=None, reason=None)
        consumed = retired | set(ids)
        db.executemany("DELETE FROM metadata WHERE key=?", [(key,) for key, ref in queued if ref in consumed])
    batch.update(notice_ids=ids, body=body, sender_revision=sender.revision, recipient=recipient,
                 state="sending", attempt=batch["attempt"] + 1, due_ms=now)
    _write(db, ACTIVE + batch["id"], batch)
    return batch, True


OUTCOMES = {"sent": None, "not_sent": "transport_refused", "unknown": "receipt_unconfirmed"}


def finish(db, now, batch_id, attempt, outcome):
    if outcome not in OUTCOMES:
        raise ValueError("Unknown Signal delivery outcome")
    key = ACTIVE + batch_id
    row = db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
    batch = json.loads(row[0]) if row else None
    if not batch or batch["attempt"] != attempt or batch["state"] != "sending":
        return False
    state = "retry" if outcome == "not_sent" else outcome
    due = now + min(3_600_000, BATCH_MS * 2 ** min(attempt - 1, 6)) if state == "retry" else now
    batch.update(state=state, due_ms=due, sent_ms=now if state == "sent" else None, reason=OUTCOMES[outcome])
    batch.pop("body")
    if state == "sent":
        db.execute("DELETE FROM metadata WHERE key=?", (key,))
        key = SENT + batch_id
    _write(db, key, batch)
    return True


def _configured_senders(db_path, instance_id, recipients=None):
    try:
        return configured_senders(db_path, instance_id, recipients)
    except (OSError, ValueError):
        return {}


def signal_recipients(db_path, instance_id):
    return tuple(_configured_senders(db_path, instance_id))


def health(db, recipients):
    people = {}
    for recipient in recipients:
        actor = db.execute("SELECT name FROM actors WHERE id=? AND kind='human'", (recipient,)).fetchone()
        if actor:
            queued = db.execute("SELECT count(*) FROM metadata WHERE key>=? AND key<?",
                                _range(_pending_prefix(recipient))).fetchone()[0]
            name = " ".join(actor[0].split())[:80] or recipient
            people[recipient] = dict(recipient=recipient, name=name, queued=queued,
                                     sending=0, retrying=0, unconfirmed=0)
    for recipient, state, count in db.execute(
        "SELECT coalesce(json_extract(value,'$.recipient'),?), json_extract(value,'$.state'),count(*) "
        "FROM metadata WHERE key>=? AND key<? GROUP BY 1,2", (RECIPIENT, *_range(ACTIVE)),
    ):
        key = {"sending": "sending", "retry": "retrying", "unknown": "unconfirmed"}.get(state)
        if recipient in people and key:
            people[recipient][key] = count
    counts = {key: sum(person[key] for person in people.values())
              for key in ("queued", "sending", "retrying", "unconfirmed")}
    return dict(counts, recipients=list(people.values()))


def has_retry(db, recipients):
    return bool(db.execute(
        "SELECT 1 FROM metadata WHERE key>=? AND key<? AND json_extract(value,'$.state')='retry' "
        "AND coalesce(json_extract(value,'$.recipient'),?) IN (SELECT value FROM json_each(?)) LIMIT 1",
        (*_range(ACTIVE), RECIPIENT, _json(recipients)),
    ).fetchone())
