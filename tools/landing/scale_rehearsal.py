from __future__ import annotations

"""Time a candidate's schema migration and rollback on a copied scale fixture."""

import argparse
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

REPO = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(Path(__file__).resolve().parent), str(REPO), str(REPO / "tests")]
from rehearsal_checks import changed_tables, snapshot  # noqa: E402
from aim_next.sqlite_runtime import BINARY, installed, sqlite3  # noqa: E402
from aim_next.contract import StoreError  # noqa: E402
from aim_next.recovery_io import RecoveryError  # noqa: E402
from fixtures.scale_1250 import copy_seed, verify  # noqa: E402
from fixtures.scale_history import verify_history  # noqa: E402

MIGRATE = """
import json, sys, time
checkout, kit, path, instance, binding, target, tables = sys.argv[1:]
sys.path[:0] = [checkout, kit]
from rehearsal_checks import migrate
from aim_next.migrations import MigrationError
start = time.monotonic()
try:
    result, written, replaced = migrate(path, instance, json.loads(binding), target, json.loads(tables))
except MigrationError as error:
    print(json.dumps({"error": error.code}))
else:
    print(json.dumps({"result": result, "seconds": time.monotonic() - start,
                      "written_tables": written, "replaced_tables": replaced}))
"""


def step(checkout, db, ledger, target, original_tables=None):
    answer = subprocess.run(
        [sys.executable, "-I", "-B", "-c", MIGRATE, str(checkout), str(Path(__file__).resolve().parent),
         str(db), ledger["instance_id"], json.dumps(ledger["binding"]), target, json.dumps(original_tables)],
        capture_output=True, text=True, timeout=300,
    )
    if answer.returncode:
        raise RuntimeError("The copied database migration did not complete")
    result = json.loads(answer.stdout)
    if "error" in result:
        raise RecoveryError(result["error"])
    return result


def schema(path):
    db = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)
    try:
        return db.execute("SELECT value FROM metadata WHERE key='schema_version'").fetchone()[0]
    finally:
        db.close()


def git(checkout, *args):
    return subprocess.check_output(["git", "-C", str(checkout), *args], text=True).strip()


def compare(source, output, checkout, before, after, prepare_old=False, require_production=False):
    output.mkdir(parents=True, exist_ok=False)
    report = {"ok": False, "fixture": str(source), "checkout": str(checkout), "from_version": before, "to_version": after}
    started = time.monotonic()
    try:
        if (installed(checkout.resolve().parent) is None) != (BINARY is None):
            raise RuntimeError("The rehearsal and candidate must use the same SQLite runtime")
        if not before.isdecimal() or not after.isdecimal() or int(before) >= int(after):
            raise ValueError("Supply an earlier source schema and a later candidate schema")
        report["head"] = git(checkout, "rev-parse", "HEAD")
        report["tree"] = git(checkout, "rev-parse", "HEAD^{tree}")
        if git(checkout, "status", "--porcelain"):
            raise ValueError("Use a clean checkout for the candidate schema rehearsal")
        marker = "production_shape"
        with tempfile.TemporaryDirectory(dir=output, prefix="copy-") as disposable:
            copy_started = time.monotonic()
            db, ledger = copy_seed(source, Path(disposable) / "instance")
            report["people_fence"] = ledger["people_fence"]
            report["copy_seconds"] = time.monotonic() - copy_started
            report["source_schema"] = schema(db)
            if marker in ledger:
                # The candidate's Reader opens only its own schema. Verify the
                # predecessor fixture offline before running the candidate.
                shape = verify_history(source, check_reader=False)
                report["shape"] = {key: value for key, value in shape.items() if key != "frontier"}
                if require_production and (shape["messages"] < 30_000 or shape["search_documents"] < 44_000):
                    raise ValueError("Build the default production-scale fixture before reviewing this schema migration")
            elif require_production:
                raise ValueError("A production-shaped fixture is required for a schema landing")
            else:
                report["shape"] = {key: value for key, value in verify(source).items() if key != "frontier"}
            if report["source_schema"] != before:
                if not prepare_old or report["source_schema"] != after:
                    raise ValueError(f"Fixture is at schema {report['source_schema']}; build it with schema {before} before review")
                report["prepare_old"] = step(checkout, db, ledger, before)
            report["before"] = snapshot(db)
            original_tables = sorted(report["before"]["tables"])
            report["upgrade"] = step(checkout, db, ledger, after, original_tables)
            report["after_upgrade"] = snapshot(db, report["before"])
            report["rollback"] = step(checkout, db, ledger, before, original_tables)
            report["after_rollback"] = snapshot(db, report["before"])
            report["changed_on_upgrade"] = changed_tables(
                report["before"], report["after_upgrade"], written=report["upgrade"]["written_tables"],
                replaced=report["upgrade"]["replaced_tables"])
            report["changed_after_rollback"] = changed_tables(
                report["before"], report["after_rollback"], written=report["rollback"]["written_tables"],
                replaced=report["rollback"]["replaced_tables"], restored=True)
            report["restored_schema"] = schema(db)
            result = (report["upgrade"]["result"], report["rollback"]["result"])
            report["ok"] = (result[0]["migrated"] is True and result[1]["migrated"] is True
                            and (result[0]["from_version"], result[0]["schema_version"]) == (before, after)
                            and (result[1]["from_version"], result[1]["schema_version"]) == (after, before)
                            and report["restored_schema"] == before
                            and not report["changed_on_upgrade"] and not report["changed_after_rollback"]
                            and all(report[name]["integrity"] == ["ok"] and not report[name]["broken_references"]
                                    for name in ("before", "after_upgrade", "after_rollback")))
    except (AssertionError, OSError, RuntimeError, ValueError, KeyError, StoreError, sqlite3.Error, subprocess.SubprocessError) as error:
        report["error"] = {"type": type(error).__name__, "code": getattr(error, "code", None)}
    finally:
        report["total_seconds"] = time.monotonic() - started
        (output / "RESULT.json").write_text(json.dumps(report, indent=2) + "\n")
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--rehearse", type=Path, required=True)
    parser.add_argument("--from-version", required=True)
    parser.add_argument("--to-version", required=True)
    parser.add_argument("--prepare-old", action="store_true", help="Downgrade a fixture copy before a historical round trip")
    parser.add_argument("--require-production", action="store_true")
    args = parser.parse_args()
    output, checkout = args.output.resolve(), args.rehearse.resolve()
    if output.is_relative_to(REPO) or output.is_relative_to(checkout):
        parser.error("Keep proof and disposable databases outside the repository")
    report = compare(args.fixture.resolve(), output, checkout, args.from_version, args.to_version,
                     args.prepare_old, args.require_production)
    print(json.dumps({"ok": report["ok"], "result": str(output / "RESULT.json")}))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
