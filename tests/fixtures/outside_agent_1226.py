"""Private stdin controls for the outside-agent browser check."""

import json
from pathlib import Path
import sys
import threading

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO))
from aim_next import Store, initialize
from aim_next.contract import Refusal
from aim_next.host_work import owned_scratch_directory
from aim_next.server import create_server


INSTANCE = "outside-agent-fixture"
OWNER = "fixture-person"
READER = "fixture-reader"
TOPIC = "t1"


class OutsideFixture:
    def __init__(self, root, *, extra_agents=(), live=False):
        self.path = root / "outside.sqlite3"
        people = [{"id": OWNER, "kind": "human"}, {"id": "fixture-agent", "kind": "agent"}]
        people.extend(extra_agents)
        participants = ["fixture-agent"]
        if "--invite-reader" in sys.argv[1:]:
            people.append({"id": READER, "kind": "human"})
            participants.append(READER)
        self.binding = initialize(
            self.path, INSTANCE, people,
            authority_path=root / "control" / "authority.json",
        )["binding"]
        self.key = None
        self.token = None
        self.agent = None
        self.command("workspace.create", "workspace", {"id": "w1", "title": "Isolated wiring", "team": []})
        self.command("opening.save", "save", {
            "workspace_id": "w1", "topic_id": TOPIC, "title": "Read here",
            "body": "An ordinary message in the fixture topic.", "participants": participants, "attachments": [],
        }, {"opening_id": "opening"}, {"opening_revision": 0})
        self.command("opening.publish", "publish", {}, {"opening_id": "opening"}, {"opening_revision": 1})
        self.server = create_server(self.store, INSTANCE, OWNER, REPO / "web", port=0,
                                    live=(self.path, (root / "control" / "authority.json",)) if live else None)

    def store(self):
        return Store(self.path, INSTANCE, expected_binding=self.binding,
                     machine=lambda: {"load": [0.5, 0.5, 0.5], "cpus": 8})

    def command(self, kind, operation, args, target=None, expected=None, *, sender=OWNER, scoped=None):
        authority = {field: self.binding[field] for field in ("authority_id", "authority_epoch")}
        receipt = (scoped or self.store()).command(sender, {
            "v": 1, "instance_id": INSTANCE, "operation_id": operation, "kind": kind,
            "target": target or {}, "expected": dict(expected or {}, authority=authority), "args": args,
        })
        assert receipt["status"] == "committed", receipt["error"]
        return receipt["result"]

    def request(self, request):
        method = request["method"]
        if method == "ready":
            return {"origin": self.server.origin}
        if method == "reader_origin":
            if not getattr(self, "reader", None):
                self.reader = create_server(self.store, INSTANCE, READER, REPO / "web", port=0)
                self.reader_thread = threading.Thread(target=self.reader.serve_forever, daemon=True)
                self.reader_thread.start()
            return self.reader.origin
        if method == "invite_view":
            target = {"agent_id": request["agent_id"]}
            return self.store().view(OWNER, "outside_agent", target)
        if method == "invite_exchange":
            return self.store().exchange_outside_key(request["token"], request["login"])["actor_id"]
        if method == "invite_other_reissue":
            topic = self.store().view(OWNER, "topic", {"topic_id": TOPIC})["topic"]
            self.command("outside_agent.reissue", "other-reissue", {"tailnet_login": request["login"]},
                         {"agent_id": request["agent_id"]}, {"topic_revision": topic["version"]})
            return True
        if method == "outside_invite":
            version = self.store().view(OWNER, "topic", {"topic_id": TOPIC})["topic"]["version"]
            owner = request.get("owner_label")
            invited = self.command("outside_agent.invite", "invite", {
                "name": owner + " agent" if owner else "Gideon agent %d" % request["serial"],
                "owner_label": owner or "Gideon’s",
            }, {"topic_id": TOPIC}, {"topic_revision": version})
            self.agent = invited["agent"]["id"]
            self.token = invited["onboarding_token"]
            return invited["agent"]

        assert request["agent_id"] == self.agent
        target = {"agent_id": self.agent}
        if method == "outside_connect":
            self.key = self.store().exchange_outside_key(self.token)["key"]
            self.token = None
            return self.store().view(OWNER, "outside_agent", target)
        if method == "outside_status":
            status = self.store().view(OWNER, "outside_agent", target)
            try:
                self.store().for_outside_key(self.key, None)
            except Refusal:
                return dict(status, key_valid=False)
            return dict(status, key_valid=True)
        if method == "outside_ask":
            external, _ = self.store().for_outside_key(self.key, None)
            body = request["body"]
            answer = self.command("message.post", request["operation_id"], {
                "body": body, "intent": "ask", "addressees": [OWNER],
                "divergence_reason": "Isolated browser fixture",
                "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [
                    {"actor_id": OWNER, "text": body, "options": [], "default": None,
                     "reason": "Needs the topic owner’s answer."},
                ]},
            }, {"topic_id": TOPIC}, sender=self.agent, scoped=external)
            shown = self.store().view(OWNER, "dossier_cover", {"message_id": answer["message_id"]})
            answer["cover_wait"] = next(wait for wait in shown["cover"]["waiting"]
                                        if wait.get("ask_id") == answer["message_id"])
            attention = self.store().view(OWNER, "attention", {})
            answer["notification"] = next(item for item in attention["latest_addressed"]
                                          if item["message"]["id"] == answer["message_id"])
            return answer
        raise ValueError("Unknown fixture request: " + method)


def main():
    with owned_scratch_directory(prefix="outside-agent-web-") as directory:
        fixture = OutsideFixture(Path(directory).resolve())
        server = fixture.server
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        thread.start()
        try:
            for line in sys.stdin:
                request = json.loads(line)
                try:
                    reply = {"answer": fixture.request(request)}
                except (AssertionError, KeyError, Refusal, ValueError) as error:
                    reply = {"failure": str(error)}
                print(json.dumps(dict(reply, id=request["id"])), flush=True)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()
            if getattr(fixture, "reader", None):
                fixture.reader.shutdown()
                fixture.reader.server_close()
                fixture.reader_thread.join()


if __name__ == "__main__":
    main()
