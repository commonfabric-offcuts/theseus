from __future__ import annotations

"""Reader-scoped calendar and local day detail for Team agent cards."""

from bisect import bisect_right
from contextlib import closing
from datetime import date, datetime, time, timedelta
from itertools import chain
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .contract import LIMITS, READABLE, Refusal, _identifier, _json
from .delivery import _now_ms
from .removal import VISIBLE


RECORDS_BEGIN = date(2026, 11, 26)
TIMED_RECORDS_BEGIN = date(2026, 12, 1)
HISTORY_ZONE = ZoneInfo("America/Los_Angeles")
CALENDAR_DAYS = 14
PUBLICATION_KINDS = """('message.post','message.send','topic.create_and_send','opening.publish',
                        'release_card.create','assessment.finish','tool.record','target.propose','topic.update')"""

OPERATION_POST = """
    CROSS JOIN messages m INDEXED BY sqlite_autoindex_messages_2
      ON m.author_id=o.actor_id AND m.operation_id=o.id
"""
READABLE_POST = """
    JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id
    WHERE m.private_to IS NULL AND """ + VISIBLE + " AND " + READABLE

TIMED_POSTS = """
    SELECT o.recorded_ms AS posted_ms,m.seq,t.id AS topic_id
    FROM operations o INDEXED BY operations_actor_recorded
""" + OPERATION_POST + READABLE_POST + """
      AND o.actor_id=:member AND o.recorded_ms>=:since AND o.recorded_ms<:until
      AND o.kind IN """ + PUBLICATION_KINDS

TIMED_POST_BOUND = """
    SELECT o.rowid FROM operations o INDEXED BY operations_recorded
""" + OPERATION_POST + """
    WHERE o.recorded_ms IS NOT NULL AND o.kind IN """ + PUBLICATION_KINDS + """
    ORDER BY o.recorded_ms,o.rowid LIMIT 1
"""

# A later command can have an earlier timestamp. Its journal row still fences
# the first timed publication, so that the legacy message range cannot expand.
FIRST_TIMED_POST = """
    SELECT m.seq FROM operations o NOT INDEXED
""" + OPERATION_POST + """
    WHERE o.rowid<=:last_row AND o.recorded_ms IS NOT NULL AND o.kind IN """ + PUBLICATION_KINDS + """
    ORDER BY o.rowid LIMIT 1
"""

LEGACY_POSTS = """
    SELECT m.sent_ms AS posted_ms,m.seq,t.id AS topic_id,m.author_id
    FROM messages m NOT INDEXED
    LEFT JOIN operations o ON o.actor_id=m.author_id AND o.id=m.operation_id
""" + READABLE_POST + """
      AND m.seq<:before_seq AND m.author_id IN (SELECT value FROM json_each(:members))
      AND m.sent_ms>=:since AND m.sent_ms<:until
      AND o.recorded_ms IS NULL
      AND (o.kind IS NULL OR o.kind IN """ + PUBLICATION_KINDS + ")"


def day_start_ms(day, zone):
    return int(datetime.combine(day, time.min, zone).timestamp() * 1000)


RECORDS_BEGIN_MS = day_start_ms(RECORDS_BEGIN, HISTORY_ZONE)
TIMED_RECORDS_BEGIN_MS = day_start_ms(TIMED_RECORDS_BEGIN, HISTORY_ZONE)


def local_date(timestamp, zone):
    return datetime.fromtimestamp(timestamp / 1000, zone).date()


def calendar_date(value):
    try:
        day = date.fromisoformat(value)
        if day.isoformat() == value and date(1970, 1, 1) <= day <= date.max - timedelta(days=CALENDAR_DAYS):
            return day
    except (TypeError, ValueError):
        pass
    raise Refusal("INVALID_ARGUMENT", "Use a date in YYYY-MM-DD format")


def calendar_zone(value):
    name = _identifier(value, "IANA time zone")
    if name not in ("localtime", "posixrules") and not name.startswith(("right/", "posix/")):
        try:
            return ZoneInfo(name)
        except (ValueError, ZoneInfoNotFoundError):
            pass
    raise Refusal("INVALID_ARGUMENT", "Choose a named IANA time zone")


def timed_posts(db, actor, member, since, until):
    if since >= until:
        return
    scope = dict(actor=actor, member=member, since=since, until=until)
    with closing(db.execute(TIMED_POSTS, scope)) as rows:
        yield from rows


def legacy_posts(db, actor, members, since, until):
    """Read the fixed pre-timestamp region once for the requested Team members."""
    legacy_start = max(since, RECORDS_BEGIN_MS)
    legacy_end = min(until, TIMED_RECORDS_BEGIN_MS)
    if legacy_start >= legacy_end:
        return
    bound = db.execute(TIMED_POST_BOUND).fetchone()
    if bound is not None:
        before_seq = db.execute(FIRST_TIMED_POST, {"last_row": bound[0]}).fetchone()["seq"]
    else:
        # A migrated board may still have only legacy publications.
        before_seq = db.execute("SELECT coalesce(max(seq),0)+1 FROM messages").fetchone()[0]
    scope = dict(actor=actor, members=_json(members), since=legacy_start, until=legacy_end, before_seq=before_seq)
    with closing(db.execute(LEGACY_POSTS, scope)) as rows:
        yield from rows


class TeamCalendar:
    def _view_workspace_team_card_calendar(self, db, actor, args):
        actor_ids = args.get("actor_ids")
        if not isinstance(actor_ids, list) or not 1 <= len(actor_ids) <= LIMITS["workspace_members"]:
            raise Refusal("INVALID_ARGUMENT", "Name a bounded list of Team agent IDs")
        actor_ids = [_identifier(identity, "agent ID") for identity in actor_ids]
        if len(set(actor_ids)) != len(actor_ids):
            raise Refusal("INVALID_ARGUMENT", "Name each Team agent once")
        self._team_card_members(db, actor, args.get("workspace_id"), actor_ids)
        start = calendar_date(args.get("start_date"))
        zone = calendar_zone(args.get("time_zone"))
        now = _now_ms()
        today = local_date(now, zone)
        days = [start + timedelta(days=offset) for offset in range(CALENDAR_DAYS + 1)]
        boundaries = [day_start_ms(day, zone) for day in days]
        since = max(boundaries[0], RECORDS_BEGIN_MS)
        until = min(boundaries[-1], now + 1)
        counts = {identity: [0] * CALENDAR_DAYS for identity in actor_ids}
        items = []
        for identity in actor_ids:
            for post in timed_posts(db, actor, identity, since, until):
                counts[identity][bisect_right(boundaries, post["posted_ms"]) - 1] += 1
        for post in legacy_posts(db, actor, actor_ids, since, until):
            counts[post["author_id"]][bisect_right(boundaries, post["posted_ms"]) - 1] += 1
        for identity in actor_ids:
            items.append({"actor_id": identity, "days": [
                {"date": day.isoformat(), "post_count": count} for day, count in zip(days, counts[identity])
            ]})
        return {"instance_id": self.instance_id, "start_date": start.isoformat(), "today": today.isoformat(),
                "records_begin": local_date(RECORDS_BEGIN_MS, zone).isoformat(), "items": items}

    def _view_workspace_team_card_day(self, db, actor, args):
        identity = _identifier(args.get("actor_id"), "agent ID")
        self._team_card_members(db, actor, args.get("workspace_id"), [identity])
        day = calendar_date(args.get("date"))
        zone = calendar_zone(args.get("time_zone"))
        since = max(day_start_ms(day, zone), RECORDS_BEGIN_MS)
        until = min(day_start_ms(day + timedelta(days=1), zone), _now_ms() + 1)
        result = {"instance_id": self.instance_id, "actor_id": identity, "date": day.isoformat(),
                  "post_count": 0, "topics": [], "outputs": [], "releases": []}
        if since >= until:
            return result
        first_in_topic = {}
        for row in chain(timed_posts(db, actor, identity, since, until), legacy_posts(db, actor, [identity], since, until)):
            result["post_count"] += 1
            previous = first_in_topic.get(row["topic_id"])
            if previous is None or (row["posted_ms"], row["seq"]) < (previous["posted_ms"], previous["seq"]):
                first_in_topic[row["topic_id"]] = row
        first_posts = sorted(first_in_topic.values(), key=lambda row: (row["posted_ms"], row["seq"]))
        if first_posts:
            titles = dict(db.execute(
                "SELECT id,substr(CAST(title AS BLOB),1,1025) FROM topics "
                "WHERE id IN (SELECT value FROM json_each(?))", (_json(list(first_in_topic)),)))
            result["topics"] = self._team_card_topic_rows(db, actor, [
                dict(row, title_prefix=titles[row["topic_id"]]) for row in first_posts
            ])
        day_outputs = self._team_card_day_outputs(db, actor, identity, since, until)
        result["outputs"], result["releases"] = day_outputs["outputs"], day_outputs["releases"]
        return result
