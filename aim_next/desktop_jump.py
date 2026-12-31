from __future__ import annotations

"""The desktop jump sheet. Recent exchanges and the current local day's agent totals."""

from datetime import timedelta
import json

from .contract import READABLE, Refusal, _bounded_page, _page_size
from .delivery import _now_ms
from .message_edit import mark, reading, revision, withheld, words
from .stacks import StackRoots
from .team import CARD_READER_TOPICS
from .team_calendar import PUBLICATION_KINDS, calendar_zone, day_start_ms, local_date
from .whispers import VISIBLE


def dossier_labels(store, db, actor, ids):
    """Call only with visible messages. Reuse Team's dossier title and edit guards."""
    paths = StackRoots(db, actor)
    paths.prefetch_paths(ids)
    roots = {mid: paths.root(mid) for mid in ids}
    sources = store._team_agent_titles(db, actor, sorted(set(roots.values()))) if roots else {}
    titles = {root: store._team_agent_title(source) for root, source in sources.items()
              if not withheld(root) and not source["removal"]}
    return {mid: {"dossier_id": root, "dossier_title": titles.get(root) or "Dossier"}
            for mid, root in roots.items()}


# Seek the same journal range as the Team calendar, across authors. Publication
# and journal timestamps can differ at midnight. Test the actual send time too.
# A whisper on a public message does not involve its public parent author.
# An edit can address a new agent without rewriting the original JSON.
# Seek the ordinary deliveries by message, then confirm each address with
# the full (topic, actor, sequence) key, never a scan of the topic history.
_COLUMNS = f"""
           m.id, m.seq, m.sent_ms, m.author_id, m.topic_id,
           t.workspace_id, substr(t.title,1,256) AS title, {revision()} AS revision,
           (SELECT json_group_array(DISTINCT json_object('id',a.id,'name',substr(a.name,1,200),'kind',a.kind))
            FROM (
              SELECT value FROM json_each(CASE
                WHEN m.author_id<>:actor THEN json_array(m.author_id)
                WHEN m.private_to IS NOT NULL THEN json_array(m.private_to)
                WHEN p.author_id IS NOT NULL THEN json_insert(m.addressees,'$[#]',p.author_id)
                WHEN m.addressees<>'[]' THEN m.addressees
                WHEN t.kind='conversation' THEN json_array(w.coordinator_id)
                ELSE '[]' END)
              UNION ALL
              SELECT r.actor_id FROM deliveries d INDEXED BY ordinary_message_delivery
              CROSS JOIN message_addressees r
                ON r.topic_id=m.topic_id AND r.actor_id=d.recipient_id AND r.seq=m.seq
              WHERE m.author_id=:actor AND m.private_to IS NULL AND {revision()}>1
                AND d.message_id=m.id AND d.revision=1 AND d.answer_id IS NULL
            ) recipient
            CROSS JOIN actors a ON a.id=recipient.value
            WHERE a.id<>:actor) AS peers
"""
_TOPIC = """
    CROSS JOIN topics t ON t.id=m.topic_id
    CROSS JOIN workspaces w ON w.id=t.workspace_id
    LEFT JOIN messages p ON p.id=m.reply_to AND p.topic_id=m.topic_id AND p.private_to IS NULL
      AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=p.id)
"""
_TODAY = f"""
    SELECT o.recorded_ms, o.rowid AS op, {_COLUMNS}
    FROM operations o INDEXED BY operations_recorded
    CROSS JOIN messages m INDEXED BY sqlite_autoindex_messages_2
      ON m.author_id=o.actor_id AND m.operation_id=o.id
    {_TOPIC}
    WHERE o.recorded_ms>=:since AND o.recorded_ms<=:before
      AND (o.recorded_ms,o.rowid)<(:before,:op) AND o.kind IN {PUBLICATION_KINDS}
      AND m.sent_ms>=:since AND m.sent_ms<:until AND {VISIBLE} AND {READABLE}
      AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id)
      AND (m.author_id=:actor OR m.private_to=:actor OR
           (m.private_to IS NULL AND (p.author_id=:actor OR EXISTS
             (SELECT 1 FROM message_addressees r
               WHERE r.topic_id=m.topic_id AND r.actor_id=:actor AND r.seq=m.seq))))
    ORDER BY o.recorded_ms DESC, o.rowid DESC
"""


# Return only candidate sequence numbers until the six messages are known.
# The address index covers whispers and additional asks from edits. A reply
# need not have a delivery to its parent author, e.g. after leaving a topic.
# Only visible, readable, still-published messages can consume a slot.
_AVAILABLE = f"""
    {VISIBLE} AND m.id NOT IN (SELECT value FROM json_each(:held))
    AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id)
    AND EXISTS (SELECT 1 FROM operations o WHERE o.actor_id=m.author_id
                AND o.id=m.operation_id AND o.kind IN {PUBLICATION_KINDS})
"""
_RECENT = f"""
    WITH reader_topics AS ({CARD_READER_TOPICS}),
    sent AS (
      SELECT m.seq FROM messages m INDEXED BY author_messages
      CROSS JOIN topics t ON t.id=m.topic_id
      CROSS JOIN workspaces w ON w.id=t.workspace_id
      WHERE m.author_id=:actor AND m.seq<=:through AND {READABLE} AND {_AVAILABLE}
      ORDER BY m.seq DESC LIMIT 3
    ),
    addressed AS (
      SELECT hit.seq FROM reader_topics rt
      CROSS JOIN messages hit ON hit.seq IN (
        SELECT a.seq FROM message_addressees a INDEXED BY sqlite_autoindex_message_addressees_1
        CROSS JOIN messages m ON m.seq=a.seq AND m.topic_id=a.topic_id
        WHERE a.topic_id=rt.id AND a.actor_id=:actor AND a.seq<=:through AND m.author_id<>:actor
          AND {_AVAILABLE}
        ORDER BY a.seq DESC LIMIT 3
      ) ORDER BY hit.seq DESC LIMIT 3
    ),
    replies AS (
      SELECT hit.seq FROM messages parent INDEXED BY author_messages
      CROSS JOIN messages hit ON hit.seq IN (
        SELECT m.seq FROM messages m INDEXED BY message_reply_links
        WHERE m.reply_to=parent.id AND m.seq<=:through AND m.topic_id=parent.topic_id
          AND m.private_to IS NULL AND m.author_id<>:actor AND {_AVAILABLE}
        ORDER BY m.seq DESC LIMIT 3
      )
      WHERE parent.author_id=:actor AND parent.seq<=:through AND parent.private_to IS NULL
        AND parent.topic_id IN (SELECT id FROM reader_topics)
        AND parent.id NOT IN (SELECT value FROM json_each(:held))
        AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=parent.id)
      ORDER BY hit.seq DESC LIMIT 3
    ),
    received AS (
      SELECT seq FROM addressed UNION SELECT seq FROM replies ORDER BY seq DESC LIMIT 3
    )
    SELECT {_COLUMNS} FROM messages m
    {_TOPIC}
    WHERE m.seq IN (SELECT seq FROM sent UNION ALL SELECT seq FROM received)
      AND {VISIBLE} AND {READABLE}
    ORDER BY m.seq DESC
"""


def _recent(db, actor, through):
    context = reading.get()
    held = sorted(context.held) if context and context.agent else []
    return db.execute(_RECENT, {"actor": actor, "held": json.dumps(held), "through": through}).fetchall()


def today(store, db, actor, args):
    zone = calendar_zone(args.get("time_zone"))
    day = local_date(_now_ms(), zone)
    since, until = day_start_ms(day, zone), day_start_ms(day + timedelta(days=1), zone)
    recent = args.get("recent", False)
    if type(recent) is not bool or (recent and set(args) - {"recent", "time_zone", "through_seq"}):
        raise Refusal("INVALID_ARGUMENT", "Recent groups take a time zone and optional sequence bound")
    through = args.get("through_seq", 2**63 - 1)
    if type(through) is not int or not 0 <= through < 2**63 or ("through_seq" in args and not recent):
        raise Refusal("INVALID_ARGUMENT", "Use a nonnegative through_seq only for recent groups")
    limit = 6 if recent else _page_size(args)
    before, op = args.get("cursor", (until, 0))
    search = args.get("search", "")
    if not isinstance(search, str) or len(search) > 256:
        raise Refusal("INVALID_ARGUMENT", "Use up to 256 characters to filter messages")
    params = dict(actor=actor, since=since, until=until, before=min(before, until), op=op)
    if recent:
        rows = _recent(db, actor, through)
    else:
        rows = []
        for row in db.execute(_TODAY, params):
            # This page drives only today's agent counts and their search.
            # The separate recent slice keeps posts with no agent at all.
            if not withheld(row["id"]) and any(p["kind"] == "agent" for p in json.loads(row["peers"])):
                rows.append(row)
                if len(rows) > limit:
                    break
    labels = dossier_labels(store, db, actor, [row["id"] for row in rows[:limit]])
    # Read current text only for the bounded visible page. For long posts
    # match the entire text on demand without returning megabytes to the sheet.
    lookup = "SELECT " + words(chars=None if search else 1025, plain=True) + """,
        (SELECT substr(json_extract(a.value,'$.name'),1,256) FROM json_each(m.attachments) a
         WHERE NOT EXISTS (SELECT 1 FROM attachment_removals gone
                           WHERE gone.media_id=json_extract(a.value,'$.id')) LIMIT 1)
        FROM messages m WHERE m.id=:id AND """ + VISIBLE
    needle = search.casefold()

    def item(row):
        mid = row["id"]
        body, filename = db.execute(lookup, {"id": mid, "actor": actor}).fetchone()
        peers = json.loads(row["peers"])
        agents = [{"id": p["id"], "name": p["name"]} for p in peers if p["kind"] == "agent"]
        return {"message_id": mid, "topic_id": row["topic_id"], "topic_title": row["title"],
                "seq": row["seq"], "workspace_id": row["workspace_id"], "sent_ms": row["sent_ms"],
                "direction": "sent" if row["author_id"] == actor else "received",
                "names": [p["name"] for p in peers[:2]], "name_count": len(peers),
                "filename": filename if not body.strip() else None,
                **({} if recent else {"agents": agents}), "words": mark(mid, row["revision"], body[:1024]),
                "truncated": len(body) > 1024, "matches": bool(needle and needle in body.casefold()),
                **labels[mid]}

    positions = {} if recent else {row["id"]: [row["recorded_ms"], row["op"]] for row in rows}
    page = _bounded_page({"instance_id": store.instance_id, "date": day.isoformat()}, rows, limit, item,
                         lambda last: None if recent else positions[last["message_id"]])
    if recent and len(page["items"]) != len(rows):
        raise Refusal("VIEW_TOO_LARGE", "The recent messages cannot fit in one response")
    return page
