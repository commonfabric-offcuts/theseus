from __future__ import annotations

import contextlib
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import sqlite3
import sys
import tarfile
import threading
import time
from types import SimpleNamespace
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from item_674_runtime import runtime as item674_runtime
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from aim_next import Store, initialize
from aim_next.host_work import owned_scratch_directory
from aim_next import server as server_module
from aim_next.server import create_server, RequestError
from aim_next.stacks import KINDS as STACK_KINDS, current_acts
from fixtures.source_item_757 import native_control as item_757_control


class FreshnessControls:
    """Private stdin controls around the real HTTP adapter and Store callbacks."""
    def __init__(self):
        self.lock = threading.Lock()
        self.local = threading.local()
        self.events = []
        self.holds = {}
        self.faults = []
        self.delay = None
        self.http_commands = 0
        self.http_delivery_acks = 0
        self.http_media_publications = 0
        self.legacy_number = 0
        self.fatal = []
        self.item715_refuse_saves = False
        self.item715_refused_saves = 0

    def record(self, value):
        with self.lock:
            self.events.append(dict(value, index=len(self.events) + 1))

    def event(self, event, name, **extra):
        ticket = getattr(self.local, "ticket", None)
        self.record(dict({"event": event, "at": time.monotonic(), "name": name,
                          "request_id": ticket.number if ticket is not None else None,
                          "read_class": ticket.read_class if ticket is not None else None,
                          "admission_mode": getattr(ticket, "mode", "partitioned") if ticket is not None else None}, **extra))

    def install(self, server, factory):
        if getattr(server, "read_admission", None) is not None:
            admission = server.read_admission
            admission.observer = self.record
            acquire, release = admission.acquire, admission.release

            def observed_acquire(*args, **kwargs):
                ticket = acquire(*args, **kwargs)
                self.local.ticket = ticket
                return ticket

            def observed_release(ticket):
                try:
                    return release(ticket)
                finally:
                    self.local.ticket = None
            admission.acquire, admission.release = observed_acquire, observed_release
        controls = self
        if getattr(server, "read_admission", None) is None:
            # Observation only: retain the original server's acquire/refuse/release
            # path and its default shared2 pool. A header here is a requested hint,
            # not a claim that the old server reserves separate classes.
            class ObservedLegacyHandler(server.RequestHandlerClass):
                def _store_call(self, callback, command=False, **options):
                    if command:
                        return super()._store_call(callback, command=True, **options)
                    values = self.headers.get_all("X-AIM-Read-Class", [])
                    read_class = ("foreground" if not values else values[0]
                                  if len(values) == 1 and values[0] in ("foreground", "background") else "invalid")
                    with controls.lock:
                        controls.legacy_number += 1
                        number = "legacy-%d" % controls.legacy_number
                    controls.local.ticket = SimpleNamespace(number=number, read_class=read_class,
                                                            mode="legacy-observation")
                    controls.event("legacy-read-enter", None)
                    try:
                        return super()._store_call(callback, command=False, **options)
                    finally:
                        controls.event("legacy-read-exit", None)
                        controls.local.ticket = None
            server.RequestHandlerClass = ObservedLegacyHandler

        class ObservedStore:
            def __init__(self):
                self.base = factory()
                self.name = None

            def __getattr__(self, name):
                return getattr(self.base, name)

            def view(self, actor, name, args, **options):
                self.name = "bootstrap" if name == "capabilities" else name
                controls.event("callback-enter", self.name)
                try:
                    controls.wait_delay(self.name)
                    controls.wait_hold(self.name, "callback")
                    fault = controls.take_fault(self.name, args)
                    if fault is not None:
                        controls.event("fault-applied", self.name, status=fault["status"], body=fault["body"])
                        if fault["status"] == 200:
                            return fault["body"]
                        error = fault["body"].get("error", {})
                        raise RequestError(fault["status"], error.get("code", "FIXTURE_FAULT"),
                                           error.get("message", "Injected private fixture read fault"))
                    return self.base.view(actor, name, args, **options)
                finally:
                    controls.event("callback-exit", self.name)

            def command(self, actor, envelope, **options):
                with controls.lock:
                    controls.http_commands += 1
                    controls.http_delivery_acks += int(envelope.get("kind") == "delivery.ack")
                    refuse = controls.item715_refuse_saves and envelope.get("kind") == "draft.save"
                    if refuse:
                        controls.item715_refused_saves += 1
                if refuse:
                    raise RequestError(503, "DATABASE_BUSY", "Item 715 isolated draft-save refusal")
                return self.base.command(actor, envelope, **options)

            def publish_media(self, *args, **kwargs):
                with controls.lock:
                    controls.http_media_publications += 1
                return self.base.publish_media(*args, **kwargs)

            def close(self):
                if self.name is not None:
                    controls.event("close-enter", self.name)
                try:
                    try:
                        if self.name is not None:
                            controls.wait_hold(self.name, "close")
                    finally:
                        close = getattr(self.base, "close", None)
                        if callable(close):
                            close()
                finally:
                    if self.name is not None:
                        controls.event("close-exit", self.name)
        server.store_factory = ObservedStore

    def matches(self, rule, name):
        ticket = getattr(self.local, "ticket", None)
        return (rule["count"] > 0 and rule["name"] == name and
                (rule.get("read_class") is None or
                 (ticket is not None and rule["read_class"] == ticket.read_class)))

    def wait_hold(self, name, phase):
        selected = None
        with self.lock:
            for hold_id, hold in self.holds.items():
                if hold["phase"] == phase and self.matches(hold, name):
                    hold["count"] -= 1
                    selected = (hold_id, hold["release"], hold.get("timeout_ms", 15000) / 1000.0)
                    break
        if selected:
            hold_id, release, timeout = selected
            self.event("hold-enter", name, hold_id=hold_id, phase=phase)
            if not release.wait(timeout):
                with self.lock:
                    self.fatal.append(hold_id)
                self.event("hold-timeout", name, hold_id=hold_id, phase=phase)
                raise AssertionError("Private fixture hold timed out: " + hold_id)
            self.event("hold-exit", name, hold_id=hold_id, phase=phase)

    def take_fault(self, name, args=None):
        with self.lock:
            for rule in self.faults:
                if self.matches(rule, name) and ("source_ref" not in rule or
                        rule["source_ref"] == (args or {}).get("source_ref")) and all(
                            (args or {}).get(key) == value for key, value in rule.get("args_match", {}).items()):
                    rule["count"] -= 1
                    return dict(rule)
        return None

    def wait_delay(self, name):
        with self.lock:
            rule = dict(self.delay) if self.delay else None
        ticket = getattr(self.local, "ticket", None)
        if (rule is None or rule["ms"] == 0 or rule.get("name") not in (None, name) or
                rule.get("read_class") is not None and
                (ticket is None or ticket.read_class != rule["read_class"])):
            return
        self.event("delay-enter", name, delay_ms=rule["ms"])
        time.sleep(rule["ms"] / 1000.0)
        self.event("delay-exit", name, delay_ms=rule["ms"])

    def control(self, request, server):
        method = request["method"]
        if method == "read_delay":
            assert type(request.get("ms")) is int and 0 <= request["ms"] <= 500
            assert request.get("name") is None or isinstance(request["name"], str) and request["name"]
            assert request.get("read_class") in (None, "foreground", "background")
            with self.lock:
                self.delay = {key: request.get(key) for key in ("ms", "name", "read_class")}
                return dict(self.delay)
        if method == "read_hold":
            hold_id = request["hold_id"]  # request.id belongs to stdin correlation.
            assert request["phase"] in ("callback", "close")
            assert request.get("read_class") in (None, "foreground", "background")
            assert type(request.get("count", 1)) is int and request.get("count", 1) > 0
            assert type(request.get("timeout_ms", 15000)) is int and 0 < request.get("timeout_ms", 15000) <= 15000
            with self.lock:
                assert hold_id not in self.holds, "Hold identity is already in use"
                self.holds[hold_id] = dict(request, count=request.get("count", 1), release=threading.Event())
            return {"hold_id": hold_id, "armed": True}
        if method == "read_release":
            with self.lock:
                self.holds[request["hold_id"]]["release"].set()
            return {"hold_id": request["hold_id"], "released": True}
        if method == "read_cancel":
            with self.lock:
                hold = self.holds[request["hold_id"]]
                cancelled = hold["count"]
                assert cancelled > 0, "No unconsumed hold remains to cancel"
                hold["count"] = 0
            # Withdraw future matches only. An active callback still requires
            # its separate read_release; cancellation cannot fake that release.
            self.event("hold-cancel", hold["name"], hold_id=request["hold_id"], cancelled=cancelled)
            return {"hold_id": request["hold_id"], "cancelled": cancelled}
        if method == "read_fault":
            assert request["status"] in (200, 400, 401, 403, 409, 500, 503)
            assert type(request.get("count", 1)) is int and request.get("count", 1) > 0
            body = request["body"]
            if isinstance(body, dict) and "error" in body:
                error = body["error"]
                assert isinstance(error, dict) and isinstance(error.get("code"), str), "Typed fault needs a code"
                error = dict(error)
                error.setdefault("message", "Injected private fixture read refusal")
                error.setdefault("retryable", False)
                assert isinstance(error["message"], str) and type(error["retryable"]) is bool
                body = dict(body, instance_id=body.get("instance_id", server.instance_id), error=error)
            with self.lock:
                self.faults.append(dict(request, body=body, count=request.get("count", 1)))
            return {"armed": True}
        if method == "read_fault_clear":
            # Withdraws every fault not yet taken, so the server answers as itself again.
            with self.lock:
                withdrawn = sum(rule["count"] for rule in self.faults)
                for rule in self.faults:
                    rule["count"] = 0
            return {"withdrawn": withdrawn}
        if method == "admission_events":
            with self.lock:
                events = [dict(e) for e in self.events if e["index"] > request.get("after", 0)]
                next_index = len(self.events)
                fatal = list(self.fatal)
            return {"events": events, "next": next_index, "fatal": fatal,
                    "lanes": server.read_admission.snapshot() if getattr(server, "read_admission", None) else None}
        raise ValueError("Unknown admission control")

    def close(self):
        with self.lock:
            for hold_id, hold in self.holds.items():
                if hold["count"] > 0:
                    self.fatal.append("unconsumed:" + hold_id)
                hold["release"].set()

    def assert_healthy(self):
        with self.lock:
            assert not self.fatal, "Private fixture hold failure: " + ", ".join(self.fatal)


class CommandGate:
    """Every command the HTTP adapter takes through /api/command passes here,
    so a control can read and write drafts while no page's command runs.
    Media publication (/api/media/upload) and the live feed's own writes do
    not pass it; neither writes a draft.

    A page closed while its save was on the way leaves the server handling
    that save after the browser has gone. A control that reads a draft's
    revision and then writes at it (reset_drafts) would lose to that save
    landing in between, and be refused. The authority lock cannot keep it out:
    each Store open, command and view takes the lock shared and drops it on its
    own, so nothing holds it across a request. While a control holds this
    gate, it has waited for the commands under way to finish, and any command
    that comes in waits until the control is done. A save that waited is then
    refused at its old revision only if the control wrote that draft; a save
    to a draft the control left alone (reset_drafts skips an empty one) lands
    after it."""

    def __init__(self):
        self.changed = threading.Condition()
        self.running = 0
        self.held = False

    def command(self, store, actor, envelope, **options):
        with self.changed:
            while self.held:
                self.changed.wait()
            self.running += 1
        try:
            return store.command(actor, envelope, **options)
        finally:
            with self.changed:
                self.running -= 1
                self.changed.notify_all()

    @contextlib.contextmanager
    def hold(self):
        with self.changed:
            assert not self.held, "The command gate is already held"
            self.held = True
        try:
            with self.changed:
                while self.running:
                    self.changed.wait()
            yield
        finally:
            with self.changed:
                self.held = False
                self.changed.notify_all()


class GatedStore:
    """The server's Store for one request, its commands through the gate."""

    def __init__(self, base, gate):
        self.base, self.gate = base, gate

    def __getattr__(self, name):
        return getattr(self.base, name)

    def command(self, actor, envelope, **options):
        return self.gate.command(self.base, actor, envelope, **options)


# Isolated wiring fixture. Actual Store and HTTP; stdin is a private fixture
# control channel, never a product endpoint. EOF shuts down this server only.
def main():
    from fixture_teardown import FixtureCleanup
    observation_path = (sys.argv[sys.argv.index("--teardown-observations") + 1]
                        if "--teardown-observations" in sys.argv else None)
    cleanup = FixtureCleanup(observation_path)
    with cleanup, owned_scratch_directory(prefix="aim-ux-http-") as directory:
        root = Path(directory).resolve()
        path = root / "instance.sqlite3"
        instance, actor = "ux-http-fixture", "fixture-person"
        actors = [{"id": actor, "kind": "human"}]
        freshness = "--freshness" in sys.argv
        if "--images" in sys.argv or freshness:
            actors.append({"id": "fixture-notebook-agent", "kind": "agent"})
            actors.append({"id": "fixture-outside-agent", "kind": "agent"})
            # Agents a topic can wait on, so a waiting list can run long.
            actors.extend({"id": "fixture-%s-agent" % name, "kind": "agent"} for name in ("planning", "reviewing", "writing"))
        if freshness:
            actors.append({"id": "smarter-agent", "kind": "agent"})
        if "--agent-colors" in sys.argv:
            # The team's agents, each with its own color, and one the page
            # colors by its id alone.
            actors.extend({"id": name, "kind": "agent"} for name in ("aim-lead", "aim-ux", "fable", "aim-core", "aim-spec", "warp", "fixture-guest-agent"))
        if "--other-person" in sys.argv:
            # A second person, whose messages are neither the person's own nor an agent's.
            actors.append({"id": "fixture-other-person", "kind": "human"})
        if '--wiki-keeper-fixture' in sys.argv:
            actors.extend({'id': key, 'kind': 'agent', 'name': name}
                          for key, name in [('fixture-keeper-a', 'Avery'), ('fixture-keeper-b', 'Robin')])
        if '--opaque-people-637' in sys.argv:
            actors.extend({'id': 'p-' + digit * 32, 'kind': 'human', 'name': name}
                          for digit, name in [('0', 'Avery'), ('1', 'Cynthia'), ('2', 'Morgan')])
        binding = initialize(path, instance, actors,
                             authority_path=root / "control" / "authority.json")["binding"]

        # The skills and tools this instance knows (docs/skills-and-tools.md): none, until tools_seed
        # writes invented records here; never the checkout's own.
        tool_records = root / "tool-records"

        def store():
            # The runner's own load would put "The Mac is overloaded" above everything the
            # Health page is checked for, so the page reads a calm Mac.
            return Store(path, instance, expected_binding=dict(binding), machine=lambda: {"load": [0.5, 0.5, 0.5], "cpus": 8}, tools=tool_records)

        def command(kind, operation, args, target=None, expected=None, sender=None, refusable=False):
            envelope = {"v": 1, "instance_id": instance, "kind": kind,
                        "operation_id": operation, "target": target or {},
                        "expected": dict(expected or {}, authority={
                            key: binding[key] for key in ("authority_id", "authority_epoch")}),
                        "args": args}
            answer = store().command(sender or actor, envelope)
            assert refusable or answer["status"] == "committed", answer
            return answer

        command("workspace.create", "fixture-workspace", {
            "id": "w1", "title": "Isolated wiring", "team": []})
        media = []
        if "--media" in sys.argv:
            inputs = [
                ("passive.png", "image/png", (Path(__file__).parent / "media" / "screen.png").read_bytes()),
                ("document.html", "text/html", b"<!doctype html><title>Fixture HTML</title><p id='fixture-marker'>Download HTML marker</p>"),
                ("document.svg", "image/svg+xml", b"<svg xmlns='http://www.w3.org/2000/svg'><title>Fixture SVG</title><text id='fixture-marker' x='10' y='20'>Download SVG marker</text></svg>"),
            ]
            for number, (name, content_type, data) in enumerate(inputs):
                media_id, publish_id = "fixture-media-%d" % number, "fixture-publish-%d" % number
                command("media.begin", "fixture-media-begin-%d" % number, {
                    "name": name, "content_type": content_type, "size_bytes": len(data),
                    "sha256": hashlib.sha256(data).hexdigest(), "publish_operation_id": publish_id,
                }, {"media_id": media_id}, {"media_revision": 0})
                envelope = {"v": 1, "instance_id": instance, "kind": "media.publish", "operation_id": publish_id,
                            "target": {"media_id": media_id}, "args": {}, "expected": {"media_revision": 1,
                            "authority": {key: binding[key] for key in ("authority_id", "authority_epoch")}}}
                assert store().publish_media(actor, envelope, io.BytesIO(data))["status"] == "committed"
                media.append({"id": media_id, "name": name, "content_type": content_type,
                              "sha256": hashlib.sha256(data).hexdigest()})
        sources = []
        # Source 1 has one passage longer than any line the Reader draws, a few
        # lines down, so a passage that wraps is there to measure at every
        # width. The Reader grows with the window (item 400), and passages all
        # of one length can fill its lines whole, as at 72rem in a 1440 window.
        # Its words name none of the Reader's controls, which a Select All
        # check finds nowhere in the message.
        wrapping = ("Source 1 long passage runs on as one sentence past the end of any line it is drawn on, "
                    "stacked or side by side, at every window width, so that a passage that wraps onto a "
                    "second line is always there near the top to light, select and measure. ")
        for number in range(2):
            draft, generation = "seed-draft-%d" % number, "seed-generation-%d" % number
            source = ({"kind": "new_topic", "id": "fixture-opening", "workspace_id": "w1"}
                      if number == 0 else sources[0])
            passage = "Source %d exact passage. " % number
            args = {"source_ref": source, "topic_id": "t1", "generation": generation,
                    "body": passage * 100 if number == 0 else passage * 30 + wrapping + passage * 69}
            if media and number == 0:
                args["attachments"] = [{"id": item["id"]} for item in media]
            if number == 0:
                args["opening"] = {"workspace_id": "w1", "title": "Read here", "participants": []}
            command("draft.save", "seed-save-%d" % number, args,
                    {"draft_id": draft}, {"draft_revision": 0})
            command("submission.prepare", "seed-prepare-%d" % number,
                    {"draft_id": draft, "submission_id": "seed-submission-%d" % number,
                     "send_operation_id": "seed-send-%d" % number},
                    {"topic_id": "t1"}, {"draft_revision": 1})
            result = command("topic.create_and_send" if number == 0 else "message.send",
                             "seed-send-%d" % number,
                             {"submission_id": "seed-submission-%d" % number}, {"topic_id": "t1"})
            sources.append({"kind": "message", "id": result["result"]["message_id"]})

        if "--images" in sys.argv or freshness:
            topic_revision = store().view(actor, "topic", {"topic_id": "t1"})["topic"]["version"]
            command("participation.set", "fixture-notebook-participant", {"actor_id": "fixture-notebook-agent", "present": True}, {"topic_id": "t1"}, {"topic_revision": topic_revision})
            command("memory.create", "fixture-notebook", {"title": "Image Notebook", "body": "Notebook passage to quote.", "attachments": [], "references": []},
                    {"item_id": "fixture-notebook", "owner_scope": {"kind": "topic", "id": "t1"}}, {"item_revision": 0}, sender="fixture-notebook-agent")
        max_reads = 1 if "--legacy-read-admission" in sys.argv else 2
        # The server's own event lines (a runner gone, a lease that lapsed) are
        # kept for the checks to read, so stderr carries only what went wrong.
        server_events = []
        server_module._stderr = server_events.append
        controls = FreshnessControls() if freshness else None
        # One for the instance, kept across a server restart.
        gate = CommandGate()

        # Where an invited agent's sign-in file is written, as beside the server's own profile (docs/agents.md).
        sign_in = root / "sign-in"
        sign_in.mkdir(mode=0o700)

        def tools_seed(request):
            """Invented skills and tools (docs/skills-and-tools.md): "Kite club" (kites), with the fixture agent on
            its team and two open topics, homes Spool winder (a tool whose check passed, and one version that went
            back) and Knot guide (a skill with no check); w1 homes Wind meter, whose check has not run; and "Glider
            bench" (gliders), the agent's alone, homes Glide timer, whose page the person reads from outside. Once."""
            agent = "fixture-notebook-agent"
            if store().view(actor, "tools", {"workspace_id": "w1"})["own"]:
                return {"seeded": False}
            command("workspace.create", "tools-workspace", {"id": "kites", "title": "Kite club", "purpose": "Kites that fly in any wind", "team": [agent]})
            command("workspace.create", "tools-workspace-outside", {"id": "gliders", "title": "Glider bench", "purpose": "Gliders", "team": []}, sender=agent)
            for topic_id, title in (("kite-spools", "Faster spools"), ("kite-lines", "Tangled lines")):
                prefix = "tools-" + topic_id
                command("draft.save", prefix + "-save", {
                    "source_ref": {"kind": "new_topic", "id": prefix, "workspace_id": "kites"}, "topic_id": topic_id,
                    "generation": prefix + "-generation", "body": "Opening " + title,
                    "opening": {"workspace_id": "kites", "title": title, "participants": []}}, {"draft_id": prefix + "-draft"}, {"draft_revision": 0})
                command("submission.prepare", prefix + "-prepare", {"draft_id": prefix + "-draft", "submission_id": prefix + "-submission",
                                                                   "send_operation_id": prefix + "-send"}, {"topic_id": topic_id}, {"draft_revision": 1})
                command("topic.create_and_send", prefix + "-send", {"submission_id": prefix + "-submission"}, {"topic_id": topic_id})
            records = {
                "spool-winder": {"id": "spool-winder", "kind": "tool", "name": "Spool winder", "summary": "Winds a kite line back without a tangle",
                                 "home": "kites", "files": ["tools/spool.py", "tests/test_spool.py"], "check": {"python": "tests/test_spool.py"}},
                "knot-guide": {"id": "knot-guide", "kind": "skill", "name": "Knot guide", "summary": "How to tie a line to a kite's bridle",
                               "home": "kites", "files": ["skills/knot-guide/SKILL.md"], "check": None},
                "wind-meter": {"id": "wind-meter", "kind": "tool", "name": "Wind meter", "summary": "Reads the wind before a launch",
                               "home": "w1", "files": ["tools/wind.py", "tests/test_wind.py"], "check": {"python": "tests/test_wind.py"}},
                "glide-timer": {"id": "glide-timer", "kind": "tool", "name": "Glide timer", "summary": "Times a glide from launch to landing",
                                "home": "gliders", "files": ["tools/glide.py", "tests/glide.test.mjs"], "check": {"node": "tests/glide.test.mjs"}},
            }
            for record in records.values():
                for name in record["files"]:
                    (tool_records / name).parent.mkdir(parents=True, exist_ok=True)
                    (tool_records / name).write_text("# %s\n" % name, encoding="utf-8")
                (tool_records / "skills").mkdir(parents=True, exist_ok=True)
                (tool_records / "skills" / (record["id"] + ".json")).write_text(json.dumps(record), encoding="utf-8")
            live = store().view(actor, "tool", {"tool_id": "spool-winder"})["tool"]["content_id"]
            run = {"tool_id": "spool-winder", "name": "Spool winder", "check_path": "tests/test_spool.py", "failing_more": 0, "why": None,
                   "first_version": 0, "items_back": [], "failing": []}
            command("tool.record", "tools-run-back", {"run": dict(run, content_id="b" * 64, commit_sha="1" * 40, tree_sha="2" * 40, live_commit="3" * 40,
                    result="failed", passed=9, total=12, failing=["test_winds_back", "test_no_tangle", "test_line_end"], fate="back", items_back=[17])},
                    {"workspace_id": "kites"}, sender=agent)
            command("tool.record", "tools-run-live", {"run": dict(run, content_id=live, commit_sha="4" * 40, tree_sha="5" * 40, live_commit="3" * 40,
                    result="passed", passed=12, total=12, fate="live")}, {"workspace_id": "kites"}, sender=agent)
            return {"seeded": True}

        def serve(port=0, web=None, as_actor=None):
            """The real server, with a session of its own: a restart (server_stop,
            then server_start) brings it back at the same address with a new one.
            web: the page's files to serve, as a deploy brings another build; the checkout's own by default."""
            server = create_server(store, instance, as_actor or actor, Path(web) if web else Path(__file__).resolve().parents[2] / "web",
                                   max_reads=max_reads, port=port, sign_in_folder=sign_in,
                                   live=(path, (root / "control" / "authority.json",)) if "--live" in sys.argv else None)
            if "--live" in sys.argv:
                assert server.live_feed is not None, "The live fixture needs the native watch"
            else:
                assert server.live_feed is None
            if "--baseline-read-admission" in sys.argv:
                assert "--legacy-read-admission" not in sys.argv, "Baseline uses default shared2, never single-slot legacy"
                assert getattr(server, "read_admission", None) is None, "Baseline flag requires the actual old server"
            if controls is not None:
                controls.install(server, store)
            factory = server.store_factory
            server.store_factory = lambda: GatedStore(factory(), gate)
            return server
        core_only = "--core-only-783" in sys.argv
        if core_only:
            build = server_module.web_build.load(Path(__file__).resolve().parents[2] / "web")
            server = SimpleNamespace(build=build, csp="default-src 'self';script-src " + " ".join(["'self'"] + ["'%s'" % h for h in build.script_hashes]) + ";style-src 'self';")
        else:
            # Native permission checks can open the fixture's initial session as
            # another synthetic actor without replacing its comparison build.
            session_actor = sys.argv[sys.argv.index('--as-actor') + 1] if '--as-actor' in sys.argv else None
            server = serve(as_actor=session_actor)
        from item_783_builds import Builds783
        item783_builds = Builds783(server, root, server_module.web_build.load)
        from item_721_runtime import Item721Runtime
        item721_runtime = Item721Runtime(server, root, server_module.web_build.load)
        from item_650_runtime import Item650Runtime
        item650_runtime = Item650Runtime(Path(__file__).resolve().parents[2], root, server_module.web_build.load)
        # Item 645: source-bound page comparisons inside one filtered native run.
        # This private stdin control swaps immutable public Build bytes only;
        # Core, records, origin and authority remain the same isolated fixture.
        reading785_runtime = None
        if "--item-785" in sys.argv:
            from reading_785_runtime import Reading785Runtime
            reading785_runtime = Reading785Runtime(server, root, server_module.web_build.load)
        item645_candidate = server.build
        item645_candidate_csp = server.csp
        item645_original = None
        runtime_owners = [(server, server.build, server.csp)]
        runtime_selections = []

        def item645_runtime(phase):
            nonlocal item645_original
            def hashes(build):
                return {name: hashlib.sha256(data).hexdigest() for name, data in build.files.items()}
            if phase == "original":
                if item645_original is None:
                    folder = Path(__file__).parent
                    manifest = json.loads((folder / "item_645_original_web.json").read_text())
                    archive = folder / "item_645_original_web.tar.gz"
                    assert hashlib.sha256(archive.read_bytes()).hexdigest() == manifest["archive_sha256"]
                    destination = root / "item645-original"
                    destination.mkdir()
                    with tarfile.open(str(archive), "r:gz") as packed:
                        for member in packed.getmembers():
                            assert member.name == "web" or (member.name.startswith("web/") and ".." not in Path(member.name).parts)
                            assert member.isdir() or member.isfile()
                        packed.extractall(str(destination))
                    item645_original = server_module.web_build.load(destination / "web")
                    assert hashes(item645_original) == manifest["files"]
                server.build = item645_original
            elif phase == "restored":
                server.build = item645_candidate
            elif phase in ("wrong-suppression", "raw-attribution"):
                destination = root / ("item645-" + phase)
                destination.mkdir(exist_ok=True)
                for name, data in item645_candidate.files.items():
                    path = destination / name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(data)
                path = destination / "reply-stacks.mjs"
                data = path.read_bytes()
                old, new = ((b"state.only || entry.dataset.headOpen", b"entry.dataset.headOpen") if phase == "wrong-suppression"
                            else (b"const [author, words] = row.children;\n  author.textContent = nameOf(item.author_id);",
                                  b"const [author, words] = row.children;\n  author.textContent = item.author_id;"))
                assert data.count(old) == 1
                path.write_bytes(data.replace(old, new))
                assert path.read_bytes() != data
                server.build = server_module.web_build.load(destination)
            else:
                raise ValueError("Unknown item 645 runtime phase")
            # The import map and boot hashes belong to the selected immutable
            # build, just as create_server binds them at startup.
            script_src = " ".join(["'self'"] + ["'%s'" % digest for digest in server.build.script_hashes])
            before, rest = item645_candidate_csp.split("script-src ", 1)
            server.csp = before + "script-src " + script_src + ";" + rest.split(";", 1)[1]
            if phase == "restored":
                assert server.csp == item645_candidate_csp
            return {"phase": phase, "stamp": server.build.stamp, "hashes": hashes(server.build),
                    "candidate_hashes": hashes(item645_candidate), "restored": server.build is item645_candidate,
                    "csp_sha256": hashlib.sha256(server.csp.encode()).hexdigest()}

        def item738_runtime(phase):
            if phase == "restored":
                server.build = item645_candidate
            else:
                destination = root / ("item738-" + phase)
                destination.mkdir(exist_ok=True)
                if phase == "live":
                    folder = Path(__file__).parent
                    manifest = json.loads((folder / "item_738_live_web.json").read_text())
                    archive = folder / "item_738_live_web.tar.gz"
                    assert hashlib.sha256(archive.read_bytes()).hexdigest() == manifest["archive_sha256"]
                    with tarfile.open(str(archive), "r:gz") as packed:
                        for member in packed.getmembers():
                            assert member.name == "web" or (member.name.startswith("web/") and ".." not in Path(member.name).parts)
                            assert member.isdir() or member.isfile()
                        packed.extractall(str(destination))
                    destination = destination / "web"
                else:
                    for name, data in item645_candidate.files.items():
                        path = destination / name
                        path.parent.mkdir(parents=True, exist_ok=True)
                        path.write_bytes(data)
                    path = destination / ("reader.mjs" if phase in ("reader-tab-boundary", "reader-source-entry") else "cover-refresh.mjs")
                    data = path.read_bytes()
                    mutations = {
                        "reader-tab-boundary": (b"if (target.closest?.('#reader-cover')) {", b"if (false) {"),
                        "reader-source-entry": (b"if (event.shiftKey && target === this.sourceBody) {", b"if (false) {"),
                        "lost-pending": (b"const pending = refresh?.state === 'pending';", b"const pending = false;"),
                        "visible-text": (b"const statusText = inWindow && error ? `Couldn't ask for an update: ${error}` : error;", b"const statusText = error || (pending ? 'Awaiting new cover' : 'Requesting update');"),
                        "keyboard-target": (b"control.className = 'cover-refresh-glyph';", b"control.tabIndex=-1; control.className = 'cover-refresh-glyph';"),
                        "small-target": (b"control.className = 'cover-refresh-glyph';", b"control.style.cssText='width:1px;min-height:1px;height:1px;padding:0'; control.className = 'cover-refresh-glyph';"),
                    }
                    old, new = mutations[phase]
                    assert data.count(old) == 1, "Item 738 source marker must apply exactly once: " + phase
                    path.write_bytes(data.replace(old, new))
                    assert path.read_bytes() == data.replace(old, new)
                server.build = server_module.web_build.load(destination)
            script_src = " ".join(["'self'"] + ["'%s'" % digest for digest in server.build.script_hashes])
            before, rest = item645_candidate_csp.split("script-src ", 1)
            server.csp = before + "script-src " + script_src + ";" + rest.split(";", 1)[1]
            hashes = lambda build: {name: hashlib.sha256(data).hexdigest() for name, data in build.files.items()}
            if phase == "restored":
                assert server.csp == item645_candidate_csp
            return {"phase": phase, "stamp": server.build.stamp, "hashes": hashes(server.build),
                    "candidate_hashes": hashes(item645_candidate), "restored": server.build is item645_candidate}

        def item731_runtime(phase):
            # Reuse the existing immutable Build/CSP swap, but only load 731's
            # exact LIVE94 public source archive for this comparison.
            nonlocal item645_original
            prior = item645_original
            try:
                if phase == "original":
                    folder = Path(__file__).parent
                    manifest = json.loads((folder / "item_731_original_web.json").read_text())
                    archive = folder / "item_731_original_web.tar.gz"
                    assert hashlib.sha256(archive.read_bytes()).hexdigest() == manifest["archive_sha256"]
                    destination = root / "item731-original"
                    if not destination.exists():
                        destination.mkdir()
                        with tarfile.open(str(archive), "r:gz") as packed:
                            for member in packed.getmembers():
                                assert member.name == "web" or (member.name.startswith("web/") and ".." not in Path(member.name).parts)
                                assert member.isdir() or member.isfile()
                            packed.extractall(str(destination))
                    item645_original = server_module.web_build.load(destination / "web")
                    assert {name: hashlib.sha256(data).hexdigest() for name, data in item645_original.files.items()} == manifest["files"]
                if phase == "small-targets":
                    destination = root / "item731-small-targets"
                    destination.mkdir(exist_ok=True)
                    for name, data in item645_candidate.files.items():
                        path = destination / name
                        path.parent.mkdir(parents=True, exist_ok=True)
                        path.write_bytes(data)
                    path = destination / "aim.css"
                    data = path.read_bytes()
                    old = b".reader-header>button,#reader-stepping>button,#reader-star,#reader-aside{min-width:2.75rem;min-height:2.75rem}"
                    new = old.replace(b"2.75rem", b"2rem")
                    assert data.count(old) == 1
                    path.write_bytes(data.replace(old, new))
                    assert path.read_bytes() != data
                    server.build = server_module.web_build.load(destination)
                    script_src = " ".join(["'self'"] + ["'%s'" % digest for digest in server.build.script_hashes])
                    before, rest = item645_candidate_csp.split("script-src ", 1)
                    server.csp = before + "script-src " + script_src + ";" + rest.split(";", 1)[1]
                    return {"phase": phase, "stamp": server.build.stamp, "applied": True, "old": old.decode(), "new": new.decode(),
                            "original_sha256": hashlib.sha256(data).hexdigest(), "mutated_sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                            "candidate_hashes": {name: hashlib.sha256(data).hexdigest() for name, data in item645_candidate.files.items()}}
                return item645_runtime(phase)
            finally:
                item645_original = prior

        def on_team(operation):
            """The fixture's agent, a member of the outcome w1; adding a member already there changes nothing."""
            agent = "fixture-notebook-agent"
            version = store().view(actor, "workspace", {"workspace_id": "w1"})["workspace"]["version"]
            command("workspace.member_set", operation + "-member", {"actor_id": agent, "present": True},
                    {"workspace_id": "w1"}, {"workspace_revision": version})
            return agent

        def drawn_png(width, height):
            # A gradient, row by row, each row with PNG's filter byte 0, so its size is the one asked for.
            def chunk(kind, data):
                return len(data).to_bytes(4, "big") + kind + data + (zlib.crc32(kind + data) & 0xFFFFFFFF).to_bytes(4, "big")
            rows = b"".join(b"\0" + bytes(value for x in range(width) for value in (x * 255 // width, y * 255 // height, 160)) for y in range(height))
            head = width.to_bytes(4, "big") + height.to_bytes(4, "big") + bytes((8, 2, 0, 0, 0))
            return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")

        def published(operation, items, sender):
            # Attachments, each published by sender as an agent's CLI publishes one: {"name", "text"}, {"name", "pdf"},
            # {"name", "image"}, an image from tests/fixtures/media by its file name, or {"name", "png": [width,
            # height]}, a PNG of that size drawn here. Each is OPERATION-media-N.
            attached = []
            for number, item in enumerate(items):
                media_id = "%s-media-%d" % (operation, number)
                if "png" in item:
                    data, kind = drawn_png(*item["png"]), "image/png"
                elif "image" in item:
                    data = (Path(__file__).parent / "media" / item["image"]).read_bytes()
                    kind = {".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"}[Path(item["image"]).suffix]
                elif "pdf" in item:
                    data, kind = item["pdf"].encode("ascii"), "application/pdf"
                else:
                    data, kind = item["text"].encode(), "text/plain"
                command("media.begin", "%s-media-begin-%d" % (operation, number), {
                    "name": item["name"], "content_type": kind, "size_bytes": len(data),
                    "sha256": hashlib.sha256(data).hexdigest(), "publish_operation_id": "%s-publish-%d" % (operation, number),
                }, {"media_id": media_id}, {"media_revision": 0}, sender=sender)
                envelope = {"v": 1, "instance_id": instance, "kind": "media.publish", "operation_id": "%s-publish-%d" % (operation, number),
                            "target": {"media_id": media_id}, "args": {}, "expected": {"media_revision": 1,
                            "authority": {key: binding[key] for key in ("authority_id", "authority_epoch")}}}
                assert store().publish_media(sender, envelope, io.BytesIO(data))["status"] == "committed"
                attached.append({"id": media_id})
            return attached

        def wiki_document_fact(key, page, title, sources):
            fact = command("knowledge.add", key + "-fact", {
                "subject": title, "words": title, "sources": sources,
            }, {"topic_id": "t1"})["result"]
            return command("knowledge.place", key + "-place", {
                "page_id": page, "field": title, "section": "About",
            }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})

        def agent_message(request):
            operation = request["operation_id"]
            # The person may write one too, so their own message is drawn, or
            # another agent of the fixture's.
            sender = actor if request.get("sender") == "person" else request.get("sender") or "fixture-notebook-agent"
            topic_id = request.get("topic_id", "t1")
            if request.get("join"):
                # The person brings the agent into a topic of theirs first.
                revision = store().view(actor, "topic", {"topic_id": topic_id})["topic"]["version"]
                command("participation.set", operation + "-join", {"actor_id": sender, "present": True},
                        {"topic_id": topic_id}, {"topic_revision": revision})
            if request.get("member"):
                # The person makes the agent one of the outcome's team, so it can
                # write in the topic without being one of its participants.
                workspace_id = store().view(actor, "topic", {"topic_id": topic_id})["topic"]["workspace_id"]
                revision = store().view(actor, "workspace", {"workspace_id": workspace_id})["workspace"]["version"]
                command("workspace.member_set", operation + "-member", {"actor_id": sender, "present": True},
                        {"workspace_id": workspace_id}, {"workspace_revision": revision})
            # With "read": true the person has read the whole topic since, as
            # reading it on screen would, so nothing there waits on them.
            def read(sent):
                if request.get("read"):
                    command("topic.read_through", operation + "-read", {"seq": 9223372036854775807}, {"topic_id": topic_id})
                return sent
            if request.get("whole_topic"):
                # A post to the whole topic, replying to no message: from the
                # person, it answers everything before it. "post_args" adds
                # message.post's own fields, such as an agent's ask for a
                # go-ahead ({"addressees", "intent": "ask", "go_ahead": true}).
                return read(command("message.post", operation, dict(request.get("post_args") or {}, body=request["body"]),
                                    {"topic_id": topic_id}, sender=sender))
            # Written from the person's first message, or with "source": "topic"
            # from the topic itself, for an agent that cannot read that message,
            # or with "reply_to" from that message, which it then answers.
            source = ({"kind": "message", "id": request["reply_to"]} if request.get("reply_to") else
                      {"kind": "topic", "id": topic_id} if request.get("source") == "topic" else sources[0])
            current = store().view(sender, "editor_state", {"source_ref": source, "topic_id": topic_id})
            assert not current.get("error"), current
            draft = current["draft"] or {"id": operation + "-draft", "generation": operation + "-generation", "revision": 0}
            # Optional attachments, each published by the agent (published()).
            attached = published(operation, request.get("attachments", []), sender)
            command("draft.save", operation + "-save", dict({
                "source_ref": source, "topic_id": topic_id, "generation": draft["generation"],
                "body": request["body"], "addressees": request.get("addressees", [])}, **({"attachments": attached} if attached else {}),
                **{key: request[key] for key in ("reply_passage", "reply_without_quote", "divergence_reason") if key in request},
                # An agent's message to someone says ask or tell; a case that names
                # no intent tells. With "whisper": true it answers a whisper instead,
                # which says neither.
                **({"whisper": True} if request.get("whisper") else
                   {"intent": request.get("intent") or "tell"} if request.get("addressees") or request.get("intent") else {})),
                {"draft_id": draft["id"]}, {"draft_revision": draft["revision"]}, sender=sender)
            command("submission.prepare", operation + "-prepare", {
                "draft_id": draft["id"], "submission_id": operation + "-submission",
                "send_operation_id": operation}, {"topic_id": topic_id}, {"draft_revision": draft["revision"] + 1}, sender=sender)
            if request.get("unsent"):
                # With "unsent": true the reply is prepared and its send never
                # made, as a reply left in doubt for good (item 548): a
                # submission with a send operation id and no outcome.
                return {"submission_id": operation + "-submission", "send_operation_id": operation}
            if request.get("legacy_reason_1025"):
                # A historical receipt/body pair in this isolated fixture, never a row rewrite.
                from unittest.mock import patch
                from aim_next import reply_passages
                select = reply_passages.select
                def legacy_select(source, snapshot):
                    return {key:value for key,value in select(source,snapshot).items() if key != 'reason_format'}
                with patch('aim_next.reply_passages.select', side_effect=legacy_select):
                    return read(command("message.send", operation, {"submission_id": operation + "-submission"},
                                        {"topic_id": topic_id}, sender=sender))
            return read(command("message.send", operation, {"submission_id": operation + "-submission"},
                                {"topic_id": topic_id}, sender=sender))

        seed_number = 0
        reader_server = reader_thread = None
        # The Health checks' runner: one guard this process holds across their
        # acts, as a running runner does, and the token its acquisition gave.
        health_runner = {}
        if not core_only:
            thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
            thread.start()
        try:
            for line in sys.stdin:
                request = json.loads(line)
                try:
                    if core_only and request["method"] == "core_ready_783":
                        assert sys.version_info[:2] == (3, 9)
                        assert sys.pycache_prefix == os.environ["PYTHONPYCACHEPREFIX"]
                        answer = {"actor": actor, "core_only": True, "cache_prefix": sys.pycache_prefix, "python_version": "%d.%d" % sys.version_info[:2]}
                    elif request["method"] == "item_783_runtime":
                        answer = item783_builds.select(request["phase"])
                    elif request["method"] == "ready":
                        answer = {"origin": server.origin, "token": server.session_token,
                                  "instance_id": instance, "actor": actor, "topic_id": "t1",
                                  "sources": sources, "media": media, "max_reads": max_reads,
                                  "admission_mode": "partitioned" if getattr(server, "read_admission", None) else "legacy-observation",
                                  "freshness": freshness, "agent": "fixture-notebook-agent" if freshness else None}
                        if request.get("runtime_evidence"):
                            answer["runtime_evidence"] = {"python": sys.version, "pycache_prefix": sys.pycache_prefix}
                    elif "--knowledge-fixture" in sys.argv and request["method"] == "knowledge_seed":
                        on_team("knowledge-cli-fixture")
                        pointers = [{"kind": "message", "ref": sources[0]["id"], "label": "Survey notes"},
                                    {"kind": "file", "ref": media[1]["id"], "label": "Survey map"},
                                    {"kind": "path", "ref": "/survey/estuary/reports/field-records/winter-notes.md:860"}]
                        for n in range(20):
                            subject = "Water" if n % 2 == 0 else "Wildlife"
                            row_sources = pointers if n else [
                                pointers[0], dict(pointers[1], label="Estuary survey and tide observations at the site.html"),
                            ]
                            command("knowledge.add", "knowledge-fixture-%d" % n, {
                                "subject": subject, "words": "Survey observation %02d." % n, "sources": row_sources,
                            }, {"topic_id": "t1"})
                        facts = ["The first survey found no otters.", "The winter survey found two otters.",
                                 "The spring survey found four otters."]
                        latest = command("knowledge.add", "knowledge-fixture-original", {
                            "subject": "Wildlife", "words": facts[0], "sources": pointers,
                        }, {"topic_id": "t1"})["result"]
                        for n, words in enumerate(facts[1:]):
                            latest = command("knowledge.supersede", "knowledge-fixture-correction-%d" % n,
                                             {"subject": "Wildlife", "words": words, "sources": pointers},
                                             {"fact_id": latest["fact_id"]},
                                             {"fact_revision": latest["fact_revision"]})["result"]
                        answer = {"latest": latest["fact_id"], "facts": facts}
                    elif "--wiki-new-wiki-fixture" in sys.argv and request["method"] == "wiki_new_researcher":
                        on_team("wiki-new-team")
                        agent = "fixture-notebook-agent"
                        command("knowledge.research_agent", "wiki-new-researcher", {"agent_id": agent},
                                {"workspace_id": "w1"})
                        answer = store().view(actor, "knowledge_wiki_setup", {"topic_id": "t1"})
                    elif "--wiki-archivist-fixture" in sys.argv and request["method"] == "wiki_archivist_setup":
                        keeper = on_team("wiki-archivist")
                        wiki = command("wiki.create", "archivist-wiki", {
                            "name": "Rivera household", "purpose": "keeps", "keeper_id": keeper,
                        }, {"topic_id": "t1"})["result"]["wiki_id"]
                        unstaffed = command("wiki.create", "unstaffed-wiki", {
                            "name": "Unstaffed records", "purpose": "keeps",
                        }, {"topic_id": "t1"})["result"]["wiki_id"]
                        pages = {}
                        for name, target in [("Sam Rivera", wiki), ("Jordan Rivera", wiki), ("Alex Rivera", unstaffed)]:
                            page = command("knowledge.wiki_page_create", "archivist-page-" + name.split()[0], {
                                "name": name, "kind": "Person", "allow_duplicate": False,
                                "instructions": "", "attachments": [], "photo_ref": None,
                            }, {"wiki_id": target})["result"]["page_id"]
                            pages[name] = page
                        passport = command("knowledge.add", "archivist-passport", {
                            "subject": "Sam", "words": "Passport ending 0123", "sources": [],
                        }, {"topic_id": "t1"})["result"]
                        command("knowledge.place", "archivist-original-placement", {
                            "page_id": pages["Sam Rivera"], "field": "Passport", "section": "About",
                        }, {"fact_id": passport["fact_id"]}, {"fact_revision": passport["fact_revision"]})
                        answer = {"wiki": wiki, "pages": pages, "keeper": keeper, "passport": passport["fact_id"]}
                    elif "--wiki-archivist-fixture" in sys.argv and request["method"] == "wiki_archivist_share_page":
                        answer = command("knowledge.page_create", "archivist-shared-page", {
                            "name": "Morgan Rivera", "kind": "Person",
                        }, {"topic_id": request["topic_id"]})["result"]
                        with sqlite3.connect(str(path)) as fixture_db:
                            fixture_db.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                                               (request["wiki"], answer["page_id"], 8))
                    elif "--wiki-archivist-fixture" in sys.argv and request["method"] == "wiki_archivist_refresh":
                        answer = command("knowledge.wiki_page_create", request["operation_id"], {
                            "name": request["name"], "kind": "Person", "allow_duplicate": False,
                            "instructions": "", "attachments": [], "photo_ref": None,
                        }, {"wiki_id": request["wiki"]})["result"]
                    elif "--wiki-archivist-fixture" in sys.argv and request["method"] == "wiki_archivist_new_wiki":
                        answer = command("knowledge.propose", "archivist-offer-unrelated-wiki", {
                            "subject": "Shorebirds", "words": "The harbor has a shorebird survey.",
                            "why": "Belongs in a separate Wiki",
                            "source": {"kind": "message", "ref": request["message_id"]},
                            "new_wiki": {"name": "Shorebirds"},
                        }, {"wiki_id": request["wiki"], "topic_id": "t1"}, sender=request["keeper"])
                    elif "--wiki-archivist-fixture" in sys.argv and request["method"] == "wiki_archivist_offer":
                        source_ref = {"kind": "message", "ref": request["message_id"]}
                        wiki = {"wiki_id": request["wiki"], "topic_id": "t1"}
                        place = {"page_id": request["page_id"], "section": "Travel"}
                        proposals = [
                            {"kind": "move", "move": {"fact_id": request["passport"]},
                             "placement": dict(place, field="Passport")},
                            {"kind": "question", "subject": "Global Entry", "words": "What is Sam’s Global Entry number?",
                             "placement": dict(place, field="Global Entry")},
                            {"kind": "question", "subject": "Frequent flyer", "words": "What is Sam’s frequent-flyer number?",
                             "placement": dict(place, field="Frequent flyer")},
                        ]
                        answer = [command("knowledge.propose", "archivist-offer-" + str(index), {
                            **proposal, "source": source_ref, "why": "Requested by the reader",
                        }, wiki, sender=request["keeper"])["result"] for index, proposal in enumerate(proposals)]
                    elif "--wiki-archivist-fixture" in sys.argv and request["method"] == "wiki_archivist_more_offers":
                        wiki = {"wiki_id": request["wiki"], "topic_id": "t1"}
                        source = {"kind": "message", "ref": request["message_id"]}
                        for number in range(13):
                            result = command("knowledge.propose", f"archivist-more-offers-{number}", {
                                "kind": "question", "subject": f"Travel detail {number + 1}",
                                "words": f"What is travel detail {number + 1}?", "source": source,
                                "why": "Requested by the reader",
                                "placement": {"page_id": request["page_id"], "section": "Travel", "field": "Detail"},
                            }, wiki, sender=request["keeper"])
                            assert result["status"] == "committed", result
                        answer = {"count": 13}
                    elif '--wiki-keeper-fixture' in sys.argv and request['method'] == 'wiki_keeper_setup':
                        keepers = ['fixture-keeper-a', 'fixture-keeper-b']
                        for keeper in keepers:
                            revision = store().view(actor, 'workspace', {'workspace_id': 'w1'})['workspace']['version']
                            command('workspace.member_set', 'wiki-keeper-' + keeper, {'actor_id': keeper, 'present': True},
                                    {'workspace_id': 'w1'}, {'workspace_revision': revision})
                        keeps = command('wiki.create', 'wiki-keeper-keeps', {
                            'name': 'Family records', 'purpose': 'keeps', 'keeps': 'Care and service dates',
                        }, {'topic_id': 't1'})['result']['wiki_id']
                        learns = command('wiki.create', 'wiki-keeper-learns', {
                            'name': 'Coastal research', 'purpose': 'learns', 'keeper_id': keepers[1],
                        }, {'topic_id': 't1'})['result']['wiki_id']
                        command('knowledge.wiki_questions', 'wiki-keeper-starting-questions', {
                            'questions': ['Which birds return to the coast in June?'],
                        }, {'wiki_id': learns})
                        owner = 'fixture-other-person'
                        reader_topic = command('workspace.create', 'wiki-keeper-reader-outcome', {
                            'id': 'keeper-reader-outcome', 'title': 'Shared reference', 'team': [actor, *keepers],
                        }, sender=owner)['result']['conversation_id']
                        command('wiki.create', 'wiki-keeper-reader', {
                            'name': 'Shared records', 'purpose': 'keeps', 'keeper_id': keepers[0],
                        }, {'topic_id': reader_topic}, sender=owner)
                        answer = {'keeps': keeps, 'learns': learns, 'reader_topic': reader_topic}
                        if request.get('fallback'):
                            command('knowledge.research_agent', 'wiki-fallback-keeper',
                                    {'agent_id': keepers[1]}, {'workspace_id': 'w1'})
                            fallback = command('wiki.create', 'wiki-keeper-fallback', {
                                'name': 'Fallback research', 'purpose': 'learns',
                            }, {'topic_id': 't1'})['result']['wiki_id']
                            answer['fallback'] = fallback
                    elif '--wiki-keeper-fixture' in sys.argv and request['method'] == 'wiki_keeper_touch_topic':
                        revision = store().view(actor, 'topic', {'topic_id': 't1'})['topic']['version']
                        keeper = request.get('keeper', 'fixture-keeper-a')
                        answer = command('participation.set', 'wiki-keeper-participation-' + keeper,
                                         {'actor_id': keeper, 'present': True},
                                         {'topic_id': 't1'}, {'topic_revision': revision})
                    elif '--wiki-keeper-fixture' in sys.argv and request['method'] == 'wiki_keeper_long_name':
                        wiki_id = request['wiki_id']
                        keeper_id, name = 'fixture-keeper-a', 'Archivist' + 'Reference' * 11
                        revision = store().view(actor, 'knowledge_wiki', {'wiki_id': wiki_id})['topic_revision']
                        command('wiki.update', 'wiki-keeper-long-name', {'keeper_id': keeper_id},
                                {'wiki_id': wiki_id}, {'topic_revision': revision})
                        with sqlite3.connect(str(path)) as fixture_db:
                            fixture_db.execute('UPDATE actors SET name=? WHERE id=?', (name, keeper_id))
                        answer = {'name': name}
                    elif '--wiki-keeper-fixture' in sys.argv and request['method'] == 'wiki_keeper_change':
                        wiki_id = request['wiki_id']
                        revision = store().view(actor, 'knowledge_wiki', {'wiki_id': wiki_id})['topic_revision']
                        operation = request.get('operation_id', 'wiki-keeper-other-editor')
                        answer = command('wiki.update', operation, {'keeper_id': request['keeper_id']},
                                         {'wiki_id': wiki_id}, {'topic_revision': revision})
                    elif "--wiki-suggestions-fixture" in sys.argv and request["method"] == "wiki_suggestions_setup":
                        from unittest.mock import patch
                        agent = on_team("wiki-suggestions")
                        managed_topic = {"topic_id": "t1"}
                        other = "fixture-other-person"
                        shared_topic = {"topic_id": command("workspace.create", "wiki-suggestions-shared", {
                            "id": "wiki-suggestions-shared", "title": "Shared records", "team": [actor, agent],
                        }, sender=other)["result"]["conversation_id"]}
                        result = {}
                        for key, name, topic, owner, keeper, names in [
                            ("managed", "Household records", managed_topic, actor, None,
                             ["Orchard", "Trail maps", "Garden", "Birds", "Watersheds", "Shorebirds"]),
                            ("shared", "Shared survey", shared_topic, other, agent, ["Travel archive"]),
                        ]:
                            wiki = command("wiki.create", f"wiki-suggestions-{key}-create", {
                                "name": name, "purpose": "keeps", "keeper_id": keeper,
                            }, topic, sender=owner)["result"]["wiki_id"]
                            source = command("message.post", f"wiki-suggestions-{key}-source", {
                                "body": "A week of field observations.",
                                "divergence_reason": "A sourced fact for the fixture.",
                            }, topic, sender=owner)["result"]["message_id"]
                            facts = []
                            for index, suggestion in enumerate(names):
                                with patch("aim_next.wiki_proposals._now_ms", return_value=1000 + index):
                                    facts.append(command("knowledge.propose", f"wiki-suggestions-{key}-{index}", {
                                        "subject": suggestion, "words": f"The first survey noted {suggestion}.",
                                        "why": "Outside Keeps", "source": {"kind": "message", "ref": source},
                                        "new_wiki": {"name": suggestion},
                                    }, {"wiki_id": wiki, **topic}, sender=agent)["result"])
                            result[key] = {"wiki": wiki, "source": source, "facts": facts, **topic}
                        answer = result
                    elif "--wiki-suggestions-fixture" in sys.argv and request["method"] == "wiki_suggestions_park":
                        wiki = request["wiki"]
                        shown = store().view(actor, "knowledge_wiki_suggestions", {"wiki_id": wiki})
                        group = next(item for item in shown["items"] if item["name"] == request["name"])
                        answer = command("knowledge.dismiss_wiki_suggestion", "fixture-park-" + group["id"],
                                         {"open_facts": group["open_facts"]},
                                         {"wiki_id": wiki, "suggestion_id": group["id"]})["result"]
                    elif "--wiki-suggestions-fixture" in sys.argv and request["method"] == "wiki_suggestions_late":
                        answer = command("knowledge.propose", "wiki-suggestions-late", {
                            "subject": "Shorebirds", "words": "The next survey counted five shorebirds.",
                            "why": "Outside Keeps", "source": {"kind": "message", "ref": request["source"]},
                            "new_wiki": {"name": "Shorebirds"},
                        }, {"wiki_id": request["wiki"], "topic_id": "t1"}, sender="fixture-notebook-agent")["result"]
                    elif "--wiki-questions-fixture" in sys.argv and request["method"] == "wiki_answered_setup":
                        topic = {"topic_id": "t1"}

                        def recorded(kind, suffix, args, target, expected=None):
                            receipt = command(kind, "answered-1141-" + suffix, args, target, expected or {})
                            assert receipt["status"] == "committed", receipt
                            return receipt["result"]

                        wiki = recorded("wiki.create", "wiki", {
                            "name": "Pier Survey", "purpose": "learns",
                        }, topic)["wiki_id"]
                        starting = recorded("knowledge.wiki_questions", "questions", {"questions": [
                            "Which gate is open?", "Who checked the pier?", "What is still unknown?",
                        ]}, {"wiki_id": wiki})
                        single, multiple, pending = (fact["fact_id"] for fact in starting["facts"])
                        question_page = recorded("knowledge.page_create", "question-page", {
                            "name": "Pier Questions", "kind": "Record",
                        }, topic)["page_id"]
                        with sqlite3.connect(str(path)) as fixture_db:
                            # Exercise the ordinary Wiki page renderer even when a
                            # Learns Wiki has a dedicated research Home renderer.
                            fixture_db.execute(
                                "INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,1)",
                                (wiki, question_page),
                            )
                            fixture_db.execute(
                                "UPDATE knowledge_facts SET about=? WHERE id IN (?,?,?)",
                                (question_page, single, multiple, pending),
                            )

                            fixture_db.execute(
                                "INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES (?,'w1',?,?,1)",
                                ("answered-survey", "Survey observations", actor),
                            )
                        survey = {"topic_id": "answered-survey"}

                        def write_answer(key, words, question, source_topic=topic):
                            fact = recorded("knowledge.add", key, {"subject": key, "words": words, "sources": []}, source_topic)
                            return recorded("knowledge.link", key + "-link", {
                                "rel": "answers", "target_kind": "fact", "target_id": question,
                            }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})

                        east = write_answer("east", (
                            "The east gate is open. Follow the waterfront footpath from the ferry landing, "
                            "and turn toward the pier at the first public noticeboard. The wider path "
                            "continues past the storehouse and stays clear of the loading area. The gate "
                            "opens toward the shore, so leave room for people arriving from the other "
                            "direction. A harbor keeper checks the route on each morning round and "
                            "updates the noticeboard when the tide or dock work interrupts access. "
                            "The next check is on Thursday after the first ferry arrives."
                        ), single)
                        old = write_answer("older", "The keeper checked on Monday.", multiple, survey)
                        other_page = recorded("knowledge.page_create", "other-page", {
                            "name": "Observations", "kind": "Record",
                        }, survey)["page_id"]
                        placed = recorded("knowledge.place", "blank-value", {
                            "page_id": other_page, "field": "Survey", "section": "About", "value": " ",
                        }, {"fact_id": old["fact_id"]}, {"fact_revision": old["fact_revision"]})
                        newest = write_answer("newest", "The survey team checked on Tuesday.", multiple)
                        recorded("knowledge.mark_wrong", "contest", {}, {"fact_id": newest["fact_id"]},
                                 {"fact_revision": newest["fact_revision"]})
                        recorded("message.post", "discussion", {
                            "body": "Yesterday’s survey is in the log.", "subjects": [{"kind": "fact", "ref": single}],
                            "divergence_reason": "An isolated Wiki question discussion.",
                        }, topic)
                        recorded("message.post", "pending-discussion", {
                            "body": "The estimate is still open.",
                            "subjects": [{"kind": "fact", "ref": pending}],
                        }, topic)
                        answer = {"wiki": wiki, "page": question_page, "single": single, "multiple": multiple,
                                  "pending": pending, "east": east["fact_id"], "old": old["fact_id"],
                                  "newest": newest["fact_id"], "old_revision": placed["fact_revision"],
                                  "east_revision": east["fact_revision"]}
                    elif "--wiki-questions-fixture" in sys.argv and request["method"] == "wiki_answered_first_link":
                        fact = command("knowledge.add", "answered-1141-late-answer", {
                            "subject": "Harbor survey", "words": "The estimate is 20 meters.", "sources": [],
                        }, {"topic_id": "t1"})["result"]
                        answer = command("knowledge.link", "answered-1141-late-link", {
                            "rel": "answers", "target_kind": "fact", "target_id": request["question"],
                        }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
                    elif "--wiki-questions-fixture" in sys.argv and request["method"] == "wiki_answered_dispute":
                        fact_id = request["fact_id"]
                        answer = command("knowledge.mark_wrong", "answered-1141-contest-" + fact_id, {},
                                         {"fact_id": fact_id}, {"fact_revision": request["revision"]})
                    elif "--wiki-questions-fixture" in sys.argv and request["method"] == "wiki_questions_setup":
                        agent = on_team("wiki-questions")
                        topic = {"topic_id": "t1"}

                        def recorded(kind, key, args, target, expected=None, sender=None):
                            receipt = command(kind, "wiki-questions-" + key, args, target, expected or {}, sender=sender)
                            assert receipt["status"] == "committed", receipt
                            return receipt["result"]

                        wiki = recorded("wiki.create", "create", {
                            "name": "Harbor Answers", "purpose": "keeps", "keeper_id": agent,
                        }, topic)["wiki_id"]
                        empty = recorded("wiki.create", "no-keeper", {
                            "name": "Unkept Harbor", "purpose": "keeps",
                        }, topic)["wiki_id"]
                        recorded("knowledge.research_agent", "default-researcher", {"agent_id": agent},
                                 {"workspace_id": "w1"})
                        research = recorded("wiki.create", "research", {
                            "name": "Research Harbor", "purpose": "learns",
                        }, topic)["wiki_id"]
                        other_topic = {"topic_id": "wiki-questions-shared-source"}
                        with sqlite3.connect(str(path)) as fixture_db:
                            fixture_db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                                               "VALUES (?,'w1','Other harbor notes',?,1)",
                                               (other_topic["topic_id"], actor))
                        other = recorded("wiki.create", "other", {
                            "name": "Other Harbor", "purpose": "keeps", "keeper_id": agent,
                        }, other_topic)["wiki_id"]
                        page_id = recorded("knowledge.page_create", "page", {
                            "kind": "Place", "name": "West Pier",
                        }, topic)["page_id"]
                        with sqlite3.connect(str(path)) as fixture_db:
                            fixture_db.executemany("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                                                   [(wiki, page_id, 0), (empty, page_id, 0),
                                                    (research, page_id, 1), (other, page_id, 0)])
                        source = recorded("message.post", "dossier", {
                            "body": "West Pier source notes", "divergence_reason": "A separate fixture source.",
                        }, topic)["message_id"]

                        def placed(key, field, words, *, section="Details", cardinality="many"):
                            fact = recorded("knowledge.add", key, {
                                "subject": field, "words": words, "sources": [],
                            }, topic)
                            return recorded("knowledge.place", key + "-place", {
                                "page_id": page_id, "field": field, "section": section, "cardinality": cardinality,
                            }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})

                        def propose(key, field, words, **extra):
                            return recorded("knowledge.propose", key, {
                                "subject": field, "words": words, "why": "Fits the Harbor notebook",
                                "source": {"kind": "message", "ref": source},
                                "placement": {"page_id": page_id, "field": field, "section": "Details"},
                                **extra,
                            }, {"wiki_id": wiki, **topic}, sender=agent)["fact_id"]

                        old = placed("former-berth", "Berth", "Former berth", cardinality="one")
                        recorded("knowledge.retire", "retire-old", {}, {"fact_id": old["fact_id"]},
                                 {"fact_revision": old["fact_revision"]})
                        questions = {
                            "inline": propose("tide-question", "Tide", "When is high\n tide?", kind="question"),
                            "existing": propose("berth-question", "Berth", "Which berth does the ferry use?", kind="question"),
                            "proposal": propose("wind-question", "Wind", "Which way is the wind blowing?", kind="question"),
                        }
                        recorded("knowledge.record_proposed", "record-questions", {
                            "facts": [{"fact_id": fact_id, "fact_revision": 1} for fact_id in questions.values()],
                        }, {"wiki_id": wiki})
                        other_source = recorded("message.post", "other-source", {"body": "Other harbor notes"}, other_topic)
                        foreign = recorded("knowledge.propose", "other-question", {
                            "subject": "Gates", "words": "Which gate opens at dawn?", "kind": "question",
                            "why": "Fits the other harbor notebook",
                            "source": {"kind": "message", "ref": other_source["message_id"]},
                            "placement": {"page_id": page_id, "field": "Gates", "section": "Details"},
                        }, {"wiki_id": other, **other_topic}, sender=agent)["fact_id"]
                        recorded("knowledge.record_proposed", "record-other", {
                            "facts": [{"fact_id": foreign, "fact_revision": 1}],
                        }, {"wiki_id": other})
                        questions["foreign"] = foreign
                        existing = placed("ferry-berth", "Berth", "Berth 4", section="Other", cardinality="one")
                        placed("another-field", "Operator", "Harbor Authority", section="Other")
                        proposal = propose("wind-answer", "Wind", "The wind is out of the west.",
                                           answers={"fact_id": questions["proposal"]})
                        info = store().view(actor, "knowledge_wiki_contents", {"wiki_id": wiki})
                        answer = {"wiki": wiki, "page": page_id, "source": source, "keeper": agent,
                                  "keeper_name": info["wiki"].get("keeper_name"),
                                  "questions": questions, "existing": existing["fact_id"], "proposal": proposal}
                    elif "--wiki-proposed-fixture" in sys.argv and request["method"] == "wiki_proposed_setup":
                        from unittest.mock import patch
                        agent = on_team("wiki-proposed")
                        topic = {"topic_id": "t1"}
                        wiki = command("wiki.create", "wiki-proposed-create", {
                            "name": "Rivera household", "purpose": "keeps", "keeper_id": agent,
                        }, topic)["result"]["wiki_id"]
                        source = command("message.post", "wiki-proposed-dossier", {
                            "body": "Mice in cars", "divergence_reason": "A dated proposal source for the fixture.",
                        }, topic)["result"]["message_id"]
                        placement = {"new_page": {"name": "Sam Rivera", "kind": "Person"},
                                     "field": "Observation", "section": "Travel"}
                        facts = {}
                        for index, (key, words) in enumerate([
                            ("earlier", "The earlier trip took a train."),
                            ("record", "Sam drove to the coast."),
                            ("aside", "Sam stopped at the old bridge."),
                        ]):
                            if index == 1:
                                with patch("aim_next.wiki_records._now_ms", return_value=2000):
                                    command("wiki.ran", "wiki-proposed-run", {}, {"wiki_id": wiki}, sender=agent)
                            reference = ({"kind": "page", "ref": request["notebook"], "revision": 1,
                                          "line_start": 2, "line_end": 2} if key == "earlier" else
                                         {"kind": "message", "ref": source})
                            with patch("aim_next.wiki_proposals._now_ms", return_value=(index + 1) * 1000 + index):
                                facts[key] = command("knowledge.propose", "wiki-proposed-" + key, {
                                    "subject": "Sam Rivera", "words": words, "why": "Fits Keeps",
                                    "source": reference, "placement": placement,
                                }, {"wiki_id": wiki, **topic}, sender=agent)["result"]["fact_id"]
                        command("knowledge.dismiss_proposed", "wiki-proposed-aside", {"reason": "Outside Keeps"},
                                {"wiki_id": wiki, "fact_id": facts["aside"]}, {"fact_revision": 1})
                        answer = {"wiki": wiki, "source": source, "facts": facts, "keeper": agent}
                    elif "--wiki-reading-fixture" in sys.argv and request["method"] == "wiki_reading_suggestions":
                        for index, name in enumerate(("Railways", "Coast", "Birds", "Weather", "Forests", "Travel archive")):
                            command("knowledge.propose", f"wiki-reading-suggestion-{index}", {
                                "subject": name, "words": f"The survey includes {name}.", "why": "Outside Keeps",
                                "source": {"kind": "message", "ref": request["source"]}, "new_wiki": {"name": name},
                            }, {"wiki_id": request["wiki"], "topic_id": "t1"}, sender=request["keeper"])
                        answer = store().view(request["keeper"], "knowledge_wiki_suggestions", {"wiki_id": request["wiki"]})
                    elif "--wiki-reading-fixture" in sys.argv and request["method"] == "wiki_nightly_ask":
                        wiki, keeper = request["wiki"], request["keeper"]
                        mode = store().view(keeper, "knowledge_reading_mode", {"topic_id": "t1", "keeper_id": keeper})
                        if mode.get("mode") == "nightly":
                            count = store().view(keeper, "knowledge_wiki_suggestions", {"wiki_id": wiki})["count"]
                            body = request["body"]
                            if count:
                                noun = "wiki" if count == 1 else "wikis"
                                body += f"\n\n{count} possible new {noun}"
                            question = {"actor_id": actor, "text": "Review tonight’s Wiki facts?", "default": "Review", "reason": None,
                                        "options": ["Review", "Record all", "Skip tonight"]}
                            answer = command("message.post", request["operation_id"], {
                                "body": body, "intent": "ask", "addressees": [actor],
                                "divergence_reason": "A nightly review is a new subject in this fixture.",
                                "subjects": [{"kind": "wiki", "ref": wiki}],
                                "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [question]},
                            }, {"topic_id": "t1"}, sender=keeper)["result"]["message_id"]
                        else:
                            answer = None
                    elif (request["method"] == "wiki_proposed_refresh"
                          and any(flag in sys.argv for flag in ("--wiki-proposed-fixture", "--wiki-frame-fixture"))):
                        topic = store().view(actor, "topic", {"topic_id": "t1"})["topic"]
                        run = request["run"]
                        answer = command("wiki.update", f"wiki-proposed-refresh-{run}",
                                         {"keeps": f"Travel records {run}"}, {"wiki_id": request["wiki"]},
                                         {"topic_revision": topic["version"]})
                    elif "--wiki-proposed-fixture" in sys.argv and request["method"] == "wiki_proposed_add_place":
                        name = request.get("name", "Harbor landing")
                        answer = command("knowledge.wiki_page_create", f"wiki-proposed-add-place-{name}", {
                            "name": name, "kind": "Place", "allow_duplicate": False,
                            "instructions": "", "attachments": [], "photo_ref": None,
                        }, {"wiki_id": request["wiki"]})
                    elif "--wiki-proposed-fixture" in sys.argv and request["method"] == "wiki_proposed_crowd":
                        agent = request["keeper"]
                        start, count = request.get("start", 0), request.get("count", 13)
                        for number in range(start, start + count):
                            result = command("knowledge.propose", f"wiki-proposed-crowd-{number}", {
                                "subject": "Sam Rivera", "words": f"Recorded trip {number + 1} in Sam’s travel log.",
                                "why": "Fits Keeps", "source": {"kind": "message", "ref": request["source"]},
                                "placement": {"page_id": request["page"], "field": "Observation", "section": "Travel"},
                            }, {"wiki_id": request["wiki"], "topic_id": "t1"}, sender=agent)
                            if result["status"] != "committed":
                                raise ValueError(result)
                        answer = {"count": count}
                    elif "--wiki-timeline-fixture" in sys.argv and request["method"] == "wiki_timeline_setup":
                        from fixtures.wiki_timeline_1012 import setup
                        answer = setup(command, path, request["day"], on_team("wiki-timeline"), actor,
                                       plain_facts=request.get("plain_facts", False),
                                       long_rows=request.get("long_rows", False))
                    elif "--wiki-timeline-fixture" in sys.argv and request["method"] == "wiki_timeline_question":
                        from fixtures.wiki_timeline_1012 import add_question
                        answer = add_question(command, request["wiki"], request["page"], request["keeper"])
                    elif "--wiki-table-fixture" in sys.argv and request["method"] == "wiki_table_setup":
                        from fixtures.wiki_table_1013 import setup
                        answer = setup(command, on_team("wiki-table"))
                    elif "--wiki-table-fixture" in sys.argv and request["method"] == "wiki_records_table_setup":
                        from fixtures.wiki_table_1013 import record_setup
                        answer = record_setup(command, on_team("wiki-table"))
                    elif "--wiki-table-fixture" in sys.argv and request["method"] == "wiki_record_update":
                        answer = command("knowledge.supersede", "record-table-update", {
                            "subject": "Final inspection letter", "words": "That the permit is signed",
                            "sources": [{"kind": "message", "ref": request["source"]}],
                        }, {"fact_id": request["fact_id"]}, {"fact_revision": 2})
                    elif "--wiki-table-fixture" in sys.argv and request["method"] == "wiki_record_touch_setup":
                        from fixtures.wiki_table_1013 import record_touch_setup
                        # Exercise a Wiki whose Status field accepts more than one current value.
                        with sqlite3.connect(str(path)) as fixture_db:
                            fixture_db.execute(
                                "UPDATE knowledge_fields SET cardinality='many' WHERE topic_id='t1' AND name_key='status'"
                            )
                        answer = record_touch_setup(command, request["page"], request["section"], request["source"])
                    elif "--wiki-table-fixture" in sys.argv and request["method"] == "wiki_records_without_status":
                        answer = command("knowledge.page_view_set", "record-table-without-status", {
                            "section": request["section"], "kind": "table", "rows": "records", "order": "name",
                            "columns": ["It settles", "From"],
                        }, {"page_id": request["page"]}, {"view_revision": 2})
                    elif "--wiki-table-fixture" in sys.argv and request["method"] == "wiki_table_offer":
                        from fixtures.wiki_table_1013 import offer
                        answer = offer(command, request["wiki"], request["table"], request["agent"],
                                       request["topic"], request["dossier"], request["name"])
                    elif "--wiki-table-fixture" in sys.argv and request["method"] == "wiki_table_rename":
                        answer = command("knowledge.page_rename", "table-rename-" + request.get("step", "vendor"),
                                         {"name": request["name"]},
                                         {"page_id": request["page_id"]})
                    elif "--wiki-timeline-fixture" in sys.argv and request["method"] == "wiki_timeline_add":
                        from fixtures.wiki_timeline_1012 import add_fact
                        answer = add_fact(command, request["page"], request.get("key", "permit"),
                                          request.get("words", "Permit signed"), request["day"],
                                          section=request.get("section", "Milestones"))
                    elif "--wiki-timeline-fixture" in sys.argv and request["method"] == "wiki_row_task_add":
                        answer = command("knowledge.task_add", "wiki-row-task-" + request["section"], {
                            "section": request["section"], "subject": request["words"], "words": request["words"],
                            "sources": [], "date_ms": request["day"],
                        }, {"page_id": request["page"]})
                    elif "--wiki-timeline-fixture" in sys.argv and request["method"] == "wiki_timeline_rename":
                        answer = command("knowledge.page_rename", "timeline-rename-" + request["step"],
                                         {"name": request["name"]}, {"page_id": request["page"]})
                    elif "--wiki-timeline-fixture" in sys.argv and request["method"] == "wiki_timeline_keeper_name":
                        with sqlite3.connect(str(path)) as fixture_db:
                            fixture_db.execute("UPDATE actors SET name=? WHERE id=?", (request["name"], request["keeper"]))
                        answer = {"name": request["name"]}
                    elif "--wiki-timeline-fixture" in sys.argv and request["method"] == "wiki_timeline_remove_keeper":
                        topic = store().view(actor, "topic", {"topic_id": "t1"})["topic"]
                        answer = command("wiki.update", "timeline-clear-keeper", {"keeper_id": None},
                                         {"wiki_id": request["wiki"]}, {"topic_revision": topic["version"]})
                    elif "--wiki-links-fixture" in sys.argv and request["method"] == "wiki_links_setup":
                        private_actor = "fixture-notebook-agent"
                        private_topic = command("workspace.create", "wiki-links-private-workspace", {
                            "id": "wiki-links-private", "title": "Private survey", "team": [],
                        }, sender=private_actor)["result"]["conversation_id"]

                        def wiki_of(topic, key, title, sender=None):
                            made = command("wiki.create", "wiki-links-" + key, {"name": title, "purpose": "keeps"},
                                           {"topic_id": topic}, sender=sender)
                            assert made["status"] == "committed", made
                            return made["result"]["wiki_id"]

                        def page_in(wiki, key, title, sender=None):
                            made = command("knowledge.wiki_page_create", "wiki-links-" + key, {
                                "name": title, "kind": "Place", "allow_duplicate": False, "instructions": "",
                                "attachments": [], "photo_ref": None,
                            }, {"wiki_id": wiki}, sender=sender)
                            assert made["status"] == "committed", made
                            return made["result"]["page_id"]

                        wiki = wiki_of("t1", "public", "Harbor records")
                        other = wiki_of("t1", "other", "Harbor surveys")
                        page = page_in(wiki, "pier", "Outer Pier")
                        next_page = page_in(wiki, "beacon", "Beacon Point")
                        other_page = page_in(other, "survey", "East Pier Survey")
                        opening = {"opening_id": "wiki-links-foreign-opening"}
                        foreign_topic = "wiki-links-foreign-topic"
                        draft = command("opening.save", "wiki-links-foreign-save", {
                            "workspace_id": "w1", "topic_id": foreign_topic, "title": "Field notes",
                            "participants": [], "body": "", "attachments": [],
                        }, opening, {"opening_revision": 0})
                        assert draft["status"] == "committed", draft
                        published = command("opening.publish", "wiki-links-foreign-publish", {}, opening,
                                            {"opening_revision": 1})
                        assert published["status"] == "committed", published
                        foreign_wiki = wiki_of(foreign_topic, "foreign", "Field guide")
                        foreign_page = page_in(foreign_wiki, "foreign-page", "Far Pier Survey")
                        secret_wiki = wiki_of(private_topic, "private", "Private Guide", private_actor)
                        secret_page = page_in(secret_wiki, "secret", "Restricted Survey", private_actor)
                        posted = command("message.post", "wiki-links-from-feed", {
                            "body": f"Read the [pier records](?topic=t1&wiki={wiki}&page={page}).",
                        }, {"topic_id": "t1"})
                        assert posted["status"] == "committed", posted
                        answer = {"wiki": wiki, "page": page, "next_page": next_page, "other_wiki": other,
                                  "other_page": other_page, "foreign_topic": foreign_topic,
                                  "foreign_wiki": foreign_wiki, "foreign_page": foreign_page,
                                  "message": posted["result"]["message_id"], "private_topic": private_topic,
                                  "private_wiki": secret_wiki, "private_page": secret_page}
                    elif "--wiki-links-fixture" in sys.argv and request["method"] == "wiki_links_delete":
                        key = "wiki-links-delete-" + request["step"]
                        answer = command("knowledge.page_retire", key, {}, {"page_id": request["page"]})
                        assert answer["status"] == "committed", answer
                    elif "--wiki-links-fixture" in sys.argv and request["method"] == "wiki_links_undo":
                        key = "wiki-links-undo-" + request["step"]
                        answer = command("knowledge.page_restore", key, {}, {
                            "page_id": request["page"], "operation_id": request["operation_id"],
                        }, {"page_revision": request["page_revision"]})
                        assert answer["status"] == "committed", answer
                    elif "--wiki-panels-fixture" in sys.argv and request["method"] == "wiki_panels_setup":
                        from unittest.mock import patch
                        topic = {"topic_id": "t1"}
                        keeper = on_team("wiki-panels")

                        def committed(kind, key, args, target, expected=None, sender=None):
                            result = command(kind, "wiki-panels-" + key, args, target, expected or {}, sender=sender)
                            assert result["status"] == "committed", result
                            return result["result"]

                        wiki = committed("wiki.create", "wiki", {
                            "name": "Harbor records", "purpose": "keeps", "keeper_id": keeper,
                        }, topic)["wiki_id"]
                        page, other = (committed("knowledge.page_create", key, {"name": name, "kind": "Place"}, topic)["page_id"]
                                       for key, name in (("harbor", "Main Harbor"), ("pier", "Outer Pier")))
                        with sqlite3.connect(str(path)) as fixture_db:
                            fixture_db.executemany("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                                                   [(wiki, page, 0), (wiki, other, 1)])
                        message = committed("message.post", "sources", {
                            "body": "Harbor service and safety notes.", "divergence_reason": "A separate source for the fixture.",
                        }, topic)["message_id"]
                        source = {"kind": "message", "ref": message}

                        def placed(key, at, target, section, field, words, value, pin=False, sources=(),
                                   names=(), unchecked=None):
                            with patch("aim_next.knowledge._now_ms", return_value=at):
                                args = {"subject": field, "words": words, "sources": list(sources), "names": list(names)}
                                if unchecked is not None:
                                    args["unchecked"] = unchecked
                                fact = committed("knowledge.add", key, args, topic)
                            fact_target = {"fact_id": fact["fact_id"]}
                            with patch("aim_next.knowledge_pages._now_ms", return_value=at):
                                row = committed("knowledge.place", "place-" + key, {
                                    "page_id": target, "section": section, "field": field, "value": value,
                                }, fact_target, {"fact_revision": fact["fact_revision"]})
                            if pin:
                                row = committed("knowledge.pin", "pin-" + key, {"pinned": True}, fact_target,
                                                {"fact_revision": row["fact_revision"]})
                            return fact_target | {"fact_revision": row["fact_revision"]}

                        placed("ferry", 10, page, "About", "Ferries", "Harbor ferries cross every hour.", "Every hour",
                               pin=True, sources=[source])
                        placed("fuel", 11, page, "About", "Fuel", "Spare fuel is stored inland.", "Inland", sources=[source])
                        placed("clinic", 12, page, "Safety", "Clinic", "The clinic is open on weekdays.", "Weekdays", pin=True)
                        figure_data = {}
                        if request.get("figures"):
                            figures = [
                                ("multiline", 41, "About", "Multiline", "Line\nTwo", "Survey report", True),
                                ("long", 40, "About", "Long reading", "123456789012345", "Survey report", True),
                                ("cost", 39, "About", "Cost", "$18,400", "Installer’s invoice", False),
                                ("saved", 38, "About", "Saved so far", "≈ $530", "Against last year’s bills", True),
                                ("switched", 37, "About", "Switched on", " April 24, 2026 ", "Installer’s report", True),
                                ("estimate", 36, "About", "Paid back", "2036", "Forecast workbook", False),
                                ("disputed", 35, "Safety", "Old reading", "18 dB", "Previous survey", False),
                            ]
                            for key, at, section, label, value, citation, checked in figures:
                                fact = placed(key, at, page, section, label, f"{label} is {value}.", value,
                                              pin=True, sources=[dict(source, label=citation)],
                                              unchecked="Estimate, not checked" if key == "estimate" else "")
                                target = {"fact_id": fact["fact_id"]}
                                revision = {"fact_revision": fact["fact_revision"]}
                                if checked:
                                    committed("knowledge.confirm", key + "-check", {}, target, revision)
                                elif key == "disputed":
                                    committed("knowledge.mark_wrong", key + "-wrong", {}, target, revision)
                            placed("empty", 34, page, "About", "Blank value", "These words fill the blank value.", "", pin=True)
                            figure_data["note_pin"] = placed("note-pin", 33, page, "Notes", "Noise limit",
                                                            "The noise limit is 27 dB.", "27 dB", pin=True)
                            figure_data["name_pin"] = placed("name-pin", 32, page, "Contacts", "Coordinator",
                                                            "Mira Lane is the coordinator.", "Mira Lane",
                                                            pin=True, names=["Mira Lane"])
                            placed("place-pin", 31, page, "Contacts", "Meeting point",
                                   "Meet at Outer after the inspection.", "Outer", pin=True, names=["Outer"])
                        if request.get("integrations"):
                            placed("radio", 14, page, "Operations", "Radio", "The radio uses channel four.", "Channel four", pin=True)
                            placed("desk", 15, page, "Operations", "Desk", "The desk is upstairs.", "Upstairs")
                            placed("visitor", 16, page, "Operations", "Visitor", "Lena Grove arrives tomorrow.",
                                   "Lena Grove", names=["Lena Grove"])
                        if request.get("marks"):
                            named = placed("named", 17, page, "About", "Route",
                                           "Outer  Pier guides boats into harbor.", "Outer Pier", names=["Outer Pier"],
                                           unchecked="Chart, not checked")
                            placed("estimate", 18, page, "About", "Deck", "The deck will last about ten more years",
                                   "Ten more years", unchecked="Estimate, not checked")
                            disputed = placed("disputed", 18, page, "Reports", "Signal",
                                              "The first signal already sounded.", "Already sounded")
                            committed("knowledge.mark_wrong", "dispute", {}, {"fact_id": disputed["fact_id"]},
                                      {"fact_revision": disputed["fact_revision"]})
                            earlier = placed("closed", 19, page, "About", "Steps",
                                             "The outer steps are closed all winter.", "Closed")
                            committed("knowledge.mark_wrong", "dispute-closed", {}, {"fact_id": earlier["fact_id"]},
                                      {"fact_revision": earlier["fact_revision"]})
                            for index in range(28):
                                args = {"subject": "Harbor route", "words": "Harbor proposal %d." % index,
                                        "why": "From the harbor report", "source": source,
                                        "placement": {"page_id": page, "section": "Offers", "field": "Route"}}
                                if index == 0:
                                    args["words"] = ("Harbor workers will finish repainting the warning signs "
                                                     "between Outer Pier and the harbor entrance before the next survey.")
                                if index == 1:
                                    args.update(words="The café reopens in April.",
                                                placement={"page_id": page, "section": "About", "field": "Café"})
                                with patch("aim_next.wiki_proposals._now_ms", return_value=20 + index):
                                    proposed = committed("knowledge.propose", "inline-%d" % index, args,
                                                         {"wiki_id": wiki, **topic}, sender=keeper)
                                if index == 0:
                                    inline = {"id": proposed["fact_id"], "words": args["words"]}
                                if index == 2:
                                    stale_inline = proposed["fact_id"]
                        linked = [placed("lantern", 13, other, "About", "Light", "The pier lantern flashes twice.", "Two flashes",
                                         pin=True)]
                        for index in range(20):
                            field = "Survey marker %02d" % index
                            placed("marker-%d" % index, 30 + index, other, "About", field,
                                   field + " is in place.", "In place")
                        for index in range(12):
                            fact = committed("knowledge.add", "linked-%d" % index, {
                                "subject": "Harbor references", "words": "Harbor reference %02d." % index, "sources": [],
                            }, topic)
                            linked.append({"fact_id": fact["fact_id"], "fact_revision": fact["fact_revision"]})
                        committed("knowledge.page_link", "link", {"linked": True, "facts": linked}, {"page_id": page})
                        proposal = committed("knowledge.propose", "question", {
                            "subject": "Storms", "words": "Who issues the storm warnings?", "why": "Open question",
                            "source": source, "kind": "question",
                            "placement": {"page_id": page, "section": "Safety", "field": "Storms"},
                        }, {"wiki_id": wiki, "topic_id": "t1"}, sender=keeper)
                        committed("knowledge.record_proposed", "record", {
                            "facts": [{"fact_id": proposal["fact_id"], "fact_revision": 1}],
                        }, {"wiki_id": wiki})
                        item = "wiki-panels-mention"
                        committed("memory.create", "mention", {
                            "title": "Notebook harbor survey", "body": f"See [Main Harbor](?wiki_page={page}).",
                            "attachments": [], "references": [],
                        }, {"item_id": item, "owner_scope": {"kind": "workspace", "id": "w1"}}, {"item_revision": 0})
                        log = "wiki-panels-log"
                        log_topic = {"topic_id": log}
                        log_draft = {"draft_id": "wiki-panels-log-draft"}
                        committed("draft.save", "log-save", {
                            "source_ref": {"kind": "new_topic", "id": log, "workspace_id": "w1"},
                            "generation": "wiki-panels-log-generation", "topic_id": log, "body": "Harbor log.",
                            "opening": {"workspace_id": "w1", "title": "Harbor log", "participants": []},
                        }, log_draft, {"draft_revision": 0})
                        submission = "wiki-panels-log-submission"
                        committed("submission.prepare", "log-prepare", {
                            **log_draft, "submission_id": submission, "send_operation_id": "wiki-panels-log-send",
                        }, log_topic, {"draft_revision": 1})
                        committed("topic.create_and_send", "log-send", {"submission_id": submission}, log_topic)
                        log_note = "wiki-panels-log-note"
                        committed("memory.create", "log-mention", {
                            "title": "Harbor log excerpt", "body": f"Compare [Main Harbor](?wiki_page={page}).",
                            "attachments": [], "references": [],
                        }, {"item_id": log_note, "owner_scope": {"kind": "topic", "id": log}}, {"item_revision": 0})
                        answer = {"page": page, "other": other, "message": message, "note": item, "log": log, "log_note": log_note,
                                  "keeper_name": store().view(actor, "knowledge_wiki_contents", {"wiki_id": wiki})["wiki"]["keeper"]["name"],
                                  **figure_data}
                        if request.get("marks"):
                            answer.update(named=named, inline=inline, stale_inline=stale_inline, wiki=wiki)
                    elif "--wiki-panels-fixture" in sys.argv and request["method"] == "wiki_panels_unpin":
                        fact = request["fact"]
                        answer = command("knowledge.pin", "wiki-panels-unpin", {"pinned": False},
                                         {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
                    elif "--wiki-panels-fixture" in sys.argv and request["method"] == "wiki_panels_dispute":
                        fact = request["fact"]
                        answer = command("knowledge.mark_wrong", "wiki-panels-dispute", {},
                                         {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
                    elif "--wiki-panels-fixture" in sys.argv and request["method"] == "wiki_panels_confirm":
                        target = request["fact"]
                        answer = command("knowledge.confirm", "wiki-panels-mark-confirm", {},
                                         {"fact_id": target["fact_id"]}, {"fact_revision": target["fact_revision"]})
                    elif "--wiki-panels-fixture" in sys.argv and request["method"] == "wiki_panels_dismiss_inline":
                        answer = command("knowledge.dismiss_proposed", "wiki-panels-dismiss-inline", {"reason": "dismissed"},
                                         {"wiki_id": request["wiki"], "fact_id": request["fact"]}, {"fact_revision": 1})
                    elif request["method"] == "wiki_panels_neighbor" and (
                            "--wiki-panels-fixture" in sys.argv or "--wiki-frame-fixture" in sys.argv):
                        key, place, words = (request[field] for field in ("key", "place", "words"))
                        added = command("knowledge.add", key + "-add", {
                            "subject": "Neighbor", "words": words, "sources": [],
                        }, {"topic_id": "t1"})
                        assert added["status"] == "committed", added
                        fact = added["result"]
                        target = {"fact_id": fact["fact_id"]}
                        if place == "footer":
                            answer = command("knowledge.page_link", key + "-link", {
                                "linked": True, "facts": [target | {"fact_revision": fact["fact_revision"]}],
                            }, {"page_id": request["page"]})
                        else:
                            answer = command("knowledge.place", key + "-place", {
                                "page_id": request["page"], "field": "Neighbor",
                                "section": request.get("section", "Operations"),
                            }, target, {"fact_revision": fact["fact_revision"]})
                            assert answer["status"] == "committed", answer
                            if place == "pinned":
                                answer = command("knowledge.pin", key + "-pin", {
                                    "pinned": True,
                                }, target, {"fact_revision": answer["result"]["fact_revision"]})
                    elif "--wiki-panels-fixture" in sys.argv and request["method"] == "wiki_panels_reply":
                        answer = command("message.post", request["key"], {
                            "body": "The new response leaves the discussion control in place.",
                            "subjects": [{"kind": "fact", "ref": request["fact"]}],
                        }, {"topic_id": "t1"})
                    elif "--wiki-panels-fixture" in sys.argv and request["method"] == "wiki_panels_unrelated_fact":
                        key = request["operation_id"]
                        result = command("knowledge.add", key + "-add", {
                            "subject": "Other page news", "words": "A new marker was placed on the pier.", "sources": [],
                        }, {"topic_id": "t1"})
                        assert result["status"] == "committed", result
                        fact = result["result"]
                        answer = command("knowledge.place", key + "-place", {
                            "page_id": request["other"], "field": "News", "section": "Other",
                        }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
                    elif "--wiki-comment-deadline-fixture" in sys.argv and request["method"] == "wiki_comment_deadline_setup":
                        from fixtures.research_home_sections_1153 import add_section_fact, setup
                        answer = setup(command, store, path, actor, sources[0]["id"])
                        home, wiki = answer["home"], answer["wiki"]
                        if request.get("notice_only", False):
                            withdrawn = command("message.withdraw", "1155-withdraw-digest", {},
                                                {"message_id": answer["digest"]}, sender=answer["keeper"])
                            assert withdrawn["status"] == "committed", withdrawn
                        contents = store().view(actor, "knowledge_wiki_contents", {"wiki_id": wiki})
                        concept = next(row["id"] for row in contents["items"] if row["name"] == "Tidal flow")
                        answer["concept"] = concept
                        notices = request.get("for_you", False)
                        answer["dated"] = add_section_fact(command, home, "1151-dated", "Dates",
                            "Send views about the channel to the survey desk.", at=None if notices else 21, field="You can",
                            date_ms=request["future"])
                        answer["undated"] = add_section_fact(command, home, "1151-undated", "Findings",
                            "The survey desk welcomes early notes.", at=11, field="You can")
                        for number in range(22):
                            add_section_fact(command, home, "1151-finding-%d" % number, "Findings",
                                             "Field observation %d." % number, at=12 + number)
                        answer["ordinary"] = add_section_fact(command, concept, "1151-page", "Dates",
                            "Send notes about the tide to the survey desk.", at=None if notices else 25, field="You can",
                            date_ms=request["future"])
                        command("knowledge.page_view_set", "1151-page-timeline", {
                            "section": "Dates", "kind": "timeline",
                        }, {"page_id": concept}, {"view_revision": 0})
                    elif "--wiki-comment-deadline-fixture" in sys.argv and request["method"] == "wiki_comment_deadline_add":
                        from fixtures.research_home_sections_1153 import add_section_fact
                        answer = add_section_fact(command, request["page"], "1151-tide-note", "Dates",
                            "A later tide measurement is ready.", date_ms=request["date"])
                    elif "--wiki-comment-deadline-fixture" in sys.argv and request["method"] == "wiki_comment_deadline_change":
                        fact = request["fact"]
                        answer = command("knowledge.place", request["operation"], {
                            "page_id": request["page"], "section": "Dates", "field": "You can",
                            "date_ms": request["date"],
                        }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
                    elif "--wiki-research-sections-fixture" in sys.argv and request["method"] == "wiki_research_sections_setup":
                        from fixtures.research_home_sections_1153 import list_sample, setup
                        answer = setup(command, store, path, actor, sources[0]["id"], records=request.get("records", False))
                        if request.get("list_sample"):
                            answer = list_sample(command, answer)
                    elif "--wiki-research-sections-fixture" in sys.argv and request["method"] == "wiki_research_sections_add":
                        from fixtures.research_home_sections_1153 import add_section_fact
                        answer = add_section_fact(
                            command, request["page"], request.get("key", "agent"),
                            request.get("section", "Water levels"),
                            request.get("words", "The marker reads 34 cm at ebb."), sender=request["keeper"],
                            at=request.get("at"),
                        )
                    elif "--wiki-research-sections-fixture" in sys.argv and request["method"] == "wiki_research_section_question":
                        question = command(
                            "knowledge.wiki_questions", "1165-section-question",
                            {"questions": [request["words"]]}, {"wiki_id": request["wiki"]},
                        )["result"]["facts"][0]
                        answer = command("knowledge.place", "1165-place-section-question", {
                            "page_id": request["page"], "field": "Question",
                            "section": request.get("section", "Findings"),
                        }, {"fact_id": question["fact_id"]}, {"fact_revision": question["fact_revision"]})["result"]
                    elif "--wiki-research-sections-fixture" in sys.argv and request["method"] == "wiki_research_sections_note":
                        from fixtures.research_home_sections_1153 import save_note
                        answer = save_note(command, request["page"])
                    elif "--wiki-research-sections-fixture" in sys.argv and request["method"] == "wiki_research_sections_update_site":
                        site = request["site"]
                        answer = command("knowledge.supersede", "1107-sites-status", {
                            "subject": "North Pier", "words": "Ready for survey", "sources": [],
                        }, {"fact_id": site["fact_id"]}, {"fact_revision": site["fact_revision"]})
                    elif "--wiki-picture-fixture" in sys.argv and request["method"] == "wiki_picture_setup":
                        from wiki_research_home_1028 import research_home_fixture
                        answer = research_home_fixture(command, store, path, actor, sources[0]["id"])
                        on_team("1150-reader")
                        target = {"wiki_id": answer["wiki"]}
                        frame = store().view(actor, "knowledge_wiki_contents", target)
                        concept = next(page for page in frame["items"] if page["name"] == "Tidal flow")
                        answer["concept"] = concept["id"]
                        command("wiki.update", "1150-approve", {"approve_first": True}, target,
                                {"topic_revision": frame["topic_revision"]})
                    elif "--wiki-picture-fixture" in sys.argv and request["method"] == "wiki_picture_offer":
                        variant, wiki, home, concept, keeper = (
                            request[key] for key in ("variant", "wiki", "home", "concept", "keeper"))
                        page = concept if variant == "page" else home
                        args = {"wiki_id": wiki, "page_id": page}
                        revision = store().view(actor, "knowledge_wiki_sections", args).get("picture_revision", 0)
                        op = "1150-offer-" + variant
                        size = [484, 16] if variant == "shallow" else [484, 280]
                        attached = published(op, [{"name": "Tidal chart.png", "png": size}], keeper)
                        message = command("message.post", op + "-source", {
                            "body": "A synthetic chart of the unnamed test estuary.",
                            "divergence_reason": "Separate fixture source for the offered chart",
                            "attachments": attached,
                        }, {"topic_id": "t1"}, sender=keeper)["result"]["message_id"]
                        picture = {
                            "message_id": message, "media_id": attached[0]["id"], "noun": "plan" if variant == "newer" else "map",
                            "alt": request["alt"],
                            "legend": [{"colour": "#447768", "words": "W" * 128 if variant == "shallow" else "Open"},
                                       {"colour": "#663344", "words": "Closed"}],
                            "source": {"name": "Estuary survey", "date_ms": 1704067200000,
                                       "url": "https://example.org/estuary"},
                            "pins": [
                                {"number": 1, "x": 48, "y": 40, "main": True,
                                 "target": {"section": "Research findings", "row": "Finding 1"}},
                                {"number": 2, "x": 51, "y": 40,
                                 "target": {"section": "Research findings", "row": "Finding 2"}},
                                {"number": 3, "x": 76, "y": 76, "target": {"page_id": concept}},
                                {"number": 9, "x": 0, "y": 100, "target": {
                                    "section": "Open questions", "row": "Did the inlet change?"}},
                            ] if variant != "page" else [],
                        }
                        answer = command("knowledge.page_picture_set", op, picture, args,
                                         {"picture_revision": revision}, sender=keeper)
                        assert answer["result"]["offered"] is True, answer
                        answer["carrier"] = message
                    elif "--wiki-picture-fixture" in sys.argv and request["method"] == "wiki_picture_refresh":
                        operation = request["operation"]
                        label = "Research observation " + operation
                        fact = command("knowledge.add", operation + "-add", {
                            "subject": label, "words": label + ".", "sources": [],
                        }, {"topic_id": "t1"})["result"]
                        answer = command("knowledge.place", operation + "-place", {
                            "page_id": request["home"], "section": "Research findings", "field": label,
                        }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
                    elif "--wiki-picture-fixture" in sys.argv and request["method"] == "wiki_picture_agent_reader":
                        assert reader_server is None
                        reader_server = serve(as_actor="fixture-notebook-agent")
                        reader_thread = threading.Thread(target=reader_server.serve_forever,
                                                         kwargs={"poll_interval": 0.01}, daemon=True)
                        reader_thread.start()
                        answer = {"origin": reader_server.origin}
                    elif "--wiki-research-home-fixture" in sys.argv and request["method"] == "wiki_research_home_setup":
                        from wiki_research_home_1028 import research_home_fixture
                        answer = research_home_fixture(command, store, path, actor, sources[0]["id"])
                    elif "--wiki-research-home-fixture" in sys.argv and request["method"] == "wiki_research_home_questions":
                        batch = request["batch"]
                        answer = command("knowledge.wiki_questions", f"1142-questions-{batch}",
                                         {"questions": [f"Survey question {batch}-{index}?"
                                                        for index in range(request["count"])]},
                                         {"wiki_id": request["wiki"]})
                    elif "--wiki-research-home-fixture" in sys.argv and request["method"] == "wiki_research_home_rename":
                        target = {"wiki_id": request["wiki"]}
                        revision = store().view(actor, "knowledge_wiki", target)["topic_revision"]
                        answer = command("wiki.update", "1142-rename-wiki", {"name": request["name"]},
                                         target, {"topic_revision": revision})
                    elif "--wiki-research-home-fixture" in sys.argv and request["method"] == "wiki_research_home_answer":
                        opening = store().view(actor, "knowledge_research", {"wiki_id": request["wiki"]})
                        current = opening["opening_question"]["answer"]
                        fact = {"fact_id": current["id"]}
                        expected = {"fact_revision": current["revision"]}
                        if request.get("disputed"):
                            answer = command("knowledge.mark_wrong", "1147-dispute", {}, fact, expected)
                        else:
                            sources = [{"kind": source["kind"], "ref": source["ref"], "label": source["label"]}
                                       for source in current["sources"]]
                            answer = command("knowledge.supersede", "1147-answer-" + request["version"],
                                             {"subject": current["subject"], "words": request["words"],
                                              "sources": sources}, fact, expected)
                    elif "--wiki-research-home-fixture" in sys.argv and request["method"] == "wiki_research_home_other_topic":
                        origin = command("knowledge.research", "1142-origin-topic", {"query": "Survey the other inlet"},
                                         {"workspace_id": "w1"})["result"]
                        topic_id = origin["topic"]["id"]
                        words = "Does the other inlet flood?"
                        wiki = {"wiki_id": request["wiki"]}
                        fact = command("knowledge.propose", "1142-remote-question", {
                            "kind": "question", "subject": words, "words": words, "why": "Check the other inlet",
                            "source": {"kind": "message", "ref": origin["message_id"]},
                        }, dict(wiki, topic_id=topic_id), sender=request["keeper"])["result"]
                        entry = {key: fact[key] for key in ("fact_id", "fact_revision")}
                        command("knowledge.record_proposed", "1142-keep-remote-question", {"facts": [entry]}, wiki)
                        answer = {"topic_id": topic_id, "ref": fact["fact_id"], "words": words}
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_frame_setup":
                        topic = {"topic_id": "t1"}
                        wiki = command("wiki.create", "wiki-frame-create", {
                            "name": "Harbor Field Guide", "purpose": "keeps" if request.get("records") else "learns",
                            "keeps": "Life by the harbor",
                        }, topic)["result"]["wiki_id"]
                        name = "Harbor " + "F" * 293
                        project_name = "Restore the pier and document the harbor survey"
                        command("workspace.create", "wiki-frame-source", {
                            "id": "wiki-frame-origin", "title": "Harbor survey", "team": ["fixture-notebook-agent"],
                        })
                        with sqlite3.connect(str(path)) as fixture_db:
                            fixture_db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                                               "VALUES ('wiki-origin-topic','wiki-frame-origin','Field notes',?,1)", (actor,))
                            fixture_db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                                               "VALUES ('wiki-long-subtitle','w1',?,?,1)",
                                               ("West Pier source " + "with extensive provenance " * 12, actor))
                            fixture_db.executemany("INSERT INTO topic_summaries(topic_id,message_count) VALUES (?,0)",
                                                   [("wiki-origin-topic",), ("wiki-long-subtitle",)])
                        source = {"topic_id": "wiki-origin-topic"}
                        survey_file = published("wiki-frame-survey-file", [{"name": "Survey.txt", "text": "A survey observation."}], actor)
                        command("message.post", "wiki-origin-opening", {
                            "body": "Harbor survey field notes.", "attachments": survey_file,
                        }, source)
                        file_sources = [{"kind": "file", "ref": survey_file[0]["id"], "label": "Survey.txt"}]
                        file_refs = [survey_file[0]["id"]]
                        if request.get("discussions"):
                            command("message.post", "wiki-origin-discussion", {
                                "body": "A discussion about the survey.",
                                "subjects": [{"kind": "file", "ref": survey_file[0]["id"]}],
                            }, source)
                            extra_files = published("wiki-frame-more-files", [
                                {"name": "Quiet.txt", "text": "A file awaiting discussion."},
                                {"name": "Unfiled.txt", "text": "A file without a carrier."},
                            ], actor)
                            command("message.post", "wiki-origin-other-file", {
                                "body": "One more public file.", "attachments": extra_files[:1],
                            }, source)
                            for upload, title in zip(extra_files, ("Quiet.txt", "Unfiled.txt")):
                                file_sources.append({"kind": "file", "ref": upload["id"], "label": title})
                                file_refs.append(upload["id"])
                        page_topics = {"Person": source, "Place": {"topic_id": "wiki-long-subtitle"}}
                        pages = {}
                        for index, (kind, label) in enumerate([
                            ("Project", project_name), ("Plant", "Harbor grass"), ("Person", name),
                            ("Pet", "Milo"), ("Place", "West Pier"), ("constructor", "Harbor form"),
                        ]):
                            pages[kind] = command("knowledge.page_create", "wiki-frame-page-%d" % index, {
                                "name": label, "kind": kind,
                            }, page_topics.get(kind, topic))["result"]["page_id"]
                        facts = {}
                        for index, (section, field, words, value) in enumerate([
                            ("Health", "Vet", "Harbor health facts", "Dr. Marlowe"),
                            ("About", "Work", "Coordinates the harbor survey", "Survey lead"),
                            ("Notes", "Date", "The harbor notes were filed", "December"),
                        ]):
                            fact = command("knowledge.add", "wiki-frame-fact-%d" % index, {
                                "subject": field, "words": words, "sources": file_sources if section == "Health" else [],
                            }, source)["result"]
                            facts[section] = fact["fact_id"]
                            # Make the fixture's placement order independent of machine speed.
                            from unittest.mock import patch
                            with patch("aim_next.knowledge_pages._now_ms", return_value=index + 1):
                                command("knowledge.place", "wiki-frame-place-%d" % index, {
                                    "page_id": pages["Person"], "field": field, "section": section, "value": value,
                                }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
                        with sqlite3.connect(str(path)) as fixture_db:
                            fixture_db.executemany(
                                "INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                                [(wiki, page, index) for index, page in enumerate(pages.values())])
                            fixture_db.execute("UPDATE knowledge_pages SET done_ms=1 WHERE id=?", (pages["Project"],))
                        if request.get("discussions"):
                            for kind in ("Pet", "Place", "Project"):
                                origin = page_topics.get(kind, topic)
                                for index in range(2):
                                    words = "%s observation %d" % (kind, index + 1)
                                    value = command("knowledge.add", "wiki-frame-extra-%s-%d" % (kind, index), {
                                        "subject": words, "words": words, "sources": [],
                                    }, origin)["result"]
                                    command("knowledge.place", "wiki-frame-place-extra-%s-%d" % (kind, index), {
                                        "page_id": pages[kind], "field": words, "section": "About",
                                    }, {"fact_id": value["fact_id"]},
                                        {"fact_revision": value["fact_revision"]})
                        if request.get("paged_discussions"):
                            for index in range(51):
                                label = f"Grass observation {index + 1}"
                                fact = command("knowledge.add", f"wiki-paged-fact-{index}", {
                                    "subject": label, "words": label, "sources": [],
                                }, topic)["result"]
                                command("knowledge.place", f"wiki-paged-place-{index}", {
                                    "page_id": pages["Plant"], "field": label, "section": "About",
                                }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
                        answer = {"wiki": wiki, "page": pages["Person"], "name": name, "project_name": project_name,
                                  "owner": actor, "health": facts["Health"], "file_refs": file_refs}
                        if request.get("second_wiki"):
                            second = command("wiki.create", "wiki-frame-second-wiki", {
                                "name": "Harbor Archive", "purpose": "keeps",
                            }, topic)["result"]
                            answer["second_wiki"] = second["wiki_id"]
                        if request.get("create_offers"):
                            keeper = on_team("wiki-create-offers")
                            command("knowledge.research_agent", "wiki-create-researcher", {"agent_id": keeper},
                                    {"workspace_id": "w1"})
                            marked = "Dr. Mira Lane"
                            fact = command("knowledge.add", "wiki-create-mention", {
                                "subject": "Appointment", "words": "The appointment is with " + marked + ".",
                                "sources": [], "names": [marked],
                            }, topic)["result"]
                            command("knowledge.place", "wiki-create-mention-place", {
                                "page_id": pages["Pet"], "field": "Appointment", "section": "About",
                            }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
                            extra = command("knowledge.add", "wiki-create-other-mention", {
                                "subject": "Visit", "words": "Milo saw " + marked + ".", "sources": [],
                            }, topic)["result"]
                            for family_name in ("North", "West"):
                                command("knowledge.wiki_page_create", "wiki-create-taylor-" + family_name, {
                                    "name": "Taylor " + family_name, "kind": "Person", "allow_duplicate": False,
                                    "instructions": "", "attachments": [], "photo_ref": None,
                                }, {"wiki_id": wiki})
                            ambiguous = command("knowledge.add", "wiki-create-ambiguous-name", {
                                "subject": "Visits", "words": "Taylor visited on Sunday.",
                                "sources": [], "names": ["Taylor"],
                            }, topic)["result"]
                            command("knowledge.place", "wiki-create-ambiguous-place", {
                                "page_id": pages["Pet"], "field": "Visits", "section": "About",
                            }, {"fact_id": ambiguous["fact_id"]}, {"fact_revision": ambiguous["fact_revision"]})
                            answer.update(marked=marked, original=pages["Pet"], mention=fact["fact_id"], keeper=keeper,
                                          unplaced_mention=extra["fact_id"])
                        if request.get("project_status"):
                            answer.update(project_page=pages["Project"], plant_page=pages["Plant"])
                        if request.get("documents"):
                            page = pages["Project"]
                            files = published("wiki-documents", [
                                {"name": "Signed quote.pdf", "pdf": "%PDF-1.4\n%%EOF\n"},
                                {"name": "January bill.png", "png": [120, 60]},
                                {"name": "February bill.txt", "text": "February bill summary."},
                                {"name": "City permit for the shore installation and inspection with every survey record.pdf",
                                 "pdf": "%PDF-1.4\n%%EOF\n"},
                                {"name": "Installation.zip", "text": "archive"},
                                {"name": "Meter photo.png", "png": [120, 60]},
                                {"name": "Warranty.pdf", "pdf": "%PDF-1.4\n%%EOF\n"},
                                {"name": "Live survey.txt", "text": "Live survey observation."},
                                {"name": "Z archive.txt", "text": "An archived survey observation."},
                            ], actor)
                            grouped = command("message.post", "wiki-documents-bills", {
                                "body": "Two monthly bills.", "attachments": files[1:3],
                            }, source)["result"]["message_id"]
                            command("message.post", "wiki-documents-carrier", {
                                "body": "Direct document citations.", "attachments": files[:1] + files[3:8],
                            }, source)
                            command("message.post", "wiki-documents-archive", {
                                "body": "An archived document.", "attachments": files[8:],
                            }, topic)
                            note = command("knowledge.page_notes_open", "wiki-documents-notebook",
                                           {}, {"page_id": pages["Place"]})["result"]["item_id"]
                            quote = {"kind": "file", "ref": files[0]["id"]}
                            bills = {"kind": "message", "ref": grouped, "label": "Power bills"}
                            other_citations = [{"kind": "file", "ref": files[index]["id"]} for index in (3, 4, 5, 6, 8)]
                            initial = [quote, bills, *other_citations, {"kind": "page", "ref": note, "label": "Field notebook"}]
                            wiki_document_fact("wiki-document-recorded", page, "14 panels were signed for", initial)
                            wiki_document_fact("wiki-document-signed", page, "Signed quote includes a meter", [quote])
                            answer.update(documents_page=page, quote=quote["ref"], live_file=files[7]["id"],
                                          archive_file=files[8]["id"], grouped_file=files[2]["id"])
                        if request.get("notes"):
                            agent = on_team("wiki-notes-tab")
                            page = pages["Project"]
                            note = command("knowledge.page_notes_open", "wiki-notes-tab-open", {}, {"page_id": page})["result"]["item_id"]
                            line = "The pier lantern glows amber."
                            command("memory.revise", "wiki-notes-tab-revise", {
                                "title": project_name, "body": f"{line}\n\nA second observation.\n\n{line}\n\nThe survey ends here.",
                                "attachments": [], "references": [],
                            }, {"item_id": note}, {"item_revision": 1})
                            saved = {"kind": "page", "ref": note, "revision": 2, "line_start": 5, "line_end": 5}
                            for subject, extra in [("Lantern", {}), ("Check later", {"task": {"owner_id": agent}})]:
                                result = command("knowledge.propose", "wiki-notes-tab-" + subject, {
                                    "subject": subject, "words": line if not extra else "Check the west pier tomorrow.",
                                    "why": "From the harbor notes", "source": saved,
                                    "placement": {"page_id": page, "field": subject, "section": "About"},
                                    **extra,
                                }, {"wiki_id": wiki, "topic_id": "t1"}, sender=agent)
                                assert result["status"] == "committed", result
                            answer.update(note=note, notes_page=page, line=line)
                            if request.get("mentions"):
                                person = "p-00000000000000000000000000001023"
                                namesake = "p-00000000000000000000000000010231"
                                store().register_actor(person, "human", "Notes reader")
                                store().register_actor(namesake, "human", agent)
                                for member in (person, namesake):
                                    workspace = store().view(actor, "workspace", {"workspace_id": "w1"})["workspace"]
                                    joined = command("workspace.member_set", "wiki-notes-mentions-" + member,
                                                     {"actor_id": member, "present": True}, {"workspace_id": "w1"},
                                                     {"workspace_revision": workspace["version"]})
                                    assert joined["status"] == "committed", joined
                                answer.update(mention_agent=agent, mention_person=person, mention_namesake=namesake)
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_frame_refresh_name_row":
                        fact = command("knowledge.add", "wiki-create-refresh-fact", {
                            "subject": "Routine", "words": "Milo usually naps in the morning.", "sources": [],
                        }, {"topic_id": "t1"})["result"]
                        answer = command("knowledge.place", "wiki-create-refresh-place", {
                            "page_id": request["page"], "field": "Routine", "section": "About",
                        }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_frame_description_offer":
                        source = {"kind": "page", "ref": request["note"], "revision": request["revision"],
                                  "line_start": 1, "line_end": 1}
                        answer = command("knowledge.propose", "wiki-create-description-fact", {
                            "subject": "Office hours", "words": "Tuesday mornings", "why": "The saved description",
                            "source": source,
                            "placement": {"page_id": request["page"], "section": "About", "field": "Office hours"},
                        }, {"wiki_id": request["wiki"], "topic_id": "t1"}, sender=request["keeper"])
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_frame_pin_match":
                        answer = command("knowledge.pin", "wiki-create-pin-match", {"pinned": True},
                                         {"fact_id": request["fact"]}, {"fact_revision": 1})
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_frame_project_status":
                        key = request["key"]
                        topic = {"topic_id": "t1"}
                        proof = command("message.post", key + "-source", {"body": "Pier progress report"}, topic)
                        fact = command("knowledge.add", key + "-fact", {
                            "subject": "Status", "words": request["words"],
                            "sources": [{"kind": "message", "ref": proof["result"]["message_id"], "label": "Pier progress report"}],
                        }, topic)["result"]
                        answer = command("knowledge.place", key + "-place", {
                            "page_id": request["page"], "field": "Status", "section": "Milestones", "cardinality": "one",
                        }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_frame_search_setup":
                        private_actor = "fixture-notebook-agent"
                        private_topic = command("workspace.create", "wiki-search-private-workspace", {
                            "id": "wiki-search-private", "title": "Private survey", "team": [],
                        }, sender=private_actor)["result"]["conversation_id"]
                        answer = {}
                        for key, title, target, sender in (
                            ("other", "River Guide", "wiki-origin-topic", actor),
                            ("empty", "Empty Guide", "t1", actor),
                            ("private", "Private Guide", private_topic, private_actor),
                        ):
                            target = {"topic_id": target}
                            wiki = command("wiki.create", "wiki-search-" + key, {
                                "name": title, "purpose": "keeps",
                            }, target, sender=sender)["result"]["wiki_id"]
                            if key == "empty":
                                continue
                            page = command("knowledge.wiki_page_create", "wiki-search-page-" + key, {
                                "name": "West Pier Survey" if key == "other" else "West Pier Restricted",
                                "kind": "Place", "allow_duplicate": False, "instructions": "",
                                "attachments": [], "photo_ref": None,
                            }, {"wiki_id": wiki}, sender=sender)["result"]["page_id"]
                            if key == "other":
                                answer["other_wiki"] = wiki
                                source = command("message.post", "wiki-search-river-source", {
                                    "body": "Reports from the estuary group.",
                                }, target)["result"]["message_id"]
                                suggestion = command("knowledge.propose", "wiki-search-river-suggestion", {
                                    "subject": "Estuary", "words": "A volunteer team counts birds.",
                                    "why": "Keep the bird records together", "source": {"kind": "message", "ref": source},
                                    "new_wiki": {"name": "Estuary records"},
                                }, {"wiki_id": wiki, **target}, sender=private_actor)
                                assert suggestion["status"] == "committed", suggestion
                                for index, words in enumerate(("West Pier tide gauge", "West Pier copper rails")):
                                    field = "Observation " + str(index + 1)
                                    fact = command("knowledge.add", "wiki-search-fact-" + str(index), {
                                        "subject": field, "words": words, "sources": [],
                                    }, target)["result"]
                                    command("knowledge.place", "wiki-search-place-" + str(index), {
                                        "page_id": page, "field": field, "section": "About",
                                    }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_frame_search_add":
                        answer = command("knowledge.wiki_page_create", "wiki-search-new-match", {
                            "name": "West Pier Cottage", "kind": "Place", "allow_duplicate": False, "instructions": "",
                            "attachments": [], "photo_ref": None,
                        }, {"wiki_id": request["wiki"]})
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_frame_unread_start":
                        topic = {"topic_id": "t1"}
                        guide = store().view(actor, "knowledge_wiki_contents", {"wiki_id": request["wiki"]})
                        page_id = next(page["id"] for page in guide["items"] if page["kind"].lower() == "project")
                        fact = store().view(actor, "knowledge_page", {
                            "wiki_id": request["wiki"], "page_id": page_id, "section": "About",
                        })["items"][0]
                        file = published("wiki-unread-list", [{"name": "Checklist.txt", "text": "One entry."}], actor)
                        carrier = command("message.post", "wiki-unread-carrier", {
                            "body": "The project checklist.", "attachments": file,
                        }, topic)
                        assert carrier["status"] == "committed", carrier
                        recorded = command("knowledge.add", "wiki-unread-sourced", {
                            "subject": "Checklist", "words": "The checklist has one entry.",
                            "sources": [{"kind": "file", "ref": file[0]["id"], "label": "Checklist.txt"}],
                        }, topic)
                        assert recorded["status"] == "committed", recorded
                        placed = command("knowledge.place", "wiki-unread-place", {
                            "page_id": page_id, "field": "Checklist", "section": "About",
                        }, {"fact_id": recorded["result"]["fact_id"]}, {"fact_revision": 1})
                        assert placed["status"] == "committed", placed
                        question = command("knowledge.propose", "wiki-unread-question", {
                            "kind": "question", "subject": "Pier gate", "words": "When does the pier gate open?",
                            "why": "The checklist does not cover opening hours.",
                            "source": {"kind": "message", "ref": carrier["result"]["message_id"]},
                            "placement": {"page_id": page_id, "field": "Pier gate", "section": "About"},
                        }, {"wiki_id": request["wiki"], **topic}, sender=on_team("question-discussion"))
                        assert question["status"] == "committed", question
                        question_id = question["result"]["fact_id"]
                        accepted = command("knowledge.record_proposed", "wiki-unread-record-question", {
                            "facts": [{"fact_id": question_id, "fact_revision": 1}],
                        }, {"wiki_id": request["wiki"]})
                        assert accepted["status"] == "committed", accepted
                        subjects = [{"kind": "fact", "ref": fact["fact_id"]},
                                    {"kind": "file", "ref": file[0]["id"]}]
                        roots = [command("message.post", "wiki-unread-root-" + str(index), {
                            "body": ("What does the project say about the " + subject["kind"] + "?"
                                     if request.get("questions") else "A topic discussion about " + subject["kind"] + "."),
                            "subjects": [subject],
                        }, topic) for index, subject in enumerate(subjects)]
                        assert all(root["status"] == "committed" for root in roots), roots
                        unrelated = command("message.post", "wiki-unread-unrelated", {
                            "body": "A separate discussion on the same fact.",
                            "divergence_reason": "Use a different discussion so the reader has not participated.",
                            "subjects": subjects[:1],
                        }, topic, sender=on_team("other-discussion"))
                        assert unrelated["status"] == "committed", unrelated
                        answer = {"page_id": page_id, "fact_id": fact["fact_id"], "file_id": file[0]["id"],
                                  "question_id": question_id,
                                  "fact_root": roots[0]["result"]["message_id"],
                                  "file_root": roots[1]["result"]["message_id"],
                                  "unrelated": unrelated["result"]["message_id"]}
                        if request.get("questions"):
                            loose = published("wiki-unread-standalone", [{"name": "Field notes.txt", "text": "Survey notes."}], actor)
                            loose_carrier = command("message.post", "wiki-unread-loose-carrier", {
                                "body": "The separate field notes.", "attachments": loose,
                            }, topic)
                            assert loose_carrier["status"] == "committed", loose_carrier
                            loose_question = command("message.post", "wiki-unread-loose-question", {
                                "body": "Where are the field notes kept?",
                                "subjects": [{"kind": "file", "ref": loose[0]["id"]}],
                            }, topic)
                            assert loose_question["status"] == "committed", loose_question
                            answer["loose_root"] = loose_question["result"]["message_id"]
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_for_you_waits":
                        worker = on_team("wiki-for-you-waits")
                        for index in range(2):
                            text = "When can you review the survey " + str(index + 1) + "?"
                            asked = command("message.post", "wiki-for-you-wait-" + str(index), {
                                "body": text, "intent": "ask", "addressees": [actor],
                                "divergence_reason": "This question has its own survey.",
                                "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [
                                    {"actor_id": actor, "text": text, "options": ["Now", "Tomorrow"],
                                     "default": "Tomorrow", "reason": None},
                                ]},
                            }, {"topic_id": "t1"}, sender=worker)
                            assert asked["status"] == "committed", asked
                        answer = {"ok": True}
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_document_cite":
                        answer = wiki_document_fact("wiki-document-live", request["page"], "A new survey is recorded",
                                                    [{"kind": "file", "ref": ref} for ref in request["files"]])
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_document_remove":
                        from aim_next import media_removal
                        fixture = store()
                        record = media_removal.plan(fixture, actor, {"media_ids": [request["file"]]})
                        answer = media_removal.remove(fixture, actor, dict(record, operation_id=request["operation"]))
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_frame_discuss":
                        answer = command("message.post", "wiki-paged-reply-" + request["fact_id"], {
                            "body": "Another participant added a discussion.",
                            "subjects": [{"kind": "fact", "ref": request["fact_id"]}],
                        }, {"topic_id": request.get("topic_id", "t1")})
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_frame_cli_reply":
                        from aim_next import cli
                        from aim_next.profile import write_profile
                        profile = root / "wiki-frame-agent.profile.json"
                        if not profile.exists():
                            agent = request.get("sender") or on_team("wiki-frame-cli-reply")
                            write_profile(profile, path, instance, agent, binding=binding)
                        stdout, stderr = io.StringIO(), io.StringIO()
                        code = cli.main(["--profile", str(profile), "--json", "reply", request["parent"],
                                         "--without-quote", "Replying to the fixture discussion.", request["body"]],
                                        stdout=stdout, stderr=stderr)
                        assert code == 0, (stdout.getvalue(), stderr.getvalue())
                        answer = next(row["result"] for row in map(json.loads, stdout.getvalue().splitlines())
                                      if row.get("status") == "committed")
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_frame_correct":
                        answer = command("knowledge.supersede", "wiki-frame-correct", {
                            "subject": "Vet", "words": "Harbor health checked again", "sources": [],
                        }, {"fact_id": request["fact"]}, {"fact_revision": 2})
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_frame_rename":
                        name = request["name"]
                        answer = command("knowledge.page_rename", f"wiki-frame-rename-{name}", {"name": name},
                                         {"page_id": request["page"]})
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_frame_rename_wiki":
                        topic = store().view(actor, "topic", {"topic_id": "t1"})["topic"]
                        answer = command("wiki.update", "wiki-frame-rename-wiki", {"name": request["name"]},
                                         {"wiki_id": request["wiki"]}, {"topic_revision": topic["version"]})
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_frame_cite_notes":
                        answer = command("knowledge.add", "wiki-frame-cite-notes", {
                            "subject": "Survey", "words": request["words"],
                            "sources": [{"kind": "page", "ref": request["notes"]}],
                        }, {"topic_id": "t1"})
                    elif "--wiki-frame-fixture" in sys.argv and request["method"] == "wiki_frame_unfile":
                        with sqlite3.connect(str(path)) as fixture_db:
                            fixture_db.execute("DELETE FROM knowledge_wiki_pages WHERE wiki_id=? AND page_id=?",
                                               (request["wiki"], request["page"]))
                        answer = {"ok": True}
                    elif "--research-fixture" in sys.argv and request["method"] == "research_setup":
                        store().register_actor("researcher", "agent", "Fixture researcher")
                        command("workspace.create", "fixture-research-outcome", {
                            "id": "research-outcome", "title": "Estuary project", "team": ["researcher"],
                        })
                        # The wiring outcome tests a configured agent who has since left its team.
                        workspace = {"workspace_id": "w1"}
                        version = store().view(actor, "workspace", workspace)["workspace"]["version"]
                        added = command("workspace.member_set", "fixture-research-add", {
                            "actor_id": "researcher", "present": True,
                        }, workspace, {"workspace_revision": version})
                        command("knowledge.research_agent", "fixture-research-stale", {"agent_id": "researcher"}, workspace)
                        command("workspace.member_set", "fixture-research-remove", {
                            "actor_id": "researcher", "present": False,
                        }, workspace, {"workspace_revision": added["result"]["version"]})
                        answer = command("knowledge.research_agent", "fixture-research-agent",
                                         {"agent_id": "researcher"}, {"workspace_id": "research-outcome"})
                    elif "--knowledge-fixture" in sys.argv and request["method"] == "knowledge_cli":
                        from aim_next import cli
                        from aim_next.profile import write_profile
                        profile = root / "knowledge-cli-fixture.profile.json"
                        if not profile.exists():
                            write_profile(profile, path, instance, "fixture-notebook-agent", binding=binding)
                        stdout, stderr = io.StringIO(), io.StringIO()
                        target = ["supersede", request["replaces"], "--expected", "1"] if "replaces" in request else ["add", "t1"]
                        code = cli.main(["--profile", str(profile), "--json", "know", *target,
                                         "--subject", request["subject"], "--operation", request["operation_id"],
                                         request["words"]], stdin=io.BytesIO(), stdout=stdout, stderr=stderr)
                        assert code == 0, (stdout.getvalue(), stderr.getvalue())
                        answer = next(row["result"] for row in map(json.loads, stdout.getvalue().splitlines())
                                      if row.get("status") == "committed")
                    elif "--knowledge-fixture" in sys.argv and request["method"] == "knowledge_pin":
                        fact = store().view(actor, "knowledge_fact", {"fact_id": request["fact_id"]})["fact"]
                        answer = command("knowledge.pin", request["operation_id"], {"pinned": True},
                                         {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
                    elif request["method"] == "people_directory_register_398":
                        answer = store().register_actor("fixture-new-person", "human", "Fixture New Person")
                    elif request["method"] == "people_colours_403":
                        other, writer = "fixture-other-person", "fable"
                        version = store().view(actor, "workspace", {"workspace_id": "w1"})["workspace"]["version"]
                        command("workspace.member_set", "colours-other-member", {"actor_id": other, "present": True},
                                {"workspace_id": "w1"}, {"workspace_revision": version})
                        topic_revision = store().view(actor, "topic", {"topic_id": "t1"})["topic"]["version"]
                        command("participation.set", "colours-other-participant", {"actor_id": other, "present": True},
                                {"topic_id": "t1"}, {"topic_revision": topic_revision})
                        own = agent_message({"operation_id": "colours-own", "sender": "person", "source": "topic",
                                             "body": "The reader’s own message.", "divergence_reason": "A separate fixture subject."})
                        direct = agent_message({"operation_id": "colours-direct", "sender": other, "source": "topic",
                                                "body": "A message from another person.", "divergence_reason": "A separate fixture subject."})
                        agent_message({"operation_id": "colours-writer", "sender": writer, "member": True, "source": "topic",
                                       "body": "The writer’s own message.", "divergence_reason": "A separate fixture subject."})
                        command("workspace.delegation_set", "colours-grant", {"writer_id": writer, "present": True},
                                {"workspace_id": "w1"}, sender=other)
                        delegated = store().command(writer, {
                            "v": 1, "instance_id": instance, "operation_id": "colours-attributed",
                            "kind": "message.post", "for_actor": other, "for_workspace": "w1", "target": {"topic_id": "t1"},
                            "expected": {"authority": {key: binding[key] for key in ("authority_id", "authority_epoch")}},
                            "args": {"body": "Another person’s message, written on their behalf.",
                                     "divergence_reason": "A separate fixture subject."},
                        })
                        assert delegated["status"] == "committed", delegated
                        answer = {key: result["result"]["message_id"]
                                  for key, result in (("own", own), ("direct", direct), ("delegated", delegated))}
                    elif reading785_runtime is not None and request["method"] == "reading_785_runtime":
                        answer = reading785_runtime.select(request["phase"])
                    elif request["method"] == "item_674_runtime":
                        answer = item674_runtime(server, item645_candidate, item645_candidate_csp, root,
                                                 request["phase"], server_module.web_build.load)
                    elif request["method"] == "item_738_runtime":
                        answer = item738_runtime(request["phase"])
                    elif request["method"] == "item_738_end":
                        version = store().view(actor, "workspace", {"workspace_id": "w1"})["workspace"]["version"]
                        answer = command("outcome.end_set", request["operation_id"], {"state": request["state"]},
                                         {"workspace_id": "w1"}, {"workspace_revision": version})
                    elif request["method"] == "item_738_audit":
                        with sqlite3.connect(str(path)) as db:
                            db.row_factory = sqlite3.Row
                            answer = {"requests": [dict(row) for row in db.execute("SELECT id,author_id,addressees,reply_to,intent,private_to FROM messages WHERE reply_to=?", (request["root"],))],
                                      "operations": [dict(row) for row in db.execute("SELECT actor_id,id,kind,outcome FROM operations WHERE kind='stack.cover_refresh'")]}
                    elif request["method"] == "item_731_runtime":
                        answer = item731_runtime(request["phase"])
                    elif request["method"] == "item_731_mutants":
                        from item_731_mutants import run
                        answer = {"proofs": run()}
                    elif request["method"] == "item_721_runtime":
                        answer = item721_runtime.select(request["phase"])
                    elif freshness and request["method"] == "item_721_participation":
                        sender, topic_id = "fixture-notebook-agent", request["topic_id"]
                        revision = store().view(sender, "topic", {"topic_id": topic_id})["topic"]["version"]
                        answer = command("participation.set", request["operation_id"],
                                         {"actor_id": actor, "present": request["present"]},
                                         {"topic_id": topic_id}, {"topic_revision": revision}, sender=sender)
                    elif request["method"] == "item_645_runtime":
                        answer = item645_runtime(request["phase"])
                    elif request["method"] == "counts":
                        with sqlite3.connect(str(path)) as db:
                            answer = {"media": db.execute("SELECT count(*) FROM media_intents").fetchone()[0]}
                            if freshness:
                                answer.update({"messages": db.execute("SELECT count(*) FROM messages").fetchone()[0],
                                               "operations": db.execute("SELECT count(*) FROM operations").fetchone()[0],
                                               "acknowledged_deliveries": db.execute("SELECT count(*) FROM deliveries WHERE state='acknowledged'").fetchone()[0],
                                               "marked": db.execute("SELECT count(*) FROM message_marks WHERE actor_id=? AND revision%2=1", (actor,)).fetchone()[0],
                                               "mark_operations": db.execute("SELECT count(*) FROM operations WHERE kind='message.mark'").fetchone()[0]})
                                reports = [json.loads(row[0]) for row in db.execute("SELECT outcome FROM operations WHERE kind='topic.read_through'")]
                                answer.update(commit_seq=int(db.execute("SELECT value FROM metadata WHERE key='commit_seq'").fetchone()[0]))
                                answer.update(read_through_operations=len(reports),
                                              read_through_acknowledged=sum((report.get("result") or {}).get("acknowledged", 0) for report in reports))
                                with controls.lock:
                                    answer.update(http_commands=controls.http_commands,
                                                  http_delivery_acks=controls.http_delivery_acks,
                                                  http_media_publications=controls.http_media_publications)
                    elif request["method"] == "mark":
                        # The person marks (or clears) messages elsewhere, as
                        # another tab or device would, each at its current revision.
                        answer = []
                        for message_id in request["message_ids"]:
                            with sqlite3.connect(str(path)) as db:
                                row = db.execute("SELECT revision FROM message_marks WHERE actor_id=? AND message_id=?",
                                                 (actor, message_id)).fetchone()
                            answer.append(command("message.mark", "%s-%s" % (request["operation_id"], message_id),
                                                  {"marked": request["marked"]}, {"message_id": message_id},
                                                  {"mark_revision": row[0] if row else 0})["result"])
                    elif request["method"] == "item715_save_fault":
                        with controls.lock:
                            controls.item715_refuse_saves = request["enabled"]
                            answer = {"enabled": controls.item715_refuse_saves, "refused": controls.item715_refused_saves}
                    elif request["method"] == "item715_seed":
                        prefix = request["operation_id"]
                        workspace, topic_id = prefix + "-w", prefix + "-t"
                        with sqlite3.connect(str(path)) as db:
                            db.execute("INSERT OR IGNORE INTO actors(id,kind,name) VALUES ('fixture-715-other','human','Other isolated reader')")
                        command("workspace.create", prefix + "-workspace", {"id": workspace, "title": "Starred dossier fixture", "team": ["fixture-715-other"]})
                        command("opening.save", prefix + "-opening-save", {"workspace_id": workspace, "topic_id": topic_id,
                                "title": "Parent topic", "participants": [], "body": "Fixture opening", "attachments": []},
                                {"opening_id": prefix + "-opening"}, {"opening_revision": 0})
                        command("opening.publish", prefix + "-opening-publish", {}, {"opening_id": prefix + "-opening"}, {"opening_revision": 1})
                        roots = []
                        for n, title in enumerate(["A long dossier title " * 8, "Equal title", "Equal title", ""]):
                            mid = command("message.post", prefix + "-post-%d" % n, {"body": "Fallback words %d" % n}, {"topic_id": topic_id})["result"]["message_id"]
                            roots.append(mid)
                            if title:
                                command("stack.name", prefix + "-name-%d" % n, {"name": title}, {"message_id": mid}, {"name_revision": 0})
                            if not request.get("empty"):
                                command("message.star", prefix + "-star-%d" % n, {"starred": True}, {"message_id": mid}, {"star_revision": 0})
                        unloaded = None
                        if request.get("unloaded") or request.get("cross_topic"):
                            for n in range(22 if request.get("unloaded") else 1):
                                tid, opening = prefix + "-extra-%d" % n, prefix + "-extra-opening-%d" % n
                                command("opening.save", opening + "-save", {"workspace_id": workspace, "topic_id": tid,
                                        "title": "Unloaded parent" if n == 0 else "Later topic %d" % n, "participants": [],
                                        "body": "An isolated topic", "attachments": []}, {"opening_id": opening}, {"opening_revision": 0})
                                command("opening.publish", opening + "-publish", {}, {"opening_id": opening}, {"opening_revision": 1})
                                if n == 0:
                                    mid = command("message.post", opening + "-post", {"body": "Unloaded dossier"}, {"topic_id": tid})["result"]["message_id"]
                                    command("message.star", opening + "-star", {"starred": True}, {"message_id": mid}, {"star_revision": 0})
                                    unloaded = {"topic": tid, "root": mid}
                        if request.get("read_only"):
                            revision = store().view(actor, "workspace", {"workspace_id": workspace})["workspace"]["version"]
                            command("outcome.end_set", prefix + "-complete", {"state": "completed"}, {"workspace_id": workspace}, {"workspace_revision": revision})
                        answer = {"topic": topic_id, "workspace": workspace, "roots": roots, "unloaded": unloaded}
                    elif request["method"] == "item715_access":
                        revision = store().view(actor, "workspace", {"workspace_id": request["workspace"]})["workspace"]["version"]
                        answer = command("workspace.member_set", request["operation_id"], {"actor_id": "fixture-715-other", "present": False},
                                         {"workspace_id": request["workspace"]}, {"workspace_revision": revision})
                    elif request["method"] == "item715_act":
                        field = STACK_KINDS[request["kind"]][1]
                        with sqlite3.connect(str(path)) as db:
                            db.row_factory = sqlite3.Row
                            revision = current_acts(db, actor, [request["message_id"]]).get(request["message_id"], {}).get(field, 0)
                        answer = command(request["kind"], request["operation_id"], request["args"], {"message_id": request["message_id"]}, {field: revision})
                    elif request["method"] == "item650_runtime":
                        answer = item650_runtime.select(server, request["phase"])
                    elif request["method"] == "server_stop":
                        # As a deploy stops the server: its live streams end and
                        # the address refuses connections until server_start.
                        assert server is not None, "The server is already stopped"
                        assert server.build is item783_builds.candidate, "Restore Item 783 comparison runtime before restarting"
                        port = server.server_address[1]
                        server.shutdown()
                        server.server_close()
                        thread.join(2)
                        assert not thread.is_alive(), "Owned HTTP fixture did not stop"
                        server = None
                        answer = {"stopped": True}
                    elif request["method"] == "server_start":
                        assert server is None, "Stop the server before starting it again"
                        server = serve(port, request.get("web"), request.get("as_actor"))
                        # A restart loads a new immutable Build, even for the
                        # same bytes. Comparison controls now belong to that
                        # server; server_stop refuses an unrestored comparison.
                        item783_builds.server = server
                        item783_builds.candidate, item783_builds.csp = server.build, server.csp
                        runtime_owners.append((server, server.build, server.csp))
                        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
                        thread.start()
                        answer = {"origin": server.origin, "token": server.session_token}
                    elif freshness and request["method"] in ("read_hold", "read_release", "read_cancel", "read_delay", "read_fault", "read_fault_clear", "admission_events"):
                        answer = controls.control(request, server)
                    elif freshness and request["method"] == "folder":
                        kind = request["kind"]
                        assert kind in ("folder.create", "folder.rename", "folder.place", "folder.delete"), kind
                        answer = command(kind, request["operation_id"], request["args"],
                                         request["target"], request.get("expected", {}))
                    elif freshness and request["method"] == "navigation_topics":
                        # Isolated fixture setup through real creation commands; each topic
                        # in w1, or in the outcome its "workspace_id" names.
                        created = []
                        for item in request["topics"]:
                            sender = item.get("sender", actor)
                            topic_id, workspace = item["id"], item.get("workspace_id", "w1")
                            prefix = "navigation-" + topic_id
                            draft_id = prefix + "-draft"
                            command("draft.save", prefix + "-save", {
                                "source_ref": {"kind": "new_topic", "id": prefix, "workspace_id": workspace},
                                "topic_id": topic_id, "generation": prefix + "-generation", "body": "Fixture conversation " + topic_id,
                                "opening": {"workspace_id": workspace, "title": item["title"], "participants": item.get("participants", [])}},
                                {"draft_id": draft_id}, {"draft_revision": 0}, sender=sender)
                            command("submission.prepare", prefix + "-prepare", {
                                "draft_id": draft_id, "submission_id": prefix + "-submission", "send_operation_id": prefix + "-send"},
                                {"topic_id": topic_id}, {"draft_revision": 1}, sender=sender)
                            created.append(command("topic.create_and_send", prefix + "-send", {"submission_id": prefix + "-submission"}, {"topic_id": topic_id}, sender=sender))
                        answer = created
                    elif freshness and request["method"] == "wiki_filing_1024":
                        topics = request["topics"]
                        agent = on_team("wiki-filing")
                        home = {"topic_id": request["home"]}
                        command("workspace.create", "wiki-filing-no-wiki", {
                            "id": "filing-no-wiki", "title": "Outcome without a wiki", "team": [],
                        })
                        wiki = command("wiki.create", "wiki-filing-wiki", {
                            "name": "Field wiki", "purpose": "keeps", "keeper_id": agent,
                        }, home)["result"]["wiki_id"]
                        page = command("knowledge.page_create", "wiki-filing-page", {
                            "name": "Field guide", "kind": "Guide",
                        }, home)["result"]["page_id"]
                        with sqlite3.connect(path) as db:
                            db.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,0)",
                                       (wiki, page))
                        for item in topics:
                            topic = {"topic_id": item["id"]}
                            revision = store().view(actor, "topic", topic)["topic"]["version"]
                            command("wiki.reading_mode_set", item["id"] + "-mode",
                                    {"keeper_id": agent, "mode": item["mode"]}, topic, {"topic_revision": revision})
                            for index, (words, placed) in enumerate(item["facts"]):
                                args = {"subject": "Field notes", "words": words, "why": "Fits Keeps",
                                        "source": {"kind": "message", "ref": item["root"]}}
                                if isinstance(placed, str):
                                    args["placement"] = {"new_page": {"name": placed, "kind": "Trail"},
                                                         "field": "Detail", "section": "Observations"}
                                elif placed:
                                    args["placement"] = {"page_id": page, "field": "Detail", "section": "Observations"}
                                command("knowledge.propose", item["id"] + "-proposal-" + str(index), args,
                                        dict(topic, wiki_id=wiki), sender=agent)
                        answer = {"wiki_id": wiki}
                    elif freshness and request["method"] == "dossier_deep":
                        # Item 613: a topic of the shape a person met (invented words): a dossier whose first message
                        # is far up the topic, the one message waiting for the person 19 replies down it, by name,
                        # and 118 messages after it, every other one read. Agents and the person post through
                        # message.post as they do; the person reads around that one message by topic.read_through.
                        topic_id, prefix, posted = request["topic_id"], "deep-" + request["topic_id"], []
                        for agent in ("aim-core", "aim-ux"):
                            revision = store().view(actor, "topic", {"topic_id": topic_id})["topic"]["version"]
                            command("participation.set", "%s-join-%s" % (prefix, agent), {"actor_id": agent, "present": True},
                                    {"topic_id": topic_id}, {"topic_revision": revision})

                        def post(sender, body, reply_to=None, to=None):
                            args = dict({"body": body}, **({"reply_to": reply_to} if reply_to else {}),
                                        **({"addressees": [to], "intent": "tell"} if to else {}))
                            posted.append(command("message.post", "%s-%d" % (prefix, len(posted)), args, {"topic_id": topic_id},
                                                  sender=sender)["result"]["message_id"])
                            return posted[-1]
                        post("aim-ux", "The seed trays went out this morning.", to="aim-core")
                        root = previous = post("aim-core", "A plan for the spring beds", to=actor)
                        for depth in range(1, 19):
                            mine = depth % 2 == 1
                            previous = post(actor if mine else "aim-core", "Bed %d: more compost and a row of beans" % depth, previous, None if mine else actor)
                            post("aim-ux", "Watering rota note %d" % depth, to="aim-core")
                        target = post("aim-core", request.get("words", "The tomatoes go in the south bed, by the fence."), previous, actor)
                        previous = target
                        for n in range(118):
                            if n % 2:
                                post("aim-ux", "Rota line %d for the greenhouse" % n, to="aim-core")
                            else:
                                # The person's replies answer the agent's, never the waiting message itself, which a reply would settle.
                                mine = n % 4 == 2
                                previous = post(actor if mine else "aim-core", "Later reply %d about the beds" % n, previous, None if mine else actor)
                        with sqlite3.connect(str(path)) as db:
                            seq = db.execute("SELECT seq FROM messages WHERE id=?", (target,)).fetchone()[0]
                        for n, (start, through) in enumerate(((0, seq - 1), (seq + 1, 9223372036854775807))):
                            command("topic.read_through", "%s-read-%d" % (prefix, n), {"from_seq": start, "seq": through}, {"topic_id": topic_id})
                        answer = {"root": root, "target": target, "newest": posted[-1], "seq": seq}
                    elif freshness and request["method"] == "older_outcome":
                        # An outcome of the person's as version 27 left it, with no conversation
                        # (workspace.create starts one now), and one topic made through real commands.
                        workspace, topic_id = request["workspace_id"], request["topic_id"]
                        with sqlite3.connect(str(path)) as db:
                            db.execute("INSERT INTO workspaces VALUES (?,?,?,'',NULL,1)", (workspace, actor, request["title"]))
                            db.execute("INSERT INTO workspace_members VALUES (?,?)", (workspace, actor))
                        prefix = "older-" + topic_id
                        command("draft.save", prefix + "-save", {
                            "source_ref": {"kind": "new_topic", "id": prefix, "workspace_id": workspace},
                            "topic_id": topic_id, "generation": prefix + "-generation", "body": "Opening " + topic_id,
                            "opening": {"workspace_id": workspace, "title": request["topic_title"], "participants": []}},
                            {"draft_id": prefix + "-draft"}, {"draft_revision": 0})
                        command("submission.prepare", prefix + "-prepare", {
                            "draft_id": prefix + "-draft", "submission_id": prefix + "-submission", "send_operation_id": prefix + "-send"},
                            {"topic_id": topic_id}, {"draft_revision": 1})
                        answer = command("topic.create_and_send", prefix + "-send", {"submission_id": prefix + "-submission"}, {"topic_id": topic_id})
                    elif freshness and request["method"] == "order_as":
                        # The order one viewer keeps (outline_order.py): with "ids" or folder "entries", placed
                        # through the real Store as them ("actor", the person by default), at
                        # the revision they hold; then read back as they read it.
                        who = request.get("actor") or actor
                        within = request.get("workspace_id")
                        folder_id = request.get("folder_id")
                        target = {"workspace_id": within} if within else {}
                        view_args = {**target, "limit": 1}
                        if folder_id:
                            target["folder_id"] = folder_id
                            view_args.update(folder_id=folder_id, order_scope="level")

                        def held():
                            return store().view(who, "workspace_topics" if within else "workspaces", view_args)["order"]
                        key = "entries" if folder_id else "ids"
                        if key in request:
                            command("outline.order_set", request["operation_id"], {key: request[key]},
                                    target, {"order_revision": held()["revision"]}, sender=who)
                        answer = held()
                    elif freshness and request["method"] == "navigation_workspaces":
                        answer = [command("workspace.create", "navigation-workspace-" + item["id"], item)
                                  for item in request["workspaces"]]
                    elif freshness and request["method"] == "disable_actor_664":
                        # Keep an old reaction after its actor leaves the enabled directory.
                        with sqlite3.connect(str(path)) as db:
                            changed = db.execute("UPDATE actors SET enabled=0 WHERE id=?", (request["actor_id"],))
                            assert changed.rowcount == 1
                        answer = {"disabled": True}
                    elif freshness and request["method"] == "actor_name":
                        # Fixture-only operator rename: the production picker must
                        # keep membership IDs while reading the registered name.
                        with sqlite3.connect(str(path)) as db:
                            changed = db.execute("UPDATE actors SET name=? WHERE id=?",
                                                 (request["name"], request["actor_id"]))
                            assert changed.rowcount == 1
                        answer = {"id": request["actor_id"], "name": request["name"]}
                    elif freshness and request["method"] == "dossier_fold_delegated":
                        topic_id, parent = request["topic_id"], request["reply_to"]
                        writer, workspace = topic_id + "-writer", "w1"
                        operation = topic_id + "-delegated"
                        store().register_actor(writer, "agent", "W" * 40)
                        version = store().view(actor, "workspace", {"workspace_id": workspace})["workspace"]["version"]
                        command("workspace.member_set", operation + "-member", {"actor_id": writer, "present": True},
                                {"workspace_id": workspace}, {"workspace_revision": version})
                        command("workspace.delegation_set", operation + "-grant", {"writer_id": writer, "present": True},
                                {"workspace_id": workspace})
                        answer = store().command(writer, {
                            "v": 1, "instance_id": instance, "operation_id": operation, "kind": "message.post",
                            "for_actor": actor, "for_workspace": workspace, "target": {"topic_id": topic_id},
                            "expected": {"authority": {key: binding[key] for key in ("authority_id", "authority_epoch")}},
                            "args": {"body": "A delegated reply continues the workshop record.", "reply_to": parent,
                                     "reply_without_quote": "This reply concerns the whole workshop."},
                        })
                    elif freshness and request["method"] == "light_outcome":
                        # Item 86's light: an outcome ("outcome", its id) of the person's with the fixture agent on
                        # its team, made through real commands. With "topic", the agent opens a
                        # topic in it with the person taking part, which is work the person sees.
                        agent, workspace = "fixture-notebook-agent", request["outcome"]
                        if not request.get("exists"):
                            command("workspace.create", "light-workspace-" + workspace,
                                    {"id": workspace, "title": request["title"], "purpose": "The outcome light", "team": [agent]})
                        answer = None
                        if request.get("topic"):
                            topic_id = request["topic"]["id"]
                            prefix = "light-" + topic_id
                            command("draft.save", prefix + "-save", {
                                "source_ref": {"kind": "new_topic", "id": prefix + "-opening", "workspace_id": workspace},
                                "topic_id": topic_id, "generation": prefix + "-generation", "body": "Opening " + topic_id,
                                "opening": {"workspace_id": workspace, "title": request["topic"]["title"], "participants": [actor]}},
                                {"draft_id": prefix + "-draft"}, {"draft_revision": 0}, sender=agent)
                            command("submission.prepare", prefix + "-prepare", {"draft_id": prefix + "-draft", "submission_id": prefix + "-submission",
                                                                               "send_operation_id": prefix + "-send"},
                                    {"topic_id": topic_id}, {"draft_revision": 1}, sender=agent)
                            answer = command("topic.create_and_send", prefix + "-send", {"submission_id": prefix + "-submission"},
                                             {"topic_id": topic_id}, sender=agent)
                    elif freshness and request["method"] == "tools_seed":
                        answer = tools_seed(request)
                    elif freshness and request["method"] == "agent_message":
                        answer = agent_message(request)
                    elif freshness and request["method"] == "facts_citing_files":
                        sent = agent_message({"operation_id": "cited-files", "source": "topic", "sender": "person", "body": "Harbor papers.",
                                              "attachments": request["attachments"]})
                        notebook_file = request["notebook_file"]
                        attached = published("cited-notebook", [notebook_file], actor)
                        command("memory.create", "cited-notebook", {
                            "title": "Harbor archive", "body": "Filed in the Notebook.", "attachments": attached, "references": [],
                        }, {"item_id": "cited-notebook", "owner_scope": {"kind": "workspace", "id": "w1"}}, {"item_revision": 0})
                        refs = [("cited-files-media-%d" % number, item["name"]) for number, item in enumerate(request["attachments"])]
                        refs.append((attached[0]["id"], notebook_file["name"]))
                        answer = {"message": sent["result"]["message_id"], "facts": []}
                        for number, (ref, name) in enumerate(refs):
                            added = command("knowledge.add", "cited-file-%d" % number, {
                                "subject": "Harbor paper %d" % number, "words": "Harbor paper %d is on file." % number,
                                "sources": [{"kind": "file", "ref": ref, "label": name}],
                            }, {"topic_id": "t1"})
                            answer["facts"].append(added["result"]["fact_id"])
                    elif freshness and request["method"] == "health_answer_link":
                        answer = command("message.answered_in", request["operation_id"],
                                         {"answer_id": request["answer_id"]}, {"message_id": request["post_id"]},
                                         sender="fixture-notebook-agent")
                    elif freshness and request["method"] == "health_post_notice":
                        from unittest.mock import patch

                        topic_id = request["topic_id"]
                        command("pipeline.configure", "health-notice-pipeline", {"enabled": True, "ships_in_releases": True},
                                {"workspace_id": "w1"}, {"pipeline_revision": 0})
                        now = int(time.time() * 1000)
                        with patch("aim_next.conversation._now_ms", return_value=now - 15 * 60_000):
                            post = command("message.post", "health-notice-post", {
                                "body": request["body"], "addressees": ["fixture-notebook-agent"], "intent": "tell",
                            }, {"topic_id": topic_id})
                        store().settle_health_due(now)
                        with sqlite3.connect(str(path)) as db:
                            notice_id, = db.execute(
                                "SELECT id FROM messages WHERE author_id='theseus' AND topic_id=? "
                                "AND body LIKE 'Health: % answered this post after %'", (topic_id,)).fetchone()
                        answer = {"notice_id": notice_id, "post_id": post["result"]["message_id"]}
                    elif freshness and request["method"] == "attachment_removal_preview":
                        from aim_next import media_removal
                        sender = "fixture-notebook-agent"
                        sent = agent_message({
                            "operation_id": "attachment-removal-preview-message",
                            "sender": sender, "source": "topic", "topic_id": "t1", "join": True,
                            "body": "The review notes are recorded here and on the Notebook page.",
                            "divergence_reason": "Isolated attachment removal preview",
                            "attachments": [
                                {"name": "Review-notes.txt", "text": "Saved notes from the review."},
                                {"name": "Agenda.txt", "text": "The agenda stays available."},
                            ],
                        })
                        message = sent["result"]["message_id"]
                        fixture = store()
                        source = fixture.view(actor, "source", {"source_ref": {"kind": "message", "id": message}})
                        attachments = [{"id": record["id"]} for record in source["attachments"]]
                        page = command("memory.create", "attachment-removal-preview-page", {
                            "title": "Workshop notes", "body": "The workshop’s review and agenda.",
                            "attachments": attachments, "references": [],
                        }, {"item_id": "attachment-removal-page", "owner_scope": {"kind": "topic", "id": "t1"}},
                            {"item_revision": 0}, sender=sender)["result"]["item_id"]
                        record = media_removal.plan(fixture, actor, {"media_ids": [attachments[0]["id"]]})
                        media_removal.remove(fixture, actor, dict(record, operation_id="attachment-removal-preview-removal"))
                        answer = {"message_id": message, "page_id": page}
                    elif freshness and request["method"] == "agent_ask_options":
                        from aim_next import cli
                        from aim_next.profile import write_profile
                        profile = root / "ask-options-agent.profile.json"
                        if not profile.exists():
                            write_profile(profile, path, instance, "fixture-notebook-agent", binding=binding)
                        stdout, stderr = io.StringIO(), io.StringIO()
                        flags = [word for option in request["options"] for word in ("--option", option)]
                        code = cli.main(["--profile", str(profile), "--json", "reply", request["reply_to"],
                                         "--without-quote", "This follows up on the whole dossier.",
                                         "--asks", actor, "--operation", request["operation_id"],
                                         *flags, "--default", request["default"], request["body"]],
                                        stdin=io.BytesIO(), stdout=stdout, stderr=stderr)
                        assert code == 0, (stdout.getvalue(), stderr.getvalue())
                        answer = next(row for row in map(json.loads, stdout.getvalue().splitlines())
                                      if row.get("status") == "committed")
                    elif freshness and request["method"] == "agent_edit":
                        # An agent's new words for a message it wrote, as its CLI's `edit` saves them (item 614),
                        # fenced on the revision it read (1 unless given); Core may refuse it.
                        edit = contextlib.nullcontext()
                        if request.get("legacy_ask_revision"):
                            from unittest.mock import patch
                            edit = patch.object(Store, "_revise_linked_ask", return_value=[])
                        with edit:
                            answer = command("message.edit", request["operation_id"], {"body": request["body"]}, {"message_id": request["message_id"]},
                                             {"message_revision": request.get("revision", 1)}, sender=request["sender"], refusable=True)
                    elif freshness and request["method"] == "emoji_reactor":
                        person = "p-94600f084ee9445bbd3bb383f82399f1"
                        topic = request["topic_id"]
                        if request.get("register"):
                            store().register_actor(person, "human", "Cynthia")
                        revision = store().view(actor, "topic", {"topic_id": topic})["topic"]["version"]
                        command("participation.set", topic + "-emoji-person", {"actor_id": person, "present": True},
                                {"topic_id": topic}, {"topic_revision": revision})
                        answer = person
                    elif freshness and request["method"] == "second_reader":
                        assert reader_server is None, "The second reader is already open"
                        person = request["actor_id"]
                        assert store().view(person, "capabilities", {})["actor_kind"] == "human"
                        if request.get("workspace_id"):
                            workspace = request["workspace_id"]
                            revision = store().view(actor, "workspace", {"workspace_id": workspace})["workspace"]["version"]
                            command("workspace.member_set", "second-reader-workspace-member", {"actor_id": person, "present": True},
                                    {"workspace_id": workspace}, {"workspace_revision": revision})
                        reader_server = serve(as_actor=person)
                        reader_thread = threading.Thread(target=reader_server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
                        reader_thread.start()
                        answer = {"origin": reader_server.origin}
                    elif freshness and request["method"] == "second_reader_for_you":
                        assert reader_server is not None, "The second reader has no session"
                        if request.get("read_topic"):
                            topic = request["read_topic"]
                            command("topic.read_through", topic + "-reader-read", {"seq": 9223372036854775807},
                                    {"topic_id": topic}, sender=reader_server.actor)
                        answer = store().view(reader_server.actor, "for_you", {})
                    elif freshness and request["method"] == "agent_react":
                        target = {"message_id": request["message_id"]}
                        reaction = store().view(request["sender"], "reactions", target)["reactions"]
                        emoji = request["emoji"]
                        answer = command("message.react", request["operation_id"], {"emoji": emoji, "reacted": True},
                                         target, {"emoji_revision": reaction.get("emoji_revisions", {}).get(emoji, 0)},
                                         sender=request["sender"])
                    elif freshness and request["method"] == "agent_thumb":
                        # An agent's thumbs-up on a message, as its CLI's `thumb` gives it (docs/thumbs.md).
                        revision = store().view(request["sender"], "reactions", {"message_id": request["message_id"]})["reactions"]["thumb_revision"]
                        answer = command("message.thumb", request["operation_id"], {"thumbed": request.get("thumbed", True)},
                                         {"message_id": request["message_id"]}, {"thumb_revision": revision}, sender=request["sender"])
                    elif freshness and request["method"] == "archive_for":
                        sender, request_id = request["sender"], request["request_id"]
                        source = store().view(sender, "source", {"source_ref": {"kind": "message", "id": request_id}})
                        answer = command("stack.archive_for", request["operation_id"], {"request_id": request_id},
                                         {"message_id": request["root"], "reader_id": actor},
                                         {"request_revision": source["revision"]}, sender=sender, refusable=True)
                    elif freshness and request["method"] == "stack_act":
                        # A star, a stack's short name, a join, a place or a dossier's cover, as another person or
                        # an agent makes it through Core (docs/reply-stacks.md, docs/dossier-covers.md), fenced on
                        # what they last read.
                        if request["kind"] == "stack.move":
                            # 1170 fixture setup: the actual command's current source and move fence.
                            source = store().view(request["sender"], "source", {
                                "source_ref": {"kind": "message", "id": request["message_id"]}})
                            assert "error" not in source, source
                            expected = {"source_topic_id": source["topic_id"],
                                        "move_revision": source["dossier"]["move_revision"]}
                        elif request["kind"] == "stack.birth":
                            with sqlite3.connect(str(path)) as db:
                                db.row_factory = sqlite3.Row
                                acts = current_acts(db, request["sender"], [request["message_id"]]).get(request["message_id"], {})
                            expected = {key: acts.get(key, 0) for key in ("name_revision", "cover_revision")}
                        elif request["kind"] == "stack.tag":
                            sender = request["sender"]
                            topic = store().view(sender, "topic", {"topic_id": request["topic_id"]})["topic"]
                            names = store().view(sender, "dossier_tag_names", {
                                "workspace_id": topic["workspace_id"], "message_id": request["message_id"],
                                "prefix": request["args"]["name"]})
                            assert "error" not in names, names
                            expected = {"tag_revision": (names.get("exact") or {}).get("tag_revision", 0)}
                        else:
                            field = "cover_revision" if request["kind"] in ("stack.cover", "stack.cover_refresh") else STACK_KINDS[request["kind"]][1]
                            with sqlite3.connect(str(path)) as db:
                                db.row_factory = sqlite3.Row
                                revision = current_acts(db, request["sender"], [request["message_id"]]).get(request["message_id"], {}).get(field, 0)
                            expected = {field: revision}
                        answer = command(request["kind"], request["operation_id"], request["args"], {"message_id": request["message_id"]},
                                         expected, sender=request["sender"], refusable=True)
                    elif freshness and request["method"] == "acts_as":
                        # What another reader sees of a topic's acts and of their own stars.
                        answer = {"acts": store().view(request["reader"], "message_acts", {"topic_id": request["topic_id"]}),
                                  "stars": store().view(request["reader"], "stars", {})}
                    elif freshness and request["method"] == "agent_state":
                        # An agent says where a topic stands, as through its CLI; Core may refuse it.
                        topic_id, sender = request.get("topic_id", "t1"), request["sender"]
                        revision = store().view(actor, "topic", {"topic_id": topic_id})["topic"]["version"]
                        answer = command("topic.update", request["operation_id"], request["args"], {"topic_id": topic_id},
                                         {"topic_revision": revision}, sender=sender, refusable=True)
                    elif freshness and request["method"] == "deliveries_to":
                        # How many messages each actor was ever handed: what would wake them.
                        with sqlite3.connect(str(path)) as db:
                            answer = {who: db.execute("SELECT count(*) FROM deliveries WHERE recipient_id=?", (who,)).fetchone()[0]
                                      for who in request["actors"]}
                    elif freshness and request["method"] == "wakes":
                        # The fixture agent's wakes, through Core's own runner record:
                        # "route" gives it a pin here, "runner_live" takes the runner
                        # role (as this process, for a lease), "runner_killed" records
                        # that process's exit as a supervisor would. "park" sets the
                        # count three unanswered wakes leave, which takes three
                        # minutes of real claims; the units prove how it gets there.
                        agent, action = "fixture-notebook-agent", request["action"]
                        if action == "route":
                            home = root / "agent-home"
                            home.mkdir(mode=0o700, exist_ok=True)
                            with store().runner_guard("fixture-route") as guard:
                                answer = store().provision_route_pin(guard, agent, {
                                    "kind": "codex-queue-stdio", "protocol_version": 1, "codex_home": str(home),
                                    "thread_id": "12345678-1234-4234-8234-000000000001"})
                        elif action == "runner_live":
                            with store().runner_guard("fixture-runner") as guard:
                                # The longest lease a runner may take, so a slow browser start
                                # cannot let it lapse into "unrenewed" mid-check.
                                answer = store().acquire_runner(guard, lease_ms=120000)
                            answer = {"status": answer["status"], "lease_until_ms": answer.get("lease_until_ms")}
                        elif action == "runner_killed":
                            answer = store().record_runner_exit(os.getpid(), -9)
                        elif action == "park":
                            with sqlite3.connect(str(path)) as db:
                                db.execute("UPDATE recipient_schedule SET unanswered_wakes=3,unanswered_since_ms=? WHERE recipient_id=?",
                                           (int(time.time() * 1000), agent))
                            answer = {"parked": agent}
                        else:
                            raise ValueError("Unknown wakes action")
                    elif freshness and request["method"] == "hosted_cleanup":
                        # Only this isolated native fixture's hosted case. Clear
                        # its work through Core before restoring its prior route.
                        with sqlite3.connect(str(path)) as db:
                            pending = db.execute("SELECT id FROM deliveries WHERE recipient_id='fixture-outside-agent' AND topic_id='hosted-topic' AND state='pending'").fetchall()
                        for (identity,) in pending:
                            command("delivery.ack", "hosted-cleanup-" + identity, {}, {"delivery_id":identity}, sender="fixture-outside-agent")
                        with sqlite3.connect(str(path)) as db:
                            db.execute("DELETE FROM metadata WHERE key IN ('hosted_control.v1:fixture-outside-agent','hosted_activity.v1:fixture-outside-agent')")
                            db.execute("DELETE FROM metadata WHERE key LIKE 'route_pin.v1:%' AND json_extract(value,'$.binding.actor_id')='fixture-outside-agent'")
                        answer = {"restored":True}
                    elif freshness and request["method"] == "hosted_setup":
                        home = root / "hosted-controls-home"
                        home.mkdir(mode=0o700, exist_ok=True)
                        destination = {"kind":"codex-hosted-stdio", "protocol_version":1, "codex_home":str(home),
                                       "thread_id":"12345678-1234-4234-8234-000000000002"}
                        with store().runner_guard("fixture-hosted-controls") as guard:
                            answer = store().provision_route_pin(guard, "fixture-outside-agent", destination, owner_id=actor)
                        command("workspace.create", "hosted-controls-workspace", {"id":"hosted-workspace", "title":"Hosted controls", "team":["fixture-outside-agent"]})
                        command("opening.save", "hosted-controls-save", {"workspace_id":"hosted-workspace", "topic_id":"hosted-topic", "title":"Queued work", "participants":["fixture-outside-agent"], "body":"Keep this job until it is handled.", "attachments":[]}, {"opening_id":"hosted-opening"}, {"opening_revision":0})
                        command("opening.publish", "hosted-controls-publish", {}, {"opening_id":"hosted-opening"}, {"opening_revision":1})
                    elif freshness and request["method"] == "owner_signal_preview":
                        from aim_next import owner_signal
                        current = store()
                        signal_config = root / "owner-signal.json"
                        other = "fixture-signal-person"
                        if request["enabled"]:
                            current.register_actor("tony", "human", "Tony")
                            current.register_actor(other, "human", "Cynthia")
                            script = root / "fixture-signal"
                            script.write_text("#!/bin/sh\nexit 0\n")
                            script.chmod(0o700)
                            signal_config.write_text(json.dumps({
                                "instance_id": instance, "origin": "https://example.ts.net", "script": str(script),
                                "recipients": {other: {"script": str(script), "ask_text": False}},
                            }))
                        with current.runner_guard("fixture-owner-signal") as guard:
                            def preview(db, now):
                                for suffix, recipient, state in (("retry", "tony", "retry"),
                                                                 ("unknown", "tony", "unknown"),
                                                                 ("other", other, "unknown")):
                                    key = owner_signal.ACTIVE + "fixture-" + suffix
                                    if request["enabled"]:
                                        owner_signal._write(db, key, {"state": state, "due_ms": now,
                                                                     "recipient": recipient})
                                    else:
                                        db.execute("DELETE FROM metadata WHERE key=?", (key,))
                                return {"ready": True}, True
                            answer = current._effect(guard, preview)
                        if not request["enabled"]:
                            signal_config.unlink(missing_ok=True)
                    elif freshness and request["method"] == "health_record_opening":
                        answer = command("performance.record", "health-record-opening",
                                         {"records": [request["record"]]})
                    elif freshness and request["method"] == "health":
                        # The fixture agent's wakes through Core's own runner acts, for
                        # the Health page (docs/health.md). "start" gives it a queue
                        # route and takes the runner role under a guard held across the
                        # checks; "fail" settles `count` claimed wakes as errors with the
                        # runner's fixed `reason`, and "through" settles one accepted, which
                        # the agent answers as a working agent does (a note in its topic, so
                        # its waiting work stays and it is not left with wakes unanswered). A
                        # wake waits out a backoff of seconds before it is due again;
                        # the fixture makes it due at once (next_due_ms), which is the
                        # one fact not reached through a runner act. "pause" pauses the
                        # runner as an operator; "resume" takes the role again with a
                        # fresh guard, as the supervisor's resume does. "renew" renews
                        # the role, a commit that changes nothing on the page; "hang"
                        # renews it for one second and then never again, as a hung
                        # runner whose process lives; "take" takes the role again
                        # after that with a fresh guard; "notices" reads what Theseus posted;
                        # "settled" reads the server's event lines, what Core last told the team
                        # and the moment it keeps for what is red or told to change.
                        agent, action = "fixture-notebook-agent", request["action"]
                        def claimed():
                            with sqlite3.connect(str(path)) as db:
                                db.execute("UPDATE recipient_schedule SET next_due_ms=? WHERE recipient_id=?", (int(time.time() * 1000), agent))
                            assert store().renew_runner(health_runner["guard"], health_runner["token"], 120000)["status"] == "renewed"
                            claims = store().claim_wakes(health_runner["guard"], health_runner["token"], [agent])["claims"]
                            assert len(claims) == 1, claims
                            return claims[0]["claim_token"]
                        if action == "start":
                            home = root / "agent-home"
                            home.mkdir(mode=0o700, exist_ok=True)
                            health_runner["guard"] = store().runner_guard("fixture-health")
                            health_runner["guard"].__enter__()
                            pinned = store().provision_route_pin(health_runner["guard"], agent, {
                                "kind": "codex-queue-stdio", "protocol_version": 1, "codex_home": str(home),
                                "thread_id": "12345678-1234-4234-8234-000000000001"})
                            acquired = store().acquire_runner(health_runner["guard"], lease_ms=120000)
                            health_runner["token"] = acquired.get("runner_token")
                            answer = {"route": pinned["status"], "runner": acquired["status"]}
                        elif action in ("fail", "through"):
                            for unused in range(request.get("count", 1)):
                                settled = store().finish_wake(health_runner["guard"], health_runner["token"], claimed(),
                                                              "error" if action == "fail" else "accepted",
                                                              reason=request.get("reason") if action == "fail" else None)
                                assert settled["status"] == "settled", settled
                                if action == "through":
                                    health_runner["answers"] = health_runner.get("answers", 0) + 1
                                    item = "health-answer-%d" % health_runner["answers"]
                                    command("memory.create", item, {"title": "Woken", "body": "Answered a wake.", "attachments": [], "references": []},
                                            {"item_id": item, "owner_scope": {"kind": "topic", "id": "t1"}}, {"item_revision": 0}, sender=agent)
                            answer = {"settled": request.get("count", 1)}
                        elif action in ("renew", "hang"):
                            answer = store().renew_runner(health_runner["guard"], health_runner["token"], 120000 if action == "renew" else 1000)
                        elif action == "take":
                            health_runner["guard"].close()
                            health_runner["guard"] = store().runner_guard("fixture-health-taken")
                            health_runner["guard"].__enter__()
                            answer = store().acquire_runner(health_runner["guard"], lease_ms=120000)
                            health_runner["token"] = answer.get("runner_token")
                            answer = {"status": answer["status"]}
                        elif action == "settled":
                            with sqlite3.connect(str(path)) as db:
                                row = db.execute("SELECT value FROM metadata WHERE key='health_announced'").fetchone()
                                due = db.execute("SELECT value FROM metadata WHERE key='health_due'").fetchone()
                            answer = {"events": list(server_events), "announced": sorted(json.loads(row[0])) if row else [],
                                      "due": int(due[0]) if due else None}
                        elif action == "notices":
                            with sqlite3.connect(str(path)) as db:
                                answer = [row[0] for row in db.execute("SELECT body FROM messages WHERE author_id='theseus' ORDER BY seq")]
                        elif action == "pause":
                            answer = store().pause_runner(health_runner["guard"], health_runner["token"], "operator_pause")
                        elif action == "resume":
                            health_runner["guard"].close()
                            health_runner["guard"] = store().runner_guard("fixture-health-again")
                            health_runner["guard"].__enter__()
                            answer = store().resume_runner(health_runner["guard"], request["version"], lease_ms=120000)
                            health_runner["token"] = answer.get("runner_token")
                            answer = {"status": answer["status"]}
                        else:
                            raise ValueError("Unknown health action")
                    elif freshness and request["method"] == "agent_topic":
                        # A topic in an outcome an agent owns, which the agent started
                        # with the reader in it: the reader takes part but is neither
                        # the outcome's owner nor the topic's creator.
                        # With "team": true the reader is on the outcome's team, and with
                        # "coordinator": true also its coordinator; with "watching": true
                        # (and "team") the reader only reads it.
                        agent, prefix = "fixture-notebook-agent", request["operation_id"]
                        workspace, topic_id = prefix + "-w", prefix + "-t"
                        command("workspace.create", prefix + "-workspace", dict(
                            {"id": workspace, "title": "The agent's outcome", "team": [actor] if request.get("team") or request.get("coordinator") else []},
                            **({"coordinator": actor} if request.get("coordinator") else {})), sender=agent)
                        command("draft.save", prefix + "-save", {
                            "source_ref": {"kind": "new_topic", "id": prefix + "-opening", "workspace_id": workspace},
                            "topic_id": topic_id, "generation": prefix + "-generation", "body": request["body"],
                            "opening": {"workspace_id": workspace, "title": request["title"], "participants": [actor]}},
                            {"draft_id": prefix + "-draft"}, {"draft_revision": 0}, sender=agent)
                        command("submission.prepare", prefix + "-prepare", {"draft_id": prefix + "-draft", "submission_id": prefix + "-submission",
                                                                           "send_operation_id": prefix + "-send"},
                                {"topic_id": topic_id}, {"draft_revision": 1}, sender=agent)
                        command("topic.create_and_send", prefix + "-send", {"submission_id": prefix + "-submission"}, {"topic_id": topic_id}, sender=agent)
                        if request.get("watching"):
                            # The agent takes the reader out of the topic: on the team, they still read
                            # it, but neither take part in it nor have written there, so they may not say
                            # where it stands.
                            revision = store().view(agent, "topic", {"topic_id": topic_id})["topic"]["version"]
                            command("participation.set", prefix + "-watching", {"actor_id": actor, "present": False},
                                    {"topic_id": topic_id}, {"topic_revision": revision}, sender=agent)
                        answer = {"topic_id": topic_id, "workspace_id": workspace}
                    elif freshness and request["method"] == "own_topic":
                        # A topic the reader starts, with the fixture's agent in it, in an outcome the
                        # agent owns and the reader is on the team of, and then steps out of: the reader
                        # owns the topic without taking part in it or owning its outcome.
                        agent, prefix = "fixture-notebook-agent", request["operation_id"]
                        workspace, topic_id = prefix + "-w", prefix + "-t"
                        command("workspace.create", prefix + "-workspace", {"id": workspace, "title": "The agent's outcome", "team": [actor]}, sender=agent)
                        command("draft.save", prefix + "-save", {
                            "source_ref": {"kind": "new_topic", "id": prefix + "-opening", "workspace_id": workspace},
                            "topic_id": topic_id, "generation": prefix + "-generation", "body": "Started by the reader",
                            "opening": {"workspace_id": workspace, "title": request["title"], "participants": [agent]}},
                            {"draft_id": prefix + "-draft"}, {"draft_revision": 0})
                        command("submission.prepare", prefix + "-prepare", {"draft_id": prefix + "-draft", "submission_id": prefix + "-submission",
                                                                           "send_operation_id": prefix + "-send"},
                                {"topic_id": topic_id}, {"draft_revision": 1})
                        command("topic.create_and_send", prefix + "-send", {"submission_id": prefix + "-submission"}, {"topic_id": topic_id})
                        revision = store().view(actor, "topic", {"topic_id": topic_id})["topic"]["version"]
                        command("participation.set", prefix + "-out", {"actor_id": actor, "present": False},
                                {"topic_id": topic_id}, {"topic_revision": revision})
                        answer = {"topic_id": topic_id, "workspace_id": workspace}
                    elif freshness and request["method"] == "agent_page":
                        # The fixture's agent starts a page in the Notebook of a topic it takes part in, with
                        # "attachments" of its own (published()), which a card's line names as attachment:OPERATION-media-N.
                        attached = published(request["operation_id"], request.get("attachments", []), "fixture-notebook-agent")
                        answer = command("memory.create", request["operation_id"], {
                            "title": request["title"], "body": request["body"], "attachments": attached, "references": []},
                            {"item_id": request["item_id"], "owner_scope": request.get("owner_scope") or {"kind": "topic", "id": request["topic_id"]}},
                            {"item_revision": 0}, sender="fixture-notebook-agent")
                    elif freshness and request["method"] == "agent_view":
                        # What the fixture's agent (or {"actor": an agent}) is given by a view, as its CLI reads it.
                        answer = store().view(request.get("actor", "fixture-notebook-agent"), request["name"], request.get("args") or {})
                    elif freshness and request["method"] == "agent_read_and_ack":
                        sender, message_id = request["sender"], request["message_id"]
                        source = store().view(sender, "source", {"source_ref": {"kind": "message", "id": message_id}})
                        assert source.get("source_ref", {}).get("id") == message_id, source
                        deliveries = store().view(sender, "deliveries", {})["items"]
                        delivery = next(item for item in deliveries if item["message_id"] == message_id)
                        answer = command("delivery.ack", request["operation_id"], {},
                                         {"delivery_id": delivery["id"]}, sender=sender)
                    elif freshness and request["method"] == "outcome_change":
                        # Someone who organises an outcome changes its record, as the CLI
                        # does: {"owner": id} hands it on, {"member": id, "present": bool}
                        # changes its team. Fenced on the version that sender reads.
                        sender, workspace = request["sender"], request["workspace_id"]
                        version = store().view(sender, "workspace", {"workspace_id": workspace})["workspace"]["version"]
                        if "owner" in request:
                            answer = command("workspace.owner_set", request["operation_id"], {"owner_id": request["owner"]},
                                             {"workspace_id": workspace}, {"workspace_revision": version}, sender=sender)
                        else:
                            answer = command("workspace.member_set", request["operation_id"], {"actor_id": request["member"], "present": request["present"]},
                                             {"workspace_id": workspace}, {"workspace_revision": version}, sender=sender)
                    elif freshness and request["method"] == "onboarding_790":
                        # Only item 790's isolated fixture facts. No credential-file access or invitation.
                        workspace = request["workspace_id"]
                        if request["action"] == "read":
                            answer = store().view(request.get("sender", actor), "onboarding_prompt",
                                                  {"workspace_id": workspace, "variant": request.get("variant", "codex")})
                        else:
                            revision = store().view(actor, "workspace", {"workspace_id": workspace})["workspace"]["version"]
                            answer = command("workspace.update", request["operation_id"],
                                             {"purpose": request["purpose"]}, {"workspace_id": workspace}, {"workspace_revision": revision})
                    elif freshness and request["method"] == "team_outcome":
                        # An outcome of the person's own, for the Team panel's cases: {"workspace_id", "title"}
                        # ("id" is this control's own), with {"team": [...]} on it; {"owner": id} then hands it to
                        # that member, so the person is one of its team who does not organise it.
                        answer = command("workspace.create", request["operation_id"], {"id": request["workspace_id"], "title": request["title"],
                                                                                     "team": request.get("team", [])})
                        if request.get("owner"):
                            command("workspace.owner_set", request["operation_id"] + "-owner", {"owner_id": request["owner"]},
                                    {"workspace_id": request["workspace_id"]}, {"workspace_revision": 1})
                    elif freshness and request["method"] == "sign_in_files":
                        # The sign-in files written, each with its permissions and who it binds, never its contents.
                        from aim_next.profile import read_binding
                        answer = []
                        for entry in sorted(sign_in.iterdir()):
                            info = entry.lstat()
                            answer.append({"name": entry.name, "mode": oct(info.st_mode & 0o777), "regular": entry.is_file() and not entry.is_symlink(),
                                           "mine": info.st_uid == os.getuid(), "actor": read_binding(entry).actor_id})
                    elif freshness and request["method"] == "sign_in_folder":
                        # {"writable": false} makes the folder refuse a new file, as a full or locked disk would; true restores it.
                        sign_in.chmod(0o700 if request["writable"] else 0o500)
                        answer = {"writable": request["writable"]}
                    elif freshness and request["method"] == "secrets":
                        # What a sign-in file holds that the page must never show.
                        answer = [binding["authority_id"], binding["authority_epoch"], binding["authority_path"]]
                    elif freshness and request["method"] == "coordinator":
                        # The owner chooses who answers in w1's conversation, bringing
                        # {"coordinator": id} and each of {"team": [...]} onto the team first.
                        for member in [request["coordinator"]] + request.get("team", []):
                            version = store().view(actor, "workspace", {"workspace_id": "w1"})["workspace"]["version"]
                            command("workspace.member_set", "%s-member-%s" % (request["operation_id"], member), {"actor_id": member, "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": version})
                        version = store().view(actor, "workspace", {"workspace_id": "w1"})["workspace"]["version"]
                        command("workspace.coordinator_set", request["operation_id"], {"actor_id": request["coordinator"]},
                                {"workspace_id": "w1"}, {"workspace_revision": version})
                        answer = store().view(actor, "conversation", {"workspace_id": "w1"})["conversation"]
                    elif freshness and request["method"] == "lost_named_message":
                        # The reader is named in a message in another outcome's
                        # topic and then taken out of it: Core keeps exactly that
                        # message readable to them, and nothing else there.
                        agent, prefix = "fixture-notebook-agent", request["operation_id"]
                        workspace, topic_id = prefix + "-w", prefix + "-t"
                        command("workspace.create", prefix + "-workspace", {"id": workspace, "title": "Elsewhere", "team": []}, sender=agent)
                        # It carries one attachment, which the reader opens from the message.
                        data, media_id = b"The attached plan.", prefix + "-media"
                        command("media.begin", prefix + "-media-begin", {
                            "name": "plan.txt", "content_type": "text/plain", "size_bytes": len(data),
                            "sha256": hashlib.sha256(data).hexdigest(), "publish_operation_id": prefix + "-publish",
                        }, {"media_id": media_id}, {"media_revision": 0}, sender=agent)
                        envelope = {"v": 1, "instance_id": instance, "kind": "media.publish", "operation_id": prefix + "-publish",
                                    "target": {"media_id": media_id}, "args": {}, "expected": {"media_revision": 1,
                                    "authority": {key: binding[key] for key in ("authority_id", "authority_epoch")}}}
                        assert store().publish_media(agent, envelope, io.BytesIO(data))["status"] == "committed"
                        # Item 653: same source owner and lost-topic permission,
                        # with an optional verified image beside the text file.
                        named_attachments = [{"id": media_id}]
                        if request.get("image"):
                            named_attachments += published(prefix + "-image", [{"name": "screen.png", "image": "screen.png"}], agent)
                        command("draft.save", prefix + "-save", {
                            "source_ref": {"kind": "new_topic", "id": prefix + "-opening", "workspace_id": workspace},
                            "topic_id": topic_id, "generation": prefix + "-generation", "body": request["body"],
                            "attachments": named_attachments,
                            "addressees": [actor], "intent": "tell", "opening": {"workspace_id": workspace, "title": "Elsewhere topic", "participants": [actor]}},
                            {"draft_id": prefix + "-draft"}, {"draft_revision": 0}, sender=agent)
                        command("submission.prepare", prefix + "-prepare", {"draft_id": prefix + "-draft", "submission_id": prefix + "-submission",
                                                                           "send_operation_id": prefix + "-send"},
                                {"topic_id": topic_id}, {"draft_revision": 1}, sender=agent)
                        answer = command("topic.create_and_send", prefix + "-send", {"submission_id": prefix + "-submission"}, {"topic_id": topic_id}, sender=agent)
                        revision = store().view(agent, "topic", {"topic_id": topic_id})["topic"]["version"]
                        command("participation.set", prefix + "-remove", {"actor_id": actor, "present": False},
                                {"topic_id": topic_id}, {"topic_revision": revision}, sender=agent)
                    elif freshness and request["method"] == "elsewhere_ask":
                        # An agent, through its CLI, starts a topic in an outcome of
                        # its own with the reader in it, and asks the reader there.
                        agent, prefix = "fixture-notebook-agent", request["operation_id"]
                        workspace, topic_id = prefix + "-w", prefix + "-t"
                        command("workspace.create", prefix + "-workspace", {"id": workspace, "title": request.get("title", "Elsewhere"), "team": []}, sender=agent)
                        command("draft.save", prefix + "-save", {
                            "source_ref": {"kind": "new_topic", "id": prefix + "-opening", "workspace_id": workspace},
                            "topic_id": topic_id, "generation": prefix + "-generation", "body": request["body"],
                            "addressees": [actor], "intent": "tell" if request.get("tell") else "ask",
                            "opening": {"workspace_id": workspace, "title": "Asked elsewhere", "participants": [actor]}},
                            {"draft_id": prefix + "-draft"}, {"draft_revision": 0}, sender=agent)
                        command("submission.prepare", prefix + "-prepare", {"draft_id": prefix + "-draft", "submission_id": prefix + "-submission",
                                                                           "send_operation_id": prefix + "-send"},
                                {"topic_id": topic_id}, {"draft_revision": 1}, sender=agent)
                        command("topic.create_and_send", prefix + "-send", {"submission_id": prefix + "-submission"}, {"topic_id": topic_id}, sender=agent)
                        answer = {"workspace_id": workspace, "topic_id": topic_id}
                    elif freshness and request["method"] == "opening_save":
                        # The person saves an opening of theirs elsewhere, as their CLI
                        # or another device would: the whole writing, at its revision.
                        current = store().view(actor, "opening", {"opening_id": request["opening_id"]})["opening"]
                        answer = command("opening.save", request["operation_id"], {
                            "workspace_id": current["workspace_id"], "topic_id": current["topic_id"], "title": request["title"],
                            "participants": current["participants"], "body": current["body"], "attachments": current["attachments"]},
                            {"opening_id": request["opening_id"]}, {"opening_revision": current["revision"]})
                    elif freshness and request["method"] == "private_writing":
                        # A private note or a saved reply on a message, as its writer's page, CLI or another
                        # device saves it, at the revision it stands at: the person's own ("sender": "person",
                        # the default) or another reader's, who with "join": true takes part in the topic first.
                        sender = actor if request.get("sender", "person") == "person" else request["sender"]
                        ref, topic_id, prefix = {"kind": "message", "id": request["message_id"]}, request.get("topic_id", "t1"), request["operation_id"]
                        if request.get("join"):
                            revision = store().view(actor, "topic", {"topic_id": topic_id})["topic"]["version"]
                            command("participation.set", prefix + "-join", {"actor_id": sender, "present": True},
                                    {"topic_id": topic_id}, {"topic_revision": revision})
                        current = store().view(sender, "editor_state", {"source_ref": ref, "topic_id": topic_id})
                        assert not current.get("error"), current
                        if request["kind"] == "note":
                            note = current["note"] or {"id": prefix + "-note", "revision": 0}
                            answer = command("note.save", prefix, {"source_ref": ref, "body": request["body"]},
                                             {"note_id": note["id"]}, {"note_revision": note["revision"]}, sender=sender)
                        else:
                            draft = current["draft"] or {"id": prefix + "-draft", "generation": prefix + "-generation", "revision": 0}
                            answer = command("draft.save", prefix, {"source_ref": ref, "topic_id": topic_id, "generation": draft["generation"],
                                                                    "body": request["body"]},
                                             {"draft_id": draft["id"]}, {"draft_revision": draft["revision"]}, sender=sender)
                    elif freshness and request["method"] == "topic_participation":
                        topic_id = request["topic_id"]
                        revision = store().view(actor, "topic", {"topic_id": topic_id})["topic"]["version"]
                        answer = command("participation.set", request["operation_id"],
                                         {"actor_id": request["member"], "present": request["present"]},
                                         {"topic_id": topic_id}, {"topic_revision": revision})
                    elif freshness and request["method"] == "topic_state":
                        # The person sets where a topic stands, as the state form does,
                        # after adding any participants it is to wait on.
                        for member in request.get("participants", []):
                            revision = store().view(actor, "topic", {"topic_id": request["topic_id"]})["topic"]["version"]
                            command("participation.set", request["operation_id"] + "-" + member, {"actor_id": member, "present": True},
                                    {"topic_id": request["topic_id"]}, {"topic_revision": revision})
                        revision = store().view(actor, "topic", {"topic_id": request["topic_id"]})["topic"]["version"]
                        answer = command("topic.update", request["operation_id"], request["args"],
                                         {"topic_id": request["topic_id"]}, {"topic_revision": revision})
                    elif freshness and request["method"] == "responsibility":
                        # A participant says what they do in a topic, as their own page or CLI does,
                        # fenced on the revision they read.
                        sender, topic_id = request.get("sender") or "fixture-notebook-agent", request.get("topic_id", "t1")
                        [revision] = [item["responsibility_revision"] for item in store().view(sender, "topic", {"topic_id": topic_id})["participants"]
                                      if item["actor_id"] == sender]
                        answer = command("responsibility.set", request["operation_id"], {"note": request["note"]},
                                         {"topic_id": topic_id}, {"responsibility_revision": revision}, sender=sender)
                    elif freshness and request["method"] == "source_start":
                        # An agent on the outcome's team starts a topic answering a message,
                        # as `start --from` does: it reads the topics already started from it
                        # and names them as seen.
                        agent, prefix = on_team(request["operation_id"]), request["operation_id"]
                        started = store().view(agent, "source_topics", {"message_id": request["message_id"]})
                        assert "error" not in started and started["next_cursor"] is None, started
                        command("opening.save", prefix + "-save", {
                            "workspace_id": "w1", "topic_id": prefix + "-topic", "title": request["title"], "participants": [],
                            "body": request["body"], "attachments": [], "source_message_id": request["message_id"]},
                            {"opening_id": prefix + "-opening"}, {"opening_revision": 0}, sender=agent)
                        answer = command("opening.publish", prefix + "-publish", {"seen": [item["id"] for item in started["items"]]},
                                         {"opening_id": prefix + "-opening"}, {"opening_revision": 1}, sender=agent)
                    elif freshness and request["method"] == "outcome_reference":
                        # An agent on the outcome's team writes to the outcome's
                        # own Notebook, which every topic in it stands on. With
                        # "workspace_id", the person writes in that outcome of theirs,
                        # marking the page a draft with "draft": true.
                        # "attachments" are the sender's own (published()), named in a card as attachment:OPERATION-media-N.
                        workspace = request.get("workspace_id", "w1")
                        sender = on_team(request["operation_id"]) if workspace == "w1" else actor
                        attached = published(request["operation_id"], request.get("attachments", []), sender)
                        answer = command("memory.create", request["operation_id"], dict({
                            "title": request["title"], "body": request["body"], "attachments": attached, "references": []},
                            **({"draft": True} if request.get("draft") else {})),
                            {"item_id": request["item_id"], "owner_scope": {"kind": "workspace", "id": workspace}},
                            {"item_revision": 0}, sender=sender)
                    elif freshness and request["method"] == "item_757":
                        answer = item_757_control(store, command, actor, request)
                    elif freshness and request["method"] == "pipeline_review_roles":
                        workspace = request["workspace_id"]
                        store().register_actor("tony", "human", "Fixture role owner")
                        store().register_actor("fixture-landing-auditor", "agent", "Fixture landing auditor")
                        revision = store().view(actor, "workspace", {"workspace_id": workspace})["workspace"]["version"]
                        command("workspace.member_set", "preview-audit-member", {"actor_id": "fixture-landing-auditor", "present": True},
                                {"workspace_id": workspace}, {"workspace_revision": revision})
                        for agent, role in (("fixture-notebook-agent", "build"), ("fixture-landing-auditor", "audit")):
                            command("agent_roles.set", "preview-role-" + role, {"roles": [role]}, {"actor_id": agent},
                                    {"role_revision": 0}, sender="tony")
                        answer = True
                    elif freshness and request["method"] == "pipeline":
                        # Someone acts on an outcome's pipeline as their CLI does: a
                        # pipeline.* command fenced on the revision that sender reads
                        # now. "sender": "agent" is the fixture's agent, on w1's team;
                        # otherwise the person, w1's owner. With "ask", the sender
                        # first asks the person in t1, as an owner-gated stage needs.
                        kind, operation, target = request["kind"], request["operation_id"], request["target"]
                        assert kind.startswith("pipeline."), kind
                        selected = request.get("sender")
                        sender = on_team(operation) if selected == "agent" else actor if selected in (None, "person") else selected
                        args, workspace = dict(request.get("args") or {}), request.get("workspace_id", "w1")
                        if request.get("ask"):
                            asked = agent_message({"operation_id": operation + "-ask", "sender": sender, "body": request["ask"],
                                                   "addressees": [actor], "intent": "ask"})
                            args["ask_message_id"] = asked["result"]["message_id"]
                        if kind in ("pipeline.configure", "pipeline.stages_set"):
                            current = store().view(sender, "pipeline", {"workspace_id": workspace, "limit": 1})["pipeline"]
                            expected = {"pipeline_revision": current["version"] if current else 0}
                        elif kind in ("pipeline.release_group_record", "pipeline.release_group_offer", "pipeline.release_group_merge_gate"):
                            current = store().view(sender, "pipeline", {"workspace_id": workspace, "section": "now", "limit": 1})
                            expected = {"release_plan_revision": current["facts"]["release_options"]["revision"]}
                        elif "number" in target:
                            expected = {"item_revision": store().view(sender, "pipeline_item", target)["item"]["version"]}
                        elif "piece_id" in target:
                            current = store().view(sender, "pipeline", {"workspace_id": workspace, "section": "now"})
                            open_pieces = current["pieces"] + ([current["release_piece"]] if current["release_piece"] else [])
                            [piece] = [piece for piece in open_pieces if piece["id"] == target["piece_id"]]
                            expected = {"piece_revision": piece["version"]}
                        else:
                            expected = {}
                        if "at_ms" in request:
                            # The isolated test clock supplies historical stage durations to the real pipeline commands.
                            from unittest.mock import patch
                            with patch("aim_next.pipeline._now_ms", return_value=request["at_ms"]):
                                answer = command(kind, operation, args, target, expected, sender=sender)
                        else:
                            answer = command(kind, operation, args, target, expected, sender=sender, refusable=request.get("refusable", False))
                    elif freshness and request["method"] == "targets":
                        # Someone acts on an outcome's target, checks or kind as their CLI does
                        # (docs/targets.md), as the person, w1's owner, fenced on the revision
                        # they read now. "record_checks" writes a release check's run as the
                        # deploy does, "release" a release record, and "attach_judgment" the
                        # hosted judgment of a merged train's release, as the operator's admin verb does.
                        # {"sender": id} acts as someone else on the outcome's team (item 404: its owner when not the person).
                        kind, operation, workspace = request["kind"], request["operation_id"], request.get("workspace_id", "w1")
                        sender = request.get("sender", actor)
                        if kind == "record_checks":
                            answer = store().record_checks(dict(request["run"], outcome=workspace), sender)
                        elif kind == "release":
                            answer = store().record_release(request["record"])
                        elif kind == "attach_judgment":
                            answer = store().attach_judgment(request["release"], request["judgment"])
                        else:
                            assert kind.split(".")[0] in ("target", "check", "outcome", "problem"), kind
                            if kind.startswith("outcome."):
                                expected = {"workspace_revision": store().view(sender, "workspace", {"workspace_id": workspace})["workspace"]["version"]}
                            elif kind == "problem.file":
                                # Filing a problem is fenced on nothing: it only adds one.
                                expected = {}
                            else:
                                checks = store().view(sender, "outcome_checks", {"workspace_id": workspace})["relevant_versions"]["checks"]
                                expected = {"target_revision" if kind.startswith("target.") else "checks_revision": checks}
                            answer = command(kind, operation, request.get("args") or {}, dict({"workspace_id": workspace}, **(request.get("target") or {})),
                                             expected, sender=sender, refusable=request.get("refusable", False))
                    elif freshness and request["method"] == "memory_revise":
                        answer = command("memory.revise", request["operation_id"], {
                            "title": request["title"], "body": request["body"], "attachments": [], "references": []},
                            {"item_id": request["item_id"]}, {"item_revision": request["expected_revision"]},
                            sender="fixture-notebook-agent")
                    elif freshness and request["method"] == "seed":
                        seed_number += 1
                        prefix = "freshness-seed-%d" % seed_number
                        message_ids, item_ids = [], []
                        # In t1 unless "topic_id" names another, each written
                        # from the person's first message unless "source" says.
                        seed_topic = request.get("topic_id", "t1")
                        for n in range(request.get("messages", 0)):
                            result = agent_message({"operation_id": prefix + "-message-%d" % n, "topic_id": seed_topic,
                                                    "source": request.get("source"),
                                                    "body": "Incoming fixture message %d" % n})
                            message_ids.append(result["result"]["message_id"])
                        for n in range(request.get("memory_items", 0)):
                            item_id = prefix + "-item-%d" % n
                            command("memory.create", prefix + "-create-%d" % n, {
                                "title": "Fixture item %d" % n, "body": "Fixture Notebook body %d" % n,
                                "attachments": [], "references": []},
                                {"item_id": item_id, "owner_scope": {"kind": "topic", "id": seed_topic}},
                                {"item_revision": 0}, sender="fixture-notebook-agent")
                            item_ids.append(item_id)
                        # Query-scale fixture only: these are unrelated change
                        # records, not claimed agent commands/messages.
                        with sqlite3.connect(str(path)) as db:
                            db.executemany("INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version) VALUES ('actor','fixture-unrelated','draft',?,1)",
                                           [(prefix + "-unrelated-%d" % n,) for n in range(request.get("unrelated_records", 0))])
                            unrelated = db.execute("SELECT count(*) FROM changes WHERE scope_id='fixture-unrelated'").fetchone()[0]
                        answer = {"message_ids": message_ids, "item_ids": item_ids, "unrelated_changes": unrelated}
                    elif "--images" in sys.argv and request["method"] == "reset_drafts":
                        # Each image case starts from the seeded writing. Every
                        # draft the person left holding anything is emptied at its
                        # revision through the real Store. It keeps its generation,
                        # where a send would also start a new one. A save a closed
                        # page left on its way lands before the revisions are read,
                        # or waits for the reset (CommandGate): refused at its old
                        # revision if the reset emptied that draft, landing after
                        # the reset if it skipped the draft as already empty or
                        # the draft had no row yet (a first save inserts one).
                        with gate.hold():
                            with sqlite3.connect(str(path)) as db:
                                rows = db.execute("SELECT id,revision,generation,topic_id,payload FROM drafts WHERE actor_id=?", (actor,)).fetchall()
                            answer = []
                            for draft_id, revision, generation, topic_id, payload in rows:
                                payload = json.loads(payload)
                                if not payload["body"] and not payload["attachments"] and not payload["quotes"] and not payload["addressees"] and all(
                                        payload.get(name) is None for name in ("reply_to", "exchange_id", "opening", "caret")):
                                    continue
                                command("draft.save", "fixture-reset-%s-%d" % (draft_id, revision), {
                                    "source_ref": payload["source_ref"], "topic_id": topic_id,
                                    "generation": generation, "body": ""}, {"draft_id": draft_id}, {"draft_revision": revision})
                                answer.append(draft_id)
                    elif request["method"] == "epoch":
                        # Test-only controlled history boundary. No activation
                        # claim: the real runtime cutover is lead-owned.
                        anchor = Path(binding["authority_path"])
                        fd = os.open(str(anchor) + ".lock", os.O_RDWR)
                        try:
                            # Wait for requests that hold the authority shared;
                            # a non-blocking lock failed with EAGAIN whenever
                            # an autosave or cleanup read was in flight.
                            fcntl.flock(fd, fcntl.LOCK_EX)
                            record = json.loads(anchor.read_text())
                            record["epoch"] = request["epoch"]
                            record["recovery"] = {"history_complete": request.get("complete", False)}
                            with sqlite3.connect(str(path)) as db:
                                db.execute("UPDATE metadata SET value=? WHERE key='authority_epoch'", (record["epoch"],))
                                if request.get("drop_private"):
                                    db.execute("DELETE FROM drafts")
                                    db.execute("DELETE FROM notes")
                            anchor.write_text(json.dumps(record))
                            binding = dict(binding, authority_epoch=record["epoch"])
                        finally:
                            os.close(fd)
                        answer = store().view(actor, "capabilities", {})
                    elif request["method"] == "unanswered":
                        # A control left unanswered, as a lost one would be:
                        # the harness's bound fails it (tests/native-calls.mjs).
                        continue
                    else:
                        raise ValueError("Unknown private fixture control")
                    if request["method"] in ("item_645_runtime", "item650_runtime", "item_674_runtime",
                                             "item_721_runtime", "item_731_runtime", "item_738_runtime",
                                             "item_783_runtime", "reading_785_runtime"):
                        runtime_selections.append({"method": request["method"], "phase": request["phase"]})
                    print(json.dumps({"id": request["id"], "answer": answer}), flush=True)
                except Exception as error:
                    print(json.dumps({"id": request["id"], "failure": str(error)}), flush=True)
        finally:
            cleanup.attempt("650-runtime", lambda: cleanup.restore_650(item650_runtime))
            # Each server retains its own candidate, including a stopped or
            # replaced server. All controls share these immutable Build owners.
            for number, (owner, candidate, csp) in enumerate(runtime_owners):
                cleanup.attempt("public-runtime-%d" % number,
                                lambda: cleanup.restore_runtime(owner, candidate, csp, number, runtime_selections))
            # Clear comparison phase bookkeeping before legacy close methods
            # check it. Needing restoration is already recorded above.
            cleanup.attempt("721-runtime", lambda: item721_runtime.select("restored"))
            cleanup.attempt("721-close", item721_runtime.close)
            if reading785_runtime is not None:
                cleanup.attempt("785-runtime", lambda: reading785_runtime.select("restored"))
                cleanup.attempt("785-close", reading785_runtime.close)
            if controls is not None:
                cleanup.attempt("controls-close", controls.close)
            if reader_server is not None:
                cleanup.attempt("reader-http-shutdown", reader_server.shutdown)
                cleanup.attempt("reader-http-close", reader_server.server_close)
                cleanup.attempt("reader-http-join", lambda: reader_thread.join(2))
            if server is not None and not core_only:
                cleanup.attempt("http-shutdown", server.shutdown)
                cleanup.attempt("http-close", server.server_close)
                cleanup.attempt("http-join", lambda: thread.join(2))
                def thread_closed():
                    assert not thread.is_alive(), "Owned HTTP fixture did not close"
                cleanup.attempt("http-thread", thread_closed)
            if controls is not None:
                cleanup.attempt("controls-health", controls.assert_healthy)


if __name__ == "__main__":
    main()
