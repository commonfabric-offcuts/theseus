#!/usr/bin/python3 -I
from __future__ import annotations

"""Installed per instance; the owner supplies phone numbers in a private file."""

import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys


PRIVATE_NAME = "signal-private.json"


def private_settings(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, encoding="utf-8") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError("Signal settings must use an owned, private regular file")
        settings = json.load(stream)
    fields = {"signal_cli", "account", "recipient"}
    if (not isinstance(settings, dict) or not fields <= set(settings) <= fields | {"data_dir"}
            or not all(isinstance(value, str) and value and "\0" not in value for value in settings.values())
            or not Path(settings["signal_cli"]).is_absolute()
            or not all(re.fullmatch(r"\+[1-9][0-9]{1,14}", settings[key]) for key in ("account", "recipient"))
            or "data_dir" in settings and not Path(settings["data_dir"]).is_absolute()):
        raise ValueError("Signal settings require absolute paths and international phone numbers")
    return settings


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1 or not args[0].strip():
        return 2
    try:
        settings = private_settings(Path(__file__).with_name(PRIVATE_NAME))
        command = [settings["signal_cli"], "--scrub-log", "--account", settings["account"]]
        if "data_dir" in settings:
            command += ["--data-dir", settings["data_dir"]]
        command += ["send", "--message-from-stdin", settings["recipient"]]
        result = subprocess.run(command, input=args[0], encoding="utf-8", stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, timeout=140)
    except (OSError, ValueError):
        print("Signal sender has no usable private configuration or executable", file=sys.stderr)
        return 2
    except subprocess.TimeoutExpired:
        print("Signal sender did not obtain a receipt", file=sys.stderr)
        return 1
    if result.returncode:
        print("Signal sender did not obtain a receipt", file=sys.stderr)
        return 1
    print("sent: owner notice applied")
    return 0


if __name__ == "__main__":
    sys.exit(main())
