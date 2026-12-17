from __future__ import annotations

"""Saved, reader-scoped notices for dates on Research Wiki comment facts."""

from datetime import date as calendar_date, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .contract import Refusal, _identifier, _json
from .delivery import _now_ms


COMMENT_FIELD = "you can"
DAY_MS = 86_400_000
EPOCH_DAY = calendar_date(1970, 1, 1).toordinal()
PENDING = "for_you.wiki_deadline_pending.1155:"
ISSUED = "for_you.wiki_deadline_issued.1155:"


def _prefix(actor):
    return PENDING + _json(actor) + ":"


def _date_key(ms):
    return f"{ms:019d}:"


def deadline_zone(value):
    try:
        return ZoneInfo(_identifier(value, "time zone"))
    except (ValueError, ZoneInfoNotFoundError) as error:
        raise Refusal("INVALID_ARGUMENT", "Choose a time zone for Wiki deadlines") from error


def _local_day(now, zone):
    return (datetime.fromtimestamp(now / 1000, zone).date().toordinal() - EPOCH_DAY) * DAY_MS


def _local_midnight(day, zone):
    day_number = EPOCH_DAY + day // DAY_MS
    if day_number > calendar_date.max.toordinal():
        return day
    selected = calendar_date.fromordinal(day_number)
    return int(datetime(selected.year, selected.month, selected.day, tzinfo=zone).timestamp() * 1000)


def forget_deadline_notices(db, fact_id):
    # Keep the first-date marker when a correction invalidates its notices.
    db.execute("UPDATE metadata SET value='changed' WHERE key=?", (ISSUED + fact_id,))


def queue_deadline_notices(db, fact_id, page_id, date, now):
    day = (date // DAY_MS) * DAY_MS
    expires = day + DAY_MS
    if now >= expires + DAY_MS or expires > 8_640_000_000_000_000:
        return
    wiki = db.execute(
        "SELECT w.id,p.workspace_id FROM knowledge_wiki_pages m INDEXED BY knowledge_wiki_pages_page "
        "CROSS JOIN knowledge_pages p ON p.id=m.page_id CROSS JOIN knowledge_wikis w ON w.id=m.wiki_id "
        "WHERE m.page_id=? AND p.state='current' AND w.mode='learns' AND w.state='current' "
        "ORDER BY (w.workspace_id=p.workspace_id) DESC,(w.topic_id=p.topic_id) DESC,w.id LIMIT 1",
        (page_id,),
    ).fetchone()
    if wiki is None or not db.execute("INSERT OR IGNORE INTO metadata(key,value) VALUES (?,'active')",
                                      (ISSUED + fact_id,)).rowcount:
        return
    # Opening a Wiki page requires its own outcome's membership. This includes
    # all of its readable topic followers, as well as people who never followed.
    readers = db.execute(
        "WITH audience(id) AS (SELECT owner_id FROM workspaces WHERE id=:workspace "
        " UNION SELECT actor_id FROM workspace_members WHERE workspace_id=:workspace) "
        "SELECT a.id FROM audience CROSS JOIN actors a ON a.id=audience.id WHERE a.kind='human'",
        {"workspace": wiki["workspace_id"]},
    )
    week_before = day - 7 * DAY_MS
    # The page uses the reader's calendar date. Keep the second slot if a
    # reader can still be before its starting day in any time zone.
    slots = (0, 1) if now < week_before + DAY_MS else (0,)
    db.executemany("INSERT INTO metadata(key,value) VALUES (?,?)", [
        (_prefix(reader[0]) + _date_key(expires) + fact_id + ":" + str(slot),
         _json([fact_id, wiki["id"], date, now, slot]))
        for reader in readers for slot in slots
    ])


def _deadline_rows(db, actor, now, zone, key=None):
    prefix = _prefix(actor)
    today = _local_day(now, zone)
    selection = "n.key=:key" if key is not None else "n.key>=:lower AND n.key<:upper"
    rows = db.execute(
        "SELECT n.key,n.rowid AS position,p.id AS page_id,substr(p.name,1,500) AS page_name,f.id AS fact_id,"
        " CASE WHEN wiki.workspace_id=p.workspace_id THEN wiki.id END AS wiki_id,"
        " w.id AS workspace_id,t.id AS topic_id,f.date_ms,f.words,"
        " json_extract(n.value,'$[3]') AS recorded_ms,json_extract(n.value,'$[4]') AS slot "
        "FROM metadata n CROSS JOIN knowledge_facts f ON f.id=json_extract(n.value,'$[0]') "
        "CROSS JOIN metadata issued ON issued.key=:issued||f.id AND issued.value='active' "
        "CROSS JOIN knowledge_pages p ON p.id=f.about "
        "CROSS JOIN knowledge_wiki_pages m ON m.wiki_id=json_extract(n.value,'$[1]') AND m.page_id=p.id "
        "CROSS JOIN knowledge_wikis wiki ON wiki.id=m.wiki_id "
        "CROSS JOIN workspaces w ON w.id=p.workspace_id CROSS JOIN topics t ON t.id="
        " CASE WHEN wiki.workspace_id=p.workspace_id THEN wiki.topic_id ELSE p.topic_id END "
        "CROSS JOIN actors reader ON reader.id=:actor AND reader.kind='human' "
        "WHERE " + selection + " AND json_extract(n.value,'$[3]')<=:now "
        "AND f.date_ms>=:today AND f.date_ms=json_extract(n.value,'$[2]') "
        "AND f.field=:field AND f.state='current' AND f.workspace_id=p.workspace_id "
        "AND p.state='current' AND wiki.state='current' AND wiki.mode='learns' AND t.replaced_by IS NULL "
        "AND (w.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members member "
        "WHERE member.workspace_id=w.id AND member.actor_id=:actor))",
        {"actor": actor, "issued": ISSUED, "now": now, "today": today, "field": COMMENT_FIELD,
         "key": key, "lower": prefix + _date_key(today + DAY_MS), "upper": prefix[:-1] + ";"},
    )
    for row in rows:
        day = row["date_ms"] // DAY_MS * DAY_MS
        expires = _local_midnight(day + DAY_MS, zone)
        if expires <= now:
            continue
        start = row["recorded_ms"]
        if row["slot"]:
            reminder = _local_midnight(day - 7 * DAY_MS, zone)
            if start >= reminder:
                continue
            start = reminder
        visible = start <= now
        yield dict(row, starts_ms=start, visible=visible, refresh_in_ms=(expires if visible else start) - now)


def deadline_notices(db, actor, zone):
    prefix = _prefix(actor)
    for notice in _deadline_rows(db, actor, _now_ms(), zone):
        notice["id"] = notice.pop("key")[len(prefix):]
        yield notice


def acknowledge_deadline(store, db, actor, envelope):
    if set(envelope["target"]) != {"notice_id"} or set(envelope["args"]) - {"time_zone"}:
        raise Refusal("INVALID_ARGUMENT", "Name the Wiki comment deadline notice to acknowledge")
    notice_id = _identifier(envelope["target"]["notice_id"], "notice_id")
    key = _prefix(actor) + notice_id
    zone = deadline_zone(envelope["args"].get("time_zone", "UTC"))
    notice = next(_deadline_rows(db, actor, _now_ms(), zone, key), None)
    if notice is None or not notice["visible"]:
        return {"changed": False}, []
    db.execute("DELETE FROM metadata WHERE key=?", (key,))
    store._change(db, "actor", actor, "for_you_wiki_deadline", notice_id, 1)
    return {"changed": True}, []
