from __future__ import annotations

"""Compare pre-existing table rows without counting intentional migration stamps as edits."""

from contextlib import closing
import hashlib
import sqlite3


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
    """Hash original values and count populated new columns in existing tables."""
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        names = [row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")]
        entries = {}
        for name in names:
            columns = [row[1] for row in db.execute(f"PRAGMA table_info({identifier(name)})")]
            old = original["tables"].get(name) if original else None
            kept = old["columns"] if old else columns
            compared = digest_rows(db, name, kept) if all(column in columns for column in kept) else None
            count = compared["count"] if compared else db.execute(f"SELECT count(*) FROM {identifier(name)}").fetchone()[0]
            added = [column for column in columns if column not in kept]
            populated = {}
            if added:
                counts = ",".join(f"COUNT({identifier(column)})" for column in added)
                values = db.execute(f"SELECT {counts} FROM {identifier(name)}").fetchone()
                populated = dict(zip(added, values))
            entries[name] = {"columns": columns, "rows": compared, "count": count, "added_non_null": populated}
        return {"tables": entries, "integrity": [r[0] for r in db.execute("PRAGMA integrity_check")],
                "broken_references": sorted(list(row) for row in db.execute("PRAGMA foreign_key_check"))}


def changed_tables(before, after, *, restored=False):
    first, second = before["tables"], after["tables"]
    changed = {name for name in first if name not in second or first[name]["rows"] != second[name]["rows"]}
    changed.update(name for name in first.keys() & second.keys() if any(second[name]["added_non_null"].values()))
    if restored:
        changed.update(set(second) - set(first))
        changed.update(name for name in first.keys() & second.keys() if first[name]["columns"] != second[name]["columns"])
    return sorted(changed)
