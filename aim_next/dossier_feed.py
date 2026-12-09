from __future__ import annotations

"""Read the reader's dossier order, counts and bounded list metadata."""

import json
from collections import OrderedDict
from threading import Lock

from .blocking import ASK_COLUMNS, WAITS_FROM_AN_ASK
from .contract import Refusal, _identifier
from .dossier_archive import ARCHIVE_TIME, archive_signals
from .delivery import _now_ms
from .cover_values import display_cover_nature
from .dossier_tags import TAGGED_ROOTS_SCOPE, TAGGED_ROOTS_SOURCE
from .health import committed_health_light
from .marks import MARKED_BY_MESSAGE
from .message_edit import held_ids, mark, revision, withheld, words
from .stacks import (
    ARCHIVE_RETURN, REQUESTED_ARCHIVE_RETURN, MEMBERS, StackRoots, _dossier_totals, current_acts, dossier_starred,
    dossier_unread_for_roots, human_reader, topic_stars,
)
from .topic_preview import opening
from .topic_reading import unread_groups
from .whispers import VISIBLE


PAGE_SIZE = 8
REPLIES = 2
OPEN_LIST_SIZE = 40
EMPTY_ARCHIVE = (None, False, None, None)
_FRONT_PAGES = OrderedDict()
_FRONT_PAGES_LOCK = Lock()
_FRONT_PAGE_LIMIT = 64


def _front_page_key(db, binding, actor, topic):
    # Use the content stamp from this same SQLite snapshot. Read exposure,
    # read-through, and open timing samples usually advance only the commit.
    # The authority epoch also separates restored copies of a history.
    metadata = dict(db.execute("SELECT key,value FROM metadata WHERE key IN ('commit_seq','health_light')"))
    _, content = committed_health_light(metadata.get("health_light"), int(metadata["commit_seq"]))
    if content is None:
        return None
    return binding["authority_id"], binding["authority_epoch"], actor, topic["id"], content


def _get_front_page(cache_key):
    with _FRONT_PAGES_LOCK:
        page = _FRONT_PAGES.get(cache_key)
        if page is not None:
            _FRONT_PAGES.move_to_end(cache_key)
        return page


def _keep_front_page(cache_key, page):
    with _FRONT_PAGES_LOCK:
        _FRONT_PAGES[cache_key] = page
        _FRONT_PAGES.move_to_end(cache_key)
        if len(_FRONT_PAGES) > _FRONT_PAGE_LIMIT:
            _FRONT_PAGES.popitem(last=False)


def cursor_key(value):
    if value is None:
        return None
    if (not isinstance(value, list) or len(value) != 3
            or type(value[0]) not in (int, float) or not -1e300 < value[0] < 1e300
            or any(type(part) is not int or not 0 <= part < 2**63 for part in value[1:])):
        raise Refusal("INVALID_ARGUMENT", "Invalid dossier cursor")
    return tuple(value)


def key(row):
    return (row["rank"], row["tie"], row["seq"])


def window_scope(value):
    if not isinstance(value, dict) or set(value) != {"root_ids", "through"}:
        raise Refusal("INVALID_ARGUMENT", "Name retained dossier roots and the window boundary")
    roots = value["root_ids"]
    if not isinstance(roots, list) or len(roots) > 300:
        raise Refusal("INVALID_ARGUMENT", "Name up to 300 retained dossier roots")
    return {_identifier(root, "root_id") for root in roots}, cursor_key(value["through"])


def _archive_window(db, actor, topic, context):
    if "archive_window" not in context:
        # Resolve a shared recent window once. If it reaches the saved
        # boundary, earlier members cannot reopen any of those dossiers.
        limit = 64
        rows = db.execute(
            "SELECT m.id,m.seq,(" + ARCHIVE_RETURN + ") AS returns,("
            + REQUESTED_ARCHIVE_RETURN + ") AS requested_return "
            "FROM messages m INDEXED BY topic_messages WHERE m.topic_id=:topic AND " + VISIBLE +
            " ORDER BY m.seq DESC LIMIT :limit",
            {"actor": actor, "topic": topic, "through": 0, "limit": limit}).fetchall()
        roots = context.setdefault("roots", StackRoots(db, actor))
        latest, returns, requested_returns = {}, {}, {}
        floor = rows[-1]["seq"] if len(rows) == limit else 0
        try:
            roots.prefetch(row["id"] for row in rows)
            for row in rows:
                root = roots.root(row["id"])
                latest.setdefault(root, row["seq"])
                if row["returns"]:
                    returns.setdefault(root, row["seq"])
                if row["requested_return"]:
                    requested_returns.setdefault(root, row["seq"])
            context["archive_window"] = (floor, latest, returns, requested_returns)
        except Refusal as error:
            if error.code != "STACK_CHANGED":
                raise
            # The exact visible member walk handles an irregular topic tip.
            context["archive_window"] = None
    return context["archive_window"]


def _archived(db, actor, topic, root, through, context, *, requested=False):
    if through is None or any(context.get("archive_signals", {}).get(root, ())):
        return False
    human = human_reader(db, actor, context)
    window = _archive_window(db, actor, topic, context) if human else None
    if window is not None:
        floor, latest_by_root, returns_by_root, requested_returns = window
        returned = (requested_returns if requested else returns_by_root).get(root, 0)
        if through >= floor or returned > through:
            if root in latest_by_root:
                context.setdefault("dossiers", {})[root] = (latest_by_root[root], returned or None)
            return returned <= through
    latest, newest_other, _ = _dossier_totals(db, actor, root, return_after=through if human else None, requested=requested)
    if human:
        context.setdefault("dossiers", {})[root] = (latest, newest_other)
    return newest_other is None or newest_other <= through


def _topic_root_rows(db, actor, topic, tag=None, member=None):
    # An effective parent can be a joined message or a reply target. A cross-topic,
    # invisible or unsent parent ends the walk, just as StackRoots.root does.
    parent_visible = VISIBLE.replace("m.", "parent.")
    params = {"actor": actor, "topic": topic["id"]}
    source, narrowed = "messages m INDEXED BY topic_messages", ""
    if tag is not None:
        source, narrowed = TAGGED_ROOTS_SOURCE, TAGGED_ROOTS_SCOPE
        params["workspace"], params["tag"] = tag
    if member is not None:
        source = "messages m INDEXED BY public_actor_writing"
        narrowed = " AND m.author_id=:member AND m.private_to IS NULL"
        params["member"] = member
    return db.execute(
        "SELECT m.id,m.seq,m.sent_ms,coalesce(o.key,m.seq) AS rank,coalesce(o.tie,m.seq) AS tie,"
        " (SELECT json_array(json_extract(a.value,'$.through'),json_type(a.value,'$.keep')='true',"
        f" {ARCHIVE_TIME},json_extract(a.value,'$.request.agent_id')) FROM message_acts a"
        "  WHERE a.message_id=m.id AND a.kind='aside' AND a.owner=:actor ORDER BY a.revision DESC LIMIT 1) AS aside"
        " FROM " + source +
        " LEFT JOIN dossier_order o ON o.actor_id=:actor AND o.topic_id=:topic AND o.root_id=m.id"
        " WHERE m.topic_id=:topic AND " + VISIBLE + narrowed +
        " AND NOT EXISTS (SELECT 1 FROM messages parent"
        "  WHERE parent.id=coalesce(nullif((SELECT json_extract(a.value,'$.into') FROM message_acts a"
        "   WHERE a.message_id=m.id AND a.kind='join' AND a.owner='' ORDER BY a.revision DESC LIMIT 1),''),m.reply_to)"
        "  AND parent.topic_id=:topic AND " + parent_visible + ")"
        " AND coalesce((SELECT json_extract(a.value,'$.trashed') FROM message_acts a"
        "  WHERE a.message_id=m.id AND a.kind='trash' AND a.owner=:actor ORDER BY a.revision DESC LIMIT 1),0)=0"
        " ORDER BY rank DESC,tie DESC,m.seq DESC", params).fetchall()


def _archive_boundaries(db, actor, topic, rows, context):
    boundaries = {row["id"]: json.loads(row["aside"]) for row in rows if row["aside"] is not None}
    if boundaries and human_reader(db, actor, context):
        archive_signals(db, actor, topic, {root: at for root, (through, _, at, by) in boundaries.items()
                                         if through is not None and not by}, context)
    return boundaries


def _archived_row(db, actor, topic, root, boundaries, context):
    through, _, _, by = boundaries.get(root, EMPTY_ARCHIVE)
    return _archived(db, actor, topic, root, through, context, requested=bool(by))


def public_open_roots(db, actor, topic, member):
    """The named author's public roots that remain open for this reader."""
    rows = _topic_root_rows(db, actor, topic, member=member)
    context = {}
    boundaries = _archive_boundaries(db, actor, topic["id"], rows, context)
    return [row for row in rows if not _archived_row(db, actor, topic["id"], row["id"], boundaries, context)]


def page_roots(db, actor, topic, limit=0, before=None, through=None, window=None, *, include_kept=False, context=None,
               tag=None, binding=None, include_returns=False):
    """Enumerate only this topic's visible roots, previewing at most one page."""
    cache_key = None
    if (binding is not None and before is None and through is None and window is None
            and tag is None and limit <= OPEN_LIST_SIZE):
        cache_key = _front_page_key(db, binding, actor, topic)
    if cache_key is not None:
        cached = _get_front_page(cache_key)
        if cached is not None:
            open_rows, listed_rows, counts, returned = cached
            if include_returns:
                context["returned_archives"] = returned
            selected = []
            if limit:
                selected = ([dict(row, kept=kept) for row, kept in listed_rows[:limit + 1]]
                            if include_kept else list(open_rows[:limit + 1]))
            return selected, dict(counts), []

    rows = _topic_root_rows(db, actor, topic, tag)
    context = {} if context is None else context
    boundaries = _archive_boundaries(db, actor, topic["id"], rows, context)
    if include_returns or cache_key is not None:
        # Message arrivals already carry a position. These returns can happen
        # without a message and need a bounded hint for a page with only the shelf row.
        returned = tuple(root for root, (stamp, _) in sorted(
            context.get("archive_signals", {}).items(), key=lambda pair: (pair[1][0] or 0, pair[0]), reverse=True
        )[:PAGE_SIZE] if stamp is not None)
        if include_returns:
            context["returned_archives"] = returned
    selected, open_count, archived, kept_count = [], 0, 0, 0
    open_rows, listed_rows = [], []
    stars = None if topic["kind"] == "topic" else {}
    gaps, anchor, gap = [], None, None
    for row in rows:
        in_feed = not _archived_row(db, actor, topic["id"], row["id"], boundaries, context)
        if in_feed:
            open_count += 1
        else:
            kept = topic["kind"] == "topic" and bool(boundaries[row["id"]][1])
            if not kept:
                if tag is not None and topic["kind"] == "topic":
                    kept = db.execute("SELECT " + dossier_starred("SELECT :root"),
                                      {"actor": actor, "topic": topic["id"], "root": row["id"]}).fetchone()[0]
                else:
                    if stars is None:
                        stars = topic_stars(db, actor, topic["id"], context)
                    kept = row["id"] in stars
            if not kept:
                archived += 1
                continue
            kept_count += 1
        if cache_key is not None:
            if in_feed and len(open_rows) <= OPEN_LIST_SIZE:
                open_rows.append(row)
            if len(listed_rows) <= OPEN_LIST_SIZE:
                listed_rows.append((row, not in_feed))
        if not in_feed and not include_kept:
            continue
        position = key(row)
        if (limit and len(selected) <= limit and (before is None or position < before)
                and (through is None or position >= through)):
            selected.append(dict(row, kept=not in_feed) if include_kept else row)
        if window is not None and in_feed:
            retained, boundary = window
            if boundary is not None and position < boundary:
                continue
            if row["id"] in retained:
                anchor, gap = row, None
                continue
            if gap is None:
                gap = {"after": anchor["id"] if anchor else None,
                       "cursor": list(key(anchor)) if anchor else None,
                       "through": None, "count": 0, "first_ms": None, "last_ms": None}
                gaps.append(gap)
            gap["through"] = list(position)
            gap["count"] += 1
            stamp = row["sent_ms"]
            if stamp is not None:
                gap["first_ms"] = min(gap["first_ms"], stamp) if gap["first_ms"] is not None else stamp
                gap["last_ms"] = max(gap["last_ms"], stamp) if gap["last_ms"] is not None else stamp
    counts = {"open": open_count, "archived": archived}
    if kept_count:
        counts["open_dossiers"] = open_count + kept_count
    if cache_key is not None:
        _keep_front_page(cache_key, (tuple(open_rows), tuple(listed_rows), dict(counts), returned))
    return selected, counts, gaps


def quiet_roots(db, actor, topic, ask_waits):
    """Select feed roots with zero New and no wait using the existing reader facts."""
    ancestry = StackRoots(db, actor)
    context = {"roots": ancestry}
    candidates = {}
    topic_id = topic["id"]
    rows = _topic_root_rows(db, actor, topic)
    boundaries = _archive_boundaries(db, actor, topic_id, rows, context)
    for row in rows:
        if not _archived_row(db, actor, topic_id, row["id"], boundaries, context):
            candidates[row["id"]] = {"id": row["id"], "topic_id": topic_id, "seq": row["seq"]}

    for root, state in dossier_unread_for_roots(db, actor, topic_id, ancestry, candidates).items():
        if state["unread"]:
            del candidates[root]
    if not candidates:
        return []

    held = set() if human_reader(db, actor, context) else held_ids(db, _now_ms())
    if db.execute("SELECT 1 FROM topic_waiting WHERE topic_id=? AND actor_id=? AND " + WAITS_FROM_AN_ASK,
                  (topic_id, actor)).fetchone():
        asks = db.execute(
            "SELECT " + ASK_COLUMNS + " FROM message_addressees a CROSS JOIN messages m ON m.seq=a.seq "
            "WHERE a.topic_id=:topic AND a.actor_id=:actor AND m.intent='ask' AND " + VISIBLE,
            {"topic": topic_id, "actor": actor}).fetchall()
        ancestry.prefetch(row["id"] for row in asks)
        for ask in asks:
            root = ancestry.root(ask["id"])
            if root in candidates and ask["id"] not in held and ask_waits(db, topic, ask, actor):
                del candidates[root]

    covered = [root for (root,) in db.execute(
        "SELECT message_id FROM cover_waiting WHERE topic_id=?", (topic_id,))
        if root in candidates and root not in held]
    for root, acts in current_acts(db, actor, covered, source_items=False, section_times=False).items():
        cover = acts.get("cover")
        if cover and _cover_waits_on(cover, actor):
            del candidates[root]
    return list(candidates.values())


def _cover_waits_on(cover, actor):
    return any((wait.get("actor_id") or cover.get("owner")) == actor for wait in cover.get("waiting", []))


def recent_members(db, actor, topic_id, roots):
    """Read the newest replies, looking beyond the topic tip only where needed."""
    replies = {root["id"]: [] for root in roots}
    if not replies:
        return replies
    probe = 64
    recent = db.execute(
        "SELECT m.id,m.seq FROM messages m INDEXED BY topic_messages WHERE m.topic_id=:topic AND " + VISIBLE +
        " ORDER BY m.seq DESC LIMIT :probe", {"topic": topic_id, "actor": actor, "probe": probe}).fetchall()
    ancestry = StackRoots(db, actor)
    complete = len(recent) < probe
    try:
        ancestry.prefetch(row["id"] for row in recent)
        for row in recent:
            root = ancestry.root(row["id"])
            found = replies.get(root)
            if found is not None and row["id"] != root and len(found) <= REPLIES:
                found.append(row)
    except Refusal as error:
        if error.code != "STACK_CHANGED":
            raise
        # Unrelated ancestry must not stop a page of intact dossiers.
        complete = False
    if not complete:
        for root, found in replies.items():
            if len(found) <= REPLIES:
                # Seek each member before sorting. A message-first plan can
                # walk unrelated history backwards to satisfy ORDER BY.
                replies[root] = db.execute(
                    MEMBERS + " SELECT m.id,m.seq FROM members p CROSS JOIN messages m ON m.id=p.id"
                    " WHERE m.id<>:root ORDER BY m.seq DESC LIMIT :limit",
                    {"actor": actor, "root": root, "limit": REPLIES + 1}).fetchall()
    return replies


def _row_members(db, actor, topic, root, groups, *, read_stars, return_after=None, requested=False):
    # The recursive arms seek the dossier's visible replies and joins. Each
    # fact then probes that member's own delivery, mark, star or addressee key.
    returns = "m.author_id<>:actor"
    if return_after is not None:
        returns = REQUESTED_ARCHIVE_RETURN if requested else ARCHIVE_RETURN
    return db.execute(MEMBERS + """
        SELECT m.id,m.seq,m.topic_id,m.author_id,m.sent_ms,m.intent,m.addressees,m.private_to,m.go_ahead,
          (""" + returns + """) AS returns,
          CASE WHEN m.author_id<>:actor THEN (
            SELECT count(*) FROM deliveries d INDEXED BY ordinary_message_delivery
            WHERE d.message_id=m.id AND d.recipient_id=:actor AND d.answer_id IS NULL
              AND d.topic_id=:topic AND d.state='pending' AND d.group_id IN (SELECT value FROM json_each(:groups))
          ) ELSE 0 END AS pending,
          EXISTS (
            SELECT 1 FROM message_marks k INDEXED BY sqlite_autoindex_message_marks_1
            CROSS JOIN topics t ON t.id=k.topic_id
            JOIN workspaces w ON w.id=t.workspace_id
            WHERE k.actor_id=:actor AND k.message_id=m.id AND k.topic_id=:topic AND """ + MARKED_BY_MESSAGE + """
          ) AS marked,
          CASE WHEN :read_stars THEN coalesce((
            SELECT json_extract(s.value,'$.starred') FROM message_acts s
            WHERE s.message_id=m.id AND s.kind='star' AND s.owner=:actor AND s.topic_id=:topic
            ORDER BY s.revision DESC LIMIT 1
          ),0) ELSE 0 END AS starred,
          m.intent='ask' AND EXISTS (
            SELECT 1 FROM message_addressees a WHERE a.topic_id=:topic AND a.actor_id=:actor AND a.seq=m.seq
          ) AS asked
        FROM members p CROSS JOIN messages m ON m.id=p.id
        WHERE m.topic_id=:topic AND """ + VISIBLE,
        {"root": root, "actor": actor, "topic": topic["id"], "groups": groups, "read_stars": read_stars,
         "through": return_after})


def open_list_items(db, actor, topic, rows, ask_waits, *, include_archive_state=False, stars=None):
    ids = [row["id"] for row in rows]
    if not ids:
        return []
    groups = json.dumps(unread_groups(db, actor, topic["id"]))
    context = {}
    acts = current_acts(db, actor, ids, source_items=False, section_times=False, context=context)
    human = include_archive_state and human_reader(db, actor, context)
    archive_times = context.get("archive_times", {})
    signals = archive_signals(db, actor, topic["id"], {
        root: archive_times[root] for root, current in acts.items()
        if human and current["aside"] is not None and not (current.get("trashed") or current.get("archived_by"))
    }, context)
    first = {row["id"]: row for row in db.execute(
        "SELECT m.id," + revision("m") + " AS revision,"
        " CASE WHEN r.kind='retracted' THEN '' ELSE " + words("m", chars=1024, plain=True) + " END AS first_line"
        " FROM messages m LEFT JOIN message_removals r ON r.message_id=m.id"
        " WHERE m.id IN (SELECT value FROM json_each(:ids)) AND " + VISIBLE,
        {"ids": json.dumps(ids), "actor": actor})}
    items = []
    for row in rows:
        root = row["id"]
        current = acts.get(root, {})
        source = first[root]
        cover = current.get("cover")
        hidden = withheld(root)
        title = (current.get("name") or {}).get("text") if not hidden else None
        if not title and not hidden:
            line = next((text for part in source["first_line"].splitlines() if (text := opening(part)[0])), "")
            title = mark(root, source["revision"], line)
        through = current.get("aside")
        return_after = through if human and not current.get("trashed") else None
        unread = newest_other = 0
        waits = False
        starred = stars is not None and root in stars
        for member in _row_members(db, actor, topic, root, groups, read_stars=stars is None, return_after=return_after,
                                   requested=bool(current.get("archived_by"))):
            unread += member["pending"] + member["marked"]
            starred = starred or bool(member["starred"])
            if not waits and member["asked"] and not withheld(member["id"]):
                waits = ask_waits(db, topic, member, actor)
            if include_archive_state and member["returns"]:
                newest_other = max(newest_other, member["seq"])
        kind = display_cover_nature(current.get("cover_nature")) if not hidden else None
        stage = None
        if cover and not hidden:
            waiting = cover.get("waiting", [])
            waits = waits or _cover_waits_on(cover, actor)
            kind = display_cover_nature((cover.get("birth") or {}).get("nature", kind))
            payload = cover.get("payload")
            if waits:
                stage = "Waiting on you"
            elif waiting:
                stage = "Waiting"
            elif payload:
                done = payload.get("done")
                if done and done["how"] == "release":
                    stage = "Live in Release %d" % done["release"]
                else:
                    stage = "Accepted" if done else "Delivered"
            else:
                stage = "Working" if cover.get("sections") else "Open"
        item = {"root_id": root, "title": title or "Untitled dossier", "unread": unread,
                "waits": waits, "starred": starred, "kind": kind, "stage": stage}
        if include_archive_state:
            below = through is not None and newest_other <= through and not any(signals.get(root, ()))
            kept = below and topic["kind"] == "topic" and (starred or current.get("aside_keep", False))
            item["archived"] = below and not kept
            if item["archived"]:
                item["stage"] = "Archived"
        else:
            kept = row["kept"]
        if kept:
            item["kept"] = True
        items.append(item)
    return items
