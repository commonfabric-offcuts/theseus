"""Check direct Python launchers before starting any subprocesses."""
import ast
from pathlib import Path
import unittest


# These run in fresh interpreters. Unit discovery has its own bootstrap.
# Keep this list in sync with the CI read declaration for this file.
LAUNCHERS = (
    "fixtures/card_preview_552.py",
    "fixtures/conversation_835.py",
    "fixtures/gauntlet_994_records.py",
    "fixtures/knowledge_home.py",
    "fixtures/outcome_balloon_1239.py",
    "fixtures/people_passkeys_358.py",
    "fixtures/refresh_829_schema55.py",
    "fixtures/removal_151_schema56.py",
    "fixtures/removal_151_schema58.py",
    "fixtures/runner_faults_1038.py",
    "fixtures/scale_1250.py",
    "fixtures/scale_history.py",
    "fixtures/ui_http.py",
    "fixtures/ui_store.py",
    "fixtures/wiki_fields_1114.py",
    "fixtures/withdrawal_366_schema54.py",
    "item799_lineage.py",
    "run_starred_unread_1163.py",
    "ui_split_sources_1268.test.mjs",
)

# The selected cases in run_starred_unread_1163 and these helpers also
# import sqlite3 at module scope, even when the launcher never names it.
EARLY_LOADERS = {"sqlite3", "_sqlite3", "test_conversation", "test_gauntlet_987",
                 "fixtures.scale_1250", "tests.fixtures.scale_1250",
                 "test_stacks", "tests.test_stacks"}


def imports(node):
    if isinstance(node, ast.Import):
        for alias in node.names:
            yield alias.name
    elif isinstance(node, ast.ImportFrom) and not node.level:
        yield node.module
        for alias in node.names:
            yield node.module + "." + alias.name


def before_core(nodes):
    """Stop at the first unconditional Core import in each statement list.

    Nested imports protect only their own remaining statements. In particular
    an import in a function or one branch cannot protect a later sibling.
    """
    for node in nodes:
        if not isinstance(node, ast.AST):
            continue
        for name in imports(node):
            if name.partition(".")[0] == "aim_next":
                return
            if name.partition(".")[0] in EARLY_LOADERS or name in EARLY_LOADERS:
                yield node.lineno, name
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
                and node.func.attr == "loadTestsFromNames"):
            yield node.lineno, node.func.attr
        for _, field in ast.iter_fields(node):
            if isinstance(field, list):
                yield from before_core(field)
            elif isinstance(field, ast.AST):
                yield from before_core([field])


class FixtureSQLiteOrder(unittest.TestCase):
    def test_launchers_select_core_before_sqlite(self):
        for name in LAUNCHERS:
            with self.subTest(launcher=name):
                path = Path(__file__).parent / name
                source = path.read_bytes()
                if name == "ui_split_sources_1268.test.mjs":
                    # The Node test passes this one raw literal to python -I -c.
                    marker = b"const python = String.raw`"
                    self.assertEqual(source.count(marker), 1)
                    source, end, _ = source.partition(marker)[2].partition(b"`")
                    self.assertTrue(end and source.strip())
                    self.assertNotIn(b"${", source)
                tree = ast.parse(source, filename=str(path))
                self.assertEqual(list(before_core(tree.body)), [])

    def test_detects_early_imports_and_indirect_loads(self):
        for source in (
            "import sqlite3 as db, aim_next",
            "from _sqlite3 import connect",
            "if False:\n    import aim_next\nimport sqlite3.dbapi2",
            "def unused():\n    import aim_next\nfrom test_conversation import ConversationCase",
            "from test_gauntlet_987 import Freeze987",
            "from tests.test_stacks import StackCase\nfrom aim_next.contract import LIMITS",
            "def seed():\n    from fixtures import scale_1250",
            "if __name__ == '__main__':\n    suite = loader.loadTestsFromNames(names)",
        ):
            with self.subTest(source=source):
                self.assertTrue(list(before_core(ast.parse(source).body)))

    def test_accepts_selected_roots_and_ignores_strings(self):
        for source in (
            "import aim_next as core, sqlite3",
            "from aim_next.store import Store\nimport sqlite3",
            "def setup():\n    from aim_next.sqlite_runtime import sqlite3",
            "child = 'import sqlite3'  # deliberate refusal probe",
        ):
            with self.subTest(source=source):
                self.assertEqual(list(before_core(ast.parse(source).body)), [])
