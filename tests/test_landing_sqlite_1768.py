from __future__ import annotations

"""Exercise each isolated launcher up to its first Core or SQLite import."""

import ast
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

KIT = Path(__file__).resolve().parents[1] / "tools" / "landing"

# Intercept the first import, including one made transitively by a helper.
# No native Mac extension or real database is required on the test host.
PROBE = """
import sys
class FirstImport:
    def find_spec(self, fullname, path, target=None):
        if fullname in ('aim_next', 'sqlite3', '_sqlite3'):
            print(fullname)
            raise SystemExit(0)

sys.meta_path.insert(0, FirstImport())
"""


def child(script, name):
    for node in ast.parse((KIT / script).read_text()).body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == name for t in node.targets):
            return ast.literal_eval(node.value)
    raise AssertionError(f"Missing {name} in {script}")


class LandingImportOrder(unittest.TestCase):
    def test_landing_scripts_and_their_shared_snapshot_helper_require_judgment(self):
        from aim_next.judgment import guarded
        paths = ["tools/landing/" + name for name in ("backup_live.py", "land.py", "realdata_proof.py",
                                                      "rehearsal_checks.py", "scale_rehearsal.py")]
        self.assertEqual(guarded(paths), paths)

    def test_mixed_installations_refuse_and_managed_candidates_must_prove_selection(self):
        from aim_next import sqlite_runtime
        from tools import sqlite_build
        from tools.landing.rehearsal_checks import check_runtime

        root = KIT.parents[1]
        binary = root.parent / sqlite_runtime.DIRECTORY / sqlite_runtime.FILENAME
        with patch.object(sqlite_runtime, "installed") as installed, patch.object(sqlite_build, "verify") as probe:
            for kit, target in ((None, binary), (binary, None)):
                with patch.object(sqlite_runtime, "BINARY", kit):
                    installed.return_value = target
                    with self.assertRaisesRegex(RuntimeError, "same SQLite runtime"):
                        check_runtime(root)
            probe.assert_not_called()
            with patch.object(sqlite_runtime, "BINARY", binary):
                installed.return_value = binary
                probe.side_effect = ValueError("Source root selected another SQLite runtime")
                with self.assertRaisesRegex(ValueError, "selected another"):
                    check_runtime(root)
                probe.assert_called_once_with(root)

    def assert_core_first(self, code, *args):
        result = subprocess.run([sys.executable, "-IB", "-c", PROBE + code, *map(str, args)],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "aim_next")

    def test_launchers_select_the_kit_runtime_before_loading_sqlite(self):
        for name in ("realdata_proof.py", "scale_rehearsal.py"):
            with self.subTest(name=name):
                self.assert_core_first("import runpy\nrunpy.run_path(sys.argv.pop(1), run_name='__main__')",
                                       KIT / name, "--help")

    def test_backup_lets_the_live_checkout_choose_sqlite(self):
        # Stop at the package boundary, before the backup opens the profile.
        self.assert_core_first("""
import runpy, types
sys.modules['config'] = types.SimpleNamespace(load=lambda: {'live': sys.argv[2]})
runpy.run_path(sys.argv.pop(1), run_name='__main__')
""", KIT / "backup_live.py", "unused", KIT.parents[1])

    def test_realdata_children_let_the_target_select_its_runtime(self):
        for name in ("READ", "STAGE_MEDIA", "CHILD"):
            with self.subTest(name=name):
                self.assert_core_first(child("realdata_proof.py", name))

    def test_scale_migration_can_import_the_shared_helper_before_core(self):
        self.assert_core_first(child("scale_rehearsal.py", "MIGRATE"),
                               KIT.parents[1], KIT, "unused", "instance", "{}", "107", "[]")
