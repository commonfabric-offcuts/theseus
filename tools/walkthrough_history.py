"""Build a smaller, non-deployable test fixture from a closed rehearsal clone.

The input is attached immutable. Create the new tables, retain open history,
remove dependent rows, then create indexes and triggers on the result. Never
alter a source trigger or relax constraints on an existing database.
"""
from __future__ import annotations

from collections import defaultdict
from contextlib import closing
import os
import shutil
import sqlite3

from aim_next import piece_clock


def ident(name):
    return '"' + name.replace('"', '""') + '"'


def missing_parents(db, table):
    """Return an orphan predicate for each FK, including compound keys."""
    groups = defaultdict(list)
    for key, _, parent, child_col, parent_col, *_ in db.execute("PRAGMA main.foreign_key_list(" + ident(table) + ")"):
        groups[key, parent].append((child_col, parent_col))
    for (_, parent), columns in groups.items():
        if any(p is None for _, p in columns):
            primary = sorted((r[5], r[1]) for r in db.execute("PRAGMA main.table_info(" + ident(parent) + ")") if r[5])
            if len(primary) != len(columns):
                raise ValueError("Incomplete foreign key")
            columns = [(c, p) for (c, _), (_, p) in zip(columns, primary)]
        present = " AND ".join("c." + ident(c) + " IS NOT NULL" for c, _ in columns)
        same = " AND ".join("p." + ident(p) + " = c." + ident(c) for c, p in columns)
        yield present + " AND NOT EXISTS (SELECT 1 FROM main." + ident(parent) + " p WHERE " + same + ")"


def project(source):
    """Return a new sibling in this run's private scratch directory."""
    if source.resolve(strict=True) != source or not source.parent.name.startswith("walkthrough-") or source.name != "data.sqlite3":
        raise ValueError("Expected a private rehearsal")
    if not source.is_file() or source.stat().st_nlink != 1 or any(
            os.path.lexists(str(source) + ext) for ext in ("-journal", "-wal", "-shm")):
        raise ValueError("Expected a closed copy")
    if shutil.disk_usage(source.parent).free < 3 * source.stat().st_size:
        raise ValueError("Insufficient staging space")
    dest = source.with_name("projection.sqlite3")
    with dest.open("xb"):
        pass
    with closing(sqlite3.connect(dest.as_uri() + "?mode=rw", uri=True)) as db:
        db.execute("ATTACH DATABASE ? AS baseline", (source.as_uri() + "?mode=ro&immutable=1",))
        schema = db.execute("SELECT type,name,sql FROM baseline.sqlite_schema WHERE sql IS NOT NULL "
                            "AND name NOT GLOB 'sqlite_*' AND name NOT GLOB 'search_fts_*' ORDER BY rowid").fetchall()
        db.execute("PRAGMA temp_store=MEMORY")
        db.execute("BEGIN")
        db.execute("CREATE TEMP TABLE omitted(id PRIMARY KEY) WITHOUT ROWID")
        db.execute("""INSERT INTO omitted SELECT id FROM baseline.topics WHERE kind='topic'
                   AND (archived OR state='done' OR id IN (SELECT topic_id FROM baseline.pipeline_done_topics))""")
        db.execute("CREATE TEMP TABLE omitted_messages(id PRIMARY KEY) WITHOUT ROWID")
        db.execute("INSERT INTO omitted_messages SELECT id FROM baseline.messages WHERE topic_id IN omitted")
        count = db.execute("SELECT count(*) FROM omitted_messages").fetchone()[0]
        if not count:
            raise ValueError("No cold history")
        for kind, name, sql in schema:
            if kind != "table":
                continue
            db.execute(sql)
            if name == "search_fts":
                continue
            where = {"topics": "id NOT IN omitted", "messages": "id NOT IN omitted_messages",
                     "drafts": "topic_id IS NULL OR topic_id NOT IN omitted",
                     "submissions": "topic_id IS NULL OR topic_id NOT IN omitted",
                     "memory_items": "NOT (scope_kind='topic' AND scope_id IN omitted)",
                     "memory_notebooks": "NOT (scope_kind='topic' AND scope_id IN omitted)",
                     "changes": "NOT (scope_kind IN ('topic','topic_knowledge') AND scope_id IN omitted)",
                     "search_documents": "NOT (scope_kind IN ('topic','topic_knowledge') AND scope_id IN omitted)"}.get(name, "1")
            keys = [r[1] for r in db.execute("PRAGMA main.table_info(" + ident(name) + ")")]
            columns = ", ".join(map(ident, keys))
            # An open topic may have started from a message in a closed
            # topic. Project its optional pointer as null if the referenced
            # message is gone. Never cascade that omission into open history.
            fields = [
                f"CASE WHEN {ident(key)} IN omitted_messages THEN NULL ELSE {ident(key)} END"
                if name == "topics" and key in ("source_message_id", "state_message_id") else ident(key)
                for key in keys
            ]
            db.execute(f"INSERT INTO main.{ident(name)} ({columns}) "
                       f"SELECT {', '.join(fields)} FROM baseline.{ident(name)} WHERE {where}")
        for kind, _, sql in schema:
            if kind in ("index", "view"):
                db.execute(sql)
        # No rowid assumption. Preserve entries that point across multiple columns.
        for _ in range(64):
            invalid = {r[0] for r in db.execute("PRAGMA main.foreign_key_check")}
            if not invalid:
                break
            for table in sorted(invalid):
                for predicate in missing_parents(db, table):
                    db.execute("DELETE FROM main." + ident(table) + " AS c WHERE " + predicate)
        else:
            raise ValueError("Unresolved dependencies")
        for table, keys in (("topics", "omitted"), ("messages", "omitted_messages")):
            lost = db.execute(f"SELECT id FROM baseline.{table} WHERE id NOT IN {keys} "
                              f"EXCEPT SELECT id FROM main.{table} LIMIT 1").fetchone()
            if lost:
                raise ValueError("An open record depends on omitted history")
        # Pending clock notices live in a bounded JSON queue, outside
        # SQLite's FK graph. Drop only entries for pieces of omitted topics.
        queue = piece_clock.read(db, piece_clock.DUE, [])
        kept = [entry for entry in queue if not db.execute(
            "SELECT 1 FROM baseline.pipeline_pieces WHERE id=? AND topic_id IN omitted",
            (entry["piece_id"],)).fetchone()]
        if len(kept) != len(queue):
            piece_clock.put(db, piece_clock.DUE, kept)
        db.execute("INSERT INTO search_fts(search_fts) VALUES ('rebuild')")
        for kind, _, sql in schema:
            if kind == "trigger":
                db.execute(sql)
        db.commit()
        if db.execute("PRAGMA main.integrity_check").fetchall() != [("ok",)]:
            raise ValueError("Invalid projection")
    return dest, count
