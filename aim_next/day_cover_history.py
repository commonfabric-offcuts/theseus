from __future__ import annotations

"""Bound the automatic history of the registered day cover."""

import json
import logging
import sqlite3
import time

from . import delivery, request_trace, runner_faults
from .delegation import SUBMISSION_AUTHOR
from .health import HEALTH_ACTOR
from .stacks import ARCHIVED_ASIDE


KEEP_AUTOMATIC = 50
PRUNE_BATCH = 16
PLAN_SECONDS = 0.05


def _quote_revisions(db, message):
    # Cover quotes are only valid in a reply to this root. The private editor's
    # source may differ from its reply destination. A dossier move leaves its
    # private writing in the topic where it was saved or prepared.
    # A decision quote can depend on a chain of acts at the answer's timestamp.
    quotes = db.execute(
        "WITH RECURSIVE cover_topics(id) AS ("
        " SELECT :topic UNION SELECT d.from_topic_id FROM dossier_move_members m"
        " JOIN dossier_moves d ON d.id=m.move_id WHERE m.message_id=:root"
        "), writing(document,path) AS ("
        " SELECT quotes,'$' FROM messages WHERE reply_to=:root AND quotes<>'[]'"
        " UNION ALL SELECT payload,'$.quotes' FROM drafts WHERE topic_id IN (SELECT id FROM cover_topics)"
        " UNION ALL SELECT s.snapshot,'$.quotes' FROM submissions s"
        " LEFT JOIN operations o ON o.actor_id=" + SUBMISSION_AUTHOR + " AND o.id=s.send_operation_id"
        " WHERE s.topic_id IN (SELECT id FROM cover_topics)"
        " AND (o.outcome IS NULL OR json_extract(o.outcome,'$.status')<>'committed')"
        "), refs AS ("
        " SELECT DISTINCT json_extract(q.value,'$.source.revision') AS revision,"
        " json_extract(q.value,'$.source.part') AS part"
        " FROM writing CROSS JOIN json_each(writing.document,writing.path) q"
        " WHERE q.type='object' AND json_extract(q.value,'$.source.kind')='cover'"
        " AND json_extract(q.value,'$.source.id')=:root AND json_type(q.value,'$.source.revision')='integer'"
        "), decisions(revision,at_ms,choice_ms) AS ("
        " SELECT a.revision,a.at_ms,a.at_ms FROM refs JOIN message_acts a"
        " ON a.message_id=:root AND a.kind='cover' AND a.owner='' AND a.revision=refs.revision"
        " WHERE refs.part LIKE 'decision.%'"
        " UNION SELECT a.revision,a.at_ms,d.choice_ms FROM decisions d JOIN message_acts a"
        " ON a.message_id=:root AND a.kind='cover' AND a.owner='' AND a.revision=d.revision-1"
        " WHERE d.at_ms=d.choice_ms"
        ") SELECT revision FROM refs UNION SELECT revision FROM decisions"
        " UNION SELECT NULL WHERE EXISTS (SELECT 1 FROM writing"
        " WHERE json_type(document,path) <> 'array')",
        {"root": message["id"], "topic": message["topic_id"]})
    revisions = {row[0] for row in quotes}
    if None in revisions:
        raise ValueError("The cover quote list could not be verified")
    return revisions


def _archive_revisions(db, root):
    # Undo can restore the preceding archive after an unarchive. A deployment of the
    # quiet-archive reader can also move the comparison up to its rollout fence.
    start = db.execute("SELECT value FROM metadata WHERE key='quiet_archive_start_ms.733'").fetchone()
    start_ms, start_act = map(int, json.loads(start[0])) if start else (0, 0)
    rows = db.execute(
        "WITH archives AS (SELECT coalesce(json_extract(a.value,'$.archive_boundary.id'),a.id) AS boundary "
        "FROM message_acts a WHERE a.message_id=:root AND a.kind='aside' AND " + ARCHIVED_ASIDE +
        " AND a.revision=(SELECT latest.revision - (json_extract(latest.value,'$.through') IS NULL) "
        "FROM message_acts latest WHERE latest.message_id=a.message_id "
        "AND latest.kind='aside' AND latest.owner=a.owner ORDER BY latest.revision DESC LIMIT 1)) "
        "SELECT (SELECT p.revision FROM message_acts p WHERE p.message_id=:root AND p.kind='cover' "
        "AND p.owner='' AND p.id<=archives.boundary ORDER BY p.revision DESC LIMIT 1), "
        "(SELECT p.revision FROM message_acts p WHERE p.message_id=:root AND p.kind='cover' AND p.owner='' "
        "AND (p.id<=max(archives.boundary,:start_act) OR p.at_ms<:start_ms) ORDER BY p.revision DESC LIMIT 1) "
        "FROM archives", {"root": root, "start_ms": start_ms, "start_act": start_act})
    return {revision for row in rows for revision in row if revision is not None}


def _obsolete_rows(db, message):
    root = message["id"]
    cover = "FROM message_acts WHERE message_id=? AND kind='cover' AND owner=''"
    cutoff = db.execute("SELECT revision " + cover + " AND actor_id=? ORDER BY revision DESC LIMIT 1 OFFSET ?",
                        (root, HEALTH_ACTOR, KEEP_AUTOMATIC - 1)).fetchone()
    if cutoff is None:
        return ()
    older = cover + " AND actor_id=? AND revision<?"
    bounds = (root, HEALTH_ACTOR, cutoff[0])
    if not db.execute("SELECT 1 " + older + " LIMIT 1", bounds).fetchone():
        return ()
    quoted = _quote_revisions(db, message)
    archived = _archive_revisions(db, root)
    authored = {row[0] for row in db.execute("SELECT revision " + cover + " AND actor_id<>?", (root, HEALTH_ACTOR))}
    # Retain the preceding revision used to show before/after in the Record.
    keep = quoted | archived | {revision - 1 for revision in quoted | archived | authored | {cutoff[0]}}
    return tuple(row[0] for row in db.execute(
        "SELECT id " + older +
        " AND revision NOT IN (SELECT value FROM json_each(?)) ORDER BY revision LIMIT ?",
        (*bounds, json.dumps(sorted(keep)), PRUNE_BATCH)))


def prepare(store, guard, runner_token):
    """Plan optional cleanup without making the runner lease depend on the plan."""
    try:
        return _read_plan(store, guard, runner_token)
    except Exception:
        # The ordinary renewal still verifies the bound guard and instance.
        # Report a failed read once per process without including draft words.
        if not getattr(store, "_day_cover_plan_reported", False):
            store._day_cover_plan_reported = True
            logging.getLogger(__name__).warning("Skipped day-cover cleanup because its reference snapshot could not be verified.")
        return None


def _read_plan(store, guard, runner_token):
    from .day_cover import _selection
    from .releases import release_workspace_id
    from .store import _connect

    db = None
    timed_out = False
    deadline = time.monotonic() + PLAN_SECONDS

    def stop_at_deadline():
        nonlocal timed_out
        timed_out = time.monotonic() >= deadline
        return timed_out

    try:
        db, _ = request_trace.connect(_connect, 'runner/day_cover_plan', store.path, busy_ms=int(PLAN_SECONDS * 1000), fence=guard)
        db.set_progress_handler(stop_at_deadline, 1000)
        db.execute("BEGIN")
        guard.verify()
        store._check_instance(db)
        if store._ownership(store._runner_state(db), guard, runner_token, delivery._now_ms()) != "running":
            return None
        workspace_id = release_workspace_id(db)
        if workspace_id is None or store._closed(db, workspace_id):
            return None
        if db.execute("SELECT 1 FROM pipeline_stage_entries e INDEXED BY open_entries "
                      "JOIN pipeline_pieces p ON p.id=e.piece_id WHERE e.workspace_id=? "
                      "AND e.left_ms IS NULL AND p.kind='release' LIMIT 1", (workspace_id,)).fetchone():
            return None
        selection = _selection(db, workspace_id)
        if not selection.get("message_id"):
            return None
        workspace = db.execute("SELECT * FROM workspaces WHERE id=?", (workspace_id,)).fetchone()
        message = store._bound_day_cover(db, workspace, selection)
        if message is None:
            return None
        ids = _obsolete_rows(db, message)
        return (store._commit_seq(db), ids) if ids and time.monotonic() < deadline else None
    except sqlite3.OperationalError as error:
        if not timed_out and not runner_faults.busy(error):
            raise
        return None
    finally:
        if db is not None:
            db.close()


def prune(store, db, plan):
    if plan is None:
        return
    commit_seq, ids = plan
    if store._commit_seq(db) == commit_seq:
        db.execute("DELETE FROM message_acts WHERE id IN (SELECT value FROM json_each(?))", (json.dumps(ids),))
