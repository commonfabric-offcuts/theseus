from __future__ import annotations

from .contract import Refusal, _revision
from .delivery import _now_ms
from .dossier_tags import MAX_TAGS, _act_version, _tag_name, change_tag_counts


_ASSIGNMENT = "target_kind=? AND target_id=? AND file_topic_id=? AND actor_id=? AND workspace_id=?"


def set_resource_tag(store, db, actor, envelope, *, kind, target_id, workspace, topic, seq, event, limit_words):
    args = envelope["args"]
    name, key = _tag_name(args["name"])
    identity = (kind, target_id, topic if kind == "file" else "", actor, workspace)
    current_name = store._dossier_tag_name(db, actor, workspace, key)
    prior = db.execute("SELECT state,revision FROM resource_tags WHERE " + _ASSIGNMENT + " AND name_key=?",
                       (*identity, key)).fetchone()
    state, revision = prior if prior else ("cleared", 0)
    _revision(envelope["expected"], "tag_revision", revision)
    wanted = "applied" if args["applied"] else "cleared"
    result = dict(envelope["target"], key=key, name=current_name["name"] if current_name else name,
                  applied=args["applied"])
    if state == wanted:
        return dict(result, tag_revision=revision, changed=False), []
    if wanted == "applied":
        if limit := store._dossier_tag_name_limit(db, actor, workspace, current_name):
            raise limit
        if state == "cleared" and db.execute(
            "SELECT count(*) FROM resource_tags WHERE " + _ASSIGNMENT + " AND state!='cleared'", identity,
        ).fetchone()[0] >= MAX_TAGS:
            raise Refusal(kind.upper() + "_TAG_LIMIT", limit_words)

    now = _now_ms()
    if wanted == "applied":
        db.execute("INSERT INTO tag_names(actor_id,workspace_id,name_key,name,dossier_count,holding_count,used_ms) "
                   "VALUES (?,?,?,?,0,0,?) ON CONFLICT DO NOTHING", (actor, workspace, key, name, now))
    db.execute("INSERT INTO resource_tags(target_kind,target_id,file_topic_id,actor_id,workspace_id,name_key,"
               "topic_id,target_seq,state,revision,changed_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE "
               "SET state=excluded.state,revision=excluded.revision,changed_ms=excluded.changed_ms",
               (*identity, key, topic, seq, wanted, revision + 1, now))
    change_tag_counts(db, actor, workspace, key, state, wanted, used_ms=now)
    version = _act_version(db)
    scope = topic if topic is not None else workspace
    store._change(db, "actor", actor, event, scope, version)
    return dict(result, tag_revision=revision + 1, changed=True), [{"kind": event, "id": scope, "version": version}]


def settle_resource_tag(db, row, wanted, now):
    if wanted == row["state"]:
        return False
    db.execute("UPDATE resource_tags SET state=?,revision=revision+1,changed_ms=? WHERE "
               + _ASSIGNMENT + " AND name_key=?",
               (wanted, now, row["target_kind"], row["target_id"], row["file_topic_id"], row["actor_id"],
                row["workspace_id"], row["name_key"]))
    change_tag_counts(db, row["actor_id"], row["workspace_id"], row["name_key"], row["state"], wanted)
    return True
