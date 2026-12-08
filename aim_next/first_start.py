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
from .initialization import _sync_directory
from .contract import LIMITS, Refusal, _body, _identifier
from .profile import read_binding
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
            value = json.load(stream)
            if not isinstance(value, dict) or not isinstance(value.get("agents"), dict):
                raise ValueError("invalid bootstrap agent roster")
            return value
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


def _published_rules(store, owner, scope, item):
    current = _view(store, owner, "memory_current", {"item_id": item})
    if (current["title"] != RULES_TITLE or current["owner_scope"] != scope
            or current["draft"] or current["deleted"] or not current["body"].strip()):
        raise Refusal("FIRST_START_RULES_CONFLICT",
                      "Publish the outcome's rules page before starting the roster runner.")
    return current


def _find_rules(store, owner, scope):
    named = [row for row in _items(store, owner, "memory_items", {"owner_scope": scope})
             if row["title"] == RULES_TITLE]
    if len(named) > 1:
        raise Refusal("FIRST_START_RULES_CONFLICT", "The outcome has multiple pages named " + RULES_TITLE + ".")
    return named[0]["id"] if named else None


def _seed_rules(store, owner, scope, body):
    item = _find_rules(store, owner, scope)
    if item is None:
        item = "n-" + hashlib.sha256(("first-start-rules:" + scope["id"]).encode()).hexdigest()[:32]
        _core(store, owner, {"item_id": item, "owner_scope": scope}, "memory.create",
              {"title": RULES_TITLE, "body": body, "attachments": [], "references": []}, item_revision=0)
    if _published_rules(store, owner, scope, item)["body"] != body:
        raise Refusal("FIRST_START_RULES_CONFLICT",
                      "The existing rules page was preserved. Supply the published rules or resolve the page first.")


def _bound_bootstrap(instance, receipt):
    owner_path = instance / "owner.profile.json"
    if receipt.get("owner_profile") != str(owner_path) or receipt.get("routes") != str(instance / "routes.json"):
        raise Refusal("FIRST_START_RECEIPT", "The bootstrap receipt must name the owner and routes in this instance.")
    profile = read_binding(owner_path)
    if (profile.db_path != instance / "data.sqlite3" or profile.authority_path != instance / "authority.json"
            or receipt.get("instance_id") != profile.instance_id):
        raise Refusal("BINDING_MISMATCH", "The bootstrap owner profile belongs to a different instance.")
    return profile


def _standing_seats(receipt):
    role_files = {path.stem for path in (CHECKOUT / "docs" / "seats").glob("*.md")}
    return role_files.intersection(receipt["agents"])


def _standing_scope(store, owner, outcome, standing):
    if standing and outcome != "first-steps":
        raise Refusal("FIRST_START_OUTCOME", "Repository seat names require a pipeline outcome named first-steps.")
    workspace = _view(store, owner, "workspace", {"workspace_id": outcome})["workspace"]
    if workspace["owner_id"] != owner:
        raise Refusal("FORBIDDEN", "Use the bootstrap profile of the pipeline outcome's owner.")
    if standing:
        members = {row["actor_id"] for row in _items(store, owner, "workspace_members", {"workspace_id": outcome})
                   if row["enabled"] and not row.get("seat_ended")}
        missing = standing - members
        if missing:
            names = ", ".join(sorted(missing))
            raise Refusal("FIRST_START_MEMBERS", "Add these repository seats to first-steps: " + names + ".")
    return {"kind": "workspace", "id": outcome}


def _checked_marker(instance, profile, outcome):
    # Bind the one-time readiness evidence to the instance, operator, authority
    # and outcome. Reboot can then honor later membership changes.
    identity = [profile.instance_id, profile.actor_id, profile.binding, outcome]
    key = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()[:32]
    return instance / ("first-start-" + key + ".ready")


def _checked(marker):
    try:
        info = marker.lstat()
    except FileNotFoundError:
        return False
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_size:
        raise Refusal("FIRST_START_RECEIPT", "The existing first-start record is invalid. Preserve it for inspection.")
    return True


def _record_checked(marker):
    try:
        fd = os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    except FileExistsError:
        if not _checked(marker):
            raise Refusal("FIRST_START_RECEIPT", "The first-start record changed during startup.")
    else:
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    _sync_directory(marker.parent)


def verify_bootstrap_rules(instance, selected):
    """Keep roster rules readable when starting the managed runner."""
    if not any(os.path.lexists(instance / name) for name in ("bootstrap-plan.json", "bootstrap.json")):
        return
    receipt = _receipt(instance)
    standing = _standing_seats(receipt)
    if not standing:
        return
    profile = _bound_bootstrap(instance, receipt)
    if (profile.instance_id != selected.instance_id or profile.db_path != selected.db_path
            or profile.binding != selected.binding):
        raise Refusal("BINDING_MISMATCH", "The bootstrap owner profile and managed runner bind different authorities.")
    outcome = _identifier(receipt.get("pipeline"), "pipeline outcome")
    marker = _checked_marker(instance, profile, outcome)
    checked = _checked(marker)
    store = profile.store()
    owner = profile.actor_id
    scope = {"kind": "workspace", "id": outcome} if checked else _standing_scope(store, owner, outcome, standing)
    item = _find_rules(store, owner, scope)
    if item is None:
        raise Refusal("FIRST_START_RULES_REQUIRED", "Publish the outcome's rules before managed startup.")
    _published_rules(store, owner, scope, item)
    if not checked:
        _record_checked(marker)


def prepare(instance, rules):
    """Return the runner argv only after the selected instance's rules read back."""
    instance = Path(instance)
    receipt = _receipt(instance)
    profile = _bound_bootstrap(instance, receipt)
    routes = instance / "routes.json"
    runner_id = _identifier(receipt.get("runner_id"), "runner ID")
    store = profile.store()
    owner = profile.actor_id
    outcome = _identifier(receipt.get("pipeline"), "pipeline outcome")
    standing = _standing_seats(receipt)
    scope = _standing_scope(store, owner, outcome, standing)
    broker = str(CHECKOUT / "bin" / "aim-next-codex-broker")
    try:
        broker_routes.load_route_table(routes, profile, selected_executable=broker)
    except (broker_routes.BrokerConfigError, broker_routes.BrokerBindingError, RoutePinError) as error:
        raise Refusal("FIRST_START_ROUTES", "The bootstrap route map could not be verified.") from error

    _seed_rules(store, owner, scope, _rules_words(rules))
    if standing:
        _record_checked(_checked_marker(instance, profile, outcome))
    return [sys.executable, "-I", str(CHECKOUT / "bin" / "aim-next-runner"), "supervise",
            "--profile", receipt["owner_profile"], "--runner-id", runner_id, "--routes", str(routes)]
