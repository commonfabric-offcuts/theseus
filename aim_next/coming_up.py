from __future__ import annotations

"""One time-ordered projection for Coming up and a page of rail clocks."""

from collections import defaultdict
import json

from . import action_schedules, delegation, delivery, message_edit, snoozes, wiki_cadence
from .action_confirmations import CONFIRM, expired
from .blocking import first_line
from .contract import READABLE, Refusal, _identifier, _json, _page_size, manages_topic
from .cover_values import action_definition
from .covers import _CURRENT_COVER_ACT
from .dossier_feed import VisibleWaitDossiers
from .outcome_end import ENDED
from .people import PEOPLE_WORKSPACE
from .removal import ACTIVE
from .stacks import VISIBLE_STACK_PARENT
from .stale_asks import closure_key
from .topic_state import TOPIC_WRITER
from .unfollow import Routes

DAY = 24 * 60 * 60 * 1000


def _actions(db, actor, now, end, page, active):
    # A once-only plan leaves the due queue when it posts its Ask. A
    # repeating plan advances to the following slot. Look up both ranges
    # and prefer the current Ask to the successor for its recipient.
    queue = action_schedules.QUEUE
    rows = db.execute(
        "WITH candidates(root,action,due_key,ask,ask_topic,slot,ask_revision) AS ("
        "SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),key,NULL,NULL,NULL,NULL FROM metadata "
        "WHERE key>=:start AND key<:end UNION ALL "
        "SELECT json_extract(q.value,'$.root'),json_extract(q.value,'$.action'),NULL,l.ask_id,m.topic_id,"
        "json_extract(q.value,'$.slot_ms')," + message_edit.revision("m") + " "
        "FROM metadata q CROSS JOIN ask_cover_links l ON l.ask_id=substr(q.key,:offset) "
        "AND l.actor_id=:actor AND l.active=1 CROSS JOIN messages m ON m.id=l.ask_id "
        "WHERE q.key>=:confirm AND q.key<:stop AND m.intent='ask' AND m.private_to IS NULL AND " + ACTIVE +
        " AND NOT EXISTS (SELECT 1 FROM message_withdrawals WHERE message_id=m.id)) "
        "SELECT c.*,m.topic_id,s.value AS plan,a.revision,d.value AS definition "
        "FROM candidates c CROSS JOIN messages m ON m.id=c.root "
        "CROSS JOIN metadata s ON s.key=:state||c.root||':'||c.action "
        "CROSS JOIN message_acts a ON a.id=" + _CURRENT_COVER_ACT +
        " CROSS JOIN json_each(a.value,'$.actions') d ON json_extract(d.value,'$.id')=c.action "
        "WHERE (c.ask IS NULL OR c.ask_topic=m.topic_id) AND m.private_to IS NULL AND " + ACTIVE +
        " AND (:page IS NULL OR m.topic_id IN (SELECT value FROM json_each(:page))) "
        "AND NOT EXISTS (SELECT 1 FROM messages p WHERE " + VISIBLE_STACK_PARENT + ")",
        dict(actor=actor, page=page, state=action_schedules.STATE, start=f"{queue}{now:019d}:",
             end=f"{queue}{end:019d}:" if end else queue[:-1] + ";",
             confirm=CONFIRM, stop=CONFIRM[:-1] + ";", offset=len(CONFIRM) + 1))
    result = {}
    for row in rows:
        root, key, ask = row["root"], row["action"], row["ask"]
        plan, action = json.loads(row["plan"]), json.loads(row["definition"])
        if plan.get("paused") or message_edit.withheld(root):
            continue
        due = plan.get("next_due_ms")
        target = dict(root_id=root, action_id=key, cover_revision=row["revision"])
        if ask:
            pending = plan.get("confirmation", {})
            if (pending.get("ask_id") != ask or pending["set_by"] != actor or message_edit.withheld(ask)
                    or pending["slot_ms"] != row["slot"] or row["ask_revision"] != 1
                    or pending["definition"] != action_definition(action)
                    or (plan.get("kind") not in (None, "after_activity") and due is None)
                    or expired(plan, pending, now)):
                continue
            due = now
        elif (not due or row["due_key"] != action_schedules._queue_key(due, root, key)
              or plan["kind"] == "after_activity" or (action.get("risky") and not plan["confirm_first"])
              or plan.get("skip_next_ms") in (due, plan["slot_ms"])):
            continue
        item = dict(kind="action", topic_id=row["topic_id"], next_ms=due, what=action["text"],
                    target=target, waiting=bool(ask), can_pause="kind" in plan)
        if ask:
            item["ask_id"] = ask
            result[root, key] = item
        else:
            result.setdefault((root, key), item)
    return [item for item in result.values() if item.get("ask_id") not in active]


def _wikis(db, now, end, page):
    queue = wiki_cadence.QUEUE
    rows = db.execute(
        "SELECT q.key,k.id,k.name,k.mode,k.topic_id,k.keeper_id,k.cadence,"
        "json_extract(s.value,'$.next_due_ms') AS due "
        "FROM metadata q CROSS JOIN knowledge_wikis k ON k.id=q.value "
        "CROSS JOIN metadata s ON s.key=:state||k.id "
        "WHERE q.key>=:start AND q.key<:end AND k.state='current' "
        "AND (:page IS NULL OR k.topic_id IN (SELECT value FROM json_each(:page)))",
        dict(page=page, state=wiki_cadence.STATE, start=f"{queue}{now:020d}:",
             end=f"{queue}{end:020d}:" if end else wiki_cadence.QUEUE_END))
    for row in rows:
        if (row["due"] and row["key"] == wiki_cadence._key(row["id"], row["due"])
                and wiki_cadence._scheduled_cadence(row)):
            yield dict(kind="research" if row["mode"] == "learns" else "wiki", topic_id=row["topic_id"],
                       next_ms=row["due"], what=first_line(row["name"]), target=dict(wiki_id=row["id"]), waiting=False)


def _unfollowed_timers(db, actor, routes, shown, payloads):
    """Only an uncovered Ask for this reader can cross an Unfollow."""
    quiet = {mid: row for mid, row in shown.items() if row["workspace_id"] in routes.quiet}
    asks = {mid: row["workspace_id"] for mid, row in quiet.items()
            if row["intent"] == "ask" and actor in json.loads(row["addressees"]) and row["author_id"] != actor}
    # A preview can outlive its question. Active ordinary Ask timers are
    # cleared on settlement. Resolve the ambiguous sources together.
    mixed = {mid: closure_key(mid, actor) for mid in asks if mid in payloads}
    if mixed:
        open_asks = {mid for (mid,) in db.execute(
            "SELECT m.id FROM json_each(:mixed) s CROSS JOIN messages m ON m.id=s.key "
            "CROSS JOIN topics t ON t.id=m.topic_id "
            "JOIN topic_waiting tw ON tw.topic_id=t.id AND tw.actor_id=:actor AND tw.archived=0 "
            "AND tw.ask_message_id IS NOT NULL "
            "WHERE NOT EXISTS (SELECT 1 FROM question_closures c WHERE c.message_id=m.id) "
            "AND NOT EXISTS (SELECT 1 FROM metadata WHERE key=s.value) "
            "AND NOT EXISTS (SELECT 1 FROM ask_cover_links l WHERE l.ask_id=m.id AND l.actor_id=:actor AND l.active=0) "
            "AND (t.kind<>'conversation' OR EXISTS "
            "(SELECT 1 FROM conversation_waits v WHERE v.ask_id=m.id AND v.actor_id=:actor))",
            dict(mixed=_json(mixed), actor=actor))}
        for mid in mixed.keys() - open_asks:
            del asks[mid]
    return (quiet.keys() - asks.keys()) | routes.covered_asks(asks)


def _snoozed(store, db, actor, active, end, page, visibility, *, reader_scope):
    timers = {mid: until for mid, until in active.items()
              if (end is None or until < end) and not message_edit.withheld(mid)}
    if not timers:
        return
    rows = db.execute(
        "SELECT m.id,m.topic_id,m.author_id,m.intent,m.addressees,s.value AS until_ms,t.workspace_id,"
        + message_edit.revision("m") + " AS revision," + message_edit.words("m", chars=512, plain=True) + " AS line "
        "FROM json_each(:timers) s CROSS JOIN messages m ON m.id=s.key CROSS JOIN topics t ON t.id=m.topic_id "
        "WHERE m.private_to IS NULL AND " + ACTIVE +
        " AND NOT EXISTS (SELECT 1 FROM message_withdrawals WHERE message_id=m.id) "
        "AND (:page IS NULL OR m.topic_id IN (SELECT value FROM json_each(:page)))",
        dict(timers=_json(timers), page=page)).fetchall()
    if not rows:
        return
    # Share the For you visibility and deliverable rules, without its cap
    # of 50 timers or repeated lookups for each dossier on the page.
    shown = {r["id"]: r for r in rows if visibility.includes(r["topic_id"], r["id"])}
    payloads = store._payload_waits(db, actor, shown, roots=visibility.roots) if shown else {}
    routes = Routes(db, actor) if reader_scope else None
    hidden = _unfollowed_timers(db, actor, routes, shown, payloads) if routes and routes.quiet else set()
    for mid, row in shown.items():
        if mid in hidden:
            continue
        payload = payloads.get(mid)
        # A preview can point to a question for someone else. Losing the
        # preview must not turn it into a question for the former owner.
        if not payload and (row["intent"] != "ask" or actor not in json.loads(row["addressees"])):
            continue
        target = dict(message_id=mid, until_ms=row["until_ms"], snooze_kind="preview" if payload else "ask")
        line = payload["text"] if payload else row["line"]
        what = first_line(row["author_id"] + ": " + first_line(line))
        if not payload and line.strip():
            what = message_edit.mark(mid, row["revision"], what, for_all_readers=True)
        yield dict(kind="snooze", topic_id=row["topic_id"], next_ms=row["until_ms"], target=target,
                   what=what, waiting=False)


def _items(store, db, actor, timers, now, *, topics=None, workspace=None, end=None):
    page = _json(sorted(topics)) if topics is not None else None
    candidates = _actions(db, actor, now, end, page, timers.active)
    asks = {item["ask_id"] for item in candidates if item["waiting"]}
    visibility = VisibleWaitDossiers(db, actor)
    if asks or timers.active:
        visibility.prefetch(asks | timers.active.keys())
    if asks:
        visibility.roots.prefetch(asks, minimum=1)
        candidates = [item for item in candidates if not item["waiting"] or (
            visibility.roots.root(item["ask_id"]) == item["target"]["root_id"]
            and visibility.includes(item["topic_id"], item["ask_id"]))]
    candidates.extend(_wikis(db, now, end, page))
    candidates.extend(_snoozed(store, db, actor, timers.active, end, page, visibility,
                               reader_scope=topics is None and workspace is None))
    if not candidates:
        return []
    ids = sorted({item["topic_id"] for item in candidates})
    # READABLE and _may_say apply to the whole batch, before the count or
    # the per-topic limit. Wiki reads additionally require outcome access.
    rows = db.execute(
        "SELECT t.id,substr(CASE WHEN t.kind='conversation' THEN w.title WHEN w.id=:people THEN coalesce(("
        "SELECT a.name FROM dm_pairs p JOIN actors a ON a.id=CASE WHEN p.actor_a=:actor THEN p.actor_b "
        "WHEN p.actor_b=:actor THEN p.actor_a END WHERE p.topic_id=t.id),t.title) ELSE t.title END,1,256) AS title,"
        "t.creator_id,t.workspace_id,substr(w.title,1,256) AS workspace_title,w.owner_id,w.coordinator_id,"
        "EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=w.id AND m.actor_id=:actor) AS member,"
        "EXISTS (" + TOPIC_WRITER.format(topic="t.id", actor=":actor") + ") AS writer "
        "FROM json_each(:ids) ids CROSS JOIN topics t ON t.id=ids.value CROSS JOIN workspaces w ON w.id=t.workspace_id "
        "WHERE (:workspace IS NULL OR w.id=:workspace) AND t.archived=0 AND t.replaced_by IS NULL AND " + READABLE +
        " AND NOT (" + ENDED + ") AND NOT EXISTS (SELECT 1 FROM outcome_reached r WHERE r.workspace_id=w.id)",
        dict(actor=actor, ids=_json(ids), workspace=workspace, people=PEOPLE_WORKSPACE))
    readable = {row["id"]: row for row in rows}
    roles = {row["workspace_id"]: dict(row, human_member=timers.human and row["member"])
             for row in readable.values()}
    can_schedule = timers.human and not delegation.writer_for(actor)
    items = []
    for item in candidates:
        topic = readable.get(item["topic_id"])
        if topic is None:
            continue
        outcome = topic["workspace_id"]
        manager = manages_topic(db, topic, actor, roles=roles)
        writer = manager or bool(topic["writer"])
        if item["kind"] == "action":
            item.update(can_run=writer, can_skip=writer and can_schedule,
                        can_pause=writer and can_schedule and item["can_pause"])
        elif item["kind"] == "snooze":
            item.update(can_run=False, can_skip=False, can_pause=False)
        else:
            if actor != topic["owner_id"] and not topic["member"]:
                continue
            item.update(can_run=manager, can_skip=False, can_pause=manager)
        item.update(topic_title=topic["title"], workspace_id=outcome, workspace_title=topic["workspace_title"])
        items.append(item)
    return sorted(items, key=lambda i: (i["next_ms"], i["kind"], tuple(i["target"].values())))


def _now():
    current = message_edit.reading.get()
    return current.now if current is not None else delivery._now_ms()


def read(store, db, actor, args):
    limit = _page_size(args)
    scope = _identifier(args.get("scope", "reader"), "scope")
    topics = workspace = None
    if scope != "reader":
        try:
            topics = {store._topic(db, actor, scope)["id"]}
        except Refusal as error:
            if error.code != "FORBIDDEN":
                raise
            try:
                workspace = store._workspace(db, actor, scope)["id"]
            except Refusal as error:
                if error.code != "FORBIDDEN":
                    raise
                raise Refusal("FORBIDDEN", "No permission for this scope") from None
    now = _now()
    timers = snoozes.read(db, actor, now=now)
    items = _items(store, db, actor, timers, now, topics=topics, workspace=workspace)
    return dict(instance_id=store.instance_id, items=items[:limit], total=len(items))


def attach(store, db, actor, rows, timers):
    if not rows:
        return
    now = _now()
    clocks = defaultdict(list)
    for item in _items(store, db, actor, timers, now, topics={row["id"] for row in rows}, end=now + DAY):
        clock = clocks[item["topic_id"]]
        if len(clock) < 3:
            clock.append({key: item[key] for key in ("what", "next_ms", "waiting", "ask_id") if key in item})
    for row in rows:
        row["coming_up"] = clocks[row["id"]]
