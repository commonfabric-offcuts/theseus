from __future__ import annotations

"""Reader-scoped notices of verified deployments and their durable OK."""

from collections import defaultdict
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
        " ship.id AS shipping_workspace_id,i.title AS item_title "
        "FROM notices n CROSS JOIN releases r ON r.number=json_extract(n.value,'$[1]') "
        "CROSS JOIN json_each(n.value,'$[2]') source CROSS JOIN messages m ON m.id=source.value "
        "CROSS JOIN topics t ON t.id=m.topic_id CROSS JOIN workspaces w ON w.id=t.workspace_id "
        "LEFT JOIN workspaces ship ON ship.id=coalesce(json_extract(n.value,'$[3]'),"
        " (SELECT workspace_id FROM pipelines WHERE ships_in_releases=1)) "
        "LEFT JOIN pipeline_items i ON i.workspace_id=ship.id AND i.number=json_extract(n.value,'$[0]') "
        " AND (ship.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members wm "
        " WHERE wm.workspace_id=ship.id AND wm.actor_id=:actor)) "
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


def release_notices(db, actor):
    if not human_reader(db, actor, {}):
        return []
    prefix = _prefix(actor)
    sources = _notice_sources(db, actor, "SELECT value FROM metadata WHERE key>=:prefix AND key<:upper",
                              prefix=prefix, upper=prefix[:-1] + ";")
    notices = {}
    for row in sources:
        notices.setdefault(row["item"], row)
    return list(notices.values())


def acknowledge_release(store, db, actor, envelope):
    target = envelope["target"]
    if set(target) != {"item", "release"} or envelope["args"]:
        raise Refusal("INVALID_ARGUMENT", "Name the release notice to acknowledge")
    item, release = target["item"], target["release"]
    if any(type(n) is not int or not 0 < n < 2**63 for n in (item, release)):
        raise Refusal("INVALID_ARGUMENT", "Item and release are positive integers")
    key = _ack_key(actor, item)
    if db.execute("SELECT 1 FROM metadata WHERE key=?", (key,)).fetchone():
        return {"changed": False}, []
    pending = _prefix(actor) + str(item)
    match = next(_notice_sources(db, actor, "SELECT value FROM metadata WHERE key=:key", key=pending), None)
    if match is None or match["release"] != release:
        raise Refusal("FOR_YOU_RELEASE_STALE", "This release notice is no longer available")
    db.execute("DELETE FROM metadata WHERE key=?", (pending,))
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (key, str(release)))
    store._change(db, "actor", actor, "for_you_release", str(item), release)
    return {"changed": True}, []
