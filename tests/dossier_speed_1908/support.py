"""Checks shared by the opt-in Chrome and system WebKit trials."""

from hashlib import sha256
import math
from pathlib import Path

HOST = Path(__file__).with_name("wkhost.swift")


def require(condition, message):
    if not condition:
        raise ValueError("Dossier speed: " + message)


def valid(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def identity(checkout):
    web = checkout / "web"
    return {p.name: digest(p) for p in [web / "startup-modules.json.gz", *sorted(web.glob("*.css"))]}
