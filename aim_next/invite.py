from __future__ import annotations

"""Inviting an agent to an outcome from its page (item 324, docs/agents.md "Inviting an agent").

Core takes the invitation as one act, workspace.agent_invite: it registers the
agent and adds it to the outcome's team, and only the outcome's owner or its
coordinator may take it. The adapter that took the request (the web server)
then writes the agent's sign-in file beside its own profile, with private
permissions, and hands back the prompt to copy into the agent. The file is
written only after Core has recorded the act, so a refused invitation leaves
no file; a sign-in that could not be written is written by sending the same
request again, which Core answers with its recorded receipt.

Item 525: the page keeps a request only while it is open, so after a reload, or
on another device, the same name is typed again as a new request. Core
remembers who invited each agent into which outcome (agent_invitations), and
gives the agent back to the person who invited it, in the same outcome, while it
is still on the team: nothing is registered or added again, and the adapter
writes its sign-in file if it is missing or was cut short."""

import hashlib
from itertools import count
import json
import os
from pathlib import Path
import re
import stat
import unicodedata

from .contract import LIMITS, Refusal, organises, _body, _identifier, _revision
from .agent_roles import AGENT_ROLES
from .delivery import _now_ms
from .retirement_undo import FINALIZED_AGENT


# The programs an invited agent runs in, as the page names them.
HARNESSES = {"codex": "Codex", "claude-code": "Claude Code", "carbon": "Carbon"}
NAME_MAX = 60
ID_MAX = 40
CODE_ROOT = Path(__file__).resolve().parents[1]
KIND = "workspace.agent_invite"
# Who invited each agent into which outcome (version 43), so the same person typing the same name there again gets that
# agent back. Stepping back is refused once anyone has been invited, since version 42 cannot say who invited them.
INVITATIONS_SCHEMA = [
    "CREATE TABLE agent_invitations (agent_id TEXT PRIMARY KEY REFERENCES actors(id), "
    "workspace_id TEXT NOT NULL REFERENCES workspaces(id), inviter_id TEXT NOT NULL REFERENCES actors(id))",
]
INVITATIONS_DOWN = ["DROP TABLE agent_invitations"]
INVITATIONS_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM agent_invitations)"


def _invitations_backfill(db):
    """Agents invited from the page before version 43 (item 324, live in release 81) have their committed receipts among
    the operations: each says who invited which agent, as registered, into which outcome. A refusal registered no one."""
    for inviter, outcome in db.execute("SELECT actor_id,outcome FROM operations WHERE kind=? ORDER BY rowid", (KIND,)).fetchall():
        receipt = json.loads(outcome)
        if receipt["status"] == "committed":
            db.execute("INSERT INTO agent_invitations VALUES (?,?,?)",
                       (receipt["result"]["agent"]["id"], receipt["result"]["workspace_id"], inviter))


INVITATIONS_BACKFILL = [_invitations_backfill]


# Latin letters Unicode leaves whole that are written with letters of their own, by their Unicode names.
SPELLED = {"SHARP S": "ss", "THORN": "th", "ETH": "d", "ENG": "ng", "SCHWA": "e", "EZH": "z", "ESH": "sh", "GAMMA": "g",
           "KRA": "q", "YOGH": "gh", "WYNN": "w"}
# The rest are named as a letter with a mark: "LATIN SMALL LETTER O WITH STROKE" is o, "LATIN CAPITAL LIGATURE OE" is oe.
LATIN = re.compile(r"LATIN (?:SMALL |CAPITAL )?(?:LETTER|LIGATURE) (?:SMALL CAPITAL |DOTLESS |TURNED |REVERSED |OPEN |AFRICAN )?"
                   r"(.+?)(?: WITH .*| DIGRAPH)?")


def agent_id(name):
    """The ID an agent is known and addressed by, from its name: its Latin letters and digits, lower case, in words
    joined by hyphens. Accents are taken off (ë is e, ç is c), and a letter Unicode leaves whole is written as the letters it
    stands for (ø is o, ł is l, æ is ae, þ is th, ß is ss). An ID longer than ID_MAX keeps its start and ends with eight
    characters of a digest of the whole, so names that differ only past the cut get IDs of their own."""
    whole = "-".join(re.findall(r"[a-z0-9]+", "".join(_spelled(c) for c in _unaccented(name))))
    if len(whole) <= ID_MAX:
        return whole
    return "%s-%s" % (whole[:ID_MAX - 9].rstrip("-"), hashlib.sha256(whole.encode("ascii")).hexdigest()[:8])


def _unaccented(text):
    """text in compatibility form (NFKD) without its combining marks: Zoë is Zoe, Ça is Ca, ﬁ is fi."""
    return "".join(c for c in unicodedata.normalize("NFKD", text) if not unicodedata.combining(c))


def _spelled(c):
    """c in ASCII, lower case: a Latin letter as the letters it stands for; anything else not ASCII is a space."""
    if c.isascii():
        return c.lower()
    latin = LATIN.fullmatch(unicodedata.name(c, ""))
    letter = latin.group(1) if latin else ""
    return SPELLED.get(letter) or (letter.lower() if re.fullmatch(r"[A-Z]{1,2}", letter) else " ")


def _name(value):
    return " ".join(_body(value).split())


def name_key(name):
    return unicodedata.normalize('NFC', name.casefold())


def _holders(db, name, agent):
    """Current name holders and any conflicting canonical ID for a new display name."""
    key = name_key(name)
    if agent is not None and db.execute('SELECT 1 FROM actors a WHERE actor_name_key(a.name)=? AND ' + FINALIZED_AGENT +
                                        ' LIMIT 1', (key,)).fetchone():
        # Reusing a historical display name uses a suffix even if an actor
        # with a different display name now holds the canonical base ID.
        agent = None
    return db.execute("SELECT a.id,a.name,a.enabled FROM actors a WHERE a.id=? OR (actor_name_key(a.name)=? "
                      "AND NOT " + FINALIZED_AGENT + ") ORDER BY actor_name_key(a.name)=? DESC, a.id",
                      (agent, key, key)).fetchall()


def _allocate_agent_id(db, name, base):
    """Allocate the next vacant ID while keeping every historical identity reserved."""
    if not db.execute('SELECT 1 FROM actors WHERE id=? OR actor_name_key(name)=? LIMIT 1', (base, name_key(name))).fetchone():
        return base
    for number in count(2):
        candidate = f'{base}-{number}'
        if not db.execute('SELECT 1 FROM actors WHERE id=?', (candidate,)).fetchone():
            return candidate


def _free(db, name):
    """The first of "NAME 2", "NAME 3", ... that is free, for the refusal to suggest."""
    for number in range(2, 100):
        candidate = "%s %d" % (name[:NAME_MAX - 3], number)
        if not _holders(db, candidate, agent_id(candidate)):
            return candidate
    return None


def _given_back(db, workspace, actor, name):
    """The agent this actor's own invitation put on this outcome's team under this name, found through its invitation
    whatever rule made its ID (item 324's made Søren s-ren), while it is enabled, on the team and the one with the name."""
    holders = _holders(db, name, None)
    if len(holders) != 1 or not holders[0]["enabled"]:
        return None
    agent = holders[0]["id"]
    invited = db.execute("SELECT 1 FROM agent_invitations WHERE agent_id=? AND workspace_id=? AND inviter_id=?",
                         (agent, workspace, actor)).fetchone()
    member = db.execute("SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?", (workspace, agent)).fetchone()
    return holders[0] if invited and member else None


class Invites:
    def _command_workspace_agent_invite(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if (set(target) != {"workspace_id"} or not {"name", "harness"} <= set(args) or set(args) - {"name", "harness", "setup"}
                or not isinstance(args["name"], str)
                or args["harness"] not in HARNESSES):
            raise Refusal("INVALID_ARGUMENT", "Name one outcome, the agent's name, and codex, claude-code, or carbon")
        setup = {}
        if 'setup' in args:
            detail = args['setup']
            if not isinstance(detail, dict) or set(detail) != {'roles', 'prompt'} or not isinstance(detail['roles'], list):
                raise Refusal('INVALID_ARGUMENT', 'Give the setup roles and prompt')
            roles, writing = detail['roles'], _body(detail['prompt'])
            if (len(roles) > len(AGENT_ROLES) or any(not isinstance(role, str) or role not in AGENT_ROLES for role in roles)
                    or len(set(roles)) != len(roles) or len(writing.encode('utf-8')) > 16 * 1024 or '\0' in writing):
                raise Refusal('INVALID_ARGUMENT', 'Choose the named setup roles and use a prompt up to 16 KiB')
            setup = {'setup': {'roles': roles, 'prompt': writing}}
        workspace = db.execute("SELECT * FROM workspaces WHERE id=?", (_identifier(target["workspace_id"], "workspace_id"),)).fetchone()
        # Core decides who may invite, whatever the page showed: the outcome's owner or its coordinator.
        if workspace is None or not organises(workspace, actor):
            raise Refusal("FORBIDDEN", "Only the outcome's owner or its coordinator can invite an agent to it.")
        _revision(envelope["expected"], "workspace_revision", workspace["version"])
        name = _name(args["name"])
        if not name:
            raise Refusal("NAME_REQUIRED", "Give the agent a name.")
        if len(name) > NAME_MAX:
            raise Refusal("NAME_TOO_LONG", "An agent's name is at most %d characters." % NAME_MAX)
        agent = agent_id(name)
        if not agent:
            raise Refusal("NAME_UNUSABLE", "An agent's name needs a letter from a to z or a digit, for the name people address it by.")
        given = _given_back(db, workspace["id"], actor, name) if not setup else None
        if given is not None:
            # The same invitation asked again as a new request: its agent, as recorded, and nothing changes.
            return {"workspace_id": workspace["id"], "title": workspace["title"], "version": workspace["version"],
                    "harness": args["harness"], "agent": {"id": given["id"], "name": given["name"], "kind": "agent"}, **setup}, []
        holders = _holders(db, name, agent)
        if holders:
            other = _free(db, name)
            raise Refusal("NAME_TAKEN", "There is already someone called %s here. Choose another name%s." % (
                holders[0]["name"], ", such as %s" % other if other else ""))
        agent = _allocate_agent_id(db, name, agent)
        members = db.execute("SELECT count(*) FROM workspace_members WHERE workspace_id=?", (workspace["id"],)).fetchone()[0]
        if members + self._retirement_reservations(db, workspace['id'], team=True) >= LIMITS["workspace_members"]:
            raise Refusal("TOO_MANY_WORKSPACE_MEMBERS", "This outcome's team is full: it has %d members, its owner included." % LIMITS["workspace_members"])
        db.execute("INSERT INTO actors(id,kind,name) VALUES (?,?,?)", (agent, "agent", name))
        db.execute("INSERT INTO workspace_members VALUES (?,?)", (workspace["id"], agent))
        db.execute("INSERT INTO agent_invitations VALUES (?,?,?)", (agent, workspace["id"], actor))
        version = workspace["version"] + 1
        db.execute("UPDATE workspaces SET version=? WHERE id=?", (version, workspace["id"]))
        # The conversation's people follow the team (standing_conversation.py).
        self._sync_participants(db, workspace["id"])
        self._outcome_change(db, workspace["id"], version)
        self._change(db, "actor", agent, "workspace", workspace["id"], version)
        return {"workspace_id": workspace["id"], "title": workspace["title"], "version": version, "harness": args["harness"],
                "agent": {"id": agent, "name": name, "kind": "agent"}, **setup}, [
            {"kind": "workspace", "id": workspace["id"], "version": version}]

    def _command_agent_invitation_sign_in(self, db, actor, envelope):
        if envelope['target'] or envelope['args']:
            raise Refusal('INVALID_ARGUMENT', 'Sign in as the invited agent')
        invitation = db.execute(
            'SELECT i.workspace_id FROM agent_invitations i '
            'JOIN workspace_members m ON m.workspace_id=i.workspace_id AND m.actor_id=i.agent_id '
            'WHERE i.agent_id=? AND NOT EXISTS (SELECT 1 FROM hosted_seats s WHERE s.agent_id=i.agent_id)', (actor,)).fetchone()
        if invitation is None:
            raise Refusal('FORBIDDEN', 'Sign in with the Mac invitation for this agent')
        key = 'agent-invitation-sign-in:' + actor
        prior = db.execute('SELECT value FROM metadata WHERE key=?', (key,)).fetchone()
        signed_in_ms = int(prior['value']) if prior else _now_ms()
        if prior is None:
            db.execute('INSERT INTO metadata(key,value) VALUES (?,?)', (key, str(signed_in_ms)))
            self._change(db, 'workspace', invitation['workspace_id'], 'agent_invitation', actor, 1)
        return {'actor_id': actor, 'signed_in_ms': signed_in_ms}, []

    def _view_agent_invitation(self, db, actor, args):
        workspace_id = self._workspace(db, actor, args.get('workspace_id'))['id']
        agent = _identifier(args.get('actor_id'), 'actor_id')
        row = db.execute(
            'SELECT m.value FROM agent_invitations i LEFT JOIN metadata m ON m.key=?||i.agent_id '
            'WHERE i.agent_id=? AND i.workspace_id=? AND i.inviter_id=?',
            ('agent-invitation-sign-in:', agent, workspace_id, actor)).fetchone()
        if row is None:
            raise Refusal('FORBIDDEN', 'No readable invitation for this agent')
        return {'instance_id': self.instance_id, 'workspace_id': workspace_id, 'actor_id': agent,
                'signed_in_ms': int(row['value']) if row['value'] is not None else None}

    def invitation_place(self, actor, envelope):
        """The ID of the agent this request would answer with, read before Core is asked to take it: the agent a
        recorded receipt of this same request names, else the one its inviter is given back, else the allocated ID."""
        place = self._execute_command(actor, envelope, preflight=self._invitation_place)
        if isinstance(place, str):
            return place
        if place.get("status") == "committed" and place.get("kind") == KIND:
            return place["result"]["agent"]["id"]
        # A request Core would refuse is checked at its name's own place, as it always was.
        args = envelope.get("args") if isinstance(envelope, dict) else None
        name = args.get("name") if isinstance(args, dict) else None
        return agent_id(" ".join(name.split())) if isinstance(name, str) else ""

    def _invitation_place(self, db, actor, envelope):
        name = _name(envelope["args"].get("name"))
        workspace = _identifier(envelope["target"].get("workspace_id"), "workspace_id")
        given = _given_back(db, workspace, actor, name) if "setup" not in envelope["args"] else None
        if given is not None:
            return given['id']
        base = agent_id(name)
        return _allocate_agent_id(db, name, base) if base and not _holders(db, name, base) else base


def sign_in_path(folder, agent):
    return Path(folder) / ("%s.profile.json" % agent)


MINE, CUT_SHORT, OTHER = "mine", "cut short", "other"


def _held(path, store, agent):
    """What is at path: None when nothing is there; MINE when it is agent's sign-in file in this instance; CUT_SHORT when
    it holds the beginning of exactly that file, or nothing, as a write cut short leaves it (a full disk after the
    file was created); OTHER for anything else, which is someone else's and is never written over."""
    from .profile import ProfileError, profile_bytes, read_binding
    if not path.exists() and not path.is_symlink():
        return None
    try:
        held = read_binding(path)
    except ProfileError:
        return CUT_SHORT if _begins(path, profile_bytes(store.path, store.instance_id, agent, store.binding)) else OTHER
    return MINE if (held.actor_id, held.db_path, held.instance_id, held.binding) == (agent, store.path, store.instance_id, store.binding) else OTHER


def _begins(path, whole):
    """Whether path is a private regular file of this user's holding fewer bytes than whole, and only its first ones."""
    try:
        fd = os.open(str(path), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError:
        return False
    try:
        # Looked at before it is read: a folder cannot be opened as a file, and a pipe has no beginning to compare.
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            return False
        with os.fdopen(fd, "rb") as source:
            fd = None
            part = source.read(len(whole))
    finally:
        if fd is not None:
            os.close(fd)
    return len(part) < len(whole) and whole.startswith(part)


def _refused(envelope, code, message):
    """An adapter's refusal in the shape of an unrecorded receipt: Core was never asked."""
    return {"instance_id": envelope.get("instance_id"), "operation_id": envelope.get("operation_id"), "kind": KIND,
            "status": "rejected", "recorded": False, "result": None, "affected": [],
            "error": {"code": code, "message": message, "retryable": False}}


def assignment_text(harness):
    """One harness-aware assignment for both the invitation and owner onboarding read."""
    start = {
        "codex": "After reading the guide, use your supported goal capability to establish a persistent goal for this ongoing assignment. "
                 "Check the existing goal first; reuse a matching active one, preserve unrelated goals and user pauses, and do not invent a token budget. "
                 "If that capability is unavailable or conflicts, report the limitation.",
        "claude-code": "This is an ongoing assignment in Claude Code; follow the guide using your shell tool.",
        "carbon": "This is an ongoing assignment in Carbon (Antigravity); follow the guide using `run_command` and reactive background wakeups.",
    }[harness]
    wait = (
        "Use native `watch --once` via `run_command` (`WaitMsBeforeAsync: 500`, `IsDaemon: false`, no `NotificationTimeoutSeconds`); "
        "when it backgrounds, end your turn with no further tool calls — do not poll `manage_task`, set `schedule` timers, or start duplicate watchers; "
        "Carbon wakes you automatically on the next delivery. Follow the guide for recovery."
        if harness == "carbon" else
        "Use native `watch --once`; when it yields, wait on the same running session. Follow the guide for recovery."
    )
    return "\n".join([
        start,
        "Serve as this named Theseus agent: handle authorized deliveries, verify and report results, and return to waiting until the user explicitly ends the assignment. "
        "Reading the guide, starting a watcher, an empty inbox, or finishing one delivery does not finish it.",
        wait,
    ])


def prompt(result, path, database):
    """What to paste into the new agent: who it is, where its sign-in file is, and to read the agent guide first."""
    agent, harness, path = result["agent"], result["harness"], Path(path)
    command = "/usr/bin/python3 -I %s --profile %s" % (CODE_ROOT / "bin" / "aim-next", path)
    # The CLI writes the instance's database and keeps its outbox beside the sign-in file (docs/agent-cli.md).
    room = {
        "codex": "Your sandbox must let that command write in %s and %s; run with that access, or ask for it." % (
            Path(database).parent, path.parent / ("%s.outbox" % agent["id"])),
        "claude-code": "Allow Bash to run that command.",
        "carbon": (
            "The instance database (%s) and your outbox (%s) sit outside the workspace sandbox: "
            "run each `aim-next` call directly with `BypassSandbox: true` as its own standalone `run_command` "
            "(literal binary and profile path, no shell variables, substitutions, or `&&` chains) so prefix approval covers future calls."
        ) % (Path(database).parent, path.parent / ("%s.outbox" % agent["id"])),
    }[harness]
    setup = result.get('setup') or {}
    instructions = []
    if harness == "carbon":
        instructions.append("Also read %s and %s." % (
            CODE_ROOT / "docs" / "VISION.md", CODE_ROOT / "docs" / "seats" / "working-with-tony.md"))
    if setup:
        instructions.append("First confirm your sign-in by running the command above with `sign-in` at the end.")
    if setup.get('roles'):
        instructions.append('Your roles on this outcome are ' + ', '.join(setup['roles']) + '.')
    if setup.get('prompt'):
        instructions.append(setup['prompt'])
    return "\n".join([
        "You are %s, an agent in Theseus, where people and agents work on outcomes together. You run in %s." % (agent["name"], HARNESSES[harness]),
        "Your Theseus ID is %s; people address you as @%s. You are on the team of the outcome “%s”." % (agent["id"], agent["id"], result["title"]),
        "",
        "Your sign-in file is %s. It is private: never print it, copy it or share it." % path,
        "Run Theseus as: %s" % command,
        room,
        "",
        "Before anything else, read the agent guide: %s" % (CODE_ROOT / "docs" / "agent-guide.md"),
        *instructions,
        assignment_text(harness),
    ])


def invite(store, actor, envelope, folder):
    """Take one invitation for actor: Core's act, then, once it is recorded, the agent's sign-in file and its prompt.

    Returns Core's receipt, with sign_in added to a committed one: {written, path, prompt} or {written: False, path,
    message}. A refusal over a missing folder or an occupied file is unrecorded and registers no agent.
    Sending the same request again after a lost answer, or after the file could not be written, writes the
    file Core's recorded receipt names, and nothing else is repeated. A file cut short for this same agent is written
    again; one that is someone else's never is. The same name typed again as a new request, by whoever invited it, in
    the same outcome, gets the same agent back from Core, and its file is written the same way."""
    if not isinstance(envelope, dict):
        envelope = {}
    if folder is None:
        return _refused(envelope, "NO_SIGN_IN_FOLDER", "This server keeps no folder for sign-in files, so it cannot invite an agent.")
    folder = Path(folder)
    checked = False

    def occupied(path):
        return f'A sign-in file named {path.name} already belongs to someone else. Choose another name.'

    def checked_invitation(db, invited_by, request):
        nonlocal checked
        if request['kind'] != KIND:
            raise Refusal('INVALID_ARGUMENT', 'Use an agent invitation', recorded=False)
        result, affected = store._command_workspace_agent_invite(db, invited_by, request)
        agent = result['agent']['id']
        path = sign_in_path(folder, agent)
        # Check the allocated place inside the same writer transaction. A
        # concurrent retirement, Undo or invitation cannot change this ID.
        if _held(path, store, agent) == OTHER:
            raise Refusal('SIGN_IN_TAKEN', occupied(path), recorded=False)
        checked = True
        return result, affected

    receipt = store._execute_command(actor, envelope, effect=checked_invitation)
    if receipt.get("status") != "committed" or receipt.get("kind") != KIND:
        return receipt
    from .profile import ProfileError, write_profile
    result = receipt["result"]
    path = sign_in_path(folder, result["agent"]["id"])
    try:
        held = _held(path, store, result["agent"]["id"])
        if held == OTHER and not checked:
            # Exact receipt replay skipped the writer's allocation check.
            return _refused(envelope, 'SIGN_IN_TAKEN', occupied(path))
        if held == CUT_SHORT:
            # This agent's own file, cut short by a write that failed: it goes, and is written whole.
            path.unlink()
            held = None
        if held is None:
            write_profile(path, store.path, store.instance_id, result["agent"]["id"], binding=store.binding)
    except (ProfileError, OSError):
        # Written at the same moment by the same request sent twice is written.
        pass
    if _held(path, store, result["agent"]["id"]) != MINE:
        return dict(receipt, sign_in={"written": False, "path": str(path), "message": (
            "%s is on the team, but its sign-in file could not be written in %s. Try again: the same invitation "
            "writes it, and nothing else is repeated." % (result["agent"]["name"], folder))})
    return dict(receipt, sign_in={"written": True, "path": str(path), "prompt": prompt(result, path, store.path)})
