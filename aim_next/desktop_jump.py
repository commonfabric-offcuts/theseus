from __future__ import annotations

"""The desktop jump sheet. Only the current local day's publications are candidates."""

from datetime import timedelta
import json

from .contract import READABLE, Refusal, _bounded_page, _page_size
from .delivery import _now_ms
from .message_edit import mark, revision, withheld, words
from .stacks import StackRoots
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
_TODAY = f"""
    SELECT o.recorded_ms, o.rowid AS op, m.id, m.seq, m.sent_ms, m.author_id, m.topic_id,
           t.workspace_id, substr(t.title,1,256) AS title, {revision()} AS revision,
           (SELECT json_group_array(DISTINCT json_object('id',a.id,'name',substr(a.name,1,200)))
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
            WHERE a.kind='agent' AND a.id<>:actor) AS peers
    FROM operations o INDEXED BY operations_recorded
    CROSS JOIN messages m INDEXED BY sqlite_autoindex_messages_2
      ON m.author_id=o.actor_id AND m.operation_id=o.id
    CROSS JOIN topics t ON t.id=m.topic_id
    CROSS JOIN workspaces w ON w.id=t.workspace_id
    LEFT JOIN messages p ON p.id=m.reply_to AND p.topic_id=m.topic_id AND p.private_to IS NULL
      AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=p.id)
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


def today(store, db, actor, args):
    zone = calendar_zone(args.get("time_zone"))
    day = local_date(_now_ms(), zone)
    since, until = day_start_ms(day, zone), day_start_ms(day + timedelta(days=1), zone)
    limit = _page_size(args)
    before, op = args.get("cursor", (until, 0))
    search = args.get("search", "")
    if not isinstance(search, str) or len(search) > 256:
        raise Refusal("INVALID_ARGUMENT", "Use up to 256 characters to filter messages")
    params = dict(actor=actor, since=since, until=until, before=min(before, until), op=op)
    rows = []
    for row in db.execute(_TODAY, params):
        if row["peers"] != "[]" and not withheld(row["id"]):
            rows.append(row)
            if len(rows) > limit:
                break
    labels = dossier_labels(store, db, actor, [row["id"] for row in rows[:limit]])
    # Read current text only for the bounded visible page. For long posts
    # match the entire text on demand without returning megabytes to the sheet.
    lookup = "SELECT " + words(chars=None if search else 1025, plain=True) + " FROM messages m WHERE m.id=:id AND " + VISIBLE
    needle = search.casefold()

    def item(row):
        mid = row["id"]
        body = db.execute(lookup, {"id": mid, "actor": actor}).fetchone()[0]
        return {"message_id": mid, "topic_id": row["topic_id"], "topic_title": row["title"],
                "seq": row["seq"], "workspace_id": row["workspace_id"], "sent_ms": row["sent_ms"],
                "direction": "sent" if row["author_id"] == actor else "received",
                "agents": json.loads(row["peers"]), "words": mark(mid, row["revision"], body[:1024]),
                "truncated": len(body) > 1024, "matches": bool(needle and needle in body.casefold()),
                **labels[mid]}

    positions = {row["id"]: [row["recorded_ms"], row["op"]] for row in rows}
    return _bounded_page({"instance_id": store.instance_id, "date": day.isoformat()}, rows, limit, item,
                         lambda last: positions[last["message_id"]])
