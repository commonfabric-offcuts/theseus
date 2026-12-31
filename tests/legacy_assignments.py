"""Isolated Release 1229 records. No application write API can create these now."""
from __future__ import annotations

import sqlite3

from aim_next.operation_records import operation_fingerprint, record_operation


def dossier(path, root, name, *, actor="owner", state="applied"):
    with sqlite3.connect(path) as db:
        topic, workspace, seq = db.execute(
            "SELECT m.topic_id,t.workspace_id,m.seq FROM messages m JOIN topics t ON t.id=m.topic_id WHERE m.id=?",
            (root,)).fetchone()
        db.execute("UPDATE sqlite_sequence SET seq=seq+1 WHERE name='message_acts'")
        version = db.execute("SELECT seq FROM sqlite_sequence WHERE name='message_acts'").fetchone()
        if version is None:
            db.execute("INSERT INTO sqlite_sequence VALUES ('message_acts',1)")
        clock = version[0] if version else 1
        key = name.casefold()
        db.execute("INSERT INTO tag_names(actor_id,workspace_id,name_key,name,dossier_count,holding_count,used_ms) "
                   "VALUES (?,?,?,?,?,?,1) ON CONFLICT DO UPDATE SET "
                   "dossier_count=dossier_count+excluded.dossier_count,holding_count=holding_count+excluded.holding_count",
                   (actor, workspace, key, name, state == "applied", state != "cleared"))
        db.execute("INSERT INTO target_tags VALUES (?,?,?,'dossier',?,?,?,?,?,1,?)",
                   (actor, workspace, key, root, topic, seq, state, 2 if state == "cleared" else 1, clock))
        return clock


def receipt(path, envelope, result):
    operation, kind = envelope["operation_id"], envelope["kind"]
    original = dict(instance_id=envelope["instance_id"], operation_id=operation, kind=kind,
                    status="committed", recorded=True, result=result, affected=[])
    with sqlite3.connect(path) as db:
        record_operation(db, "owner", operation, operation_fingerprint(envelope), kind, original, 1)
    return original


def resource(path, kind, identity, *, topic="t1", actor="owner", name="Keep", cleared=False):
    with sqlite3.connect(path) as db:
        if kind == "link":
            topic = None
            workspace, seq = db.execute("SELECT workspace_id,seq FROM workspace_links WHERE seq=?", (identity,)).fetchone()
        else:
            workspace, = db.execute("SELECT workspace_id FROM topics WHERE id=?", (topic,)).fetchone()
            if kind == "page":
                seq, = db.execute("SELECT seq FROM memory_items WHERE id=? AND scope_id=?", (identity, topic)).fetchone()
            else:
                seq, = db.execute("SELECT max(m.seq) FROM message_file_carriers c JOIN messages m ON m.id=c.message_id "
                                  "WHERE c.media_id=? AND c.topic_id=?", (identity, topic)).fetchone()
        key = name.casefold()
        db.execute("INSERT INTO tag_names(actor_id,workspace_id,name_key,name,dossier_count,holding_count,used_ms,"
                   "resource_shown_count) VALUES (?,?,?,?,0,?,1,?) ON CONFLICT DO UPDATE SET "
                   "resource_shown_count=resource_shown_count+excluded.resource_shown_count,"
                   "holding_count=holding_count+excluded.holding_count", (actor, workspace, key, name, not cleared, not cleared))
        db.execute("INSERT INTO resource_tags VALUES (?,?,?,?,?,?,?,?,?,?,1)",
                   (actor, workspace, key, kind, str(identity), topic, topic if kind == "file" else "", seq,
                    "cleared" if cleared else "applied", 2 if cleared else 1))
