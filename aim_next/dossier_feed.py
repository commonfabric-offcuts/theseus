from __future__ import annotations

"""Read the reader's dossier order, counts and bounded list metadata."""

import json
from collections import Counter, OrderedDict
from heapq import nsmallest
from itertools import islice, zip_longest
from threading import Lock

from .blocking import ASK_COLUMNS, WAITS_FROM_AN_ASK
from .contract import Refusal, _identifier
from .delivery import _now_ms
from .cover_values import display_cover_nature
from .dossier_attachment_titles import NAME_BYTES, sender_label, sender_name, title_fields, wordless_sql
from .dossier_tags import TAGGED_ROOTS_SCOPE, TAGGED_ROOTS_SOURCE
from .health import committed_health_light
from .marks import MARKED_BY_MESSAGE
from .message_edit import held_ids, mark, reading, revision, withheld, words
from .outside_agents import records_for as outside_records
from .removal import VISIBLE as NOT_UNSENT
from .stacks import (
    ARCHIVE_RETURN, MEMBERS, StackRoots, _dossier_totals, current_acts, dossier_starred,
    dossier_members, dossier_unread_for_roots, dossier_unread_rows, human_reader, topic_stars,
)
from .topic_preview import opening
from .topic_reading import unread_delivery, unread_groups
from .whispers import VISIBLE


PAGE_SIZE = 8
# Match the combined opening's admission bound in web/topic-opening.mjs.
OPENING_CARDS = PAGE_SIZE * 4
REPLIES = 2
ATTENTION_REPLIES = 6
ATTENTION_PREVIEW_BYTES = 16 * 1024
OPEN_LIST_SIZE = 40
_FRONT_PAGES = OrderedDict()
_FRONT_PAGES_LOCK = Lock()
_FRONT_PAGE_LIMIT = 64
_FRONT_PAGE_ROOT_LIMIT = 2048
NOTICE_OPENING = ("m.private_to IS NULL AND m.intent IS NOT 'ask' AND r.kind IS NULL AND "
                  "EXISTS (SELECT 1 FROM actors a WHERE a.id=m.author_id AND a.kind='agent')")
NOTICE_MEMBERS = dossier_members("SELECT value,value FROM json_each(:roots)", carried=("root",))
_EFFECTIVE_PARENT = ("coalesce(nullif((SELECT json_extract(a.value,'$.into') FROM message_acts a"
                     "   WHERE a.message_id=m.id AND a.kind='join' AND a.owner='' ORDER BY a.revision DESC LIMIT 1),''),m.reply_to)")


def lone_notice_roots(db, actor, topic, roots, waits):
    """Recognize lone public notices without reading their bodies or reader marks."""
    candidates = [root for root in roots if root not in waits and not withheld(root)]
    if not candidates:
        return set()
    eligible = [row[0] for row in db.execute(
        "SELECT m.id FROM json_each(:roots) AS wanted CROSS JOIN messages m ON m.id=wanted.value "
        "LEFT JOIN message_removals r ON r.message_id=m.id WHERE m.topic_id=:topic AND " + NOTICE_OPENING,
        {"roots": json.dumps(candidates), "topic": topic})]
    if not eligible:
        return set()
    alone = [row[0] for row in db.execute(
        NOTICE_MEMBERS + " SELECT root FROM members GROUP BY root HAVING count(*)=1",
        {"roots": json.dumps(eligible), "actor": actor})]
    covers = current_acts(db, actor, alone, source_items=False, section_times=False) if alone else {}
    return {root for root in alone if not (covers.get(root, {}).get("cover") or {}).get("waiting")}


def notice_read_counts(db, actor, topic, roots, waits, wakes, *, moving=False):
    topic_id = topic["id"]
    notices = lone_notice_roots(db, actor, topic_id, roots, waits)
    ancestry = StackRoots(db, actor)
    eligible = list(dossier_unread_rows(db, actor, topic_id, roots=ancestry)) if notices or moving else []
    result = {"notice_count": len(notices), "notice_unread": sum(row["id"] in notices for row in eligible)}
    if moving:
        # Only grouped notices leave Moving. A single notice keeps its ordinary place.
        ordered = [root for root in roots if root not in notices] if len(notices) > 1 else roots
        unread = dossier_unread_for_roots(db, actor, topic_id, ancestry, ordered, eligible=eligible)
        result["moving"] = _moving_summary(db, actor, topic, ordered, waits, wakes, unread)
    return result


def _moving_summary(db, actor, topic, ordered, waits, wakes, unread):
    # Dossiers order already excludes kept and archived roots. Read no member
    # pages or drafts here. Only a current cover with sections and no
    # payload can be Working. Resolve waits for those candidates as usual.
    covered = [row[0] for row in db.execute(
        "SELECT roots.value FROM json_each(?) AS roots WHERE ("
        " SELECT json_type(a.value,'$.sections')='object' AND json_extract(a.value,'$.payload') IS NULL"
        " FROM message_acts a WHERE a.message_id=roots.value AND a.kind='cover' AND a.owner=''"
        " ORDER BY a.revision DESC LIMIT 1)", (json.dumps(ordered),))]
    working = set()
    for start in range(0, len(covered), OPEN_LIST_SIZE):
        batch = [root for root in covered[start:start + OPEN_LIST_SIZE]
                 if not unread[root]["unread"] and root not in waits and root not in wakes and not withheld(root)]
        acts = current_acts(db, actor, batch, source_items=False, section_times=False)
        working.update(root for root, current in acts.items() if _stage(current.get("cover"), None) == "Working")
    arrivals = [root for root in ordered if unread[root]["unread"]]
    total = len(arrivals) + len(working)
    shown = (arrivals + [root for root in ordered if root in working])[:OPEN_LIST_SIZE]
    acts = current_acts(db, actor, shown, source_items=False, section_times=False)
    _, titles = dossier_openings(db, actor, topic, shown, acts)
    items = [{"root_id": root, **titles[root], "unread": unread[root]["unread"],
              **_list_stage(root, acts.get(root, {}).get("cover"), waits.get(root), wakes)}
             for root in shown]
    return {"items": items, "total": total, "more": len(ordered) - total}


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
            "SELECT m.id,m.seq,(" + ARCHIVE_RETURN + ") AS returns "
            "FROM messages m INDEXED BY topic_messages WHERE m.topic_id=:topic AND " + VISIBLE +
            " ORDER BY m.seq DESC LIMIT :limit",
            {"actor": actor, "topic": topic, "through": 0, "limit": limit}).fetchall()
        roots = context.setdefault("roots", StackRoots(db, actor))
        latest, returns = {}, {}
        floor = rows[-1]["seq"] if len(rows) == limit else 0
        try:
            roots.prefetch(row["id"] for row in rows)
            for row in rows:
                root = roots.root(row["id"])
                latest.setdefault(root, row["seq"])
                if row["returns"]:
                    returns.setdefault(root, row["seq"])
            context["archive_window"] = (floor, latest, returns)
        except Refusal as error:
            if error.code != "STACK_CHANGED":
                raise
            # The exact visible member walk handles an irregular topic tip.
            context["archive_window"] = None
    return context["archive_window"]


def _archived_in_window(db, actor, topic, root, through, context):
    window = _archive_window(db, actor, topic, context)
    if window is not None:
        floor, latest_by_root, returns_by_root = window
        returned = returns_by_root.get(root, 0)
        if through >= floor or returned > through:
            if root in latest_by_root:
                context.setdefault("dossiers", {})[root] = (latest_by_root[root], returned or None)
            return returned <= through
    return None


def _archived(db, actor, topic, root, through, context, *, pending=None):
    if through is None:
        return False
    human = human_reader(db, actor, context)
    if human and "visible_sequences" not in context:
        recent = _archived_in_window(db, actor, topic, root, through, context)
        if recent is not None:
            return recent
    if pending is not None:
        pending[root] = through
        return None
    latest, newest_other, count = _dossier_totals(db, actor, root, return_after=through if human else None)
    if human:
        context.setdefault("dossiers", {})[root] = (latest, newest_other)
        context.setdefault("dossier_member_counts", {})[root] = count
    return newest_other is None or newest_other <= through


def _returned_roots(db, actor, archived, context):
    """Carry each root's own return boundary through a single visible member walk."""
    if not archived:
        return set()
    params = {"actor": actor, "archived": json.dumps(archived)}
    members = dossier_members("SELECT key,key,value FROM json_each(:archived)", carried=("root", "boundary"))
    if "visible_sequences" in context:
        # Health already admitted one topic's visible rows. Follow edges only
        # within that set, even if an archived root has many invisible replies.
        params["visible_sequences"] = context["visible_sequences"]
        members = (
            "WITH RECURSIVE visible_edges(id,parent) AS MATERIALIZED (SELECT m.id," + _EFFECTIVE_PARENT +
            " FROM json_each(:visible_sequences) visible CROSS JOIN messages m ON m.seq=visible.value),"
            " members(id,root,boundary) AS (SELECT key,key,value FROM json_each(:archived)"
            " UNION SELECT e.id,p.root,p.boundary FROM members p JOIN visible_edges e ON e.parent=p.id)"
        )
    returns = ARCHIVE_RETURN if human_reader(db, actor, context) else "m.seq>:through AND m.author_id<>:actor"
    return {row[0] for row in db.execute(
        members + " SELECT DISTINCT d.root FROM members d CROSS JOIN messages m ON m.id=d.id WHERE "
        + returns.replace(":through", "d.boundary"), params)}


def _page_placements(db, actor, topic, rows, count_trashed, context, *, batch_size=128):
    # Most roots are open or decided by the recent window. Batch only the
    # rest, retaining display order and bounding memory on long histories.
    while batch := list(islice(rows, batch_size)):
        pending, placements = {}, []
        for row in batch:
            if count_trashed and row["trashed"]:
                placements.append((row, None, None))
                continue
            aside = json.loads(row["aside"]) if row["aside"] is not None else (None, False, False, False, None, 0)
            archived = _archived(db, actor, topic, row["id"], aside[0], context, pending=pending)
            placements.append((row, aside, archived))
        returned = _returned_roots(db, actor, pending, context)
        for row, aside, archived in placements:
            yield row, aside, (row["id"] in returned if archived is None else not archived)


class VisibleWaitDossiers:
    """Reader-local visibility for current wait sources within one snapshot."""

    def __init__(self, db, actor, roots=None, *, include_snoozed=False):
        self.include_snoozed = include_snoozed
        self.db, self.actor = db, actor
        self.roots = StackRoots(db, actor) if roots is None else roots
        self.visible, self.topics = {}, {}
        self.placements = None

    def _has_placements(self):
        if self.placements is None:
            self.placements = self.db.execute(
                "SELECT 1 FROM message_acts INDEXED BY reader_stars "
                "WHERE owner=? AND kind IN ('aside','trash') LIMIT 1", (self.actor,)).fetchone() is not None
        return self.placements

    def prefetch(self, messages):
        """Preload placements. Only Coming up keeps an unexpired timed aside."""
        if not self._has_placements():
            return
        messages = list(messages)
        self.roots.prefetch(messages, minimum=1)
        roots = {self.roots.root(mid) for mid in messages} - self.visible.keys()
        if not roots:
            return
        rows = self.db.execute(
            "SELECT s.value,(SELECT CASE WHEN json_extract(value,'$.until_ms') IS NULL OR "
            "(NOT :include AND json_extract(value,'$.until_ms')>:now) THEN json_extract(value,'$.through') END FROM message_acts "
            "WHERE message_id=s.value AND kind='aside' AND owner=:reader ORDER BY revision DESC LIMIT 1),"
            "(SELECT json_extract(value,'$.trashed') FROM message_acts "
            "WHERE message_id=s.value AND kind='trash' AND owner=:reader ORDER BY revision DESC LIMIT 1) "
            "FROM json_each(:roots) s", {"roots": json.dumps(sorted(roots)), "reader": self.actor,
                                       "include": self.include_snoozed, "now": _now_ms()})
        archived = {}
        for root, through, trashed in rows:
            self.visible[root] = through is None and not trashed
            if through is not None and not trashed:
                archived[root] = through
        if not archived:
            return
        human = human_reader(self.db, self.actor, {})
        if human:
            # Preserve the same 64-message shortcut as the scalar read.
            # Even one archived thread may have thousands of older replies.
            for root, topic in self.db.execute(
                    "SELECT r.id,r.topic_id FROM json_each(?) a CROSS JOIN messages r ON r.id=a.key",
                    (json.dumps(archived),)):
                context = self.topics.setdefault(topic, {"roots": self.roots})
                recent = _archived_in_window(self.db, self.actor, topic, root, archived[root], context)
                if recent is not None:
                    self.visible[root] = not recent
                    del archived[root]
        for root in _returned_roots(self.db, self.actor, archived, {}):
            self.visible[root] = True

    def includes(self, topic_id, message_id):
        return not self._has_placements() or self.includes_root(topic_id, self.roots.root(message_id))

    def includes_root(self, topic_id, root):
        if not self._has_placements():
            return True
        if root not in self.visible:
            through, trashed = self.db.execute(
                "SELECT (SELECT CASE WHEN json_extract(value,'$.until_ms') IS NULL OR "
                "(NOT :include AND json_extract(value,'$.until_ms')>:now) THEN json_extract(value,'$.through') END "
                "FROM message_acts "
                "WHERE message_id=:root AND kind='aside' AND owner=:reader ORDER BY revision DESC LIMIT 1),"
                "(SELECT json_extract(value,'$.trashed') FROM message_acts "
                "WHERE message_id=:root AND kind='trash' AND owner=:reader ORDER BY revision DESC LIMIT 1)",
                {"root": root, "reader": self.actor, "include": self.include_snoozed, "now": _now_ms()}).fetchone()
            if through is None or trashed:
                self.visible[root] = not trashed
            else:
                context = self.topics.setdefault(topic_id, {"roots": self.roots})
                self.visible[root] = not _archived(self.db, self.actor, topic_id, root, through, context)
        return self.visible[root]


def _topic_root_rows(db, actor, topic, tag=None, member=None, *, recipient=None, count_trashed=False,
                     visible_sequences=None):
    # An effective parent can be a joined message or a reply target. A cross-topic,
    # invisible or unsent parent ends the walk, just as StackRoots.root does.
    parent_visible = VISIBLE.replace("m.", "parent.")
    params = {"actor": actor, "topic": topic["id"], "now": _now_ms()}
    source, narrowed = "messages m INDEXED BY topic_messages", ""
    if visible_sequences is not None:
        source = "json_each(:visible_sequences) visible CROSS JOIN messages m ON m.seq=visible.value"
        params["visible_sequences"] = visible_sequences
    if tag is not None:
        source, narrowed = TAGGED_ROOTS_SOURCE, TAGGED_ROOTS_SCOPE
        params["workspace"], params["tag"] = tag
    if member is not None:
        source = "messages m INDEXED BY public_actor_writing"
        narrowed = " AND m.author_id=:member AND m.private_to IS NULL"
        params["member"] = member
    if recipient is not None:
        source = "message_addressees addressed CROSS JOIN messages m ON m.seq=addressed.seq"
        narrowed = (" AND addressed.topic_id=:topic AND addressed.actor_id=:recipient"
                    " AND m.author_id=:actor AND m.reply_to IS NULL")
        params["recipient"] = recipient
    # Only the unfiltered rail needs a Trash total. Read the same latest act
    # once per root, either as a projection or as the usual exclusion.
    trash = ("(SELECT json_extract(a.value,'$.trashed') FROM message_acts a"
             " WHERE a.message_id=m.id AND a.kind='trash' AND a.owner=:actor ORDER BY a.revision DESC LIMIT 1)")
    return db.execute(
        "SELECT m.id,m.seq,m.sent_ms,coalesce(o.key,m.seq) AS rank,coalesce(o.tie,m.seq) AS tie,"
        " (SELECT CASE WHEN json_extract(a.value,'$.until_ms')<=:now THEN NULL ELSE "
        " json_array(json_extract(a.value,'$.through'),json_type(a.value,'$.keep')='true',"
        " json_type(a.value,'$.done.ask_id')='text',json_extract(a.value,'$.done') IS NOT NULL,"
        " json_extract(a.value,'$.until_ms'),a.revision) END FROM message_acts a"
        "  WHERE a.message_id=m.id AND a.kind='aside' AND a.owner=:actor ORDER BY a.revision DESC LIMIT 1) AS aside" +
        (", " + trash + " AS trashed" if count_trashed else "") +
        " FROM " + source +
        " LEFT JOIN dossier_order o ON o.actor_id=:actor AND o.topic_id=:topic AND o.root_id=m.id"
        " WHERE m.topic_id=:topic AND " + VISIBLE + narrowed +
        " AND NOT EXISTS (SELECT 1 FROM messages parent"
        "  WHERE parent.id=" + _EFFECTIVE_PARENT +
        "  AND parent.topic_id=:topic AND " + parent_visible + ")" +
        ("" if count_trashed else " AND coalesce(" + trash + ",0)=0") +
        " ORDER BY rank DESC,tie DESC,m.seq DESC", params)


def front_page_root_count(db, actor, topic):
    # Budget and walk the same reader-visible history. Private messages for
    # other readers and unsent messages cannot change this reading.
    message_budget = 4 * _FRONT_PAGE_ROOT_LIMIT
    # No order is needed here. The topic leads the public partial index.
    # Use the current author and addressee indexes for private rows. Change
    # records retain the topic where a whisper was originally sent.
    # The whisper shape makes the two private arms disjoint.
    sequences = [seq for seq, in db.execute(
        "SELECT m.seq FROM messages m INDEXED BY public_actor_writing "
        "WHERE m.topic_id=:topic AND m.private_to IS NULL AND " + NOT_UNSENT
        + " UNION ALL SELECT m.seq FROM messages m INDEXED BY author_messages "
        "WHERE m.author_id=:actor AND m.topic_id=:topic AND m.private_to IS NOT NULL AND " + NOT_UNSENT
        + " UNION ALL SELECT m.seq FROM message_addressees a CROSS JOIN messages m ON m.seq=a.seq "
        "WHERE a.topic_id=:topic AND a.actor_id=:actor AND m.topic_id=:topic AND m.private_to=:actor AND " + NOT_UNSENT
        + " LIMIT :limit",
        {"topic": topic["id"], "actor": actor, "limit": message_budget + 1},
    )]
    if len(sequences) > message_budget:
        return None
    visible_sequences = json.dumps(sequences)
    rows = _topic_root_rows(db, actor, topic, count_trashed=True, visible_sequences=visible_sequences)
    placements = _page_placements(db, actor, topic["id"], rows, True, {"visible_sequences": visible_sequences},
                                  batch_size=message_budget)
    open_roots = (row for row, _, in_feed in placements if in_feed)
    return sum(1 for _ in islice(open_roots, _FRONT_PAGE_ROOT_LIMIT + 1))


def _open_roots(db, actor, topic, rows):
    context = {}
    return [row for row in rows
            if not _archived(db, actor, topic["id"], row["id"],
                             json.loads(row["aside"])[0] if row["aside"] is not None else None, context)]


def public_open_roots(db, actor, topic, member):
    """The named author's public roots that remain open for this reader."""
    return _open_roots(db, actor, topic, _topic_root_rows(db, actor, topic, member=member))


def addressed_open_roots(db, actor, topic, recipient):
    """The reader's own open, top-level messages addressed to one recipient."""
    return _open_roots(db, actor, topic, _topic_root_rows(db, actor, topic, recipient=recipient))


def page_roots(db, actor, topic, limit=0, before=None, through=None, window=None, *, include_kept=False, context=None,
               tag=None, binding=None, collect_open=None, collect_snoozed=None, cache_pass=None):
    """Enumerate only this topic's visible roots, previewing at most one page."""
    cache_key = None
    now = _now_ms()
    if (binding is not None and before is None and through is None and window is None
            and tag is None and limit <= OPEN_LIST_SIZE):
        cache_key = _front_page_key(db, binding, actor, topic)
    if cache_key is not None:
        cached = _get_front_page(cache_key)
        if (cached is not None and (collect_open is None or cached[3] is not None)
                and (not cached[4] or cached[4][0][0] > now)):
            if cache_pass is not None:
                cache_pass.front = "hit"
            open_rows, listed_rows, counts, open_ids, sleeping = cached
            if collect_snoozed is not None:
                collect_snoozed.extend(sleeping)
            if collect_open is not None:
                collect_open.extend(open_ids)
            selected = []
            if limit:
                selected = ([dict(row, kept=kept) for row, kept in listed_rows[:limit + 1]]
                            if include_kept else list(open_rows[:limit + 1]))
            return selected, dict(counts), []
        if cache_pass is not None:
            cache_pass.front = "miss"

    rows = _topic_root_rows(db, actor, topic, tag, count_trashed=tag is None)
    context = {} if context is None else context
    selected = []
    open_count = archived = done_count = kept_count = trashed = 0
    open_rows, listed_rows, sleeping = [], [], []
    open_ids = collect_open if collect_open is not None else ([] if cache_key is not None else None)
    stars = None
    gaps, anchor, gap = [], None, None
    for row, aside, in_feed in _page_placements(db, actor, topic["id"], rows, tag is None, context):
        if aside is None:
            trashed += 1
            continue
        boundary, keep, choice_done, done, until, revision = aside
        if in_feed:
            open_count += 1
            if open_ids is not None and (collect_open is not None or len(open_ids) <= _FRONT_PAGE_ROOT_LIMIT):
                open_ids.append(row["id"])
        elif until is not None:
            sleeping.append((until, row["id"], revision))
            continue
        else:
            kept = bool(keep)
            # Only a closing Ask choice overrides a star. Manual Done still
            # counts when the dossier actually reaches the archive shelf.
            if not choice_done and not kept:
                if tag is not None:
                    kept = db.execute("SELECT " + dossier_starred("SELECT :root"),
                                      {"actor": actor, "topic": topic["id"], "root": row["id"]}).fetchone()[0]
                else:
                    if stars is None:
                        stars = topic_stars(db, actor, topic["id"], context)
                    kept = row["id"] in stars
            if choice_done or not kept:
                archived += 1
                if done:
                    done_count += 1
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
    counts = {"open": open_count, "archived": archived, "done": done_count}
    if tag is None:
        counts["trashed"] = trashed
    if kept_count:
        counts["open_dossiers"] = open_count + kept_count
    sleeping.sort()
    if collect_snoozed is not None:
        collect_snoozed.extend(sleeping)
    if cache_key is not None:
        roster = tuple(open_ids) if len(open_ids) <= _FRONT_PAGE_ROOT_LIMIT else None
        _keep_front_page(cache_key, (tuple(open_rows), tuple(listed_rows), dict(counts), roster, tuple(sleeping)))
    return selected, counts, gaps


def quiet_roots(db, actor, topic, ask_waits):
    """Select feed roots with zero New and no wait using the existing reader facts."""
    ancestry = StackRoots(db, actor)
    context = {"roots": ancestry}
    candidates = {}
    topic_id = topic["id"]
    for row in _topic_root_rows(db, actor, topic):
        boundary = json.loads(row["aside"])[0] if row["aside"] is not None else None
        if not _archived(db, actor, topic_id, row["id"], boundary, context):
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


def chat_reply_totals(db, actor, dossiers):
    """Count visible members once for Chat cursors, never by topic sequence gaps."""
    roots = [d["root_id"] for d in dossiers if d["view"] == "chat" and d["message_cursor"] is not None]
    if not roots:
        return
    totals = dict(db.execute(
        NOTICE_MEMBERS + " SELECT root,count(*)-1 FROM members GROUP BY root",
        {"roots": json.dumps(roots), "actor": actor}))
    for dossier in dossiers:
        if dossier["root_id"] in totals:
            dossier["reply_total"] = totals[dossier["root_id"]]


# The page skips removed, withdrawn and withheld writing when choosing the
# reader's last reply. Keep those rows in the contiguous history window.
_SENT_ELIGIBLE = (
    "NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id) "
    "AND NOT EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id=m.id)"
)
_MEMBER_COLUMNS = "m.id,m.seq,CASE WHEN m.author_id=:actor THEN " + _SENT_ELIGIBLE + " END AS own_reply"


class OpeningReplies:
    """Bound sparse cards and count what did not survive the final editor cut."""

    def __init__(self):
        self.optional = {}
        self.totals = Counter()
        self.addressed = {}

    def extend(self, db, actor, topic_id, members, preview_ids):
        # Keep the contiguous history cursor, attention and complete exchanges.
        # Walk only the visible dossiers with a tail. Project no extra words
        # beyond the card cap, even in a dossier with years of addressed mail.
        # Even a two-reply tail may be clipped by the byte limit.
        roots = [root for root, replies in members.items() if replies]
        if not roots:
            return []
        # Match _fold_choice: the retired automatic fold did not express the
        # reader's choice. A later personal Unfold restores the message.
        rows = db.execute(
            NOTICE_MEMBERS + """
            SELECT p.root, m.id FROM members p CROSS JOIN messages m ON m.id=p.id
            CROSS JOIN message_addressees a ON a.topic_id=m.topic_id AND a.actor_id=:actor AND a.seq=m.seq
            WHERE m.topic_id=:topic AND m.id<>p.root AND m.author_id<>:actor
              AND NOT coalesce((SELECT actor_id=owner AND json_extract(value,'$.folded')
                                FROM message_acts WHERE message_id=m.id AND owner=:actor AND kind='fold'
                                ORDER BY revision DESC LIMIT 1), 0)
              AND """ + _SENT_ELIGIBLE + " ORDER BY m.seq DESC",
            {"roots": json.dumps(roots), "topic": topic_id, "actor": actor})
        known = set(preview_ids)
        extras = []
        for root, mid in rows:
            self.totals[root] += 1
            if mid not in known:
                if len(preview_ids) + len(extras) >= OPENING_CARDS:
                    continue
                extras.append(mid)
            self.addressed[mid] = root
        return extras

    def finish(self, feed):
        # The full count was reserved before sizing the editor. The residual
        # can only be smaller. Count each handed card once, including an Ask
        # or sparse unread reply that already occupied a preview slot.
        for item in feed["items"]:
            root = self.addressed.get(item["id"])
            if root is not None:
                self.totals[root] -= 1
        for row in feed["dossiers"]:
            if "earlier_to_you" in row:
                left = self.totals[row["root_id"]]
                if left:
                    row["earlier_to_you"] = left
                else:
                    del row["earlier_to_you"]


def recent_members(db, actor, topic_id, roots, *, sent=None):
    """Read the contiguous tail and, separately, the reader's last reply."""
    replies = {root["id"]: [] for root in roots}
    if not replies:
        return replies
    probe = 64
    recent = db.execute(
        "SELECT " + _MEMBER_COLUMNS + " FROM messages m INDEXED BY topic_messages WHERE m.topic_id=:topic AND " + VISIBLE +
        " ORDER BY m.seq DESC LIMIT :probe", {"topic": topic_id, "actor": actor, "probe": probe}).fetchall()
    ancestry = StackRoots(db, actor)
    complete = len(recent) < probe
    try:
        ancestry.prefetch(row["id"] for row in recent)
        for row in recent:
            root = ancestry.root(row["id"])
            found = replies.get(root)
            if found is not None and row["id"] != root:
                if len(found) <= REPLIES:
                    found.append(row)
                if sent is not None and row["own_reply"] and not withheld(row["id"]):
                    sent.setdefault(root, row)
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
                    MEMBERS + " SELECT " + _MEMBER_COLUMNS + " FROM members p CROSS JOIN messages m ON m.id=p.id"
                    " WHERE m.id<>:root ORDER BY m.seq DESC LIMIT :limit",
                    {"actor": actor, "root": root, "limit": REPLIES + 1}).fetchall()
            if sent is None or root in sent:
                continue
            own = next((row for row in replies[root] if row["own_reply"] and not withheld(row["id"])), None)
            if own is None and len(replies[root]) > REPLIES:
                # Limit the fallback to this visible dossier, including current
                # joins. No unrelated writing or message bodies are needed.
                edit = reading.get()
                held = list(edit.held) if edit is not None and edit.agent else []
                own = db.execute(
                    MEMBERS + " SELECT m.id,m.seq FROM members p CROSS JOIN messages m ON m.id=p.id"
                    " WHERE m.author_id=:actor AND m.id<>:root AND " + _SENT_ELIGIBLE +
                    " AND m.id NOT IN (SELECT value FROM json_each(:held)) ORDER BY m.seq DESC LIMIT 1",
                    {"actor": actor, "root": root, "held": json.dumps(held)}).fetchone()
            if own is not None:
                sent[root] = own
    return replies


def collect_unread_preview(db, actor, topic_id, ancestry, known, preview, *, sent, followups):
    """Yield the rows used for counts while retaining a bounded preview for this page."""
    eligible = dossier_unread_rows(db, actor, topic_id, roots=ancestry)
    while batch := list(islice(eligible, 64)):
        candidates = batch if sent else [row for row in batch if row["id"] not in known]
        ancestry.prefetch(row["id"] for row in candidates)
        for row in candidates:
            try:
                root = ancestry.root(row["id"])
            except Refusal as error:
                if error.code != "STACK_CHANGED":
                    raise
                continue
            replies = preview.get(root)
            key = (row["seq"], row["id"])
            if root in sent and row["seq"] > sent[root]["seq"]:
                # Count through the same reader-scoped scan, even for replies
                # already in the contiguous tail. The groups can arrive out
                # of order. Keep just the landing target and newest three.
                count, first, newest = followups.get(root, (0, key, []))
                followups[root] = (count + 1, min(first, key), sorted([*newest, key])[-3:])
            if replies is not None and row["id"] not in known:
                replies.add(key)
                if len(replies) > ATTENTION_REPLIES:
                    replies.remove(max(replies))
        yield from batch


def attention_preview_ids(waiting, unread, known):
    """Give open Asks priority, then use the remaining slots for the oldest unread replies."""
    waiting_ids, unread_ids = [], []
    for root, asks in waiting.items():
        oldest_asks = nsmallest(ATTENTION_REPLIES, {(seq, mid) for seq, mid in asks if mid not in known})
        shown = {mid for _, mid in oldest_asks}
        waiting_ids.append([mid for _, mid in oldest_asks])
        unread_ids.append([mid for _, mid in nsmallest(
            ATTENTION_REPLIES - len(shown), (row for row in unread[root] if row[1] not in shown))])
    # Offer each dossier a row before spending a second slot on any one dossier.
    for groups in (waiting_ids, unread_ids):
        for layer in zip_longest(*groups):
            yield from (mid for mid in layer if mid is not None)


def _row_members(db, actor, topic, root, groups, *, read_stars, return_after=None):
    # The recursive arms seek the dossier's visible replies and joins. Each
    # fact then probes that member's own delivery, mark, star or addressee key.
    returns = ARCHIVE_RETURN if return_after is not None else "m.author_id<>:actor"
    delivery = unread_delivery(":actor", root=":root")
    return db.execute(MEMBERS + """
        SELECT m.seq,
          m.sent_ms,
          (""" + returns + """) AS returns,
          CASE WHEN m.author_id<>:actor THEN (
            SELECT count(*) FROM deliveries d INDEXED BY ordinary_message_delivery
            WHERE d.message_id=m.id AND d.recipient_id=:actor AND d.answer_id IS NULL
              AND d.topic_id=:topic AND d.state='pending' AND d.group_id IN (SELECT value FROM json_each(:groups))
              """ + delivery + """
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
          ),0) ELSE 0 END AS starred
        FROM members p CROSS JOIN messages m ON m.id=p.id
        WHERE m.topic_id=:topic AND """ + VISIBLE,
        {"root": root, "actor": actor, "topic": topic["id"], "groups": groups, "read_stars": read_stars,
         "through": return_after})


def dossier_title(root, revision, name, body):
    if name:
        return name
    line = next((text for part in body.splitlines() if (text := opening(part)[0])), "")
    return mark(root, revision, line)


def _dock_openings(db, actor, workspace, ids, acts, *, include_notices):
    candidates = [root for root in ids if not withheld(root) and not (acts.get(root, {}).get("name") or {}).get("text")]
    # Keep both title inputs inside the existing opening read. The admitted
    # rows seek attachment removals by id, and one row carries the roster
    # for first-name collisions. Hex preserves even a truncated UTF-8 prefix.
    return {row["id"]: row for row in db.execute(
        "WITH openings AS MATERIALIZED ("
        " SELECT m.id,m.author_id,m.sent_ms," + revision("m") + " AS revision,"
        " CASE WHEN :include_notices AND " + NOTICE_OPENING + " THEN 1 END AS notice_author,"
        " CASE WHEN r.kind='retracted' THEN '' ELSE " + words("m", chars=1024, plain=True) + " END AS first_line,"
        " CASE WHEN r.kind IS NULL AND " + wordless_sql() +
        " AND m.id IN (SELECT value FROM json_each(:candidates)) THEN ("
        "   SELECT json_group_array(json(a.value)) FROM json_each(m.attachments) a"
        "   LEFT JOIN attachment_removals gone ON gone.media_id=json_extract(a.value,'$.id')"
        "   WHERE gone.media_id IS NULL) END AS title_attachments"
        " FROM messages m LEFT JOIN message_removals r ON r.message_id=m.id"
        " WHERE m.id IN (SELECT value FROM json_each(:ids)) AND " + VISIBLE +
        ") SELECT openings.*,"
        " CASE WHEN title_attachments <> '[]' THEN ("
        "   SELECT hex(substr(CAST(a.name AS BLOB),1,:name_bytes)) FROM actors a WHERE a.id=author_id"
        " ) END AS sender,"
        " CASE WHEN id=(SELECT id FROM openings WHERE title_attachments <> '[]' LIMIT 1) THEN ("
        "   SELECT json_group_object(a.id,hex(substr(CAST(a.name AS BLOB),1,:name_bytes)))"
        "   FROM workspace_members member CROSS JOIN actors a ON a.id=member.actor_id"
        "   WHERE member.workspace_id=:workspace"
        " ) END AS roster"
        " FROM openings",
        {"ids": json.dumps(ids), "actor": actor, "workspace": workspace,
         "candidates": json.dumps(candidates), "name_bytes": NAME_BYTES + 1, "include_notices": include_notices})}


def dossier_openings(db, actor, topic, ids, acts, *, include_notices=False):
    """Read compact titles for admitted roots without loading any replies."""
    if not ids:
        return {}, {}
    first = _dock_openings(db, actor, topic["workspace_id"], ids, acts, include_notices=include_notices)
    roster = next((row["roster"] for row in first.values() if row["roster"] is not None), "{}")
    members = {member: sender_name(bytes.fromhex(label)) for member, label in json.loads(roster).items()}
    titles = {}
    for root, source in first.items():
        name = (acts.get(root, {}).get("name") or {}).get("text")
        title = None if withheld(root) else dossier_title(root, source["revision"], name, source["first_line"])
        attachments = json.loads(source["title_attachments"]) if source["title_attachments"] else []
        author = source["author_id"]
        fallback = title_fields(author, source["sent_ms"], attachments,
                                lambda: sender_label(author, sender_name(bytes.fromhex(source["sender"])), members))
        titles[root] = {"title": title or fallback.pop("attachment_name", None) or "Untitled dossier", **fallback}
    return first, titles


def sleeping_rows(db, actor, topic, sleeping):
    """Only compact openings for active placements, including ended Asks."""
    ids = [root for _, root, _ in sleeping]
    # Avoid loading covers, their history and reply drafts for a title.
    names = db.execute(
        "SELECT r.value, (SELECT json_extract(a.value,'$.name') FROM message_acts a "
        "WHERE a.message_id=r.value AND a.kind='name' AND a.owner='' ORDER BY a.revision DESC LIMIT 1) "
        "FROM json_each(?) r", (json.dumps(ids),))
    acts = {root: {"name": {"text": name}} for root, name in names if name}
    _, titles = dossier_openings(db, actor, topic, ids, acts)
    return [{"root_id": root, **titles[root], "until_ms": until, "aside_revision": revision}
            for until, root, revision in sleeping if not withheld(root)]


def _stage(cover, wait_kind, snoozed=False):
    reader_stage = ("Checking" if wait_kind == "checking" else
                    "Waiting on you" if wait_kind in ("questions", "to_accept") else
                    "Snoozed" if snoozed and wait_kind is None else None)
    if not cover:
        return reader_stage
    payload = cover.get("payload")
    done = payload.get("done") if payload else None
    shipment = (payload or {}).get("shipment") or (done if done and done["how"] == "release" else None)
    if shipment:
        return "Live · Release %d" % shipment["release"]
    if reader_stage:
        return reader_stage
    if cover.get("waiting"):
        return "Waiting"
    if payload and payload.get("kind") == "release":
        return "Release"
    if payload:
        return "Accepted" if done else "Delivered"
    return "Working" if cover.get("sections") else "Open"


def _list_stage(root, cover, wait_kind, wakes):
    if withheld(root):
        return {"stage": _stage(None, wait_kind)}
    if wait_kind is None and root in wakes:
        return {"stage": _stage(cover, None, snoozed=True), "snoozed_until_ms": wakes[root]}
    return {"stage": _stage(cover, wait_kind)}


def open_list_items(db, actor, topic, rows, wait_kinds, wakes, *, include_archive_state=False, include_placement=False,
                    include_notices=False, newest_unread=False, stars=None):
    ids = [row["id"] for row in rows]
    if not ids:
        return []
    groups = json.dumps(unread_groups(db, actor, topic["id"]))
    acts = current_acts(db, actor, ids, source_items=False, section_times=False)
    human = include_archive_state and human_reader(db, actor, {})
    first, titles = dossier_openings(db, actor, topic, ids, acts, include_notices=include_notices)
    outside_authors = outside_records(db, (source["author_id"] for source in first.values()))
    outside_names = dict(db.execute("SELECT id,name FROM actors WHERE id IN (SELECT value FROM json_each(?))",
                                    (json.dumps(list(outside_authors)),))) if outside_authors else {}
    items = []
    for row in rows:
        root = row["id"]
        current = acts.get(root, {})
        source = first[root]
        cover = current.get("cover")
        hidden = withheld(root)
        through = current.get("aside")
        return_after = through if human and not current.get("trashed") else None
        unread = newest_other = 0
        unread_through = None
        observed = row["seq"]
        activity_ms = source["sent_ms"]
        lone_notice = not hidden and source["notice_author"]
        wait_kind = wait_kinds.get(root)
        waits = wait_kind in ("questions", "to_accept")
        starred = stars is not None and root in stars
        for member in _row_members(db, actor, topic, root, groups, read_stars=stars is None, return_after=return_after):
            lone_notice = lone_notice and member["seq"] == row["seq"]
            signals = member["pending"] + member["marked"]
            unread += signals
            if newest_unread and signals:
                unread_through = max(unread_through or 0, member["seq"])
            if include_placement and member["seq"] > observed:
                observed, activity_ms = member["seq"], member["sent_ms"]
            starred = starred or bool(member["starred"])
            if include_archive_state and member["returns"]:
                newest_other = max(newest_other, member["seq"])
        kind = display_cover_nature(current.get("cover_nature")) if not hidden else None
        if cover and not hidden:
            kind = display_cover_nature((cover.get("birth") or {}).get("nature", kind))
        author = source["author_id"]
        item = {"root_id": root, **titles[root], "unread": unread, "waits": waits,
                "starred": starred, "kind": kind, **_list_stage(root, cover, wait_kind, wakes)}
        outside = outside_authors.get(author)
        if outside is not None and not hidden:
            item.update(outside=True, outside_owner=outside["owner_label"],
                        author_name=outside_names.get(author, author))
        if waits:
            item["wait_counts"] = {"questions": int(wait_kind == "questions"), "to_accept": int(wait_kind == "to_accept")}
        if newest_unread and not hidden:
            item["unread_through"] = unread_through
        aside_done = current.get("aside_done") or {}
        if include_archive_state:
            below = through is not None and newest_other <= through
            kept = (below and not aside_done.get("ask_id")
                    and (starred or current.get("aside_keep", False)))
            item["archived"] = below and not kept and not current.get("aside_until_ms")
            if item["archived"]:
                item["stage"] = "Archived"
        else:
            kept = row["kept"]
        if kept:
            item["kept"] = True
            if aside_done.get("manual"):
                item["done"] = True
        elif lone_notice and not wait_kind and not (cover or {}).get("waiting"):
            item["notice"] = {"seq": row["seq"], "aside_revision": current.get("aside_revision", 0)}
        if include_placement and not hidden:
            if activity_ms is not None:
                item["activity_ms"] = activity_ms
            item["placement"] = {"observed_through": observed, "through": through, "order_key": row["rank"],
                                 "aside_revision": current.get("aside_revision", 0),
                                 "place_revision": current.get("place_revision", 0),
                                 "aside_keep": current.get("aside_keep", False),
                                 "trash_revision": current.get("trash_revision", 0)}
        items.append(item)
    return items
