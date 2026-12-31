from __future__ import annotations

"""Provision a new local instance from a portable roster through existing Core acts."""

from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

from . import broker_routes, codex_host, sqlite_runtime
from .agent_prompts import _prompt_body
from .agent_roles import AGENT_ROLES
from .initialization import _sync_directory
from .colors import AGENT_COLORS
from .contract import LIMITS, Refusal, _body
from .invite import HARNESSES, NAME_MAX, _name, agent_id, name_key
from .passkey_setup import configured_rp
from .profile import load_profile, write_profile
from .store import initialize


CHECKOUT = Path(__file__).resolve().parents[1]
ROSTER_BYTES = 1024 * 1024
# Version 1 rosters may have been saved before the role catalog changed.
LEGACY_ROSTER_ROLES = {
    "triage": "intake",
    "filing": "intake",
    "design": "preview",
    "coordinate": None,
}


def _require(condition, words):
    if not condition:
        raise Refusal("INVALID_ROSTER", words)


def _object(value, required, optional=()):
    return isinstance(value, dict) and set(required) <= value.keys() <= set(required) | set(optional)


def _slug(value):
    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", value)


def _words(value):
    return isinstance(value, str) and bool(value.strip()) and "\0" not in value


def _unique(values):
    return (isinstance(values, list) and all(isinstance(value, str) for value in values)
            and len(values) == len(set(values)))


def _read_roster(path):
    def fields(pairs):
        _require(len({key for key, _ in pairs}) == len(pairs), "Each roster field may appear only once.")
        return dict(pairs)

    try:
        with Path(path).open("rb") as stream:
            raw = stream.read(ROSTER_BYTES + 1)
        _require(len(raw) <= ROSTER_BYTES, "The roster must fit in 1 MiB.")
        return json.loads(raw.decode("utf-8"), object_pairs_hook=fields)
    except (OSError, ValueError, RecursionError):
        raise Refusal("INVALID_ROSTER", "Provide a readable UTF-8 JSON roster.") from None


def _skill(skill):
    _require(_slug(skill), "Skills must name repository skill IDs.")
    manifest = CHECKOUT / "skills" / (skill + ".json")
    guide = CHECKOUT / "skills" / skill / "SKILL.md"
    _require(guide.is_file() and manifest.is_file(), "Unknown repository skill " + skill)
    record = json.loads(manifest.read_text(encoding="utf-8"))
    _require(record.get("kind") == "skill" and record.get("id") == skill, "Unknown repository skill " + skill)
    return "Read %s before you use it." % guide


def _agent(agent, outcomes):
    _require(_object(agent, ("name", "harness", "outcomes"),
                     ("color", "template", "model", "effort", "prompt", "roles", "skills")),
             "Each agent needs a name, harness and outcomes.")
    name, harness, membership = agent["name"], agent["harness"], agent["outcomes"]
    _require(_words(name), "Each agent needs a name.")
    name = _name(name)
    identity = agent_id(name)
    _require(identity and len(name) <= NAME_MAX, "Use a valid agent invitation name.")
    _require(isinstance(harness, str) and harness in HARNESSES, "Choose Codex, Claude Code, or Carbon for each agent.")
    _require(_unique(membership) and membership and set(membership) <= outcomes,
             "Each agent must name one or more distinct outcomes from this roster.")
    roles, skills = agent.get("roles", []), agent.get("skills", [])
    _require(_unique(roles) and all(role in AGENT_ROLES or role in LEGACY_ROSTER_ROLES for role in roles),
             "Choose distinct roles from Core's role catalog.")
    projected = (LEGACY_ROSTER_ROLES.get(role, role) for role in roles)
    roles = list(dict.fromkeys(role for role in projected if role is not None))
    _require(_unique(skills), "Choose distinct repository skill IDs.")
    color, model, effort, template = (agent.get(key) for key in ("color", "model", "effort", "template"))
    _require(color is None or color in AGENT_COLORS, "Choose an agent color from Core's palette.")
    _require(model is None or (_words(model) and len(model) <= 200 and model.isprintable()), "Invalid model name.")
    _require(effort is None or effort in broker_routes.HOSTED_EFFORTS, "Invalid reasoning effort.")
    _require(_slug(template) if harness == "codex" else template is None,
             "Each Codex agent needs a template. Claude Code and Carbon agents use their own watcher.")
    body = agent.get("prompt")
    _require(body is None or _words(body), "An agent prompt must contain text.")
    parts = ([body] if body is not None else []) + ["\n".join(_skill(skill) for skill in skills)]
    prompt = "\n\n".join(part for part in parts if part)
    if prompt:
        _prompt_body(prompt)
    return identity, dict(agent, name=name, roles=roles, prompt=prompt)


def _plan(roster):
    _require(_object(roster, ("v", "instance_id", "owner", "outcomes", "pipeline", "agents"))
             and type(roster["v"]) is int and roster["v"] == 1 and _slug(roster["instance_id"]),
             "Use a version 1 roster with an instance ID, owner, outcomes, pipeline and agents.")
    owner, outcomes, pipeline, agents = (roster[key] for key in ("owner", "outcomes", "pipeline", "agents"))
    _require(_object(owner, ("id", "name")) and _slug(owner["id"]) and _words(owner["name"]), "Name the owner.")
    _body(owner["name"])
    _require(isinstance(outcomes, list) and outcomes and isinstance(agents, list),
             "Give an outcome list and an agent list.")
    outcome_ids = set()
    for outcome in outcomes:
        _require(_object(outcome, ("id", "title"), ("purpose", "kind", "coordinator"))
                 and _slug(outcome["id"]) and outcome["id"] not in outcome_ids
                 and _words(outcome["title"]) and outcome.get("kind", "keep") in ("reach", "keep"),
                 "Use distinct outcome IDs with titles and a valid kind.")
        _body(outcome["title"])
        _body(outcome.get("purpose", ""))
        outcome_ids.add(outcome["id"])
    _require(_object(pipeline, ("outcome",), ("title", "unit_one", "unit_many", "sized", "ships_in_releases"))
             and isinstance(pipeline["outcome"], str) and pipeline["outcome"] in outcome_ids,
             "Choose a roster outcome for the pipeline.")
    for key, limit in (("title", 200), ("unit_one", 64), ("unit_many", 64)):
        _require(key not in pipeline or (_words(pipeline[key]) and len(pipeline[key].encode("utf-8")) <= limit),
                 "Invalid pipeline " + key)
    for key in ("sized", "ships_in_releases"):
        _require(key not in pipeline or type(pipeline[key]) is bool, "Invalid pipeline " + key)
    team, names = {}, {name_key(_name(owner["name"]))}
    for raw in agents:
        identity, agent = _agent(raw, outcome_ids)
        key = name_key(agent["name"])
        _require(key not in names and identity not in team and identity != owner["id"],
                 "The owner and agents must have distinct names and IDs.")
        names.add(key)
        team[identity] = agent
    counts = Counter(outcome for agent in team.values() for outcome in agent["outcomes"])
    _require(all(count < LIMITS["workspace_members"] for count in counts.values()),
             "An outcome's team must fit Core's workspace member limit with the owner included.")
    for outcome in outcomes:
        coordinator = outcome.get("coordinator")
        _require(coordinator is None or (isinstance(coordinator, str) and coordinator in team
                 and outcome["id"] in team[coordinator]["outcomes"]),
                 "An outcome's coordinator must be an agent on its team.")
    return team


def _host(agents, executable, templates):
    homes = {}
    for template in templates:
        name, separator, home = template.partition("=")
        _require(separator and _slug(name) and name not in homes, "Use distinct template names as NAME=/absolute/home.")
        homes[name] = home
    selected = dict.fromkeys(agent["template"] for agent in agents.values() if agent["harness"] == "codex")
    _require(selected.keys() <= homes.keys() and (not selected or executable), "Supply an installed Codex executable and each selected template.")
    if not selected:
        return None, {}
    try:
        executable = broker_routes._codex_executable(executable)
        broker_routes._executable(str(CHECKOUT / "bin/aim-next"))
        for name in selected:
            home = broker_routes.hosted_home(broker_routes._path(homes[name]))
            info = os.lstat(home)
            _require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077,
                     "Each hosted template needs a private Codex home owned by the operator.")
    except (broker_routes.BrokerConfigError, OSError):
        raise Refusal("INVALID_ROSTER", "Use an explicit trusted Codex executable and existing private homes.") from None
    return executable, {name: homes[name] for name in selected}


def _write(path, value):
    payload = (json.dumps(value, indent=2, ensure_ascii=True) + "\n").encode("utf-8")
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "wb") as stream:
        stream.write(payload)
        stream.flush()
        os.fsync(stream.fileno())
    _sync_directory(path.parent)


def _core(store, owner, target, kind, args, **expected):
    # Preparation uses a single exclusive destination. These IDs and the
    # saved plan identify the exact acts even if the operator loses a reply.
    selection = json.dumps([target, args], sort_keys=True, separators=(",", ":")).encode("ascii")
    identity = hashlib.sha256(selection).hexdigest()
    expected["authority"] = {key: store.binding[key] for key in ("authority_id", "authority_epoch")}
    request = dict(v=1, instance_id=store.instance_id, operation_id=f"bootstrap-{kind}-{identity}",
                   kind=kind, target=target, args=args, expected=expected)
    receipt = store.command(owner, request)
    if receipt["status"] != "committed":
        error = receipt.get("error", {})
        raise Refusal(error.get("code", "BOOTSTRAP_UNCONFIRMED"),
                      "Bootstrap stopped at operation %s. Preserve the destination for inspection." % request["operation_id"])
    return receipt["result"]


def _seed(store, roster, team):
    owner = roster["owner"]["id"]
    versions = {}
    for outcome in roster["outcomes"]:
        fields = {key: value for key, value in outcome.items() if key != "coordinator"}
        created = _core(store, owner, {}, "workspace.create", fields, workspace_revision=0)
        versions[outcome["id"]] = created["workspace"]["version"]
    pipeline = dict(roster["pipeline"], enabled=True)
    outcome = pipeline.pop("outcome")
    _core(store, owner, {"workspace_id": outcome}, "pipeline.configure", pipeline, pipeline_revision=0)
    for identity, agent in team.items():
        first, *other = agent["outcomes"]
        invited = _core(store, owner, {"workspace_id": first}, "workspace.agent_invite",
                        {key: agent[key] for key in ("name", "harness")}, workspace_revision=versions[first])
        if invited["agent"]["id"] != identity:
            raise Refusal("BOOTSTRAP_UNCONFIRMED", "The invitation returned a different identity. Preserve the destination.")
        versions[first] = invited["version"]
        for outcome in other:
            added = _core(store, owner, {"workspace_id": outcome}, "workspace.member_set",
                          {"actor_id": identity, "present": True}, workspace_revision=versions[outcome])
            versions[outcome] = added["version"]
        target = {"actor_id": identity}
        _core(store, owner, target, "agent_roles.set", {"roles": agent["roles"]}, role_revision=0)
        if agent["prompt"]:
            _core(store, owner, target, "agent_prompt.save", {"body": agent["prompt"]}, prompt_revision=0)
        if agent.get("color") is not None:
            _core(store, owner, target, "color.set", {"color": agent["color"]}, color_revision=0)
    for outcome in roster["outcomes"]:
        if outcome.get("coordinator"):
            _core(store, owner, {"workspace_id": outcome["id"]}, "workspace.coordinator_set",
                  {"actor_id": outcome["coordinator"]}, workspace_revision=versions[outcome["id"]])


def _prepare_sqlite(build, roster, destination, origin, executable, templates):
    if build is None and sqlite_runtime.BINARY is None:
        return  # Unmanaged, DELETE only.
    try:
        from tools import sqlite_build

        if build is not None:
            sqlite_runtime.check_abi()
            sqlite_runtime.check_binary(build / sqlite_runtime.FILENAME)
        if sqlite_runtime.BINARY is None:
            sqlite_build.publish(CHECKOUT.parent, sqlite_runtime.DIRECTORY, output=build)
            # This interpreter has already loaded system SQLite. Restart before
            # any account probe, destination creation or database operation.
            argv = [sys.executable, "-IB", str(CHECKOUT / "bin/aim-next-admin"), "bootstrap",
                    "--sqlite-build", str(build), "--roster", str(roster),
                    "--destination", str(destination), "--origin", origin]
            if executable:
                argv.extend(["--codex-executable", str(executable)])
            for template in templates:
                argv.extend(["--template", template])
            os.execv(sys.executable, argv)
        sqlite_build.verify(CHECKOUT)
    except (ImportError, OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
        raise Refusal("SQLITE_UNSUPPORTED", f"Cannot prepare the managed SQLite runtime: {error}") from error


def bootstrap(roster_path, destination, origin, executable, templates, *, sqlite_build_dir=None):
    roster = _read_roster(roster_path)
    try:
        # JSON permits escaped lone surrogates, which are not valid Core writing.
        json.dumps(roster, ensure_ascii=False).encode("utf-8")
        team = _plan(roster)
    except UnicodeError:
        raise Refusal("INVALID_ROSTER", "Roster writing must be valid UTF-8.") from None
    configured_rp(origin)
    executable, homes = _host(team, executable, templates)
    destination = Path(destination)
    _require(destination.is_absolute() and destination.resolve() == destination,
             "Choose a new canonical absolute destination.")
    if os.path.lexists(destination):
        raise Refusal("BOOTSTRAP_DESTINATION_OCCUPIED", "The destination already exists and was preserved.")
    _prepare_sqlite(sqlite_build_dir, roster_path, destination, origin, executable, templates)
    # Several templates and agents may share one home. Probe that account once
    # before the destination or any threads exist, and check again at provision.
    checked = set()
    for template, home in homes.items():
        if home in checked:
            continue
        try:
            codex_host.preflight_provision_account(executable, home)
        except codex_host.ProvisionError as error:
            raise Refusal("BOOTSTRAP_HOST_REFUSED",
                          "Codex template %s failed its account check (%s)." % (template, error.reason)) from None
        checked.add(home)
    try:
        destination.mkdir(mode=0o700)
    except FileExistsError:
        raise Refusal("BOOTSTRAP_DESTINATION_OCCUPIED", "The destination already exists and was preserved.") from None
    _sync_directory(destination.parent)
    if sqlite_runtime.BINARY is not None:
        from tools import sqlite_build

        runners = destination / "runner-sources"
        runners.mkdir(mode=0o700)
        try:
            sqlite_build.publish(runners, sqlite_runtime.DIRECTORY, output=sqlite_runtime.BINARY.parent)
        except (RuntimeError, ValueError) as error:
            raise Refusal("SQLITE_UNSUPPORTED", f"Cannot stage SQLite for runner snapshots: {error}") from error
    db = destination / "data.sqlite3"
    authority = destination / "authority.json"
    owner_profile = destination / "owner.profile.json"
    setup = destination / "owner-setup.json"
    runner_id, instance, owner = "hosted-runner", roster["instance_id"], roster["owner"]["id"]
    _write(destination / "roster.json", roster)
    _write(destination / "bootstrap-plan.json", dict(instance_id=instance, owner=owner, origin=origin,
           runner_id=runner_id, codex_executable=executable, homes=homes, agents=list(team)))
    binding = initialize(db, instance, [dict(roster["owner"], kind="human")], authority_path=authority)["binding"]
    write_profile(owner_profile, db, instance, owner, binding=binding)
    store = load_profile(owner_profile).store()
    _seed(store, roster, team)

    routes, seats, provisioned = {}, {}, []
    seats_root = destination / "seats"
    seats_root.mkdir(mode=0o700)
    for identity, agent in team.items():
        seat = seats_root / identity
        seat.mkdir(mode=0o700)
        profile = seat / (identity + ".profile.json")
        write_profile(profile, db, instance, identity, binding=binding)
        seats[identity] = {"profile": str(profile), "harness": agent["harness"]}
        if agent["harness"] != "codex":
            continue
        work = seat / "work"
        work.mkdir(mode=0o700)
        route = seat / "route.json"
        try:
            started = codex_host.provision(
                runner_profile=owner_profile, runner_id=runner_id, actor_profile=profile,
                codex_executable=executable, codex_home=homes[agent["template"]],
                cli=str(CHECKOUT / "bin/aim-next"), cwd=str(work), model=agent.get("model"),
                reasoning_effort=agent.get("effort"), config_path=route, owner_id=owner,
            )
        except (codex_host.ProvisionError, broker_routes.BrokerConfigError) as error:
            failure = {"agent": identity, "reason": getattr(error, "reason", None) or getattr(error, "code", None)}
            failure["provisioned"] = provisioned
            if getattr(error, "thread_id", None):
                failure["orphan_thread_id"] = error.thread_id
            _write(destination / "provision-refusal.json", failure)
            raise Refusal("BOOTSTRAP_HOST_REFUSED",
                          "Hosted provisioning stopped for %s. Inspect provision-refusal.json in the preserved destination." % identity) from None
        provisioned.append({key: started[key] for key in ("actor_id", "thread_id", "config")})
        routes[identity] = str(route)
    route_map = destination / "routes.json"
    _write(route_map, {"v": 1, "routes": routes})
    _write(setup, store.make_passkey_setup_link(owner, owner, origin))
    result = {"instance_id": instance, "owner_profile": str(owner_profile), "owner_setup": str(setup),
              "runner_id": runner_id, "routes": str(route_map), "agents": seats, "pipeline": roster["pipeline"]["outcome"]}
    _write(destination / "bootstrap.json", result)
    return result
