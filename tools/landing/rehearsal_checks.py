from __future__ import annotations

"""Compare pre-existing table rows without counting intentional migration stamps as edits."""

from contextlib import closing
import hashlib
from pathlib import Path


def check_runtime(checkout):
    """The old schema's checkout may predate selection. The candidate must match the kit."""
    from aim_next import sqlite_runtime

    checkout = checkout.resolve()
    if (sqlite_runtime.installed(checkout.parent) is None) != (sqlite_runtime.BINARY is None):
        raise RuntimeError("The rehearsal and candidate must use the same SQLite runtime")
    if sqlite_runtime.BINARY is not None:
        # A sibling extension alone cannot prove this revision actually loads it.
        from tools.sqlite_build import verify
        return verify(checkout)
    return None


def identifier(name):
    return '"' + name.replace('"', '""') + '"'


def digest_rows(db, table, columns):
    values = [identifier(name) for name in columns]
    if table == "metadata" and "key" in columns and "value" in columns:
        values[columns.index("value")] = (
            "CASE WHEN key IN ('schema_version','commit_seq','commit_id') THEN NULL ELSE value END")
    order = ",".join(str(index + 1) for index in range(len(columns)))
    digest = hashlib.sha256()
    count = 0
    for row in db.execute(f"SELECT {','.join(values)} FROM {identifier(table)} ORDER BY {order}"):
        data = repr(row).encode()
        digest.update(len(data).to_bytes(8, "big"))
        digest.update(data)
        count += 1
    return {"count": count, "sha256": digest.hexdigest()}


def snapshot(path, original=None):
    """Hash original values. Added tables still get a count."""
    import sqlite3  # The selected checkout has loaded its runtime.

    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        names = [row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")]
        entries = {}
        for name in names:
            columns = [row[1] for row in db.execute(f"PRAGMA table_info({identifier(name)})")]
            old = original["tables"].get(name) if original else None
            kept = old["columns"] if old else columns
            compared = digest_rows(db, name, kept) if all(column in columns for column in kept) else None
            count = compared["count"] if compared else db.execute(f"SELECT count(*) FROM {identifier(name)}").fetchone()[0]
            entries[name] = {"columns": columns, "rows": compared, "count": count}
        return {"tables": entries, "integrity": ["ok" if row[0] == "ok" else "failed" for row in db.execute("PRAGMA integrity_check")],
                "broken_references": sorted(hashlib.sha256(repr(row).encode()).hexdigest()
                                            for row in db.execute("PRAGMA foreign_key_check"))}


def changed_tables(before, after, *, written=(), replaced=(), restored=False):
    first, second = before["tables"], after["tables"]
    changed = {name for name in first if name not in second or first[name]["rows"] != second[name]["rows"]}
    changed.update(written)
    changed.update(replaced)
    if restored:
        changed.update(set(second) - set(first))
        changed.update(name for name in first.keys() & second.keys() if first[name]["columns"] != second[name]["columns"])
    return sorted(changed)


def observe_writes(db, original_tables, written):
    """Observe actual row operations, including updates that write a default or NULL."""
    db.create_function("rehearsal_row_written", 1, written.add)
    # SQLite forbids triggers on virtual and shadow tables. The row digests
    # still cover them, including any change to the existing search index.
    tables = {name for name, kind in db.execute("SELECT name, type FROM pragma_table_list WHERE schema='main'")
              if kind == "table" and not name.startswith("sqlite_")}
    witnesses = {}
    for index, name in enumerate(sorted(tables.intersection(original_tables))):
        populated = db.execute(f"SELECT EXISTS(SELECT 1 FROM main.{identifier(name)})").fetchone()[0]
        literal = "'" + name.replace("'", "''") + "'"
        for action in ("UPDATE", "DELETE", "INSERT"):
            trigger = f"rehearsal_{index}_{action}"
            condition = ""
            if name == "metadata" and action == "UPDATE":
                condition = ("WHEN OLD.key NOT IN ('schema_version','commit_seq','commit_id')"
                             " OR NEW.key IS NOT OLD.key")
            db.execute(f"CREATE TEMP TRIGGER {trigger} AFTER {action} ON main.{identifier(name)} "
                       f"{condition} BEGIN SELECT rehearsal_row_written({literal}); END")
            if populated:
                witnesses[trigger] = name
    return witnesses


def replaced_tables(db, witnesses):
    # SQLite rebinds these triggers on a rename and removes them on a drop.
    # A new table with the old name cannot retain the original table's witnesses.
    surviving = dict(db.execute("SELECT name, tbl_name FROM temp.sqlite_schema WHERE type='trigger'"))
    return {name for trigger, name in witnesses.items() if surviving.get(trigger) != name}


class ObservedMigrationConnection:
    def __init__(self, db, witnesses, replaced):
        self._db = db
        self._witnesses = witnesses
        self._replaced = replaced

    def __getattr__(self, name):
        return getattr(self._db, name)

    def close(self):
        try:
            self._replaced.update(replaced_tables(self._db, self._witnesses))
        finally:
            self._db.close()


def migrate(db_path, instance_id, binding, target, original_tables):
    """Instrument the candidate's normal migration connection only on a rehearsal copy."""
    from aim_next import migrations, store

    def run():
        result = migrations.migrate(db_path, instance_id, binding, target)
        return {key: result[key] for key in ('from_version', 'schema_version', 'migrated')}

    if original_tables is None:
        return run(), [], []
    connect = store._connect
    copy = Path(db_path).resolve()
    written = set()
    replaced = set()

    def observed_connect(path, *args, **kwargs):
        db, facts = connect(path, *args, **kwargs)
        if Path(path).resolve() == copy:
            try:
                witnesses = observe_writes(db, original_tables, written)
            except Exception:
                db.close()
                raise
            db = ObservedMigrationConnection(db, witnesses, replaced)
        return db, facts

    store._connect = observed_connect
    try:
        result = run()
    finally:
        store._connect = connect
    return result, sorted(written), sorted(replaced)


if __name__ == "__main__":
    # Match the isolated rehearsal launchers without importing the kit's
    # Core into land.py, which must load the verified deploy guard.
    import sys

    worktree, guard = sys.argv[1:]
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    check_runtime(Path(worktree))
    check_runtime(Path(guard))
