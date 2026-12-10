from __future__ import annotations

import ast
from pathlib import Path
import symtable
import tempfile
import unittest


def stale_core_imports(package):
    bindings = {}
    imports = []
    for path in sorted(package.glob("*.py")):
        filename = f"aim_next/{path.name}"
        source = path.read_text(encoding="utf-8")
        tree = ast.parse(source, filename=filename)
        # This covers static bindings, including aliases and guarded definitions.
        # Wildcard re-exports or module __getattr__ would need separate resolution.
        symbols = symtable.symtable(source, filename, "exec").get_symbols()
        bindings[path.stem] = {
            symbol.get_name() for symbol in symbols
            if symbol.is_assigned() or symbol.is_imported()
        }
        for node in ast.walk(tree):
            if not isinstance(node, ast.ImportFrom):
                continue
            module = node.module or ""
            if node.level == 1:
                imports.append((filename, node, module, f".{module}"))
            elif node.level == 0 and (module == "aim_next" or module.startswith("aim_next.")):
                _, _, target = module.partition(".")
                imports.append((filename, node, target, module))

    # From the package, Python can load a sibling file as a submodule or read a
    # name that the package already binds.
    package_names = bindings["__init__"] | bindings.keys()
    stale = []
    for filename, node, target, module in imports:
        names = bindings.get(target) if target else package_names
        for alias in node.names:
            if names is None or (alias.name != "*" and alias.name not in names):
                stale.append(f"{filename}:{node.lineno} from {module} import {alias.name}")
    return sorted(stale)


class CoreRelativeImports(unittest.TestCase):
    def test_internal_imports_name_module_bindings(self):
        package = Path(__file__).resolve().parents[1] / "aim_next"
        stale = stale_core_imports(package)
        self.assertFalse(stale, "Stale Core imports\n" + "\n".join(stale))

    def test_lazy_imports_from_package_and_module(self):
        with tempfile.TemporaryDirectory() as directory:
            package = Path(directory)
            (package / "__init__.py").write_text("from .present import existing as exported\n", encoding="utf-8")
            (package / "present.py").write_text("existing = 1\n", encoding="utf-8")
            (package / "caller.py").write_text(
                "def call():\n"
                "    from . import present, exported, removed\n"
                "    from aim_next import present, removed\n"
                "    from .present import existing, stale\n"
                "    from aim_next.present import existing, stale\n",
                encoding="utf-8",
            )
            self.assertEqual(stale_core_imports(package), [
                "aim_next/caller.py:2 from . import removed",
                "aim_next/caller.py:3 from aim_next import removed",
                "aim_next/caller.py:4 from .present import stale",
                "aim_next/caller.py:5 from aim_next.present import stale",
            ])
