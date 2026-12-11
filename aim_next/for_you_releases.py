from __future__ import annotations

"""Reader-scoped notices of verified deployments and their durable OK."""

from collections import defaultdict
from hashlib import sha256
from itertools import groupby

from .contract import READABLE, Refusal, _json
from .message_edit import withheld
from .removal import ACTIVE
from .stacks import StackRoots, human_reader
from .whispers import VISIBLE


PENDING = "for_you.release_pending.724:"
ACK = "for_you.release_ack.724:"


def _prefix(actor):
    return PENDING + _json(actor) + ":"


def _ack_key(actor, item):
    return ACK + _json([actor, item])


def _notice_sources(db, actor, selected, **params):
    # Each selected value is [item, release, source IDs, shipping workspace].
    # Older pending notices use the instance's configured release pipeline.
    # Start at the caller's pending key range or exact key, never at the
    # release ledger. Resolve current visibility and dossier roots each time.
    rows = db.execute(
        "WITH notices AS (" + selected + ") "
        "SELECT r.number AS release,r.recorded_ms AS sent_ms,json_extract(n.value,'$[0]') AS item,"
        " m.id AS source_id,m.topic_id,t.workspace_id,m.author_id,"
        " ship.id AS shipping_workspace_id,i.title AS item_title,"
        " coalesce(json_extract(n.value,'$[3]'),"
        " (SELECT workspace_id FROM pipelines WHERE ships_in_releases=1)) AS pipeline_id "
        "FROM notices n CROSS JOIN releases r ON r.number=json_extract(n.value,'$[1]') "
        "CROSS JOIN json_each(n.value,'$[2]') source CROSS JOIN messages m ON m.id=source.value "
        "CROSS JOIN topics t ON t.id=m.topic_id CROSS JOIN workspaces w ON w.id=t.workspace_id "
        "LEFT JOIN workspaces ship ON ship.id=coalesce(json_extract(n.value,'$[3]'),"
        " (SELECT workspace_id FROM pipelines WHERE ships_in_releases=1)) "
        " AND (ship.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members wm "
        " WHERE wm.workspace_id=ship.id AND wm.actor_id=:actor)) "
        "LEFT JOIN pipeline_items i ON i.workspace_id=ship.id AND i.number=json_extract(n.value,'$[0]') "
        "WHERE t.replaced_by IS NULL AND " + READABLE + " AND " + VISIBLE + " AND " + ACTIVE +
        " ORDER BY r.number,item,source.key",
        dict(params, actor=actor)).fetchall()
    roots = StackRoots(db, actor)
    roots.prefetch(row["source_id"] for row in rows)
    for row in rows:
        if withheld(row["source_id"]):
            continue
        root = roots.root(row["source_id"])
        if withheld(root):
            continue
        if row["author_id"] != actor:
            author = db.execute("SELECT author_id FROM messages WHERE id=?", (root,)).fetchone()[0]
            if author != actor:
                continue
        yield dict(row, root_id=root)


def queue_notices(db, release):
    if release["source"] != "deploy" or not release["items"]:
        return
    pipeline = db.execute("SELECT workspace_id FROM pipelines WHERE ships_in_releases=1").fetchone()
    if pipeline is None:
        return
    workspace, number = pipeline[0], release["release"]
    filed = db.execute(
        "SELECT s.number,m.id,m.author_id,a.kind FROM releases r "
        "CROSS JOIN json_each(r.items) shipped CROSS JOIN pipeline_item_sources s "
        "ON s.workspace_id=:workspace AND s.number=shipped.value "
        "CROSS JOIN messages m ON m.id=s.message_id CROSS JOIN actors a ON a.id=m.author_id "
        "WHERE r.number=:release AND s.added_ms<=r.deployed_ms ORDER BY s.number,s.position",
        {"workspace": workspace, "release": number}).fetchall()
    public_roots = StackRoots(db, "")
    readership = defaultdict(lambda: defaultdict(list))
    for item, group in groupby(filed, key=lambda row: row["number"]):
        sources = list(group)
        people = [(row["author_id"], row["id"]) for row in sources if row["kind"] == "human"]
        if not people:
            for row in sources:
                if withheld(row["id"]):
                    continue
                root = public_roots.root(row["id"])
                author = db.execute(
                    "SELECT m.author_id FROM messages m JOIN actors a ON a.id=m.author_id "
                    "WHERE m.id=? AND a.kind='human'", (root,)).fetchone()
                if author:
                    people.append((author[0], row["id"]))
        for reader, source in people:
            readership[reader][item].append(source)

    for reader, items in readership.items():
        candidates = [[item, number, sources, workspace] for item, sources in items.items()]
        visible = defaultdict(list)
        for row in _notice_sources(db, reader, "SELECT value FROM json_each(:candidates)", candidates=_json(candidates)):
            visible[row["item"]].append(row["source_id"])
        for item, sources in visible.items():
            db.execute("INSERT OR IGNORE INTO metadata(key,value) SELECT ?,? "
                       "WHERE NOT EXISTS(SELECT 1 FROM metadata WHERE key=?)",
                       (_prefix(reader) + str(item), _json([item, number, sources, workspace]), _ack_key(reader, item)))


def _active_sources(db, sources):
    if not sources:
        return set()
    # Only the exact, readable source messages of pending shipments can hold
    # a notice. Neither the release ledger nor unrelated pipeline items are scanned.
    rows = db.execute(
        "SELECT json_extract(source.value,'$[0]'),json_extract(source.value,'$[1]') "
        "FROM json_each(?) source WHERE EXISTS ("
        " SELECT 1 FROM pipeline_item_sources s INDEXED BY source_cover_items "
        " CROSS JOIN pipeline_items i ON i.workspace_id=s.workspace_id AND i.number=s.number "
        " WHERE s.message_id=json_extract(source.value,'$[1]') AND s.message_id IS NOT NULL "
        " AND s.workspace_id=json_extract(source.value,'$[0]') AND i.section IN ('now','next') "
        " AND i.finished_note='' "
        " AND NOT EXISTS (SELECT 1 FROM source_cover_releases ship WHERE ship.item=i.number) "
        " AND NOT EXISTS (SELECT 1 FROM pipeline_piece_members m "
        " JOIN pipeline_stage_entries e ON e.piece_id=m.piece_id "
        " WHERE m.workspace_id=i.workspace_id AND m.number=i.number AND e.left_outcome='done'))",
        (_json(list(sources)),))
    return {tuple(row) for row in rows}


def _filed_sources(db, actor, notices):
    if not notices:
        return
    # A reader may receive a notice through one message even though a different
    # visible message connects this item to a sibling. Start from pending items.
    rows = db.execute(
        "SELECT s.number,s.workspace_id,m.id FROM json_each(:items) candidate "
        "CROSS JOIN pipeline_item_sources s ON s.workspace_id=json_extract(candidate.value,'$[0]') "
        " AND s.number=json_extract(candidate.value,'$[1]') "
        "CROSS JOIN messages m ON m.id=s.message_id "
        "CROSS JOIN topics t ON t.id=m.topic_id CROSS JOIN workspaces w ON w.id=t.workspace_id "
        "WHERE t.replaced_by IS NULL AND " + READABLE + " AND " + VISIBLE + " AND " + ACTIVE,
        {"items": _json([[notice["pipeline_id"], item] for item, notice in notices.items()]),
         "actor": actor})
    for item, workspace, source in rows:
        if not withheld(source):
            yield item, (workspace, source)


def release_notices(db, actor):
    if not human_reader(db, actor, {}):
        return []
    prefix = _prefix(actor)
    sources = _notice_sources(db, actor, "SELECT value FROM metadata WHERE key>=:prefix AND key<:upper",
                              prefix=prefix, upper=prefix[:-1] + ";")
    notices = {}
    for row in sources:
        notices.setdefault(row["item"], row)
    sources_by_item, items_by_source = defaultdict(set), defaultdict(set)
    for item, source in _filed_sources(db, actor, notices):
        sources_by_item[item].add(source)
        items_by_source[source].add(item)
    active = _active_sources(db, items_by_source)
    seen_items, seen_sources = set(), set()
    visible = []
    for item in notices:
        if item in seen_items:
            continue
        pending, members, held = [item], [], False
        while pending:
            member = pending.pop()
            if member in seen_items:
                continue
            seen_items.add(member)
            members.append(notices[member])
            for source in sources_by_item[member] - seen_sources:
                seen_sources.add(source)
                held = held or source in active
                pending.extend(items_by_source[source])
        if not held:
            last = max(members, key=lambda row: (row["release"], row["item"]))
            shipments = {member["item"]: member["release"] for member in members}
            notice = dict(last, shipments=shipments)
            if len(shipments) > 1:
                notice["group"] = sha256(_json(sorted(shipments.items())).encode("utf-8")).hexdigest()
                first = min(members, key=lambda row: row["item"])
                notice["first_item_title"] = first["item_title"]
            visible.append(notice)
    return visible


def release_notice_words(notice):
    items = sorted(notice["shipments"])
    if len(items) == 1:
        return "%d is live in Release %d" % (items[0], notice["release"])
    numbers = ("%d–%d" % (items[0], items[-1]) if items[-1] - items[0] + 1 == len(items)
               else ", ".join(map(str, items)))
    title = notice["first_item_title"]
    if title:
        return f"Live: {title} + {len(items) - 1} more ({numbers})"
    return "Live: items " + numbers


def acknowledge_release(store, db, actor, envelope):
    target = envelope["target"]
    if set(target) not in ({"item", "release"}, {"item", "release", "group"}) or envelope["args"]:
        raise Refusal("INVALID_ARGUMENT", "Name the release notice to acknowledge")
    item, release = target["item"], target["release"]
    if any(type(n) is not int or not 0 < n < 2**63 for n in (item, release)):
        raise Refusal("INVALID_ARGUMENT", "Item and release are positive integers")
    group = target.get("group")
    if "group" in target and (not isinstance(group, str) or len(group) != 64):
        raise Refusal("INVALID_ARGUMENT", "Use the group from the release notice")
    key = _ack_key(actor, item)
    if db.execute("SELECT 1 FROM metadata WHERE key=?", (key,)).fetchone():
        return {"changed": False}, []
    match = next((row for row in release_notices(db, actor) if (row["item"], row["release"]) == (item, release)), None)
    if match is None or match.get("group") != group:
        raise Refusal("FOR_YOU_RELEASE_STALE", "This release notice changed. Open For you again to review it.")
    for member, shipped in match["shipments"].items():
        db.execute("DELETE FROM metadata WHERE key=?", (_prefix(actor) + str(member),))
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (_ack_key(actor, member), str(shipped)))
        store._change(db, "actor", actor, "for_you_release", str(member), shipped)
    return {"changed": True}, []
