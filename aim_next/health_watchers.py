from __future__ import annotations

"""Indexed outstanding Health watches, derived from recorded posts and refresh acts."""

import json

from .contract import READABLE
from .operation_records import NOT_RUN_NOTICE

POST_DELAY_MS = 5 * 60_000
POST_NOTICE_GRACE_MS = 10 * 60_000
REFRESH_DELAY_MS = 10 * 60_000
NOTICE_BATCH = 8
ASK_NOTICE_START = "health_ask_notice_start_ms"
POST_KIND = "owner_post"
REFRESH_KINDS = ("cover_refresh", "message_refresh")
EDIT_WATCH = "health.edit_watch.v1:"

# Messages written before their send time was recorded have no watch deadline.
_ELIGIBLE_POST = ("m.sent_ms IS NOT NULL AND m.private_to IS NULL AND m.writer_id IS NULL AND "
                  "(m.operation_id IS NULL OR m.operation_id NOT LIKE 'cli-%')")
_ANSWERED = ("EXISTS (SELECT 1 FROM messages q WHERE q.reply_to=m.id AND q.author_id=a.id "
             "AND q.private_to IS NULL AND NOT EXISTS "
             "(SELECT 1 FROM message_removals removed WHERE removed.message_id=q.id))")
_LIVE_REFRESH = ("r.act_id=(SELECT id FROM message_acts WHERE message_id=r.message_id "
                 "AND kind=r.kind AND owner='' ORDER BY revision DESC LIMIT 1)")
_NOT_REMOVED = "NOT EXISTS (SELECT 1 FROM message_removals removed WHERE removed.message_id=m.id)"
# Existing waits appear in Health. Notices start with thresholds that elapse on
# the new code, so deployment does not post into old threads in bulk.
_BACKFILL_AT = "CAST(strftime('%s','now') AS INTEGER)*1000"

_SOURCE_REMOVED = (
    "CREATE TRIGGER health_watch_source_removed AFTER INSERT ON message_removals BEGIN "
    "UPDATE health_watches SET closed=1 WHERE message_id=NEW.message_id AND closed=0; "
    "UPDATE health_watches SET closed=0 WHERE kind='owner_post' "
    "AND (message_id,agent_id)=(SELECT reply_to,author_id FROM messages WHERE id=NEW.message_id AND private_to IS NULL) "
    "AND EXISTS (SELECT 1 FROM messages m JOIN actors a ON a.id=health_watches.agent_id "
    "WHERE m.id=health_watches.message_id AND {present} AND NOT {answered}); "
    "END".format(present=_NOT_REMOVED, answered=_ANSWERED)
)

WATCHER_UP = [
    "CREATE TABLE health_watches (source_id TEXT NOT NULL, agent_id TEXT NOT NULL REFERENCES actors(id), "
    "message_id TEXT NOT NULL REFERENCES messages(id), kind TEXT NOT NULL "
    "CHECK(kind IN ('owner_post','cover_refresh','message_refresh')), "
    "owner_id TEXT REFERENCES actors(id), deadline_ms INTEGER NOT NULL, "
    "closed INTEGER NOT NULL DEFAULT 0 CHECK(closed IN (0,1)), "
    "noticed INTEGER NOT NULL DEFAULT 0 CHECK(noticed IN (0,1)), PRIMARY KEY(source_id,agent_id), "
    "CHECK((kind='owner_post')=(owner_id IS NOT NULL)))",
    "CREATE INDEX health_watch_open ON health_watches(kind,owner_id,deadline_ms,source_id,agent_id) WHERE closed=0",
    "CREATE INDEX health_watch_due ON health_watches(kind,owner_id,deadline_ms,source_id,agent_id) "
    "WHERE closed=0 AND noticed=0",
    "CREATE INDEX health_watch_message ON health_watches(message_id,agent_id) WHERE kind='owner_post'",
    "CREATE INDEX health_watch_removed ON health_watches(message_id) WHERE closed=0",
    "INSERT INTO health_watches(source_id,agent_id,message_id,kind,owner_id,deadline_ms,closed,noticed) "
    "SELECT m.id,a.id,m.id,'owner_post',m.author_id,m.sent_ms+{delay},{answered},m.sent_ms+{delay} <= {now} "
    "FROM messages m JOIN actors owner ON owner.id=m.author_id AND owner.kind='human' "
    "JOIN json_each(m.addressees) named JOIN actors a ON a.id=named.value AND a.kind='agent' "
    "WHERE {valid} AND {present}".format(delay=POST_DELAY_MS, answered=_ANSWERED, now=_BACKFILL_AT,
                                        valid=_ELIGIBLE_POST, present=_NOT_REMOVED),
    "INSERT INTO health_watches(source_id,agent_id,message_id,kind,deadline_ms,noticed) "
    "SELECT r.id,r.recipient_id,r.message_id,r.kind,r.created_ms+{delay},r.created_ms+{delay} <= {now} "
    "FROM refresh_requests r JOIN messages m ON m.id=r.message_id "
    "WHERE m.private_to IS NULL AND {live} AND {present}".format(delay=REFRESH_DELAY_MS, now=_BACKFILL_AT,
                                        live=_LIVE_REFRESH, present=_NOT_REMOVED),
    "CREATE TRIGGER health_watch_written AFTER INSERT ON messages WHEN NEW.private_to IS NULL BEGIN "
    "UPDATE health_watches SET closed=1 WHERE kind='owner_post' AND message_id=NEW.reply_to "
    "AND agent_id=NEW.author_id AND closed=0; "
    "INSERT INTO health_watches(source_id,agent_id,message_id,kind,owner_id,deadline_ms) "
    "SELECT m.id,a.id,m.id,'owner_post',m.author_id,m.sent_ms+{delay} "
    "FROM messages m JOIN actors owner ON owner.id=m.author_id AND owner.kind='human' "
    "JOIN json_each(m.addressees) named JOIN actors a ON a.id=named.value AND a.kind='agent' "
    "WHERE m.id=NEW.id AND {valid}; END".format(delay=POST_DELAY_MS, valid=_ELIGIBLE_POST),
    "CREATE TRIGGER health_watch_refreshed AFTER INSERT ON refresh_requests BEGIN "
    "INSERT INTO health_watches(source_id,agent_id,message_id,kind,deadline_ms) "
    "SELECT NEW.id,NEW.recipient_id,NEW.message_id,NEW.kind,NEW.created_ms+%d "
    "FROM messages WHERE id=NEW.message_id AND private_to IS NULL; END" % REFRESH_DELAY_MS,
    "CREATE TRIGGER health_watch_refresh_done AFTER INSERT ON message_acts "
    "WHEN NEW.kind IN ('cover_refresh','message_refresh') AND json_extract(NEW.value,'$.state')='completed' "
    "BEGIN UPDATE health_watches SET closed=1 WHERE source_id=json_extract(NEW.value,'$.request_id') "
    "AND closed=0; END",
    _SOURCE_REMOVED,
]
WATCHER_DOWN = tuple("DROP TRIGGER " + trigger for trigger in (
    "health_watch_written", "health_watch_refreshed", "health_watch_refresh_done", "health_watch_source_removed",
)) + ("DROP TABLE health_watches",)


_LINKED_ANSWER_PRESENT = (
    "EXISTS (SELECT 1 FROM health_post_answers linked "
    "WHERE linked.source_id=health_watches.source_id AND linked.agent_id=health_watches.agent_id "
    "AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=linked.answer_id))"
)
POST_ANSWER_UP = (
    "CREATE TABLE health_post_answers (source_id TEXT NOT NULL, agent_id TEXT NOT NULL, "
    "answer_id TEXT NOT NULL REFERENCES messages(id), PRIMARY KEY(source_id,agent_id), "
    "FOREIGN KEY(source_id,agent_id) REFERENCES health_watches(source_id,agent_id))",
    "CREATE INDEX health_post_answer_target ON health_post_answers(answer_id)",
    "DROP TRIGGER health_watch_source_removed",
    "CREATE TRIGGER health_watch_source_removed AFTER INSERT ON message_removals BEGIN "
    "UPDATE health_watches SET closed=1 WHERE message_id=NEW.message_id AND closed=0; "
    "UPDATE health_watches SET closed=0 WHERE kind='owner_post' AND closed=1 "
    "AND (source_id,agent_id) IN (SELECT reply_to,author_id FROM messages "
    "WHERE id=NEW.message_id AND private_to IS NULL "
    "UNION ALL SELECT source_id,agent_id FROM health_post_answers WHERE answer_id=NEW.message_id) "
    "AND EXISTS (SELECT 1 FROM messages m JOIN actors a ON a.id=health_watches.agent_id "
    "WHERE m.id=health_watches.message_id AND {present} AND NOT {answered}) "
    "AND NOT {linked}; END".format(present=_NOT_REMOVED, answered=_ANSWERED, linked=_LINKED_ANSWER_PRESENT),
)
POST_ANSWER_DOWN = ("DROP TRIGGER health_watch_source_removed", "DROP TABLE health_post_answers", _SOURCE_REMOVED)
POST_ANSWER_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM health_post_answers)"


def close_refresh_watch(db, request_id):
    db.execute("UPDATE health_watches SET closed=1 WHERE source_id=? AND closed=0", (request_id,))


def watch_edit(db, message_id, agent, now):
    """Use the edit's time for the newly addressed agent's unanswered check."""
    db.execute(
        "INSERT INTO health_watches(source_id,agent_id,message_id,kind,owner_id,deadline_ms) "
        "SELECT id,?,id,'owner_post',author_id,? FROM messages WHERE id=?",
        (agent, now + POST_DELAY_MS, message_id),
    )
    db.execute("INSERT INTO metadata VALUES (?,json_array(?,?))",
               (EDIT_WATCH + message_id + "/" + agent, message_id, agent))


def edit_answered(db, message_id, agent):
    return db.execute("DELETE FROM metadata WHERE key=?", (EDIT_WATCH + message_id + "/" + agent,)).rowcount > 0


def edit_watch_removed(db, message_id):
    """Drop a removed source and reindex any edit watch its removal reopened."""
    # health_watch_source_removed counts a generated Run as a direct answer.
    # Recheck only watches linked to this removed answer before reindexing.
    db.execute(
        "UPDATE health_watches SET closed=0 WHERE (source_id,agent_id) IN "
        "(SELECT source_id,agent_id FROM health_post_answers WHERE answer_id=?) "
        "AND kind='owner_post' AND closed=1 "
        "AND NOT EXISTS (SELECT 1 FROM message_removals WHERE message_id=health_watches.source_id) "
        "AND NOT EXISTS (SELECT 1 FROM messages q INDEXED BY message_reply_links "
        "WHERE q.reply_to=health_watches.source_id AND q.author_id=health_watches.agent_id "
        "AND q.private_to IS NULL AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=q.id) "
        "AND " + NOT_RUN_NOTICE.format(m="q") + ")",
        (message_id,),
    )
    prefix = EDIT_WATCH + message_id + "/"
    db.execute("DELETE FROM metadata WHERE key>=? AND key<?", (prefix, prefix[:-1] + "0"))
    return [json.loads(row[0])[0] for row in db.execute(
        "INSERT OR IGNORE INTO metadata "
        "SELECT ?1||h.source_id||'/'||h.agent_id,json_array(h.source_id,h.agent_id) FROM ("
        "SELECT reply_to AS source_id,author_id AS agent_id FROM messages WHERE id=?2 AND private_to IS NULL "
        "UNION SELECT source_id,agent_id FROM health_post_answers WHERE answer_id=?2"
        ") answers JOIN health_watches h USING(source_id,agent_id) "
        "JOIN messages m ON m.id=h.message_id "
        "JOIN message_addressees n ON n.topic_id=m.topic_id AND n.seq=m.seq AND n.actor_id=h.agent_id "
        "WHERE h.kind='owner_post' AND h.closed=0 "
        "AND NOT EXISTS (SELECT 1 FROM json_each(m.addressees) sent WHERE sent.value=h.agent_id) "
        "RETURNING value",
        (EDIT_WATCH, message_id),
    )]


def answer_links(db, actor, source_ids):
    """Read linked answers by source, with a single neutral fallback for hidden destinations."""
    if not source_ids:
        return {}
    from .stacks import StackRoots

    rows = db.execute(
        "SELECT DISTINCT l.source_id,m.id,m.topic_id,m.seq,m.sent_ms,a.name AS author,t.title, "
        + READABLE + " AS readable FROM json_each(:sources) wanted "
        "CROSS JOIN health_post_answers l ON l.source_id=wanted.value "
        "JOIN messages m ON m.id=l.answer_id JOIN topics t ON t.id=m.topic_id "
        "JOIN workspaces w ON w.id=t.workspace_id JOIN actors a ON a.id=m.author_id "
        "WHERE m.private_to IS NULL AND " + _NOT_REMOVED + " ORDER BY m.seq",
        {"sources": json.dumps(source_ids), "actor": actor},
    ).fetchall()
    if not rows:
        return {}
    roots = StackRoots(db, actor)
    roots.prefetch([row["id"] for row in rows if row["readable"]])
    answer_roots = {row["id"]: roots.root(row["id"]) for row in rows if row["readable"]}
    names = dict(db.execute(
        "SELECT wanted.value, (SELECT json_extract(a.value,'$.name') FROM message_acts a "
        "WHERE a.message_id=wanted.value AND a.kind='name' AND a.owner='' "
        "ORDER BY a.revision DESC LIMIT 1) FROM json_each(?) wanted",
        (json.dumps(list(set(answer_roots.values()))),),
    ))
    found = {}
    hidden = set()
    for row in rows:
        links = found.setdefault(row["source_id"], [])
        if row["readable"]:
            links.append({"message_id": row["id"], "topic_id": row["topic_id"], "author": row["author"],
                          "dossier": names[answer_roots[row["id"]]] or row["title"], "sent_ms": row["sent_ms"]})
        elif row["source_id"] not in hidden:
            links.append({"withheld": True})
            hidden.add(row["source_id"])
    return found


def owner_asks(db, workspace_id):
    """Read current Ask state for public owner posts with a Health watch.

    Start at the live topic waits and seek only messages addressed to that
    actor there. The watch supplies the clock and an answered-in link, while
    the Ask record decides whether a reply, including a partial one, settled it.
    """
    from .blocking import ASK_COLUMNS, WAITS_FROM_AN_ASK, waiting_timer_asks

    owner = db.execute("SELECT owner_id FROM workspaces WHERE id=?", (workspace_id,)).fetchone()
    if owner is None:
        return []
    rows = db.execute(
        "SELECT " + ASK_COLUMNS + ",t.kind AS topic_kind,t.workspace_id,"
        "health_watches.source_id,health_watches.agent_id,health_watches.deadline_ms,health_watches.noticed,health_watches.closed "
        "FROM topic_waiting CROSS JOIN actors recipient ON recipient.id=topic_waiting.actor_id "
        "AND recipient.kind='agent' AND recipient.enabled=1 "
        "CROSS JOIN message_addressees named "
        "ON named.topic_id=topic_waiting.topic_id AND named.actor_id=topic_waiting.actor_id "
        # Check the public author in the index before fetching the message row.
        "CROSS JOIN messages m INDEXED BY public_actor_writing "
        "ON m.topic_id=named.topic_id AND m.author_id=? AND m.seq=named.seq AND m.private_to IS NULL "
        "CROSS JOIN topics t ON t.id=m.topic_id "
        "CROSS JOIN health_watches ON health_watches.source_id=m.id AND health_watches.agent_id=named.actor_id "
        "WHERE " + WAITS_FROM_AN_ASK + " AND m.intent='ask' "
        "AND health_watches.kind='owner_post' AND NOT " + _LINKED_ANSWER_PRESENT +
        # A closed delivery can still have an open conversation Ask or a
        # held record. Skip the rest before consulting Core's Ask state.
        " AND (health_watches.closed=0 OR EXISTS (SELECT 1 FROM conversation_waits "
        "WHERE ask_id=m.id AND actor_id=named.actor_id) OR EXISTS (SELECT 1 FROM outcome_target_revisions "
        "WHERE ask_message_id=m.id AND outcome IS NULL) OR EXISTS (SELECT 1 FROM pipeline_stage_entries "
        "WHERE ask_message_id=m.id AND left_ms IS NULL)) "
        "AND " + _NOT_REMOVED + " AND NOT EXISTS (SELECT 1 FROM message_withdrawals WHERE message_id=m.id)",
        (owner[0],)).fetchall()
    # The batch rule expects active, non-withdrawn sources. An Ask can be
    # answered for just one recipient. Keep the watch order across batches.
    by_agent = {}
    for row in rows:
        by_agent.setdefault(row["agent_id"], {})[row["id"]] = row
    waiting = {agent: waiting_timer_asks(db, agent, shown) for agent, shown in by_agent.items()}
    original = [row for row in rows if row["id"] in waiting[row["agent_id"]]]
    # An edit adds a watch for that agent without amending the original Ask.
    # The metadata range indexes only open edit watches. Starting at
    # health_watches would scan old, unanswered Tells on every Core commit.
    added = db.execute(
        "SELECT m.id,m.topic_id,h.source_id,h.agent_id,h.deadline_ms,h.noticed,h.closed "
        "FROM metadata watched CROSS JOIN health_watches h "
        "ON h.source_id=json_extract(watched.value,'$[0]') AND h.agent_id=json_extract(watched.value,'$[1]') "
        "JOIN messages m ON m.id=h.message_id "
        "JOIN topics t ON t.id=m.topic_id "
        "JOIN actors recipient ON recipient.id=h.agent_id AND recipient.enabled=1 "
        "JOIN deliveries d INDEXED BY ordinary_message_delivery "
        "ON d.message_id=m.id AND d.recipient_id=h.agent_id AND d.revision=1 AND d.answer_id IS NULL "
        "WHERE watched.key>=? AND watched.key<? "
        "AND h.kind='owner_post' AND h.owner_id=? AND h.closed=0 AND t.workspace_id=? AND t.archived=0 "
        "AND t.replaced_by IS NULL AND d.state IN ('pending','acknowledged') "
        "AND NOT EXISTS (SELECT 1 FROM message_withdrawals x WHERE x.message_id=m.id)",
        (EDIT_WATCH, EDIT_WATCH[:-1] + ";", owner[0], workspace_id),
    )
    return original + list(added)


def red_groups(db, asks, now):
    red = {"owner_posts"} if any(ask["deadline_ms"] <= now for ask in asks) else set()
    if db.execute(
            "SELECT 1 FROM health_watches WHERE closed=0 AND kind IN (?,?) "
            "AND owner_id IS NULL AND deadline_ms<=? LIMIT 1", (*REFRESH_KINDS, now)).fetchone():
        red.add("refresh_requests")
    return red


def notice_start(db, now):
    """Record the rollout boundary for Asks the old watcher had closed."""
    row = db.execute("SELECT value FROM metadata WHERE key=?", (ASK_NOTICE_START,)).fetchone()
    if row:
        return int(row[0]), False
    db.execute("INSERT INTO metadata VALUES (?,?)", (ASK_NOTICE_START, str(now)))
    return now, True


def _post_notice_time(ask, start):
    deadline = ask["deadline_ms"] + POST_NOTICE_GRACE_MS
    # A long-overdue partial reply used to close the watch. Report the open
    # Ask in Health but avoid posting its old threshold on the first run.
    if ask["noticed"] or (ask["closed"] and deadline <= start):
        return None
    return deadline


def next_due(db, asks, now, notice_started):
    moments = []
    for kind in REFRESH_KINDS:
        row = db.execute(
            "SELECT deadline_ms FROM health_watches INDEXED BY health_watch_due WHERE closed=0 AND noticed=0 "
            "AND kind=? AND owner_id IS NULL ORDER BY deadline_ms LIMIT 1", (kind,)).fetchone()
        if row:
            moments.append(row[0])
    for ask in asks:
        if ask["deadline_ms"] > now:
            moments.append(ask["deadline_ms"])
        notice = _post_notice_time(ask, notice_started)
        if notice is not None:
            moments.append(notice)
    return min(moments) if moments else None


def due(db, asks, now, notice_started):
    sources = {}
    for ask in asks:
        deadline = _post_notice_time(ask, notice_started)
        if deadline is not None and deadline <= now:
            row = sources.setdefault(ask["source_id"], {
                "source_id": ask["source_id"], "message_id": ask["id"], "topic_id": ask["topic_id"],
                "deadline_ms": deadline, "kind": POST_KIND, "agents": []})
            row["agents"].append(ask["agent_id"])
    for kind in REFRESH_KINDS:
        rows = db.execute(
            "SELECT h.source_id,h.message_id,h.kind,h.deadline_ms,m.topic_id,h.agent_id "
            "FROM health_watches h INDEXED BY health_watch_due "
            "JOIN messages m ON m.id=h.message_id "
            "WHERE h.closed=0 AND h.noticed=0 AND h.kind=? AND h.owner_id IS NULL AND h.deadline_ms<=? "
            "ORDER BY h.deadline_ms,h.source_id,h.agent_id LIMIT ?",
            (kind, now, NOTICE_BATCH))
        for row in rows:
            notice = sources.setdefault(row["source_id"], dict(row, agents=[]))
            notice["agents"].append(row["agent_id"])
    return sorted(sources.values(), key=lambda row: (row["deadline_ms"], row["source_id"]))[:NOTICE_BATCH]
