from __future__ import annotations

import ast
from pathlib import Path
import symtable
import unittest


class CoreRelativeImports(unittest.TestCase):
    def test_relative_imports_name_module_bindings(self):
        package = Path(__file__).resolve().parents[1] / "aim_next"
        bindings = {}
        imports = []
        for path in sorted(package.glob("*.py")):
            filename = f"aim_next/{path.name}"
            source = path.read_text(encoding="utf-8")
            tree = ast.parse(source, filename=filename)
            # The module symbol table includes aliases and guarded definitions,
            # but leaves function, class, and comprehension locals in their own scopes.
            symbols = symtable.symtable(source, filename, "exec").get_symbols()
            bindings[path.stem] = {
                symbol.get_name() for symbol in symbols
                if symbol.is_assigned() or symbol.is_imported()
            }
            imports.extend(
                (filename, node) for node in ast.walk(tree)
                if isinstance(node, ast.ImportFrom) and node.level == 1 and node.module
            )

        stale = []
        for filename, node in imports:
            names = bindings.get(node.module)
            for alias in node.names:
                if names is None or (alias.name != "*" and alias.name not in names):
                    stale.append(f"{filename}:{node.lineno} from .{node.module} import {alias.name}")

        self.assertFalse(stale, "Stale Core imports\n" + "\n".join(sorted(stale)))
