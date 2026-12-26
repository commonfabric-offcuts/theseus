from __future__ import annotations

"""Report what the server can actually serve for the landing bundle check."""

import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from aim_next import web_build  # noqa: E402


if __name__ == "__main__":
    build = web_build.load(ROOT / "web")
    entry = "startup-app.mjs"
    print(json.dumps({
        "limit": web_build.STARTUP_ARCHIVE_LIMIT,
        "modules": len(build.startup_modules),
        "served": entry in build.startup_modules and bool(build.asset("/b/%s/%s" % (build.stamp, entry))),
    }))
