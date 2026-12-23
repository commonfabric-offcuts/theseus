#!/bin/sh
set -eu
cd "$(dirname "$0")"
/usr/bin/python3 -I -B -S - "${1:-"$(dirname "$PWD")"}" <<'PY'
from pathlib import Path
from subprocess import check_call
import sys
from tempfile import TemporaryDirectory
tools = Path(sys.argv[1]).resolve(strict=True)
python = ["/usr/bin/python3", "-I", "-B", "-S"]
with TemporaryDirectory(prefix="theseus-offline-") as temp:
    check_call(["/usr/bin/plutil", "-lint", "local.theseus.imessage.plist"])
    check_call(["./build.sh", temp])
    app = Path(temp) / "Theseus Messages.app"
    fake = Path(temp) / "offline"
    check_call(["/usr/bin/xcrun", "clang", "-O2", "-fobjc-arc", "-Wall", "-Wextra", "-Werror",
                "-mmacosx-version-min=13.0", "-framework", "Cocoa", "-framework", "Carbon",
                "tests/Offline.m", "-o", fake])
    check_call([fake])
    check_call(python + ["tests/test_sender.py", tools, fake, app])
    check_call(python + [tools.parent / "tests/test_imessage_send_mcp.py"])
PY
