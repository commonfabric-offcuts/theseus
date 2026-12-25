from __future__ import annotations

"""Select the fixture checkout's binding without importing its Core.

The archived schema must supply its own aim_next package in this process.
Checkouts predating the runtime selector use the interpreter's binding.
"""

from pathlib import Path
import runpy

selector = Path(__file__).resolve().parents[2] / "aim_next" / "sqlite_runtime.py"
if selector.is_file():
    runpy.run_path(str(selector))

import sqlite3
