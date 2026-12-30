"""Shared fixtures for deploy and pipeline tests."""
from __future__ import annotations

import json
from pathlib import Path
import subprocess

from aim_next import supervisor as runner_supervisor
from aim_next.store import SCHEMA_VERSION
from tools import deploy, release_check


SHA = "c" * 40

POLICY = ".github/check-baseline.json"

HEAD = "b" * 40

def log(*commits):
    """`git log` output as the deploy asks for it: one entry per (subject, its Pipeline trailer values[, its Train-Item
    trailer values]), oldest first; commit n's sha is n + 1 in hex.

    Which lines are trailers is git's to read (tests/test_tools_releases.py runs it)."""
    return "".join("%s\x1f%s\x1f%s\x1f%s\x1e\n" % (("%040x" % (n + 1)), subject, "\x1d".join(values), "\x1d".join(train[0] if train else ()))
                   for n, (subject, values, *train) in enumerate(commits))

SHIPPED = log(("One change", ["88"]))

def release(number, commit, items=(), **more):
    return dict({"release": number, "commit": commit, "previous": None, "deployed_at": "2026-11-06T05:28:35-08:00",
                 "items": list(items), "measurements": None, "source": "backfill", "evidence": None}, **more)

def page(*records):
    """The CLI's --json page; a bare number is a record with no items, the first of them at the live HEAD."""
    records = [record if isinstance(record, dict) else release(record, HEAD if index == 0 else "%040x" % record)
               for index, record in enumerate(records)]
    return json.dumps({"instance_id": "i-1", "items": records, "next_cursor": None}) + "\n"

def summary(commit=SHA, failed=()):
    steps = [{"name": name, "exit": int(name in failed), "passed": name not in failed} for name in release_check.REQUIRED]
    return {"tool": release_check.TOOL, "commit": commit, "tree_unchanged": True, "passed": not failed,
            "required": list(release_check.REQUIRED), "steps": steps}

class FakeHost:
    """Answers the deploy's ps and git calls from a table and records every call; nothing real runs."""

    def __init__(self, config, servers=(111,), runners=(222,), supervisors=(), children=(), dirty="", ff=True, backup=0,
                 merge=0, migrate=0, spelled_as_deployed=False, changed=(),
                 log=SHIPPED, keeps=True, releases=(page(19), 0), cli=0, recorded=0, on_cli=None, logs=None,
                 kept=(), listed=0, at=SHA, line=(HEAD,), others=(), policy=None, policies=None, head=HEAD):
        """runners are bare runners (as started before supervision); children are (pid, parent) runner processes,
        spelled the way the real supervisor starts them (its own interpreter and its checkout's resolved path), or
        exactly as the deploy spells a runner when those are the same."""
        self.spelled_as_deployed = spelled_as_deployed
        # changed: the paths git says differ between the live HEAD and the commit; None when git cannot say. No file
        # names a unit module, and the replay imports no tools module.
        self.changed = changed
        self.config, self.calls = config, []
        self.servers, self.runners = list(servers), list(runners)
        self.supervisors, self.children = list(supervisors), list(children)
        self.dirty, self.ff, self.backup, self.merge, self.migrate = dirty, ff, backup, merge, migrate
        self.log, self.keeps, self.releases, self.cli, self.recorded = log, keeps, releases, cli, recorded
        self.written, self.on_cli = [], on_cli
        # keeps: whether the live code keeps release records, None when git cannot say. git log answers per range
        # (default: self.log), an (output, exit) pair for a range git cannot read. kept: the records
        # tools/pipeline/releases holds at `at`, the commit deployed, listed with exit `listed`. line: the live
        # checkout's history, oldest first; others: commits git knows on another line. Any other commit is one git
        # cannot read (exit 128).
        self.logs, self.kept, self.listed, self.at = logs or {}, list(kept), listed, at
        self.line, self.others = list(line), set(others)
        # policy: the .github/check-baseline.json every commit keeps (item 481): None for none, a JSON object, or
        # "unreadable" for a file git lists but cannot show; policies: {commit: that}, each commit its own, in its place.
        # head: the live checkout's HEAD.
        self.policy, self.policies, self.head = policy, policies, head

    def __call__(self, argv, **kw):
        self.calls.append(argv)
        out, code = "", 0
        if argv[:2] == ["ps", "-axo"]:
            server = " ".join(deploy.server_argv(self.config))
            runner = " ".join(deploy.runner_argv(self.config))
            supervisor = " ".join(deploy.supervisor_argv(self.config))
            out = "".join("%d 1 %s\n" % (pid, server) for pid in self.servers)
            out += "".join("%d 1 %s\n" % (pid, runner) for pid in self.runners)
            out += "".join("%d 1 %s\n" % (pid, supervisor) for pid in self.supervisors)
            child = runner if self.spelled_as_deployed else " ".join(runner_supervisor.child_argv(deploy.runner_argv(self.config)[3:]))
            out += "".join("%d %d %s\n" % (pid, parent, child) for pid, parent in self.children)
            out += "333 1 /usr/bin/python3 -I unrelated\n"
        elif argv[:2] == ["ps", "-o"]:
            out = "Thu Nov  5 15:02:31 2026     process %s" % argv[-1]
        elif argv[0] == "git" and "rev-parse" in argv and argv[-1].endswith("^{tree}"):
            # Item 588: a tree is read by real git, from the live path: a real repository where a case makes one, and
            # no repository at all elsewhere, so git cannot read it there.
            return subprocess.run(argv, capture_output=True, text=True)
        elif argv[0] == "git" and "rev-parse" in argv:
            out = self.head + "\n"
        elif argv[0] == "git" and "diff" in argv:
            out, code = ("\0".join(self.changed) + "\0", 0) if self.changed is not None else ("", 128)
        elif argv[0] == "git" and "grep" in argv:
            code = 1
        elif argv[0] == "git" and "status" in argv:
            out = self.dirty
        elif argv[0] == "git" and "merge-base" in argv and argv[-1] == SHA:
            code = 0 if self.ff else 1
        elif argv[0] == "git" and "merge-base" in argv:
            older, newer = argv[-2:]
            if not {older, newer} <= set(self.line) | self.others:
                code = 128
            else:
                code = 0 if older == newer or (older in self.line and newer in self.line
                                               and self.line.index(older) < self.line.index(newer)) else 1
        elif argv[0] == "git" and "merge" in argv:
            code = self.merge
        elif argv[0] == "git" and "--format=%(trailers:key=Pipeline,valueonly,separator=%x1d)" in argv:
            # Admission's separate trailer-only read; these host cases own no pending pipeline items.
            out = ""
        elif argv[0] == "git" and "log" in argv:
            out = self.logs.get(argv[-1], self.log)
            if isinstance(out, tuple):
                out, code = out
        elif argv[0] == "git" and "ls-tree" in argv and argv[-1] == POLICY:
            out = POLICY + "\n" if self.policy_at(argv[-3]) is not None else ""
        elif argv[0] == "git" and "show" in argv and argv[-1].endswith(":" + POLICY):
            found = self.policy_at(argv[-1][:-len(":" + POLICY)])
            out, code = ("", 128) if found in ("unreadable", None) else (json.dumps(found), 0)
        elif argv[0] == "git" and "ls-tree" in argv and argv[-1] == "aim_next/releases.py":
            out, code = ("aim_next/releases.py\n" if self.keeps else "", 0) if self.keeps is not None else ("", 128)
        elif argv[0] == "git" and "ls-tree" in argv:
            out = "".join("tools/pipeline/releases/release-%s.json\n" % record["release"] for record in self.kept)
            code = self.listed
        elif argv[0] == "git" and "show" in argv:
            out = json.dumps([record for record in self.kept
                              if argv[-1] == "%s:tools/pipeline/releases/release-%s.json" % (self.at, record["release"])][0])
        elif "releases" in argv:
            out, code = self.releases
        elif "record-release" in argv:
            # What the admin verb was handed, read while the file is there.
            self.written.append(json.loads(Path(argv[argv.index("--record") + 1]).read_text()))
            out, code = ('{"ok":true}\n', 0) if self.recorded == 0 else ('{"ok":false,"error":{"code":"RELEASE_EXISTS"}}\n', 2)
        elif "-c" in argv and 'online_backup_unavailable' in argv[-1]:
            out = json.dumps({'skip': 'online_backup_unavailable'})
        elif "-c" in argv:
            code = self.backup
        elif "migrate" in argv:
            code = self.migrate
            if code == 0:
                out = json.dumps(dict(ok=True, instance_id="i-1", migrated=False,
                                      from_version=SCHEMA_VERSION, schema_version=SCHEMA_VERSION)) + "\n"
        elif "--broker" in argv and argv[-1] == "binding":
            out = json.dumps({"binding": {"instance_id": "i-1"}})
        elif "--broker" in argv and argv[-2:] == ["view", "-"]:
            request = json.loads(kw["input"])
            assert request["view"]["name"] == "pipeline"
            out = json.dumps({"instance_id": "i-1", "workspace_id": "scratch-pipeline", "relevant_versions": {"pipeline": 1},
                "pipeline": {"enabled": True, "ships_in_releases": True}, "pieces": [], "items": [],
                "facts": {"approved_waiting": [], "next_release": None}, "next_cursor": None})
        elif argv[-1] == "binding":
            if self.on_cli:
                self.on_cli()
            out, code = "i-1\n", self.cli
        else:
            raise AssertionError("unexpected command %r" % argv)
        return subprocess.CompletedProcess(argv, code, out, "")

    def ran(self, word):
        return [argv for argv in self.calls if word in argv]

    def policy_at(self, commit):
        return self.policy if self.policies is None else self.policies.get(commit)

UNITS_CHECK = {"check_id": "units", "group_name": "Checks", "position": 1, "name": "Unit checks", "kind": "pass", "source": "release-check:units"}

def counted(python=600, node=300, commit=SHA):
    """A passed summary whose unit steps carry their counts, and its times, as the release check writes them."""
    written = summary(commit)
    for step in written["steps"]:
        tests = {"python-units": python, "node-units": node}.get(step["name"])
        if tests is not None:
            step["counts"] = {"tests": tests, "pass": tests}
    return dict(written, started_at="2026-11-07T05:00:00-08:00", finished_at="2026-11-07T05:20:00-08:00")

class ChecksHost(FakeHost):
    """FakeHost that also answers whether the live code keeps outcome checks, the live CLI's checks read, and record-checks."""

    def __init__(self, config, keeps_checks=True, checks=None, record_checks=0, refuse=(), **more):
        super().__init__(config, **more)
        # keeps_checks: whether the live checkout has aim_next/checks.py, None when git cannot say. checks: the
        # CLI's (stdout, exit) for `checks OUTCOME --live SHA`, as a list answered in turn; record_checks: its exit.
        # refuse: the reporter's writes (start, post, stage-note, enter-stage) Core refuses.
        self.keeps_checks, self.checks, self.record_checks, self.recorded_runs = keeps_checks, list(checks or []), record_checks, []
        self.refuse = set(refuse)

    def __call__(self, argv, **kw):
        if argv[0] == "git" and "ls-tree" in argv and argv[-1] == "aim_next/checks.py":
            self.calls.append(argv)
            out, code = ("aim_next/checks.py\n" if self.keeps_checks else "", 0) if self.keeps_checks is not None else ("", 128)
            return subprocess.CompletedProcess(argv, code, out, "fatal: not a git repository" if code else "")
        if "checks" in argv and "--live" in argv:
            self.calls.append(argv)
            out, code = self.checks.pop(0)
            return subprocess.CompletedProcess(argv, code, out, "" if code == 0 else "Traceback: something broke")
        if "record-checks" in argv:
            self.calls.append(argv)
            self.recorded_runs.append(json.loads(Path(argv[argv.index("--run") + 1]).read_text()))
            return subprocess.CompletedProcess(argv, self.record_checks, "{}\n" if self.record_checks == 0 else "",
                                               "" if self.record_checks == 0 else "NOT_FOUND")
        verb = argv[7] if len(argv) > 7 and argv[3] == str(self.config.live / "bin/aim-next") else None
        if verb in ("start", "post", "stage-note", "enter-stage"):
            self.calls.append(argv)
            if verb in self.refuse:
                return subprocess.CompletedProcess(argv, 2, '{"error":{"code":"STAGE_GATED","message":"no"}}\n', "")
            result = {"start": {"message_id": "m-1", "topic": {"id": "t-fix"}}, "post": {"message_id": "m-2", "topic": {"id": argv[8]}},
                      "stage-note": {"piece_id": argv[8]}, "enter-stage": {"piece_id": argv[8], "stage_id": argv[9], "round": 1}}[verb]
            return subprocess.CompletedProcess(argv, 0, json.dumps({"status": "committed", "result": result}) + "\n", "")
        return super().__call__(argv, **kw)

    def wrote(self, verb):
        """The reporter's writes of one verb, each from its verb on: [verb, args...]."""
        return [argv[7:] for argv in self.calls if len(argv) > 7 and argv[3] == str(self.config.live / "bin/aim-next") and argv[7] == verb]

NATIVE_CHECK = {"check_id": "browser-checks", "group_name": "Checks", "position": 2, "name": "Browser checks", "kind": "pass",
                "source": "release-check:native"}

WAKE_CHECK = {"check_id": "wake-time", "group_name": "Measures", "position": 3, "name": "Wake time", "kind": "measure",
              "source": "release-check:wake-replay", "unit": "s", "better": "lower", "target_value": 10, "tolerance": 0.2, "repeats": 2}

CASE = "a new arrival keeps your place while you write"
