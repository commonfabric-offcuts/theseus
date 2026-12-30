from __future__ import annotations

from datetime import datetime, timedelta, timezone

"""Isolated Team cards with real Core reads and synthetic hosted receipts."""

from base64 import b64decode
from hashlib import sha256
from io import BytesIO
import json
import shutil
from pathlib import Path
import sys
from threading import Thread, get_ident
import time
from unittest.mock import patch

# Run the identical coordinator scenario against either checkout's Core and Web.
ROOT = Path.cwd() if "--coordinator-cards" in sys.argv or "--agents-shelf" in sys.argv else Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]

from aim_next import delegation, media_removal, reply_passages, stale_asks
from aim_next.hosted_seats import ACTIVE_LIMIT
from aim_next.hosted_prompts import _write as write_applied_prompt
from aim_next.profile import write_profile
from aim_next.serve import server_for_profile
from aim_next.web_build import load as load_web_build
from tests.historical_fixture import legacy_open_ask
from test_build_topics import BuildTopicsCase
from test_pipeline_steering import PipelineCase
from test_workspace_team_278 import TeamCase, THREAD


class TeamPreview(TeamCase):
    topic = BuildTopicsCase.topic
    on = PipelineCase.on
    add = PipelineCase.add
    stages = PipelineCase.stages

    def member(self, identity, name):
        self.sql("INSERT INTO actors(id,kind,name) VALUES (?,'agent',?)", (identity, name))
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": identity, "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))

    def hand_in_topic(self, actor, thread_id, topic, ms, *, ended=None, captured=0):
        identity = f"wake-{actor}"
        self.sql("INSERT INTO wake_attempts(id,claim_token,runner_token,recipient_id,wake_generation,"
                 "captured_seq,started_ms,lease_until_ms) VALUES (?,?, 'fixture-runner',?,1,?,?,?)",
                 (identity, identity, actor, captured, ms - 1000, ms + 20000))
        self.sql("INSERT INTO hosted_turns(attempt_id,recipient_id,thread_id,turn_id,mode,client_id,"
                 "announced_seq,handed_ms,final_status,finished_ms) VALUES (?,?,?,?,'start',?,?,?,?,?)",
                 (identity, actor, thread_id, f"turn-{actor}", identity, captured, ms,
                  "completed" if ended is not None else None, ended))
        self.sql("INSERT INTO hosted_turn_topics VALUES (?,?)", (identity, topic))

    def post(self, body, *, ms, actor="owner", topic="t1", **fields):
        with patch("aim_next.conversation._now_ms", return_value=ms):
            return self.committed(self.timed_command(ms, "message.post", {"body": body, **fields}, topic, actor))["message_id"]

    def for_you_files(self, prefix, filename="workshop.txt", pictures=5):
        picture = b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"
        )
        files = [(f"preview-{index}.png", "image/png", picture) for index in range(1, pictures + 1)]
        files.append((filename, "text/plain", b"Fixture workshop notes"))
        attachments = []
        for index, (name, content_type, data) in enumerate(files):
            media_id = f"for-you-{prefix}-{index}"
            publish = "publish-" + media_id
            self.committed(self.command("media.begin", {
                "name": name, "content_type": content_type, "size_bytes": len(data),
                "sha256": sha256(data).hexdigest(), "publish_operation_id": publish,
            }, {"media_id": media_id}, {"media_revision": 0}, actor="agent-a"))
            self.committed(self.store.publish_media("agent-a", {
                "v": 1, "instance_id": "test-instance", "operation_id": publish,
                "kind": "media.publish", "target": {"media_id": media_id}, "args": {},
                "expected": {"media_revision": 1, "authority": self.pin},
            }, BytesIO(data)))
            attachments.append({"id": media_id})
        return attachments

    def for_you_deliveries(self):
        now = int(time.time() * 1000)
        rows = {}
        for index, kind in enumerate(("message", "decision", "answer", "page", "preview")):
            root = self.post("Original request for " + kind + " https://example.test/root", ms=now + index * 2)
            filename = "x" * 296 + ".txt" if kind == "decision" else kind + ".txt"
            files = self.for_you_files(kind, filename, 5 if kind == "preview" else 1)
            link = "https://example.test/report" if kind == "answer" else "?topic=t1&message=" + root
            body = "See [Map](https://example.test/map) [Notes](https://example.test/notes) " \
                   f"[Original]({link}) [More](https://example.test/more)"
            source = self.post(body, ms=now + index * 2 + 1, actor="agent-a", reply_to=root,
                               reply_without_quote="All of the original request.", intent="tell",
                               addressees=["owner"], attachments=files)
            cover = self.store.view("agent-a", "dossier_cover", {"message_id": root})
            if kind == "message":
                fields = {"waiting": [{"text": "Read [Context](https://example.test/context)",
                                       "default": "Wait", "message_id": source}]}
            else:
                fields = {"payload": {"kind": kind, "message_id": source, "link": link,
                                      "text": "Last night at a glance" if kind == "preview" else kind.title()}}
            self.committed(self.command("stack.cover", {"nature": "Build", **fields}, {"message_id": root},
                                        {"cover_revision": cover["cover_revision"]}, actor="agent-a"))
            rows[kind] = {"root": root, "source": source, "link": link, "filename": filename, "file": files[-1]["id"]}
        return rows

    def for_you_resources(self):
        now = int(time.time() * 1000)
        attachments = self.for_you_files("ask")

        def ask(text, body, offset, files=(), root=None, **extra):
            return self.post(body, ms=now + offset, actor="agent-a", addressees=["owner"], intent="ask",
                             attachments=list(files), ask_wait={"root_id": root, "cover_revision": 0, "questions": [{
                                 "actor_id": "owner", "text": text, "options": ["Keep", "Change"],
                                 "default": "Keep", "reason": None,
                             }]}, **extra)

        offscreen = ask("Old question?", "Old question?", 0)
        for index in range(4):
            ask(f"Text-only question {index}?", f"Text-only question {index}?", index + 1)
        title = "Which workshop plan should we keep?"
        body = title + "\n\n" + "The background is here. " * 400 + "\n\n" + " ".join(
            f"[Plan {index}](https://example.test/plan-{index})" for index in range(1, 5))
        quoted = " ".join(f"https://example.test/old-{index}" for index in range(1, 4))
        root = self.post(quoted, ms=now - 1)
        passage = {"source": {"kind": "message", "id": root, "revision": 1}, "start": 0, "end": len(quoted)}
        main = ask(title, body, 5, attachments, root=root, reply_to=root, reply_passage=passage)
        return {"main": main, "root": root, "offscreen": offscreen, "remove": attachments[-1]["id"]}

    def crossed_header_waits(self):
        topic = "t-crossed-waits"
        self.topic(topic, "Crossed cover waits")
        self.committed(self.command("participation.set", {"actor_id": "agent-b", "present": True}, {"topic_id": topic}))
        now = int(time.time() * 1000)
        first = self.post("The first dossier will finish later.", ms=now, actor="agent-a", topic=topic)
        second = self.post("The second dossier will finish first.", ms=now + 1, actor="agent-b", topic=topic)
        oldest = self.post("The second dossier is ready.", ms=now + 2, actor="agent-b", topic=topic, reply_to=second,
                           reply_without_quote="The result concerns the whole fixture dossier.")
        newer = self.post("The first dossier is ready.", ms=now + 3, actor="agent-a", topic=topic, reply_to=first,
                          reply_without_quote="The result concerns the whole fixture dossier.")
        for author, root, source in (("agent-a", first, newer), ("agent-b", second, oldest)):
            current = self.store.view(author, "dossier_cover", {"message_id": root})
            self.committed(self.command("stack.cover", {
                "nature": "Build", "payload": {"text": "Accept the result", "message_id": source, "kind": "answer"},
            }, {"message_id": root}, {"cover_revision": current["cover_revision"]}, actor=author))
        counts = self.store.view("owner", "topic_dossier_counts", {"topic_id": topic})["counts"]
        authors = counts["waiting_by_author"]
        assert list(authors) == ["agent-a", "agent-b"], authors
        assert [wait["first_message_id"] for wait in authors.values()] == [newer, oldest], authors
        return {"topic": topic, "first": first, "second": second, "oldest": oldest, "newer": newer}

    def prepare_team(self):
        now = int(time.time() * 1000)
        self.create_topic()
        if "--long-receipt-topic" in sys.argv:
            self.sql("UPDATE topics SET title=? WHERE id='t1'",
                     ("A long coordination topic for the build team with the browser evidence and remaining review notes",))
        self.sql("UPDATE actors SET name='Tony' WHERE id='owner'")
        self.sql("UPDATE actors SET name='Builder' WHERE id='agent-a'")
        if "--long-agent" in sys.argv:
            self.sql("UPDATE actors SET name='smarter-agent' WHERE id='agent-a'")
        self.sql("UPDATE actors SET name='Reviewer' WHERE id='agent-b'")
        self.sql("UPDATE workspaces SET title='Release work' WHERE id='w1'")
        self.sql("INSERT INTO actors(id,kind,name,enabled) VALUES ('visitor','agent','Visiting agent',1),"
                 "('z-extra','agent','Additional agent',1),"
                 "('offline-agent','agent','Offline agent',0),('visitor-person','human','Visiting person',1)")
        self.committed(self.command('participation.set', {'actor_id': 'visitor', 'present': True}, {'topic_id': 't1'}))
        self.member("relay", "Relay")
        self.member("watcher", "Watcher")
        self.member("scribe", "Scribe")
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": "agent-b"},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        for actor_id, color in [("agent-a", "violet"), ("relay", "blue"), ("scribe", "rose"), ("watcher", "cyan")]:
            self.committed(self.command("color.set", {"color": color}, {"actor_id": actor_id}, {"color_revision": 0}))
        self.private_workspace(["owner"])
        self.committed(self.command("workspace.create", {"id": "health-work", "title": "Shared until removed", "team": ["owner"]}, actor="agent-a"))
        self.committed(self.command("workspace.create", {"id": "unreadable-outcome", "title": "Private elsewhere"}, actor="agent-a"))

        self.committed(self.on())
        self.stages({"stage_id": "build", "name": "Build"}, {"stage_id": "review", "name": "Review"})
        location_title = "Prepare the next build"
        if "--long-location" in sys.argv:
            location_title += " with the complete comparison and review evidence carried forward"
        self.topic("build-topic", location_title)
        self.sql("INSERT INTO pipeline_items(workspace_id,number,title,description,section,position,version)"
                 " VALUES ('w1',229,'Earlier work','','later',1,1)")
        number = self.add("Prepare the next build", section="now")
        self.committed(self.command("pipeline.piece_start",
            {"numbers": [number], "topic_id": "build-topic", "stage_id": "build", "size": "small"},
            {"workspace_id": "w1"}, actor="agent-a"))
        self.set_pin("agent-a")
        self.hand_in_topic("agent-a", THREAD, "build-topic", now - 180000)

        self.set_pin("agent-b", thread=THREAD[:-1] + "2")
        self.post("Check the release copy", ms=now - 180000, addressees=["agent-b"], intent="ask")

        self.post("The Windows check is ready", ms=now - 120000, actor="relay")
        self.committed(self.command("memory.create",
            {"title": "Build notes", "body": "The carry includes the native check.", "attachments": [], "references": []},
            {"item_id": "team-fixture-notes", "owner_scope": {"kind": "workspace", "id": "w1"}},
            {"item_revision": 0}, actor="agent-a"))
        idle_thread = THREAD[:-1] + "3"
        self.set_pin("watcher", thread=idle_thread)
        self.hand_in_topic("watcher", idle_thread, "t1", now - 1800000, ended=now - 1500000)

        stale_thread = THREAD[:-1] + "4"
        self.set_pin("scribe", thread=stale_thread)
        earlier = now - 5 * 86400000
        waiting = [self.post("Retain this result", ms=earlier, addressees=["scribe"], intent="tell") for _ in range(4)]
        through, = self.sql("SELECT max(seq) FROM deliveries WHERE recipient_id='scribe' AND message_id=?",
                            (waiting[-1],))[0]
        self.hand_in_topic("scribe", stale_thread, "t1", earlier + 1000, ended=earlier + 2200, captured=through)
        self.sql("INSERT INTO wake_facts(recipient_id,unanswered_wakes,unanswered_since_ms) VALUES ('scribe',1,?)",
                 (earlier + 1000,))

        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.hosted_seat_add", {"name": "New seat", "role": "Review the handoff."},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        ended = self.committed(self.command("workspace.hosted_seat_add", {"name": "Ended seat", "role": "Read the handoff."},
                                           {"workspace_id": "w1"}, {"workspace_revision": version}))["agent"]["id"]
        self.sql("UPDATE hosted_seats SET end_state='ended',end_by='owner',end_ms=?,end_version=1 WHERE agent_id=?", (now, ended))

    def agent_card_messages(self):
        now = int(time.time() * 1000)
        def ask(words, offset, topic="t1"):
            return self.post(words, ms=now + offset, actor="agent-a", topic=topic, intent="ask", addressees=["owner"],
                             ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                                 "actor_id": "owner", "text": words, "options": ["Tonight", "Wait for morning"],
                                 "default": "Tonight", "reason": None,
                             }]})
        for index in range(8):
            self.post(f"Earlier agent card message {index + 1}.", ms=now - 10_000 - index * 1000, actor="agent-a")
        first_words = "Could you check the first update?"
        with legacy_open_ask(self.store):
            first = self.post(first_words, ms=now - 6000, actor="agent-a", intent="ask", addressees=["owner"],
                              ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                                  "actor_id": "owner", "text": first_words, "options": [], "default": None,
                                  "reason": "A written reply is needed.",
                              }]})
        preview = self.post("Draft proof for the carry", ms=now - 5500, actor="agent-a")
        cover = self.store.view("agent-a", "dossier_cover", {"message_id": preview})
        self.committed(self.command("stack.cover", {"payload": {
            "kind": "preview", "message_id": preview, "text": "Review the draft proof",
        }}, {"message_id": preview}, {"cover_revision": cover["cover_revision"]}, actor="owner"))
        oldest = ask("Could you read the older note?", -5000, "build-topic")
        permission = "May I take the release lock for 20 minutes?"
        other = self.post(permission, ms=now - 4000, actor="agent-a", topic="build-topic", intent="ask",
                          addressees=["owner"], go_ahead=True,
                          ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                              "actor_id": "owner", "text": permission, "options": [],
                              "default": None, "reason": "Go ahead.",
                          }]})
        latest_ask = ask("Ship the carry tonight, or wait for the morning run? " +
                         "Mmmmmmmmmmm Wmmmmmmmmmm Mmmmmmmmmmm " * 6, -3000)
        latest = self.post("The carry passed both browsers and waits for Audit.", ms=now - 2000, actor="agent-a")
        outside = self.post("Moved the station transfer into its own topic.", ms=now - 1000,
                            actor="agent-a", topic="build-topic")
        return {"newest_ask": latest_ask, "other_ask": other, "oldest_ask": oldest, "first_ask": first, "preview": preview,
                "latest": latest, "other_latest": outside}

    def prepare_long_card_copy(self):
        commits = ("a11edc42" + "a" * 32, "1ff10753" + "b" * 32, "3467c029" + "c" * 32)
        for index in range(len(commits)):
            self.topic(f"layout-topic-{index}", f"Check the layout in topic {index + 1}")
        now = int(time.time() * 1000)
        for index, commit in enumerate(commits):
            self.post(f"Approved, on `{commit}`. The checks passed.", ms=now + index,
                      actor="agent-a", topic=f"layout-topic-{index}")
        quote = "An earlier direction about changing several controls, keeping the outcome visible, and preserving the existing flow. "
        own_words = "Please check the revised layout " + "LongQueueLabel" * 9 + " on the phone."
        self.post("> " + quote * 19 + "\n\n" + own_words, ms=now, addressees=["agent-a"], intent="ask")
        for index in range(5):
            self.committed(self.command("memory.create",
                {"title": f"Layout output {index + 1}", "body": "A record from the layout check.",
                 "attachments": [], "references": []},
                {"item_id": f"team-layout-output-{index}", "owner_scope": {"kind": "workspace", "id": "w1"}},
                {"item_revision": 0}, actor="agent-a"))


def main():
    case = TeamPreview("runTest")
    case.setUp()
    try:
        if "--role-catalog" in sys.argv:
            case.create_topic()
            workspace = {"workspace_id": "w1"}
            version = case.store.view("owner", "workspace", workspace)["workspace"]["version"]
            case.committed(case.command("workspace.agent_invite", {"name": "Role fixture", "harness": "codex"},
                                        workspace, {"workspace_revision": version}))
            case.sql("INSERT INTO agent_role_versions(actor_id,version,role_mask,editor_id,recorded_ms) "
                     "VALUES ('role-fixture',1,?,'owner',0)", (1 | 4 | 64,))
        else:
            case.prepare_team()
            if "--single-dossier" in sys.argv:
                case.committed(case.command("dossier_order.set", {"enabled": True},
                                            {}, {"order_revision": 0}, actor="owner"))
            if "--topic-pill-actions" in sys.argv or "--topic-pill-menu" in sys.argv:
                case.sql("UPDATE actors SET name='carbon' WHERE id='agent-a'")
                case.sql("UPDATE actors SET name='Lin' WHERE id='visitor-person'")
                case.committed(case.command("participation.set", {"actor_id": "visitor-person", "present": True},
                                            {"topic_id": "t1"}))
            if "--topic-pill-menu" in sys.argv:
                name = ("CoordinationNotes" * 23)
                case.sql("UPDATE actors SET name=? WHERE id='watcher'", (name,))
                case.committed(case.command("participation.set", {"actor_id": "watcher", "present": True},
                                            {"topic_id": "t1"}))
                for index in (0, 11):
                    helper = f"header-helper-{index:02d}"
                    case.member(helper, f"Helper {index:02d}")
                    case.committed(case.command("participation.set", {"actor_id": helper, "present": True},
                                                {"topic_id": "t1"}))
            if "--coordinator-cards" in sys.argv:
                # Two matching names, one saved color and one default.
                case.sql("UPDATE actors SET name='Alex' WHERE id IN ('agent-a','agent-b')")
                # A pre-Conversation outcome exercises the standalone Team route.
                case.sql("INSERT INTO workspaces VALUES ('legacy','owner','Editorial team','',NULL,1)")
                case.sql("INSERT INTO workspace_members SELECT 'legacy',actor_id FROM workspace_members WHERE workspace_id='w1'")
            if "--topic-pill-settings" in sys.argv:
                case.sql("INSERT INTO agent_invitations VALUES ('agent-a','w1','owner')")
                case.sql("INSERT INTO actors(id,kind,name) VALUES "
                         "('directory-alba','human','Alba'),('directory-beth','human','Beth')")
                workspace = {"workspace_id": "w1"}
                version = case.store.view("owner", "workspace", workspace)["workspace"]["version"]
                case.committed(case.command("workspace.member_set", {"actor_id": "visitor-person", "present": True},
                                            workspace, {"workspace_revision": version}))
                if "--topic-pill-settings-handoff" in sys.argv:
                    version = case.store.view("owner", "workspace", workspace)["workspace"]["version"]
                    case.committed(case.command("workspace.owner_set", {"owner_id": "visitor-person"},
                                                workspace, {"workspace_revision": version}))
            if "--agent-day-notebook" in sys.argv:
                case.committed(case.command("memory.create",
                    {"title": "Rail layout notes", "body": "Notes stay beside the agent day.",
                     "attachments": [], "references": []},
                    {"item_id": "agent-day-notebook", "owner_scope": {"kind": "topic", "id": "t1"}},
                    {"item_revision": 0}))
            if "--topic-agents-730" in sys.argv:
                case.sql("UPDATE topics SET title=? WHERE id='t1'", ("A long topic title about the workshop. " * 9,))
                now = int(time.time() * 1000)
                for actor, words in [("relay", "Would you read the visitor’s note?"),
                                     ("visitor", "Please check this topic-only sample.")]:
                    case.post(words, ms=now, actor=actor, intent="ask", addressees=["owner"],
                              divergence_reason="Separate roster fixture.",
                              ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                                  {"actor_id": "owner", "text": words, "options": ["Yes", "Later"],
                                   "default": "Later", "reason": None}]})
            if "--topic-agent-tiles" in sys.argv:
                case.sql("UPDATE topics SET title='Workshop coordination' WHERE id='t1'")
                workspace = {"workspace_id": "w1"}
                version = case.store.view("owner", "workspace", workspace)["workspace"]["version"]
                case.committed(case.command("workspace.member_set", {"actor_id": "visitor-person", "present": True},
                                            workspace, {"workspace_revision": version}))
                members = [row for row in case.team().values() if row.get("seat_state") != "ended"]
                for index in range(12 - len(members)):
                    actor = f"tile-agent-{index:02d}"
                    name = "Coordination" * 25 if index == 0 else f"Tile Agent {index:02d}"
                    case.member(actor, name)
                case.committed(case.command("participation.set", {"actor_id": "visitor-person", "present": True},
                                            {"topic_id": "t1"}))
                team = case.store.view("owner", "workspace_team", {**workspace, "directory_count": True})
                elsewhere = team["directory_agents"] - sum(row["kind"] != "person" and row.get("seat_state") != "ended" for row in team["items"]) - 1
                for index in range(21 - elsewhere):
                    case.sql("INSERT INTO actors(id,kind,name) VALUES (?,'agent',?)",
                             (f"tile-extra-{index:02d}", f"Other agent {index:02d}"))
                case.topic("tiles-full", "Everyone is here", actor="owner")
                for actor, row in case.team().items():
                    if actor not in ("owner", "agent-a") and row.get("seat_state") != "ended":
                        case.committed(case.command("participation.set", {"actor_id": actor, "present": True},
                                                    {"topic_id": "tiles-full"}))
                case.committed(case.command("workspace.create", {"id": "tiles-one", "title": "One-person team"}))
            if "--long-card-copy" in sys.argv:
                case.prepare_long_card_copy()
        if "--host-attention" in sys.argv:
            case.store.register_actor("tony-hands", "agent", "Fixture host")
        profile = case.path.parent / "team-owner.json"
        reader = "owner"
        if "--setup-topics-reader" in sys.argv:
            reader = "visitor-person"
            workspace = {"workspace_id": "w1"}
            version = case.store.view("owner", "workspace", workspace)["workspace"]["version"]
            case.committed(case.command("workspace.member_set", {"actor_id": reader, "present": True},
                                        workspace, {"workspace_revision": version}))
        if "--topic-add-reader" in sys.argv:
            reader = "visitor-person"
            workspace = {"workspace_id": "w1"}
            version = case.store.view("owner", "workspace", workspace)["workspace"]["version"]
            case.committed(case.command("workspace.member_set", {"actor_id": reader, "present": True},
                                        workspace, {"workspace_revision": version}))
        if "--topic-pill-menu-reader" in sys.argv:
            reader = "visitor-person"
        write_profile(profile, case.path, case.store.instance_id, reader, binding=case.binding)
        server = server_for_profile(profile, 0, ROOT / "web")
        if "--topic-pill-settings" in sys.argv:
            server.operator_actor = "owner"
        listener = Thread(target=server.serve_forever)
        listener.start()
        observer = None
        if "--ask-review-1217" in sys.argv:
            case.committed(case.command("participation.set", {"actor_id": "visitor-person", "present": True},
                                        {"topic_id": "t1"}))
            profile = case.path.parent / "ask-review-observer.json"
            write_profile(profile, case.path, case.store.instance_id, "visitor-person", binding=case.binding)
            observer = server_for_profile(profile, 0, ROOT / "web")
            observer_listener = Thread(target=observer.serve_forever)
            observer_listener.start()
        try:
            for line in sys.stdin:
                request = json.loads(line)
                if request["method"] == "ready":
                    answer = {"origin": server.origin, "hostedSeatLimit": ACTIVE_LIMIT}
                    if observer is not None:
                        answer["observer"] = observer.origin
                elif request["method"] == "host-attention" and "--host-attention" in sys.argv:
                    answer = case.committed(case.command("health.attention", {"text": request["text"]}, actor="tony-hands"))
                elif request["method"] == "topic-pill-settings-seat" and "--topic-pill-settings" in sys.argv:
                    workspace = {"workspace_id": "w1"}
                    version = case.store.view("owner", "workspace", workspace)["workspace"]["version"]
                    seat = case.committed(case.command("workspace.hosted_seat_add", {"name": "Settings seat", "role": "Check settings."},
                                                       workspace, {"workspace_revision": version}))["seat"]
                    case.committed(case.command("participation.set", {"actor_id": seat["agent_id"], "present": True},
                                                {"topic_id": "t1"}))
                    answer = seat
                elif request["method"] == "topic-pill-settings-end" and "--topic-pill-settings" in sys.argv:
                    answer = case.committed(case.command("workspace.hosted_seat_end", {},
                        {"workspace_id": "w1", "seat_request_id": request["seat"]}, {"seat_revision": request["version"]}))
                elif request["method"] == "setup-topics-undo-title":
                    title = ("A long title about workshop scheduling and the evidence for release. " * 18).strip()
                    case.sql("UPDATE topics SET title=? WHERE id='build-topic'", (title,))
                    answer = title
                elif request["method"] == "setup-topics-fill":
                    from aim_next.contract import LIMITS
                    target = {"topic_id": "t1"}
                    count = len(case.store.view("owner", "topic", target)["participants"])
                    for index in range(count, LIMITS["topic_participants"]):
                        actor = f"setup-undo-filler-{index}"
                        case.store.register_actor(actor, "human", f"Participant {index}")
                        case.committed(case.command("participation.set", {"actor_id": actor, "present": True}, target))
                    answer = len(case.store.view("owner", "topic", target)["participants"])
                elif request["method"] == "setup-topics-concurrent-update":
                    current = case.store.view("owner", "topic", {"topic_id": "build-topic"})["topic"]
                    case.post("The checklist had another update.", ms=int(time.time() * 1000), topic="build-topic")
                    answer = {"previous": current["version"],
                              "current": case.store.view("owner", "topic", {"topic_id": "build-topic"})["topic"]["version"]}
                elif request["method"] == "message-update-hover":
                    case.topic("t-update-hover", "Message update controls")
                    now = int(time.time() * 1000)
                    case.committed(case.command("participation.set", {"actor_id": "visitor-person", "present": True},
                                                {"topic_id": "t-update-hover"}))
                    ids = {}
                    for key, actor, body in (
                        ("agent", "agent-a", "The builder’s current report."),
                        ("own", "owner", "My own report."),
                        ("person", "visitor-person", "Another person’s report."),
                    ):
                        ids[key] = case.post(body, ms=now + len(ids), actor=actor, topic="t-update-hover",
                                             divergence_reason="A separate card for the fixture.")
                    answer = {"topic": "t-update-hover", **ids}
                elif request["method"] == "message-update-hover-edit":
                    result = case.committed(case.command("message.edit", {"body": request["body"]},
                        {"message_id": request["message_id"]}, {"message_revision": request["revision"]}, actor="agent-a"))
                    answer = {"revision": result["revision"]}
                elif request["method"] == "pinned-topic-header":
                    title = "Workshop schedule and room assignments " * 9
                    case.sql("UPDATE topics SET title=? WHERE id='t1'", (title.strip(),))
                    now = int(time.time() * 1000)
                    def filler(index):
                        case.post(f"Workshop update {index}\n\n" + "Keep these notes visible while reading the feed. " * 12,
                                  ms=now + index, divergence_reason="A separate fixture update.")
                    for index in range(7):
                        filler(index)
                    words = "Which workshop time should we keep?"
                    target = case.post(words, ms=now + 7, actor="agent-a", addressees=["owner"], intent="ask",
                        ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                            "actor_id": "owner", "text": words, "options": ["Morning", "Afternoon"],
                            "default": "Morning", "reason": None,
                        }]})
                    tall = case.post("\n\n".join(f"Workshop note {index} stays visible below the pinned bar."
                        for index in range(36)), ms=now + 8, divergence_reason="A separate fixture update.")
                    for index in range(9, 21):
                        filler(index)
                    answer = {"title": title.strip(), "target": target, "words": words, "tall": tall}
                elif request["method"] == "desktop-topic-header":
                    case.sql("UPDATE topics SET title=? WHERE id='t1'", ("The desktop topic header has two quiet rows. " * 9,))
                    for index in range(12):
                        actor = f"header-helper-{index:02d}"
                        case.member(actor, f"Helper {index:02d}")
                        case.committed(case.command("participation.set", {"actor_id": actor, "present": True},
                                                   {"topic_id": "t1"}))
                    answer = {"owner": "owner", "first": "header-helper-00", "last": "header-helper-11"}
                elif request["method"] == "topic-add-crowds":
                    cynthia = "p-" + "1" * 32
                    case.sql("INSERT INTO actors(id,kind,name) VALUES (?,'human','Cynthia')", (cynthia,))
                    version = case.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
                    case.committed(case.command("workspace.member_set", {"actor_id": cynthia, "present": True},
                                                {"workspace_id": "w1"}, {"workspace_revision": version}))
                    helpers = [f"roster-helper-{index:02d}" for index in range(10)]
                    for index, actor in enumerate(helpers):
                        case.member(actor, f"Workshop coordination helper {index:02d}")
                    for count in request.get("counts", (1, 4, 12)):
                        topic = f"add-crowd-{count}"
                        case.topic(topic, f"Add to the workshop with {count} people", actor="owner")
                        if count == 1:
                            case.committed(case.command("participation.set", {"actor_id": "agent-a", "present": False},
                                                        {"topic_id": topic}))
                        else:
                            for actor in helpers[:count - 2]:
                                case.committed(case.command("participation.set", {"actor_id": actor, "present": True},
                                                            {"topic_id": topic}))
                    workspace = case.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
                    answer = {"cynthia": cynthia, "conversation": workspace["conversation_id"]}
                elif request["method"] == "topic-add-reader-leaves-team":
                    workspace, target = {"workspace_id": "w1"}, {"topic_id": "t1"}
                    version = case.store.view("owner", "topic", target)["topic"]["version"]
                    case.committed(case.command("participation.set", {"actor_id": reader, "present": True},
                                                target, {"topic_revision": version}))
                    version = case.store.view("owner", "workspace", workspace)["workspace"]["version"]
                    answer = case.committed(case.command("workspace.member_set", {"actor_id": reader, "present": False},
                                                         workspace, {"workspace_revision": version}))
                elif request["method"] == "desktop-header-crossed-waits":
                    answer = case.crossed_header_waits()
                elif request["method"] == "desktop-header-ask":
                    actor = request["actor"]
                    words = request["words"]
                    recipient = request.get("recipient", "owner")
                    answer = case.post(words, ms=int(time.time() * 1000), actor=actor, intent="ask",
                                       topic=request.get("topic", "t1"),
                                       addressees=[recipient], divergence_reason="A separate desktop header fixture question.",
                                       ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                                           "actor_id": recipient, "text": words, "options": ["Yes", "Later"],
                                           "default": "Later", "reason": None,
                                       }]})
                elif request["method"] == "desktop-header-unread":
                    answer = case.post("There is an update from the folded agent.", ms=int(time.time() * 1000),
                                       actor=request["actor"], intent="tell", addressees=["owner"],
                                       divergence_reason="A separate desktop header fixture update.")
                elif request["method"] == "desktop-header-review":
                    target = {"topic_id": "t1"}
                    version = case.store.view("owner", "topic", target)["topic"]["version"]
                    answer = case.committed(case.command("topic.update", {"state": "review", "note": "Keep this note in settings."},
                                                         target, {"topic_revision": version}))
                elif request["method"] == "desktop-header-state":
                    answer = case.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["state"]
                elif request["method"] == "name-pill-details":
                    now = int(time.time() * 1000)
                    for name in ("Landing comparison", "Browser check"):
                        case.committed(case.command("memory.create",
                            {"title": name, "body": "An isolated fixture output.", "attachments": [], "references": []},
                            {"item_id": name.lower().replace(" ", "-"), "owner_scope": {"kind": "workspace", "id": "w1"}},
                            {"item_revision": 0}, actor="agent-a"))
                    words = "Can this build go ahead?"
                    args = {}
                    if request["waiting"]:
                        args.update(intent="ask", addressees=["owner"],
                                    ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                                        "actor_id": "owner", "text": words, "options": ["Ship", "Wait"],
                                        "default": "Wait", "reason": None,
                                    }]})
                    answer = case.post(words if args else "The build is under way.", ms=now, actor="agent-a", **args)
                elif request["method"] == "publish-web-build":
                    # Keep the same isolated origin and store, but serve only
                    # the new web build, as an installed release does.
                    if request.get("previous_web"):
                        web = Path(request["previous_web"])
                    else:
                        web = case.path.parent / "next-web-build"
                        if not web.exists():
                            shutil.copytree(ROOT / "web", web)
                        css = web / "aim.css"
                        with css.open("ab") as changed:
                            changed.write(b"\n:root{--team-fixture-release:new}\n")
                        if request.get("change_views"):
                            # A style change alone keeps the old module URLs valid.
                            for name in ("team-agent-cards.js", "team-agent-day.js", "agent-creation.mjs"):
                                with (web / name).open("ab") as changed:
                                    changed.write(b"\n// New lazy view for the release fixture.\n")
                    before = server.build.stamp
                    server.build = load_web_build(web)
                    prefix, rest = server.csp.split("script-src ", 1)
                    scripts = " ".join(["'self'"] + ["'%s'" % h for h in server.build.script_hashes])
                    server.csp = prefix + "script-src " + scripts + ";" + rest.split(";", 1)[1]
                    assert before != server.build.stamp
                    answer = {"before": before, "after": server.build.stamp}
                elif request["method"] == "agent-day":
                    now = int(time.time() * 1000)
                    root, = case.sql("SELECT id FROM messages WHERE topic_id='t1' ORDER BY seq LIMIT 1")[0]
                    wait = {"root_id": root, "cover_revision": 0, "questions": [{
                        "actor_id": "owner", "text": "Ready for the next check?", "options": ["Ready", "Wait"],
                        "default": "Wait", "reason": None,
                    }]}
                    ask = case.post("Ready for the next check?", ms=now, actor="agent-a", reply_to=root,
                                    addressees=["owner"], intent="ask", ask_wait=wait,
                                    reply_without_quote="This question concerns the dossier's next step.")
                    working = case.post("Prepare the next comparison", ms=now + 1, actor="agent-a")
                    cover = case.store.view("agent-a", "dossier_cover", {"message_id": working})
                    updated = case.committed(case.command("stack.cover", {"stands": "Preparing the next comparison."},
                        {"message_id": working}, {"cover_revision": cover["cover_revision"]}, actor="agent-a"))
                    case.committed(case.command("participation.set", {"actor_id": "visitor-person", "present": True},
                                                {"topic_id": "t1"}))
                    case.post("Check the fixture", ms=now + 2, actor="agent-a", reply_to=working,
                              addressees=["visitor-person"], intent="ask",
                              reply_without_quote="This question concerns the fixture.",
                              ask_wait={"root_id": working, "cover_revision": updated["cover_revision"], "questions": [{
                                  "actor_id": "visitor-person", "text": "Check the fixture", "options": ["Proceed", "Wait"], "default": "Wait", "reason": None,
                              }]})
                    case.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                             "VALUES ('t-agent-other','w1','Other coordination','owner',1)")
                    distant = case.post("Work in the other topic", ms=now + 3, topic="t-agent-other")
                    distant_ask = case.post("Can you check the other topic?", ms=now + 4, topic="t-agent-other", actor="agent-a",
                        reply_to=distant, addressees=["owner"], intent="ask",
                        reply_without_quote="This question concerns the other dossier.",
                        ask_wait={"root_id": distant, "cover_revision": 0, "questions": [{
                            "actor_id": "owner", "text": "Can you check the other topic?", "options": ["Proceed", "Wait"], "default": "Wait", "reason": None,
                        }]})
                    answer = {"ask": ask, "root": root, "working": working, "distant": distant, "distant_ask": distant_ask}
                elif request["method"] == "agent-day-joined":
                    now = int(time.time() * 1000)
                    for number in range(1, 8):
                        topic = f"written-topic-{number}"
                        case.topic(topic, f"Written topic {number}", actor="owner")
                        written = case.post("A topic with public activity", ms=now + number, topic=topic)
                        case.post("I have posted here", ms=now + number, topic=topic, actor="agent-a",
                                  reply_to=written, reply_without_quote="This concerns this topic.")
                    roots = {}
                    for number in range(1, 6):
                        topic = f"joined-topic-{number}"
                        title = f"Joined topic {number}"
                        if number == 1:
                            title += " with a long name" + " that stays on one line" * 8
                        case.topic(topic, title, actor="owner")
                        roots[topic] = case.post("A topic for this agent", ms=now + number, topic=topic)
                        case.committed(case.command("participation.set", {"actor_id": "agent-a", "present": True},
                                                    {"topic_id": topic}))
                    answer = {"root": roots["joined-topic-5"]}
                elif request["method"] == "agent-day-first-public-reply":
                    message = case.post("I have started work here", ms=int(time.time() * 1000),
                                        topic="joined-topic-5", actor="agent-a",
                                        reply_to=request["root"], reply_without_quote="This concerns the joined topic.")
                    answer = {"message": message}
                elif request["method"] == "agent-day-titles":
                    now = int(time.time() * 1000)
                    long_title = ("Release notes and comparison evidence " * 8)[:299] + "."
                    long_root = case.post(long_title + "\nKeep the supporting details here.", ms=now, actor="agent-a")
                    short_root = case.post("QA", ms=now + 1, actor="agent-a")
                    case.committed(case.command("participation.set", {"actor_id": "visitor-person", "present": True},
                                                {"topic_id": "t1"}))
                    cover = case.store.view("agent-a", "dossier_cover", {"message_id": short_root})
                    case.post("Check the heading", ms=now + 2, actor="agent-a", reply_to=short_root,
                              addressees=["visitor-person"], intent="ask", reply_without_quote="This concerns the heading.",
                              ask_wait={"root_id": short_root, "cover_revision": cover["cover_revision"], "questions": [{
                                  "actor_id": "visitor-person", "text": "Check the heading", "options": ["Checked", "Hold"],
                                  "default": "Checked", "reason": None,
                              }]})
                    case.topic("other-heading-topic", "Other heading topic", actor="owner")
                    other = case.post("Background coordination", ms=now + 3, topic="other-heading-topic")
                    case.post("Here is the context", ms=now + 4, actor="agent-a", topic="other-heading-topic",
                              reply_to=other, reply_without_quote="This concerns the other topic.")
                    answer = {"long_title": long_title, "long_root": long_root, "short_root": short_root}
                elif request["method"] == "agent-day-messages":
                    answer = [dict(body=row[0], to=json.loads(row[1]), reply_to=row[2], topic=row[3]) for row in case.sql(
                        "SELECT body,addressees,reply_to,topic_id FROM messages WHERE author_id='owner' ORDER BY seq")]
                elif request["method"] == "for-you-auto-close-note":
                    answer = case.post("A note that does not ask for anything.", ms=int(time.time() * 1000))
                elif request["method"] == "for-you-auto-close-ask":
                    words = f"Check the plan for {request['label']}?"
                    topic = "t1"
                    if request.get("other"):
                        topic = "t-for-you-auto-close-other"
                        case.topic(topic, "Other work for the desktop floater")
                    answer = case.post(words, ms=int(time.time() * 1000), actor="agent-a", topic=topic,
                                       addressees=["owner"], intent="ask", divergence_reason="A separate fixture question.",
                                       ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                                           "actor_id": "owner", "text": words, "options": ["Yes", "Later"],
                                           "default": "Later", "reason": None,
                                       }]})
                elif request["method"] == "outcome-team-waits":
                    now = int(time.time() * 1000)
                    conversation = case.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]

                    def ask(text, topic, offset):
                        return case.post(text, ms=now + offset, topic=topic, actor="agent-a",
                                         addressees=["owner"], intent="ask", ask_wait={
                                             "root_id": None, "cover_revision": 0, "questions": [
                                                 {"actor_id": "owner", "text": text, "options": ["Yes", "Wait"],
                                                  "default": "Wait", "reason": None},
                                             ],
                                         })

                    first = ask("Oldest across the outcome?", "t1", 0)
                    local = ask("Wait in Conversation?", conversation, 1)
                    answer = {"first": first, "local": local, "conversation": conversation}
                elif request["method"] == "outcome-team-answer":
                    answer = case.committed(case.command("message.choose", {"ordinal": 0},
                        {"message_id": request["first"]}, {"message_revision": 1}))
                elif request["method"] == "outcome-team-remove":
                    scope = {"workspace_id": "w1"}
                    current = case.store.view("owner", "workspace", scope)["workspace"]
                    answer = case.committed(case.command("workspace.member_set", {"actor_id": "watcher", "present": False},
                        scope, {"workspace_revision": current["version"]}))
                elif request["method"] in ("agent-questions", "agent-questions-more"):
                    now = int(time.time() * 1000)
                    root, = case.sql("SELECT id FROM messages WHERE topic_id='t1' ORDER BY seq LIMIT 1")[0]

                    def ask(parent, question, body, author, offset, recipients=("owner",)):
                        cover = case.store.view(author, "dossier_cover", {"message_id": parent})
                        return case.post(body, ms=now + offset, actor=author, reply_to=parent,
                            addressees=list(recipients), intent="ask", reply_without_quote="This asks about the whole dossier.",
                            ask_wait={"root_id": parent, "cover_revision": cover["cover_revision"], "questions": [{
                                "actor_id": "owner", "text": question, "options": ["Keep", "Change"],
                                "default": "Keep", "reason": None,
                            }]})

                    if request["method"] == "agent-questions":
                        cover = case.store.view("agent-a", "dossier_cover", {"message_id": root})
                        chart = {"version": 1, "kind": "dev_releases", "gap_cap_minutes": 60, "lead_cap_minutes": 120,
                                 "releases": [{"release": 1, "deployed_ms": now, "gap_minutes": 15,
                                               "median_10_minutes": 16, "lead_minutes": 25, "items": []}]}
                        case.committed(case.command("stack.cover",
                            {"nature": "Tracking", "stands": "Host chart context\n\n```theseus-chart\n" + json.dumps(chart) + "\n```"},
                            {"message_id": root}, {"cover_revision": cover["cover_revision"]}, actor="agent-a"))
                        table = "| Order | Result |\n| --- | --- |\n| First | Ready |\n\n"
                        body = table + "\n".join("Context line %d" % index for index in range(1, 12))
                        first = ask(root, "Keep the release order?", body, "agent-a", 0)
                        ask(root, "Reviewer’s separate question", "Other agent’s context.", "agent-b", 1)
                        answer = {"root": root, "first": first}
                    else:
                        other = case.post("The follow-up dossier", ms=now, divergence_reason="A separate follow-up.")
                        second = ask(other, "Keep the new title?", "Look at the title in the sidebar.", "agent-a", 1)
                        third = ask(other, "Keep the timing?", "Check the timing in both themes.", "agent-a", 2, ("owner", "agent-b"))
                        answer = {"root": other, "second": second, "third": third}
                elif request["method"] == "release-cover-wait":
                    from test_release_cards_1288 import payload as release_card
                    now = int(time.time() * 1000)
                    notes = "t-release-cover-notes"
                    case.topic(notes, "Release records")
                    case.committed(case.on(ships_in_releases=True))
                    root = case.post("The field guide is live", ms=now)
                    item = case.add("Ship the field guide", size="small", sources=[{"message_id": root}])
                    item_payload = request.get("item_payload", False)
                    subjects = {"subjects": [{"kind": "item", "ref": item}]} if item_payload else {}
                    source = case.post("The printed guide is available.", ms=now + 1, actor="agent-a",
                        reply_to=root, reply_without_quote="This delivery concerns the field guide.", **subjects)
                    card = case.committed(case.command("release_card.create", {
                        "payload": release_card(commit="%040x" % 9),
                        "divergence_reason": "A separate synthetic release record.",
                    }, {"topic_id": notes}))["message_id"]
                    delivery_link = "https://example.test/field-guide" if item_payload else "?topic=" + notes + "&message=" + card
                    case.committed(case.command("stack.cover", {"nature": "Release",
                        "stands": "The printed guide is available.",
                        "payload": {"text": "Print edition in Release 9", "message_id": source,
                                    "link": delivery_link, "kind": "decision" if item_payload else "release"}},
                        {"message_id": root}, {"cover_revision": 0}, actor="agent-a"))
                    if request.get("accepted"):
                        case.committed(case.command("message.thumb", {"thumbed": True},
                                       {"message_id": source}, {"thumb_revision": 0}))
                    case.store.record_release({"release": 9, "commit": "%040x" % 9, "items": [item],
                        "deployed_at": datetime.now(timezone.utc).isoformat(), "source": "deploy"})
                    case.committed(case.command("release_card.update",
                        {"payload": release_card(commit="%040x" % 9, state="live")},
                        {"message_id": card}, {"message_revision": 1}))
                    answer = {"root": root, "card": card, "release_topic": notes, "delivery_link": delivery_link}
                elif request["method"] == "dismissed-wait-header":
                    now = int(time.time() * 1000)
                    preview = case.post("Review the older design", ms=now, actor="agent-a",
                                        divergence_reason="The design is its own dossier.")
                    cover = case.store.view("owner", "dossier_cover", {"message_id": preview})
                    case.committed(case.command("stack.cover", {
                        "payload": {"kind": "preview", "message_id": preview, "text": "Review the older design"},
                    }, {"message_id": preview}, {"cover_revision": cover["cover_revision"]}, actor="owner"))
                    for index in range(42):
                        case.post("A separate note %d" % index, ms=now + index + 1, actor="agent-a",
                                  divergence_reason="A distinct fixture note above the older wait.")
                    asks = {}
                    for offset, name in enumerate(("popped", "checking", "opened"), 43):
                        words = "Review the %s question" % name
                        asks[name] = case.post(words, ms=now + offset, actor="agent-a", intent="ask",
                                               addressees=["owner"], divergence_reason="A separate fixture question.",
                                               ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                                                   "actor_id": "owner", "text": words, "options": ["Yes", "Later"],
                                                   "default": "Later", "reason": None,
                                               }]})
                    args = {"topic_id": "t1"}
                    page = case.store.view("owner", "topic_open_dossiers", args)
                    assert len(page["items"]) == 40 and all(row["root_id"] != preview for row in page["items"])
                    more = case.store.view("owner", "topic_open_dossiers", dict(args, cursor=page["next_cursor"]))
                    assert preview in [row["root_id"] for row in more["items"]]
                    answer = {"preview": preview, **asks}
                elif request["method"] == "dismissed-wait-revise":
                    root = request["root"]
                    previous = case.store.view("owner", "dossier_cover", {"message_id": root})
                    answer = case.committed(case.command("stack.cover", {"stands": "The older design has changed."},
                        {"message_id": root}, {"cover_revision": previous["cover_revision"]}, actor="owner"))
                elif request["method"] == "for-you-topic-header":
                    elsewhere = "t-for-you-elsewhere"
                    case.topic(elsewhere, "Other work")
                    if request.get("single_dossier"):
                        case.committed(case.command("dossier_order.set", {"enabled": True},
                                                    {}, {"order_revision": 0}, actor="owner"))
                    asker_name = request.get("asker_name")
                    if asker_name:
                        case.sql("UPDATE actors SET name=? WHERE id='agent-a'", (asker_name,))
                    long_labels = bool(asker_name) and not request.get("short_labels")
                    if long_labels:
                        case.sql("UPDATE topics SET title=? WHERE id='t1'", (("A long topic title " * 16)[:300],))
                    now = int(time.time() * 1000)
                    roots = []
                    for index in range(3 if request.get("moved_reply") else 9):
                        topic = "t1" if index < 2 else elsewhere
                        words = ("Here" if topic == "t1" else "Elsewhere") + " question " + str(index + 1)
                        if long_labels and topic == "t1":
                            words = ((words + " in a long dossier ") * 12)[:300]
                        sent = now + index + (10 if request.get("recent") and index < 2 else 0)
                        no_default = request.get("mixed_defaults") and index == 0
                        roots.append(case.post(words, ms=sent, actor="agent-a", topic=topic,
                                               addressees=["owner"], intent="ask",
                                               divergence_reason="A separate fixture question.", ask_wait={
                                                   "root_id": None, "cover_revision": 0, "questions": [{
                                                       "actor_id": "owner", "text": words, "options": ["Yes", "Later"],
                                                       "default": None if no_default else "Later",
                                                       "reason": "No default was supplied." if no_default else None,
                                                   }]}))
                    answer = {"here": roots[:2], "elsewhere": roots[2:]}
                elif request["method"] == "for-you-move-wait":
                    source = "t-for-you-elsewhere"
                    case.committed(case.command("participation.set", {"actor_id": "visitor", "present": True},
                        {"topic_id": source}))
                    answer = case.committed(case.command("stack.move", {"topic_id": "t1"},
                        {"message_id": request["root"]},
                        {"source_topic_id": source, "move_revision": 0}, actor="agent-a"))
                elif request["method"] == "for-you-outcome":
                    now = int(time.time() * 1000)
                    other_workspace = "for-you-build"
                    other_topic = "for-you-build-topic"
                    case.committed(case.command("workspace.create", {
                        "id": other_workspace, "title": "Build", "team": ["agent-a"],
                    }))
                    case.topic(other_topic, "Build topic", workspace_id=other_workspace)
                    if request.get("release_only"):
                        source_topic = other_topic if request.get("external_release_source") else "t1"
                        source = case.post("A Design release notice", ms=now, topic=source_topic)
                        case.committed(case.on(ships_in_releases=True))
                        item = case.add("Ship the Design work", size="small", sources=[{"message_id": source}])
                        case.store.record_release({"release": 9, "commit": "%040x" % 9, "items": [item],
                            "deployed_at": (datetime.now(timezone.utc) + timedelta(seconds=10)).isoformat(),
                            "source": "deploy"})
                        answer = {"other_topic": other_topic, "item": item, "source": source}
                        if request.get("pop_last_local"):
                            answer["local"] = case.post("One local wait", ms=now, actor="agent-a", topic=other_topic,
                                intent="ask", addressees=["owner"], divergence_reason="A separate local wait.",
                                ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                                    "actor_id": "owner", "text": "One local wait", "options": ["Ready", "Later"],
                                    "default": "Later", "reason": None,
                                }]})
                        if request.get("pop_last_local") or request.get("external_release_source"):
                            answer["note"] = case.post("An ordinary note", ms=now + 1, topic=other_topic,
                                divergence_reason="A separate local note.")
                    else:
                        case.topic("for-you-design-topic", "Second Design topic")
                        if request.get("phone"):
                            case.topic("for-you-design-empty", "No waits in this topic")
                            case.committed(case.command("workspace.create", {
                                "id": "for-you-empty", "title": "No waits in this outcome", "team": ["agent-a"],
                            }))
                            case.topic("for-you-empty-topic", "Open work", workspace_id="for-you-empty")
                        in_current_topic = 4 if request.get("phone") and not request.get("split") else 2
                        for index in range(82):
                            topic = "t1" if index < in_current_topic else "for-you-design-topic" if index < 4 else other_topic
                            words = "Wait " + str(index + 1)
                            case.post(words, ms=now + index, actor="agent-a", topic=topic, intent="ask",
                                      addressees=["owner"], divergence_reason="Each wait is in its own dossier.",
                                      ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                                          "actor_id": "owner", "text": words, "options": ["Ready", "Later"],
                                          "default": "Later", "reason": None,
                                      }]})
                        scoped = case.store.view("owner", "for_you", {
                            "workspace_id": other_workspace, "window": True, "releases": True,
                        })
                        assert scoped.get("count") == 78, scoped
                        answer = {"other_topic": other_topic}
                elif request["method"] == "agent-question-distant-preview":
                    now = int(time.time() * 1000)
                    topic = "t-agent-preview"
                    case.topic(topic, "Preview review")
                    source = case.post("A revised preview", ms=now, topic=topic, actor="agent-a",
                                       divergence_reason="A separate review.")
                    root = source
                    if request.get("delivered_in_reply"):
                        source = case.post("The revised preview is ready.", ms=now + 1, topic=topic, actor="agent-a",
                                           reply_to=root, reply_without_quote="This is the preview for the review.")
                    cover = case.store.view("agent-a", "dossier_cover", {"message_id": root})
                    case.committed(case.command("stack.cover",
                        {"payload": {"text": "Review the revised preview", "kind": "preview", "message_id": source}},
                        {"message_id": cover["root_id"]}, {"cover_revision": cover["cover_revision"]}, actor="owner"))
                    answer = {"source": source, "root": root, "topic": topic}
                elif request["method"] == "agent-question-private-wait":
                    now = int(time.time() * 1000)
                    root = case.post("Private planning", ms=now, addressees=["agent-a"], whisper=True)
                    source = case.post("Please check the private plan.", ms=now + 1, actor="agent-a", reply_to=root,
                        addressees=["owner"], whisper=True, reply_without_quote="This replies to the private plan.")
                    cover = case.store.view("agent-a", "dossier_cover", {"message_id": root})
                    case.committed(case.command("stack.cover", {
                        "nature": "Tracking",
                        "waiting": [{"text": "Read this", "default": "Leave open", "message_id": source}],
                    }, {"message_id": root}, {"cover_revision": cover["cover_revision"]}, actor="agent-a"))
                    answer = {"source": source}
                elif request["method"] == "agent-card-name-wait":
                    answer = case.committed(case.command("stack.name", {"name": request["title"]},
                        {"message_id": request["root"]}, {"name_revision": 0}))
                elif request["method"] == "agent-card-second-wait":
                    now = int(time.time() * 1000)
                    first = request["first"]
                    cover = case.store.view("agent-a", "dossier_cover", {"message_id": first})
                    question = "Keep the follow-up too?"
                    second = case.post(question, ms=now, actor="agent-a", reply_to=first,
                        addressees=["owner", "agent-b"], intent="ask",
                        reply_without_quote="The follow-up concerns the original dossier.",
                        ask_wait={"root_id": first, "cover_revision": cover["cover_revision"], "questions": [{
                            "actor_id": "owner", "text": question, "options": ["Keep", "Change"],
                            "default": "Keep", "reason": None,
                        }]})
                    answer = {"second": second}
                elif request["method"] == "agent-card-preview-with-question":
                    first = request["first"]
                    preview = case.post("A mock in the same dossier", ms=int(time.time() * 1000),
                        actor="agent-a", reply_to=first,
                        reply_without_quote="The mock accompanies the question.")
                    cover = case.store.view("agent-a", "dossier_cover", {"message_id": first})
                    case.committed(case.command("stack.cover",
                        {"payload": {"text": "Review the mock in this dossier", "kind": "preview", "message_id": preview}},
                        {"message_id": first}, {"cover_revision": cover["cover_revision"]}, actor="agent-a"))
                    answer = {"preview": preview}
                elif request["method"] == "for-you-resources":
                    answer = case.for_you_resources()
                elif request["method"] == "for-you-deliveries":
                    answer = case.for_you_deliveries()
                elif request["method"] == "for-you-resource-edit":
                    ref = {"kind": "message", "id": request["source"]}
                    source = case.store.view("agent-a", "source", {"source_ref": ref})
                    revised = reply_passages.prefix(source["reply_basis"]) + "The revised question? [New plan](https://example.test/new)"
                    answer = case.committed(case.command("message.edit", {"body": revised},
                        {"message_id": ref["id"]}, {"message_revision": 1}, actor="agent-a"))
                elif request["method"] == "for-you-resource-remove":
                    approved = media_removal.plan(case.store, "owner", {"media_ids": [request["file"]]})
                    answer = media_removal.remove(case.store, "owner", dict(approved, operation_id="for-you-remove-picture"))
                elif request["method"] == "for-you-link-pills":
                    now = int(time.time() * 1000)

                    def ask(text, body, offset):
                        return case.post(body, ms=now + offset, actor="agent-a", addressees=["owner"], intent="ask",
                                         ask_wait={"root_id": None, "cover_revision": 0,
                                                   "questions": [{"actor_id": "owner", "text": text,
                                                                  "options": ["Keep", "Change"], "default": "Keep",
                                                                  "reason": None}]})

                    named = "Review the [Phone header mock](https://example.test/header)."
                    bare = "Which mock should we build?"
                    answer = {
                        "named": ask(named, named, 1),
                        "bare": ask(bare, "**" + bare + "**\n\n"
                                    "https://example.test/artifact/abcdefghijklmnop", 2),
                        "repeat": ask("Keep this layout?", "**Keep this layout?**", 3),
                        "local": ask("Check [the source topic](/?topic=t1#fixture-anchor).",
                                     "Check [the source topic](/?topic=t1#fixture-anchor).", 4),
                        "link_title": ask("What do you think?", "https://example.test/only", 5),
                        "long": ask("Read the notes?", "The details are in this paragraph. " * 115 +
                                    "\n\n[Workshop notes](https://example.test/notes)", 6),
                    }
                elif request["method"] == "for-you-link-boundaries":
                    now = int(time.time() * 1000)
                    answer = {}
                    cases = {"complete": "https://example.test/complete",
                             "clipped": "https://example.test/" + "p" * 290,
                             "denied": "https://example.test/denied"}
                    for offset, (kind, url) in enumerate(cases.items()):
                        prefix = "Read [background](https://example.test/background) then   " if kind == "complete" else "Read   "
                        body = prefix + url
                        source = case.post(body, ms=now + offset, actor="agent-a", intent="tell",
                                           addressees=["owner"], divergence_reason="A separate fixture wait.")
                        cover = case.store.view("agent-a", "dossier_cover", {"message_id": source})
                        case.committed(case.command("stack.cover",
                            {"waiting": [{"text": "Read this", "default": "Leave open", "message_id": source}]},
                            {"message_id": cover["root_id"]}, {"cover_revision": cover["cover_revision"]}, actor="agent-a"))
                        answer[kind] = {"id": source, "url": url, "excerpt": " ".join(body[:280].split())}
                elif request["method"] == "for-you-link-edit":
                    answer = case.committed(case.command("message.edit", {"body": "Read   " + request["url"]},
                        {"message_id": request["source"]}, {"message_revision": 1}, actor="agent-a"))
                elif request["method"] == "for-you-link-unrelated":
                    answer = case.post("Unrelated fixture words.", ms=int(time.time() * 1000))
                elif request["method"] == "for-you-arrivals-955":
                    now = int(time.time() * 1000)
                    actor = request.get("actor", "agent-a")
                    messages = []
                    for index in range(request.get("count", 1)):
                        text = f"{request['word']} {index + 1}?"
                        if actor == "owner":
                            messages.append(case.post(text, ms=now + index, actor=actor))
                            continue
                        messages.append(case.post(text, ms=now + index, actor=actor, intent="ask",
                                                  addressees=["owner"], divergence_reason="A separate arrival.",
                                                  ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                                                      "actor_id": "owner", "text": text, "options": ["Keep", "Change"],
                                                      "default": "Keep", "reason": None,
                                                  }]}))
                    answer = {"messages": messages}
                elif request["method"] in ("agent-card-waits", "dossier-wait-counts"):
                    split = request["method"] == "dossier-wait-counts"
                    now = int(time.time() * 1000)

                    def ask(actor, text, offset, options, go_ahead=False):
                        return case.post(text, ms=now + offset, actor=actor, addressees=["owner"], intent="ask",
                                         go_ahead=go_ahead, ask_wait={"root_id": None, "cover_revision": 0,
                                             "questions": [{"actor_id": "owner", "text": text, "options": options,
                                                 "default": options[0] if options else None,
                                                 "reason": None if options else "This asks for a go-ahead."}]})

                    first = ask("agent-a", "When should this ship?", 0, ["Tonight", "Tomorrow"])
                    other = None if split else ask("agent-b", "Which copy should we keep?", 1, ["First", "Second"])
                    go = ask("agent-a", "Go ahead with the follow-up?", 2, [], go_ahead=True)
                    preview_title = "Review the mock"
                    if not split:
                        preview_title += " for " + ("the workshop notes and room list " * 10).strip()
                    preview = case.post(preview_title, ms=now + 3)
                    delivered = case.post("The revised mock", ms=now + 4, actor="agent-a", reply_to=preview,
                                          reply_without_quote="This mock is the requested deliverable.")
                    cover = case.store.view("agent-a", "dossier_cover", {"message_id": preview})
                    case.committed(case.command("stack.cover",
                        {"nature": "Design", "payload": {"text": "Review the revised mock", "kind": "preview",
                                                        "message_id": delivered}},
                        {"message_id": preview}, {"cover_revision": cover["cover_revision"]}, actor="owner"))
                    answer = {"first": first, "other": other, "go": go, "preview": preview if split else delivered}
                    if split:
                        case.committed(case.on(ships_in_releases=True))
                        answer["item"] = case.add("Ship the revised mock", size="small",
                                                  sources=[{"message_id": delivered}])
                        for offset, text in enumerate(("Color samples", "Second page"), 5):
                            pending = case.post(text, ms=now + offset, actor="agent-a",
                                                divergence_reason="A separate delivery.")
                            pending_cover = case.store.view("agent-a", "dossier_cover", {"message_id": pending})
                            case.committed(case.command("stack.cover",
                                {"payload": {"text": text, "kind": "page", "message_id": pending}},
                                {"message_id": pending}, {"cover_revision": pending_cover["cover_revision"]}, actor="owner"))
                        if request.get("landing_note"):
                            answer["note"] = case.post("An ordinary note", ms=now + 7)
                elif request["method"] in ("for-you-paging", "for-you-paging-update"):
                    now = int(time.time() * 1000)
                    topic = "t-for-you-paging"

                    def paging_ask(index, sent):
                        text = f"Check **workshop** plan {index}?"
                        return case.post(f"Some **context** for plan {index}.", ms=sent, actor="agent-a",
                                         topic=topic, addressees=["owner"], intent="ask",
                                         divergence_reason="Each plan has a separate question.",
                                         ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                                             "actor_id": "owner", "text": text, "options": ["Ready", "Later"],
                                             "default": "Ready", "reason": None}]})

                    if request["method"] == "for-you-paging":
                        case.topic(topic, "Workshop plans")
                        case.topic("t-for-you-paging-elsewhere", "An independent topic")
                        count = request.get("count", 82)
                        answer = {"rows": [paging_ask(index, now - 1000 + index) for index in range(1, count + 1)]}
                    elif request["change"] == "unrelated":
                        answer = case.post("Notes for another workshop.", ms=now, topic="t-for-you-paging-elsewhere")
                    elif request["change"] == "new":
                        answer = paging_ask(83, now)
                    else:
                        answer = case.post("The plan is ready.", ms=now, topic=topic, reply_to=request["source"],
                                           reply_without_quote="Answering the plan question.")
                elif request["method"] == "window-header-case":
                    now = int(time.time() * 1000)
                    url = "https://example.test/" + ("long-" * 20)[:99]
                    words = "Could you review " + url
                    message = case.post(words, ms=now, actor="agent-a", intent="ask", addressees=["owner"],
                                        divergence_reason="The link is a separate fixture Ask.",
                                        ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                                            {"actor_id": "owner", "text": words, "options": ["Ready", "Later"],
                                             "default": "Later", "reason": None}]})
                    root = case.post("A cover with some selectable body text.", ms=now + 1, actor="agent-a",
                                     divergence_reason="A separate window header fixture.")
                    cover = case.store.view("agent-a", "dossier_cover", {"message_id": root})
                    state = "| Slot | Work |\n| --- | --- |\n| Now | Check the header |"
                    case.committed(case.command("stack.cover", {"nature": "Check", "stands":
                        "Next: 2 items can start. This is selectable cover text.", "sections": {"how": state}},
                        {"message_id": root}, {"cover_revision": cover["cover_revision"]}, actor="agent-a"))
                    with patch.object(delegation, "ENABLED", True):
                        case.committed(case.command("workspace.delegation_set", {"writer_id": "agent-a", "present": True},
                            {"workspace_id": "w1"}))
                        credited = case.committed(case.store.command("agent-a", {
                            "v": 1, "instance_id": case.store.instance_id, "operation_id": "window-header-delegated",
                            "kind": "message.post", "for_actor": "owner", "for_workspace": "w1",
                            "target": {"topic_id": "t1"}, "expected": {"authority": case.pin},
                            "args": {"body": "The writer opens their own agent card.",
                                     "divergence_reason": "A separate delegated header fixture."},
                        }))["message_id"]
                    answer = {"message": message, "cover": root, "credited": credited, "url": url}
                elif request["method"] == "window-header-reply":
                    now = int(time.time() * 1000)
                    answer = case.post("A newer note in this window.", ms=now, actor="agent-a",
                                       reply_to=request["root"], reply_without_quote="Exercise a live window repaint.")
                elif request["method"] == "move-dossier-preview":
                    root = request["root"]
                    bringing_back = request["bring_back"]
                    cover = case.store.view("owner", "dossier_cover", {"message_id": root})["cover"]
                    through = None if bringing_back else cover["payload"]["seq"]
                    answer = case.committed(case.command("stack.aside", {"through": through},
                        {"message_id": root}, {"aside_revision": int(bringing_back)}))
                elif request["method"] == "trash-dossier-preview":
                    root = request["root"]
                    trashed = request["trashed"]
                    answer = case.committed(case.command("stack.trash", {"trashed": trashed},
                        {"message_id": root}, {"trash_revision": int(not trashed)}))
                elif request["method"] == "record-dossier-preview-release":
                    answer = case.store.record_release({"release": 9, "commit": "%040x" % 9,
                        "items": [request["item"]], "deployed_at": (datetime.now(timezone.utc) + timedelta(seconds=10)).isoformat(), "source": "deploy"})
                elif request["method"] == "agent-card-written-waits":
                    now = int(time.time() * 1000)
                    written = []
                    for index, text in enumerate((
                            "The summary is ready for your reply. The comparison includes the release evidence, "
                            "the browser observations and the remaining review questions. Each section points "
                            "to the relevant change and shows what happened in both themes. We can use those observations "
                            "to write a short note for everyone who is collecting feedback before the workshop this week.",
                            "The notes are ready for your review.")):
                        message = case.post(text, ms=now + index, actor="agent-a", intent="tell",
                                            addressees=["owner"], divergence_reason="A separate written follow-up.")
                        cover = case.store.view("agent-a", "dossier_cover", {"message_id": message})
                        case.committed(case.command("stack.cover",
                            {"waiting": [{"text": "Read this", "default": "Leave open", "message_id": message}]},
                            {"message_id": cover["root_id"]}, {"cover_revision": cover["cover_revision"]}, actor="agent-a"))
                        written.append(message)
                    answer = {"written": written}
                elif request["method"] == "agent-day-composed":
                    answer = []
                    for (message_id,) in case.sql("SELECT id FROM messages WHERE author_id='owner' AND body=?", (request["body"],)):
                        source = case.store.view("owner", "source", {"kind": "message", "id": message_id})
                        answer.append({key: source[key] for key in ("body", "topic_id", "reply_to", "addressees", "intent", "attachments", "quotes")})
                elif request["method"] == "agent-day-openings":
                    now = int(time.time() * 1000)
                    answer = [case.post(f"Earlier opening {number}", ms=now + number, addressees=["agent-a"], intent="tell")
                              for number in range(1, 4)]
                elif request["method"] == "cross-window-openings":
                    topics = ["remote-window-a", "remote-window-b"]
                    for topic, title in zip(topics, ("Window source A", "Window source B")):
                        case.topic(topic, title)
                    now = int(time.time() * 1000)
                    roots = [case.post(f"Window opening {index + 1}", ms=now + index, topic=topic,
                                       addressees=["agent-a"], intent="tell")
                             for index, topic in enumerate([topics[0], topics[0], topics[1]])]
                    parked = case.post("An older message joined into the open cover", ms=now + 3, topic=topics[0])
                    case.post("An older reply travels with the joined message", ms=now + 4, topic=topics[0], reply_to=parked,
                              reply_without_quote="This fixture concerns the whole dossier.")
                    case.committed(case.command("stack.cover",
                        {"nature": "Tracking", "stands": "Follow the open window"},
                        {"message_id": roots[0]}, {"cover_revision": 0}))
                    answer = {"topics": topics, "roots": roots, "parked": parked}
                elif request["method"] == "cross-window-post":
                    fields = {}
                    if request.get("root"):
                        fields.update(reply_to=request["root"], reply_without_quote="This fixture concerns the whole dossier.")
                    answer = case.post(request["body"], ms=int(time.time() * 1000), topic=request["topic"],
                                       actor=request.get("actor", "owner"), **fields)
                elif request["method"] == "cross-window-join":
                    answer = case.committed(case.command("stack.join", {"into": request["root"]},
                        {"message_id": request["message"]}, {"join_revision": 0}))
                elif request["method"] == "agent-day-live-reply":
                    answer = case.post(request["body"], ms=int(time.time() * 1000), actor=request["actor"],
                                       reply_to=request["parent"], addressees=["owner"], intent="tell",
                                       reply_without_quote="This reply is to the whole message.")
                elif request["method"] == "agent-day-refresh":
                    answer = case.post("Refresh the agent page", ms=int(time.time() * 1000), actor="agent-a")
                elif request["method"] == "creation-seat-state":
                    # Model a host transition, then wake Team with a single commit.
                    seat = request["seat"]
                    if request["state"] == "ready":
                        case.sql("UPDATE hosted_seats SET state='ready',stage='ready',version=version+1,"
                                 "thread_id='fixture-creation-thread' WHERE id=?", (seat,))
                    elif request["state"] == "refused":
                        case.sql("UPDATE hosted_seats SET state='refused',stage='profile',reason='host_not_configured',"
                                 "version=version+1 WHERE id=?", (seat,))
                    else:
                        raise ValueError("Unknown seat transition")
                    answer = case.post("Seat state changed", ms=int(time.time() * 1000))
                elif request["method"] == "inline-setup":
                    version = case.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
                    seat = case.committed(case.command("workspace.hosted_seat_add",
                        {"name": "smarter-agent-setup", "role": "Read the work."}, {"workspace_id": "w1"},
                        {"workspace_revision": version}))["seat"]
                    case.sql("UPDATE hosted_seats SET state='ready',stage='ready',thread_id='fixture-setup-thread' WHERE id=?",
                             (seat["id"],))
                    case.set_pin(seat["agent_id"], thread=THREAD[:-1] + "9")
                    case.committed(case.command("workspace.create", {"id": "setup-extra", "title": "Other setup outcome"}))
                    answer = {"actor": seat["agent_id"], "seat": seat["id"]}
                elif request["method"] == "inline-setup-apply-prompt":
                    actor = request["actor"]
                    version = request["version"]

                    def apply_prompt(db, now):
                        thread = case.store._hosted_thread(db, actor)
                        assert thread is not None
                        write_applied_prompt(db, actor, thread, {"applied_version": version})
                        return {"version": version}, True

                    with case.store.runner_guard("fixture-inline-setup") as guard:
                        answer = case.store._effect(guard, apply_prompt)
                elif request["method"] == "inline-setup-state":
                    actor = request["actor"]
                    seat = case.store.view("owner", "hosted_seat", {"workspace_id": "w1", "seat_request_id": request["seat"]})
                    prompt = case.store.view("owner", "agent_prompt", {"actor_id": actor})
                    roles = case.store.view("owner", "agent_roles", {"actor_id": actor})["roles"]
                    member = bool(case.sql("SELECT 1 FROM workspace_members WHERE workspace_id='setup-extra' AND actor_id=?", (actor,)))
                    enabled = bool(case.sql("SELECT enabled FROM actors WHERE id=?", (actor,))[0][0])
                    answer = {"seat": seat["seat"], "prompt": prompt["prompt"], "roles": roles, "member": member, "enabled": enabled}
                elif request["method"] == "agent-card-messages-1185":
                    answer = case.agent_card_messages()
                elif request["method"] == "agent-card-withdraw-1185":
                    for identity in request["asks"]:
                        case.committed(case.command("message.withdraw", target={"message_id": identity}, actor="agent-a"))
                    answer = None
                elif request["method"] == "topic-author-post":
                    identity = case.post("The next build is ready to check.", ms=int(time.time() * 1000),
                                         actor="agent-a", addressees=["owner"], intent="tell")
                    seq, = case.sql("SELECT seq FROM messages WHERE id=?", (identity,))[0]
                    answer = {"message": identity, "seq": seq}
                elif request["method"] == "topic-visitor-sent":
                    body, names, topic = case.sql("SELECT body,addressees,topic_id FROM messages WHERE id=?", (request["message_id"],))[0]
                    answer = {"body": body, "addressees": json.loads(names), "topic_id": topic}
                elif request["method"] == "topic-pill-prepared":
                    snapshot = case.store.view("owner", "submission", {"submission_id": request["submission_id"]})
                    answer = {field: snapshot.get(field) for field in ("addressees", "intent", "whisper")}
                elif request["method"] == "topic-pill-whisper-visibility":
                    args = {"source_ref": {"kind": "message", "id": request["message_id"]}}
                    answer = {actor: case.store.view(actor, "source", args).get("body")
                              for actor in ("owner", "visitor-person", "agent-a", "relay", "watcher")}
                elif request["method"] == "topic-visitor-membership":
                    revision = case.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
                    answer = case.committed(case.command("participation.set", {"actor_id": "relay", "present": request["present"]},
                                                         {"topic_id": "t1"}, {"topic_revision": revision}))
                elif request["method"] == "topic-visitor-new-question":
                    words = "Can you also read the visitor’s follow-up?"
                    answer = case.post(words, ms=int(time.time() * 1000), actor="relay", intent="ask", addressees=["owner"],
                                       divergence_reason="Separate roster fixture.", ask_wait={"root_id": None, "cover_revision": 0,
                                       "questions": [{"actor_id": "owner", "text": words, "options": ["Yes", "Later"],
                                                      "default": "Later", "reason": None}]})
                elif request["method"] == "topic-visitor-question":
                    answer, = case.sql("SELECT id FROM messages WHERE topic_id='t1' AND author_id='relay' AND intent='ask'")[0]
                elif request["method"] == "topic-visitor-post":
                    root, = case.sql("SELECT id FROM messages WHERE topic_id='t1' ORDER BY seq LIMIT 1")[0]
                    identity = case.post("A note from the visiting agent.", ms=int(time.time() * 1000),
                                         actor="visitor", reply_to=root, addressees=["owner"], intent="tell",
                                         reply_without_quote="The visiting agent is adding a note to the topic.")
                    answer = {"message": identity, "root": root}
                elif request["method"] == "topic-author-read":
                    seq = request["seq"]
                    answer = case.committed(case.command("topic.read_through", {"seq": seq, "from_seq": seq},
                                                         {"topic_id": "t1"}))
                elif request["method"] == "topic-author-mark":
                    answer = case.committed(case.command("message.mark", {"marked": request["marked"]},
                        {"message_id": request["message"]}, {"mark_revision": request["revision"]}))
                elif request["method"] == "unrelated-commit":
                    answer = case.committed(case.command("color.set", {"color": request["color"]}, {"actor_id": "relay"},
                                                        {"color_revision": request["revision"]}))
                elif request["method"] == "create-outsider-seat":
                    workspace = {"workspace_id": "end-seat-source"}
                    case.committed(case.command("workspace.create", {"id": "end-seat-source", "title": "Ending seat fixture"}))
                    answer = case.committed(case.command("workspace.hosted_seat_add",
                                                         {"name": "Outside hosted seat", "role": "Read work."},
                                                         workspace, {"workspace_revision": 1}))
                elif request["method"] == "end-outsider-seat":
                    answer = case.end_hosted_seat("end-seat-source", request["seat"])
                elif request["method"] == "revoke-viewer":
                    version = case.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
                    transferred = case.committed(case.command("workspace.owner_set", {"owner_id": "agent-a"},
                                                              {"workspace_id": "w1"}, {"workspace_revision": version}))
                    answer = case.committed(case.command("workspace.member_set", {"actor_id": "owner", "present": False},
                                                        {"workspace_id": "w1"}, {"workspace_revision": transferred["version"]},
                                                        actor="agent-a"))
                elif request["method"] == "team-coordinator" and "--coordinator-cards" in sys.argv:
                    workspace = {"workspace_id": request["workspace"]}
                    version = case.store.view("owner", "workspace", workspace)["workspace"]["version"]
                    if request.get("reset"):
                        version = case.committed(case.command("workspace.member_set", {"actor_id": "visitor", "present": False},
                                                             workspace, {"workspace_revision": version}))["version"]
                    answer = case.committed(case.command("workspace.coordinator_set", {"actor_id": request["actor"]},
                                                         workspace, {"workspace_revision": version}))
                elif request["method"] == "creation-coordinator":
                    workspace = {"workspace_id": "health-work"}
                    version = case.store.view("agent-a", "workspace", workspace)["workspace"]["version"]
                    answer = case.committed(case.command("workspace.coordinator_set",
                        {"actor_id": request["actor"]}, workspace, {"workspace_revision": version}, actor="agent-a"))
                elif request["method"] == "revoke-team":
                    workspace = request.get("workspace", "hidden-outcome")
                    version = case.store.view("agent-a", "workspace", {"workspace_id": workspace})["workspace"]["version"]
                    answer = case.committed(case.command("workspace.member_set", {"actor_id": "owner", "present": False},
                                            {"workspace_id": workspace}, {"workspace_revision": version}, actor="agent-a"))
                elif request["method"] == "unchanged-outcomes":
                    answer = case.post("An unrelated message", ms=int(time.time() * 1000))
                elif request["method"] == "remove-visitor":
                    version = case.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']['version']
                    answer = case.committed(case.command('workspace.member_set', {'actor_id': 'visitor', 'present': False},
                                            {'workspace_id': 'w1'}, {'workspace_revision': version}))
                elif request["method"] == "for-you-still-needed-781":
                    now = int(time.time() * 1000)
                    hour = 60 * 60 * 1000
                    day = 24 * hour

                    def aged_ask(actor, text, sent_ms, options, go_ahead=False):
                        return case.post(text, ms=sent_ms, actor=actor, addressees=["owner"], intent="ask",
                                         divergence_reason=f"781 fixture: {text}",
                                         go_ahead=go_ahead, ask_wait={"root_id": None, "cover_revision": 0,
                                             "questions": [{"actor_id": "owner", "text": text, "options": options,
                                                 "default": options[0] if options else None,
                                                 "reason": None if options else "This asks for a go-ahead."}]})

                    two_day = aged_ask("agent-a", "Keep the earlier migration script?", now - 2 * day, ["Keep", "Drop"])
                    if tag := request.get("checked_ask_tag"):
                        case.committed(case.command("stack.tag", {"name": tag, "applied": True},
                                                    {"message_id": two_day}, {"tag_revision": 0}))
                    day_preview = case.post("Day-old layout preview", ms=now - (day + 6 * hour),
                                            divergence_reason="781 day-old preview dossier")
                    delivered = case.post("Revised day-old mock", ms=now - (day + 5 * hour), actor="agent-b",
                                          reply_to=day_preview, reply_without_quote="Deliverable for review.")
                    prev_cover = case.store.view("agent-b", "dossier_cover", {"message_id": day_preview})
                    case.committed(case.command("stack.cover",
                        {"nature": "Design", "payload": {"text": "Review the day-old mock", "kind": "preview",
                                                        "message_id": delivered}},
                        {"message_id": day_preview}, {"cover_revision": prev_cover["cover_revision"]}, actor="owner"))
                    six_hour = aged_ask("agent-b", "Ship the lighter border on cards?", now - 6 * hour, ["Ship", "Hold"])
                    fresh = aged_ask("agent-a", "Ready to run the smoke check?", now - 15 * 60 * 1000, ["Run", "Wait"])
                    answer = {"fresh": fresh, "six_hour": six_hour, "two_day": two_day, "preview": day_preview}
                elif request["method"] == "ask-review-1217":
                    now = int(time.time() * 1000)
                    words = "Can the crew start on Monday?"
                    ask = case.post(words + "\n\nThe paint needs two dry days first.", ms=now - 3 * stale_asks.DAY_MS,
                                    actor="agent-a", intent="ask", addressees=["owner"],
                                    ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                                        "actor_id": "owner", "text": words, "options": ["Yes, Monday", "Wait a week"],
                                        "default": "They wait for you.", "reason": None,
                                    }]})
                    answer = {"ask": ask}
                elif request["method"] == "ask-review-1217-expire":
                    view = case.store.view("owner", "for_you", {"window": True})
                    check = next(row for row in view["checking"] if row["ask_id"] == request["ask"])
                    due = check["checked_ms"] + stale_asks.HOUR_MS
                    # Keep the real clock on the HTTP threads while this fixture advances Core.
                    fixture_thread, wall_time = get_ident(), time.time
                    due_time = (due + 0.25) / 1000
                    with patch("time.time", new=lambda: due_time if get_ident() == fixture_thread else wall_time()), \
                            stale_asks.serving_clock(0):
                        result = case.store.settle_health_due(due)
                    assert result["status"] == "settled", result
                    answer = {"closed_ms": due}
                elif request["method"] == "ask-review-1217-reply":
                    (body, intent, addressees), = case.sql(
                        "SELECT body,intent,addressees FROM messages WHERE reply_to=? AND body='Wait a week'", (request["ask"],))
                    answer = {"body": body, "intent": intent, "addressees": json.loads(addressees)}
                elif request["method"] == "for-you-checking-783":
                    case.topic("t-checking-empty", "Topic with no active Ask")
                    now = int(time.time() * 1000)
                    sent_ms = now - 6 * 60 * 60 * 1000
                    asks = {}
                    for name, text in (("pull", "Keep the earlier migration script?"),
                                       ("confirm", "Ship the lighter border on cards?"),
                                       ("withdraw", "Ready to run the smoke check?")):
                        asks[name] = case.post(text, ms=sent_ms, actor="agent-a", addressees=["owner"], intent="ask",
                                              divergence_reason="Checking fixture: " + name,
                                              ask_wait={"root_id": None, "cover_revision": 0,
                                                  "questions": [{"actor_id": "owner", "text": text,
                                                      "options": ["Yes", "No"], "default": "Yes", "reason": None}]})
                    answer = {"asks": asks, "sent_ms": sent_ms}
                elif request["method"] == "for-you-checking-response-783":
                    ask = request["ask"]
                    if request["withdraw"]:
                        answer = case.committed(case.command("message.withdraw", target={"message_id": ask}, actor="agent-a"))
                    else:
                        view = case.store.view("owner", "for_you", {"window": True})
                        check = next(row for row in view["checking"] if row["ask_id"] == ask)
                        sent_ms = int(time.time() * 1000)
                        case.post("Yes, I still need your answer.", ms=sent_ms, actor="agent-a",
                                  reply_to=check["question_id"], reply_without_quote="This answers the whole check.",
                                  intent="tell", addressees=["owner"])
                        answer = {"sent_ms": sent_ms}
                elif request["method"] == "for-you-checking-page-783":
                    for ask in request["asks"]:
                        case.committed(case.command("for_you.check", target={"ask_id": ask}))
                    answer = {"count": len(request["asks"])}
                elif request["method"] == "for-you-checking-781":
                    view = case.store.view("owner", "for_you", {"window": True})
                    answer = {"count": view["count"], "checking_count": view["checking_count"],
                              "checking": [row["ask_id"] for row in view["checking"]]}
                elif request["method"] == "for-you-still-needed-781-boundary":
                    now = int(time.time() * 1000)
                    hour = 60 * 60 * 1000
                    day = 24 * hour
                    lead = int(request.get("lead_ms", 700))
                    edge = 4 * hour if request.get("edge", "4h") == "4h" else day
                    text = request["text"]
                    options = request.get("options", ["Approve", "Hold"])
                    ask_id = case.post(text, ms=now - (edge - lead), actor="agent-a",
                                       addressees=["owner"], intent="ask",
                                       divergence_reason=f"781 boundary: {text} @ {now}",
                                       go_ahead=not bool(options),
                                       ask_wait={"root_id": None, "cover_revision": 0,
                                           "questions": [{"actor_id": "owner", "text": text, "options": options,
                                               "default": options[0] if options else None,
                                               "reason": None if options else "This asks for a go-ahead."}]})
                    answer = {"root": ask_id}
                elif request["method"] == "for-you-still-needed-781-replace-ask":
                    now = int(time.time() * 1000)
                    root = request["root"]
                    text = request["text"]
                    options = request["options"]
                    cover_rev = case.store.view("agent-b", "dossier_cover", {"message_id": root})["cover_revision"]
                    reply_id = case.post(text, ms=now, actor="agent-b", reply_to=root,
                                         reply_without_quote="Follow-up Ask in the same dossier.",
                                         addressees=["owner"], intent="ask",
                                         ask_wait={"root_id": root, "cover_revision": cover_rev,
                                             "questions": [{"actor_id": "owner", "text": text, "options": options,
                                                 "default": options[0], "reason": None}]})
                    answer = {"ask_id": reply_id}
                else:
                    raise ValueError(request)
                print(json.dumps({"id": request["id"], "answer": answer}), flush=True)
        finally:
            if observer is not None:
                observer.shutdown()
                observer.server_close()
                observer_listener.join()
            server.shutdown()
            server.server_close()
            listener.join()
    finally:
        case.doCleanups()


if __name__ == "__main__":
    main()
