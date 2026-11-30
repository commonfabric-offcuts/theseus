"""Keep complete Node results from a successful landing comparison in seat scratch."""

import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import zipfile


RECEIPTS = ("tap", "events.jsonl", "exit")
RETENTION_SECONDS = 3 * 24 * 60 * 60


def cache_path(directory, binding):
    words = json.dumps(binding, sort_keys=True).encode()
    return directory / (hashlib.sha256(words).hexdigest() + ".zip")


def restore(path, binding, out, tag):
    try:
        if time.time() - path.stat().st_mtime > RETENTION_SECONDS:
            return "saved result expired", False
        with zipfile.ZipFile(path) as saved:
            source = json.loads(saved.read("source.json"))
            if source["binding"] != binding or source["tag"] not in ("carry", "live"):
                return "saved binding differs", False
            head = source["head"]
            if len(head) not in (40, 64) or any(c not in "0123456789abcdef" for c in head):
                return "saved source head is invalid", False
            files = {name: saved.read(name) for name in RECEIPTS}
        for name, data in files.items():
            (out / (tag + "." + name)).write_bytes(data)
        return "head %s (%s)" % (head, source["tag"]), True
    except FileNotFoundError:
        return "no matching tree, Node path and version, and suite command", False
    except (OSError, KeyError, TypeError, ValueError, RuntimeError, zipfile.BadZipFile):
        return "saved result is unreadable", False


def record(path, binding, out, tag, head):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as pending:
        tmp = Path(pending.name)
    try:
        with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED) as saved:
            saved.writestr("source.json", json.dumps({"binding": binding, "tag": tag, "head": head}))
            for name in RECEIPTS:
                saved.write(out / (tag + "." + name), name)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
    cutoff = time.time() - RETENTION_SECONDS
    for entry in path.parent.glob("*.zip"):
        try:
            if entry.stat().st_mtime < cutoff:
                entry.unlink()
        except FileNotFoundError:
            continue


def main(argv):
    action, directory, out, tag, tree, node, version, command, *rest = argv
    binding = {"tree": tree, "node": node, "version": version, "command": command}
    path = cache_path(Path(directory), binding)
    if action == "restore":
        detail, found = restore(path, binding, Path(out), tag)
        print(detail)
        return 0 if found else 1
    try:
        record(path, binding, Path(out), tag, rest[0])
    except OSError as error:
        print("%s: could not keep Node result: %s" % (tag, error), file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
