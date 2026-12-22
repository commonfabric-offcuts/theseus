"""Small Core fixture for the outcome rail, including a pre-Conversation outcome."""

import json
from pathlib import Path
import sqlite3
import sys
import threading

from outside_agent_1226 import OWNER, OutsideFixture, TOPIC
from aim_next.contract import Refusal
from aim_next.host_work import owned_scratch_directory


AGENT = "fixture-agent"
LONG_TITLE = "LongOutcomeName" * 20


class BalloonFixture(OutsideFixture):
    def __init__(self, root, phone_creation=False, handover=False):
        agents = [{"id": "lead", "name": "Morgan", "kind": "agent"},
                  {"id": "helper", "name": "Robin", "kind": "agent"},
                  {"id": "long", "name": "L" * 300, "kind": "agent"}] if handover else []
        super().__init__(root, extra_agents=agents, live=handover)
        wide = self.command("workspace.create", "wide", {
            "id": "wide", "title": "Research" if handover else LONG_TITLE,
            "team": [OWNER, *(agent["id"] for agent in agents)], "coordinator": "lead" if handover else AGENT,
        }, sender=AGENT)
        title = "Good life" if phone_creation else "Empty outcome"
        empty = self.command("workspace.create", "empty", {"id": "empty", "title": title, "team": []})
        short = self.command("workspace.create", "short", {
            "id": "short", "title": "Theseus Design", "team": [OWNER], "coordinator": AGENT,
        }, sender=AGENT)
        self.short_conversation = short["conversation_id"]
        self.conversation = wide["conversation_id"]
        self.empty_conversation = empty["conversation_id"]
        if phone_creation:
            self.command("opening.save", "quiet-save", {
                "workspace_id": "empty", "topic_id": "quiet-topic", "title": "A quiet topic",
                "body": "We finished the plan.", "participants": [], "attachments": [],
            }, {"opening_id": "quiet-opening"}, {"opening_revision": 0})
            self.command("opening.publish", "quiet-publish", {}, {"opening_id": "quiet-opening"},
                         {"opening_revision": 1})
            self.command("workspace.create", "ops", {"id": "ops", "title": "Ops", "team": [AGENT]})
            self.command("opening.save", "ops-save", {
                "workspace_id": "ops", "topic_id": "ops-topic", "title": "The schedule",
                "body": "The revised schedule is ready.", "participants": [OWNER], "attachments": [],
            }, {"opening_id": "ops-opening"}, {"opening_revision": 0}, sender=AGENT)
            self.command("opening.publish", "ops-publish", {}, {"opening_id": "ops-opening"},
                         {"opening_revision": 1}, sender=AGENT)
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO workspaces(id,owner_id,title,purpose,version) VALUES ('legacy',?,'Legacy outcome','',1)", (OWNER,))
            db.execute("INSERT INTO workspace_members VALUES ('legacy',?)", (OWNER,))

        self.command("opening.save", "wide-save", {
            "workspace_id": "wide", "topic_id": "wide-topic", "title": "Other topic",
            "body": "A topic separate from the Conversation.", "participants": [OWNER], "attachments": [],
        }, {"opening_id": "wide-opening"}, {"opening_revision": 0}, sender=AGENT)
        self.command("opening.publish", "wide-publish", {}, {"opening_id": "wide-opening"},
                     {"opening_revision": 1}, sender=AGENT)

    def request(self, request):
        method = request["method"]
        if method == "ready":
            return {"origin": self.server.origin, "title": LONG_TITLE,
                    "conversation": self.conversation, "empty_conversation": self.empty_conversation}
        if method == "wide_membership":
            target = {"workspace_id": "wide"}
            version = self.store().view(AGENT, "workspace", target)["workspace"]["version"]
            return self.command("workspace.member_set", f"team-{version}",
                                {"actor_id": OWNER, "present": request["present"]}, target,
                                {"workspace_revision": version}, sender=AGENT)
        if method == "global_waits":
            return self.store().view(OWNER, "for_you", {"window": True, "releases": True})["count"]
        if method == "while_hidden":
            self.command("message.post", "while-hidden", {
                "body": "Please see the new reply.", "intent": "tell", "addressees": [OWNER],
                "divergence_reason": "Activity during the New filter",
            }, {"topic_id": "wide-topic"}, sender=AGENT)
            return {}
        if method == "uncovered":
            question = "Can you check this yourself?"
            self.command("message.post", "ask-short", {
                "body": question, "intent": "ask", "addressees": [OWNER],
                "divergence_reason": "No stand-in other than the author",
                "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [{
                    "actor_id": OWNER, "text": question, "options": [], "default": None,
                    "reason": "The coordinator is the only agent.",
                }]},
            }, {"topic_id": self.short_conversation}, sender=AGENT)
            return {}
        if method == "asks":
            wide_unread = request.get("wideUnreadCount", 100 if request.get("wideUnread") else 0)
            for topic, unread in ((self.short_conversation, 12), (self.conversation, wide_unread)):
                for number in range(unread):
                    self.command("message.post", f"unread-{topic}-{number}", {
                        "body": f"New conversation message {number + 1}.",
                        "intent": "tell", "addressees": [OWNER],
                        "divergence_reason": "Separate fixture message",
                    }, {"topic_id": topic}, sender=AGENT)
            outcomes = self.store().view(OWNER, "workspaces", {"limit": 20})["items"]
            assert next(row["unread"] for row in outcomes if row["id"] == "short") == 12
            for topic, body in ((self.conversation, "Check the Conversation"), ("wide-topic", "Check the other topic")):
                self.command("message.post", "ask-" + topic, {
                    "body": body, "intent": "ask", "addressees": [OWNER],
                    "divergence_reason": "Separate fixture question",
                    "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [{
                        "actor_id": OWNER, "text": body, "options": [], "default": None,
                        "reason": "An open-ended fixture question.",
                    }]},
                }, {"topic_id": topic}, sender=AGENT)
            return {}
        if method == "outside_isolation":
            agent = super().request({"method": "outside_invite", "serial": 1})
            super().request({"method": "outside_connect", "agent_id": agent["id"]})
            store, access = self.store().for_outside_key(self.key, None)
            scoped_actor = access["actor_id"]
            out = {"shared_topic": store.view(scoped_actor, "topic", {"topic_id": TOPIC})["topic"]["id"]}
            for view, args in (("workspaces", {}), ("workspace_topics", {"workspace_id": "w1"}),
                               ("conversation", {"workspace_id": "w1"})):
                answer = store.view(scoped_actor, view, args)
                out[view] = answer["error"]["code"]
            return out
        return super().request(request)


def main():
    with owned_scratch_directory(prefix="outcome-balloon-") as directory:
        fixture = BalloonFixture(Path(directory).resolve(), phone_creation="--phone-creation" in sys.argv,
                                 handover="--handover" in sys.argv)
        server = fixture.server
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        thread.start()
        try:
            for line in sys.stdin:
                request = json.loads(line)
                try:
                    response = {"answer": fixture.request(request)}
                except (AssertionError, KeyError, Refusal, ValueError) as error:
                    response = {"failure": str(error)}
                print(json.dumps(dict(response, id=request["id"])), flush=True)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


if __name__ == "__main__":
    main()
