from __future__ import annotations

"""Start a fresh roster runner after checking its standing Notebook."""

import hashlib
import json
import os
from pathlib import Path
import stat
import sys

from . import broker_routes
from .bootstrap import CHECKOUT, _core
from .contract import LIMITS, Refusal, _body, _identifier
from .profile import load_profile
from .route_pins import RoutePinError

RULES_TITLE = "Tony's current rules"


def _view(store, owner, name, arguments):
    value = store.view(owner, name, arguments)
    if "error" in value:
        error = value["error"]
        raise Refusal(error["code"], error["message"])
    return value


def _items(store, owner, view, arguments):
    while True:
        page = _view(store, owner, view, arguments)
        yield from page["items"]
        cursor = page.get("next_cursor")
        if cursor is None:
            return
        arguments = dict(arguments, cursor=cursor)


def _receipt(instance):
    path = instance / "bootstrap.json"
    try:
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise ValueError("not a private bootstrap receipt")
            return json.load(stream)
    except (OSError, ValueError, RecursionError):
        raise Refusal("FIRST_START_RECEIPT", "Choose an instance with a readable private bootstrap receipt.") from None


def _rules_words(path):
    try:
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK), "rb") as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                raise ValueError("not a rules file")
            body = stream.read(LIMITS["body_utf8_bytes"] + 1).decode("utf-8")
    except (OSError, ValueError):
        raise Refusal("FIRST_START_RULES", "Choose a readable UTF-8 rules file.") from None
    if not body.strip():
        raise Refusal("FIRST_START_RULES", "The rules file needs some writing.")
    return _body(body)


def _seed_rules(store, owner, outcome, body):
    scope = {"kind": "workspace", "id": outcome}
    named = [row for row in _items(store, owner, "memory_items", {"owner_scope": scope})
             if row["title"] == RULES_TITLE]
    if len(named) > 1:
        raise Refusal("FIRST_START_RULES_CONFLICT", "The outcome has multiple pages named " + RULES_TITLE + ".")
    if named:
        item = named[0]["id"]
    else:
        item = "n-" + hashlib.sha256(("first-start-rules:" + outcome).encode()).hexdigest()[:32]
        _core(store, owner, {"item_id": item, "owner_scope": scope}, "memory.create",
              {"title": RULES_TITLE, "body": body, "attachments": [], "references": []}, item_revision=0)
    current = _view(store, owner, "memory_current", {"item_id": item})
    if (current["title"] != RULES_TITLE or current["body"] != body or current["owner_scope"] != scope
            or current["draft"] or current["deleted"]):
        raise Refusal("FIRST_START_RULES_CONFLICT",
                      "The existing rules page was preserved. Supply the published rules or resolve the page first.")


def prepare(instance, rules):
    """Return the runner argv only after the selected instance's rules read back."""
    instance = Path(instance)
    owner_path = instance / "owner.profile.json"
    routes = instance / "routes.json"
    receipt = _receipt(instance)
    if (not isinstance(receipt, dict) or receipt.get("owner_profile") != str(owner_path)
            or receipt.get("routes") != str(routes) or not isinstance(receipt.get("agents"), dict)):
        raise Refusal("FIRST_START_RECEIPT", "The bootstrap receipt must name the owner and routes in this instance.")
    outcome = _identifier(receipt.get("pipeline"), "pipeline outcome")
    runner_id = _identifier(receipt.get("runner_id"), "runner ID")
    profile = load_profile(owner_path)
    if profile.db_path != instance / "data.sqlite3" or receipt.get("instance_id") != profile.instance_id:
        raise Refusal("BINDING_MISMATCH", "The bootstrap owner profile belongs to a different instance.")
    owner = profile.actor_id
    store = profile.store()
    workspace = _view(store, owner, "workspace", {"workspace_id": outcome})["workspace"]
    if workspace["owner_id"] != owner:
        raise Refusal("FORBIDDEN", "Use the bootstrap profile of the pipeline outcome's owner.")

    role_files = {path.stem for path in (CHECKOUT / "docs" / "seats").glob("*.md")}
    standing = role_files.intersection(receipt["agents"])
    if standing:
        if outcome != "first-steps":
            raise Refusal("FIRST_START_OUTCOME", "Repository seat names require a pipeline outcome named first-steps.")
        members = {row["actor_id"] for row in _items(store, owner, "workspace_members", {"workspace_id": outcome})
                   if row["enabled"] and not row.get("seat_ended")}
        missing = standing - members
        if missing:
            raise Refusal("FIRST_START_MEMBERS", "Add these repository seats to first-steps: " + ", ".join(sorted(missing)) + ".")
    try:
        broker_routes.load_route_table(routes, profile,
                                       selected_executable=str(CHECKOUT / "bin" / "aim-next-codex-broker"))
    except (broker_routes.BrokerConfigError, broker_routes.BrokerBindingError, RoutePinError) as error:
        raise Refusal("FIRST_START_ROUTES", "The bootstrap route map could not be verified.") from error

    _seed_rules(store, owner, outcome, _rules_words(rules))
    return [sys.executable, "-I", str(CHECKOUT / "bin" / "aim-next-runner"), "supervise",
            "--profile", str(owner_path), "--runner-id", runner_id, "--routes", str(routes)]
