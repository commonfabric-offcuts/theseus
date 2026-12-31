from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
import hashlib
import json
from pathlib import Path
import socket
import threading
import time
from unittest.mock import patch

from aim_next.contract import Refusal
from aim_next.outside_agents import TOKEN_LIFETIME
from aim_next.profile import write_profile
from aim_next.serve import server_for_profile
import test_agent_cli


class OutsideAgentCase(test_agent_cli.AgentCLIBase):
    def invite(self, **fields):
        topic = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]
        return self.command(
            "outside_agent.invite", {"name": "Morgan agent", "owner_label": "Morgan's", **fields},
            {"topic_id": "t1"}, {"topic_revision": topic["version"]}, actor="owner", op="invite-morgan",
        )

    def test_invite_is_topic_only_and_keeps_the_secret_out_of_its_receipt(self):
        result = self.committed(self.invite())
        agent, token = result["agent"], result["onboarding_token"]
        self.assertEqual((agent["id"], agent["outside_owner"], agent["topic_id"]),
                         ("morgan-agent", "Morgan's", "t1"))
        self.assertEqual(self.sql("SELECT workspace_id FROM workspace_members WHERE actor_id=?", (agent["id"],)), [])
        self.assertEqual(self.sql("SELECT topic_id FROM topic_participants WHERE actor_id=?", (agent["id"],)), [("t1",)])
        self.assertNotIn(token, json.dumps(self.store.view("owner", "operation", {"operation_id": "invite-morgan"})))
        self.assertNotIn(token, self.sql("SELECT value FROM metadata WHERE key=?", ("outside_agent:" + agent["id"],))[0][0])
        participants = self.store.view("owner", "topic", {"topic_id": "t1"})["participants"]
        self.assertEqual(next(item for item in participants if item["actor_id"] == agent["id"])["outside_owner"], "Morgan's")

    def test_login_is_private_case_insensitive_and_can_be_corrected_on_reissue(self):
        first = self.committed(self.invite(tailnet_login="Morgan@Example.test"))
        target = {"agent_id": first["agent"]["id"]}
        private = self.store.view("owner", "outside_agent", target)
        self.assertEqual(private["tailnet_login"], "morgan@example.test")
        participants = self.store.view("owner", "topic", {"topic_id": "t1"})["participants"]
        card = next(person for person in participants if person["actor_id"] == target["agent_id"])
        self.assertNotIn("tailnet_login", card)
        self.assertNotIn("tailnet_login", first["agent"])
        self.assertEqual(self.store.view("agent-a", "outside_agent", target)["error"]["code"], "FORBIDDEN")
        old_key = self.store.exchange_outside_key(first["onboarding_token"], "MoRgAn@EXAMPLE.TEST")["key"]
        topic = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]
        args, expected = {"tailnet_login": "NEW@example.test"}, {"topic_revision": topic["version"]}
        result = self.committed(self.command("outside_agent.reissue", args, target, expected, op="replace"))
        self.assertEqual(self.store.view("owner", "outside_agent", target)["tailnet_login"], "new@example.test")
        self.assertNotIn("tailnet_login", result)
        replay = self.committed(self.command("outside_agent.reissue", args, target, expected, op="replace"))
        self.assertNotIn("onboarding_token", replay)
        self.assertEqual(replay["onboarding_expires_at"], result["onboarding_expires_at"])
        with self.assertRaises(Refusal):
            self.store.for_outside_key(old_key, "morgan@example.test")
        with self.assertRaises(Refusal):
            self.store.exchange_outside_key(result["onboarding_token"], "morgan@example.test")
        self.assertEqual(self.store.exchange_outside_key(result["onboarding_token"], "NEW@Example.test")["actor_id"],
                         target["agent_id"])

    def test_lost_invite_receipt_confirms_the_same_agent_without_a_new_key(self):
        revision = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        args = {"name": "Morgan agent", "owner_label": "Morgan", "tailnet_login": "Morgan@example.test"}
        target, expected = {"topic_id": "t1"}, {"topic_revision": revision}
        first = self.committed(self.command("outside_agent.invite", args, target, expected, op="same"))
        replay = self.committed(self.command("outside_agent.invite", args, target, expected, op="same"))
        self.assertEqual(first["agent"], replay["agent"])
        self.assertNotIn("onboarding_token", replay)
        self.assertEqual(self.store.exchange_outside_key(first["onboarding_token"], "morgan@example.test")["actor_id"],
                         first["agent"]["id"])

    def test_key_exchanges_once_and_revoke_keeps_the_card(self):
        result = self.committed(self.invite(tailnet_login="morgan@example.test"))
        token = result["onboarding_token"]
        with self.assertRaisesRegex(Refusal, "credential is unavailable"):
            self.store.exchange_outside_key(token, "another@example.test")
        key = self.store.exchange_outside_key(token, "morgan@example.test")
        with self.assertRaisesRegex(Refusal, "credential is unavailable"):
            self.store.exchange_outside_key(token, "morgan@example.test")
        self.assertEqual(key["topic_id"], "t1")
        target = {"agent_id": key["actor_id"]}
        after = self.committed(self.command("outside_agent.revoke", target=target, actor="owner"))
        self.assertIsNotNone(after["revoked_at"])
        self.assertEqual(self.store.view("owner", "outside_agent", target)["outside_owner"], "Morgan's")
        self.assertNotIn(key["key"], json.dumps(after))

    def test_onboarding_token_is_unavailable_after_24_hours(self):
        with patch("aim_next.outside_agents._now_ms", return_value=1000):
            result = self.committed(self.invite())
        with patch("aim_next.outside_agents._now_ms", return_value=1000 + TOKEN_LIFETIME):
            with self.assertRaisesRegex(Refusal, "credential is unavailable"):
                self.store.exchange_outside_key(result["onboarding_token"])

    def test_other_members_cannot_admit_the_outside_agent(self):
        agent = self.committed(self.invite())["agent"]["id"]
        topic = self.store.view("agent-a", "topic", {"topic_id": "t1"})["topic"]
        result = self.command("participation.set", {"actor_id": agent, "present": True},
                              {"topic_id": "t1"}, {"topic_revision": topic["version"]}, actor="agent-a")
        self.assertEqual(result["error"]["code"], "OUTSIDE_INVITER_REQUIRED")
        self.assertIn("can let morgan-agent into a topic", result["error"]["message"])

    def start_listener(self):
        profile = Path(self.temp.name) / "owner.json"
        write_profile(profile, str(self.path.resolve()), "test-instance", "owner", binding=self.binding)
        local = server_for_profile(profile, 0, agents_port=0)
        thread = threading.Thread(target=local.outside_listener.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()

        def stop():
            local.outside_listener.shutdown()
            thread.join()
            local.server_close()

        self.addCleanup(stop)
        return local

    def call(self, listener, token, method, *, data=b"", path="/api/agent", **fields):
        head = json.dumps(dict(fields, method=method)).encode("utf-8")
        payload = len(head).to_bytes(4, "big") + head + data
        conn = HTTPConnection("127.0.0.1", listener.server_port, timeout=5)
        try:
            conn.request("POST", path, payload,
                         {"Authorization": "Bearer " + token, "Content-Type": "application/octet-stream"})
            reply = conn.getresponse()
            raw = reply.read()
        finally:
            conn.close()
        size = int.from_bytes(raw[:4], "big")
        return reply.status, json.loads(raw[4:4 + size]), raw[4 + size:]

    def external_fixture(self):
        invite = self.committed(self.invite())
        local = self.start_listener()
        status, result, _ = self.call(local.outside_listener, invite["onboarding_token"], "exchange")
        self.assertEqual(status, 200, result)
        return local, local.outside_listener, result["result"]["key"]

    def act(self, listener, key, kind, op, target, args=None, expected=None, payload=None):
        envelope = {"v": 1, "instance_id": "test-instance", "operation_id": op, "kind": kind,
                    "target": target, "args": args or {}, "expected": dict(expected or {}, authority=self.pin)}
        if payload is not None:
            return self.call(listener, key, "publish", envelope=envelope, data=payload)
        return self.call(listener, key, "command", envelope=envelope)

    def test_http_scopes_reads_and_posts_and_replays_exact_writes(self):
        _, listener, key = self.external_fixture()
        conversation_id = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]
        status, receipt, _ = self.call(listener, key, "binding")
        self.assertEqual(status, 200)
        self.assertEqual(set(receipt["result"]["binding"]),
                         {"actor_id", "topic_id", "instance_id", "authority_id", "authority_epoch"})
        status, receipt, _ = self.call(listener, key, "view", name="topic_messages", args={"topic_id": "t1"})
        self.assertEqual(status, 200, receipt)
        for name, args in (
                ("topic_messages", {"topic_id": "another-topic"}),
                ("conversation", {"workspace_id": "w1"}),
                ("outcome_knowledge_facts", {"workspace_id": "w1"}),
                ("outcome_knowledge_wikis", {"workspace_id": "w1"}),
                ("outcome_knowledge_pages", {"workspace_id": "w1"}),
                ("search", {"workspace_id": "w1", "outcome_knowledge": True, "query": "test"}),
                ("topic_opening", {"topic_id": conversation_id}),
                ("topic_dossiers", {"topic_id": conversation_id}),
                ("topic_open_dossiers", {"topic_id": conversation_id}),
                ("topic_files", {"topic_id": "t1"}),
                ("actors", {}), ("health", {}), ("releases", {}), ("tools", {}),
                ("outside_agent", {"agent_id": "morgan-agent"})):
            with self.subTest(name=name, args=args):
                self.assertEqual(self.call(listener, key, "view", name=name, args=args)[0], 403)
        self.assertEqual(self.call(listener, key, "binding", path="/api/bootstrap")[0], 403)
        write = {"body": "Synthetic note from Morgan's agent", "divergence_reason": "A separate fixture subject"}
        first = self.act(listener, key, "message.post", "outside-note", {"topic_id": "t1"}, write)
        self.assertEqual((first[0], first[1]["result"]["status"]), (200, "committed"), first)
        self.assertEqual(self.act(listener, key, "message.post", "outside-note", {"topic_id": "t1"}, write), first)
        message_id = first[1]["result"]["result"]["message_id"]
        readback = self.store.view("owner", "topic_messages", {"topic_id": "t1", "message_ids": [message_id]})
        self.assertEqual(readback["items"][0]["outside_owner"], "Morgan's")
        for kind, args in (("message.answer", {"answer": "yes"}), ("message.choose", {"ordinal": 0})):
            self.assertEqual(self.act(listener, key, kind, "outside-decision", {"message_id": message_id}, args)[0], 403)

    def test_http_refuses_hidden_and_missing_message_references_identically(self):
        _, listener, key = self.external_fixture()
        topic = {"topic_id": "t1"}
        hidden = self.committed(self.command("message.post", {
            "body": "Note for agent A", "whisper": True, "addressees": ["agent-a"],
        }, topic))["message_id"]
        unsent = self.committed(self.command("message.post", {"body": "Note to unsend"}, topic))["message_id"]
        self.committed(self.command("message.unsend", target={"message_id": unsent}))
        refused = (403, {"refusal": {
            "code": "FORBIDDEN", "message": "This request is outside the agent's allowed actions for its one topic",
            "retryable": False,
        }}, b"")
        for case, message in (("missing", "m-" + "0" * 32), ("hidden", hidden), ("unsent", unsent)):
            ref = {"kind": "message", "id": message}
            target = {"message_id": message}
            media = {"source_ref": ref, "media_id": "media-notes"}
            for name, args in (("source", {"source_ref": ref}), ("media", media),
                               ("dossier_cover", target), ("reactions", target)):
                with self.subTest(case=case, view=name):
                    self.assertEqual(self.call(listener, key, "view", name=name, args=args), refused)
            with self.subTest(case=case, method="open_media"):
                self.assertEqual(self.call(listener, key, "open_media", args=media), refused)
            with self.subTest(case=case, command="thumb"):
                self.assertEqual(self.act(listener, key, "message.thumb", "thumb-" + case, target,
                                          {"thumbed": True}, {"thumb_revision": 0}), refused)
            passage = {"source": dict(ref, revision=1), "start": 0, "end": 4}
            for field, args in (("quote", {"quotes": [dict(passage, excerpt="Note")],
                                             "divergence_reason": "A new fixture subject"}),
                                ("passage", {"reply_to": message, "reply_passage": passage})):
                with self.subTest(case=case, command=field):
                    self.assertEqual(self.act(listener, key, "message.post", field + "-" + case, topic,
                                              {"body": "A follow-up", **args}), refused)

    def test_http_preserves_public_reads_and_thumbs_for_the_outside_agent(self):
        _, listener, key = self.external_fixture()
        self.rejected(self.command("message.post", {
            "body": "For Morgan", "whisper": True, "addressees": ["morgan-agent"],
        }, {"topic_id": "t1"}), "FORBIDDEN")
        status, result, _ = self.call(listener, key, "view", name="source", args={"source_ref": self.opening})
        self.assertEqual(status, 200, result)
        self.assertEqual(result["result"]["body"], "Opening message")
        status, result, _ = self.act(listener, key, "message.thumb", "thumb-opening",
                                     {"message_id": self.opening["id"]}, {"thumbed": True}, {"thumb_revision": 0})
        self.assertEqual(status, 200, result)
        self.assertEqual(result["result"]["status"], "committed", result)

    def test_outside_agent_obeys_the_same_length_limit_and_retry_count(self):
        _, listener, key = self.external_fixture()
        target = {"topic_id": "t1"}
        write = {"body": "x" * 601, "intent": "tell", "addressees": ["owner"],
                 "divergence_reason": "A separate fixture subject"}
        _, response, _ = self.act(listener, key, "message.post", "brief", target, write)
        self.assertEqual(response["result"]["error"]["code"], "TOO_LONG_FOR_PERSON")
        write["long_reason"] = "Exact log excerpt requested"
        for _ in range(2):
            _, response, _ = self.act(listener, key, "message.post", "long", target, write)
            self.assertEqual(response["result"]["status"], "committed", response)
        self.assertEqual(self.store.view("owner", "health", {})["agent_prose_override"]["count"], 1)

    def test_attachment_round_trip_remains_bound_to_a_message_in_the_topic(self):
        _, listener, key = self.external_fixture()
        payload = b"Isolated outside-agent fixture file\n"
        media = {"media_id": "media-outside-notes"}
        publish_op = "publish-outside-notes"
        status, intent, _ = self.act(
            listener, key, "media.begin", "begin-outside-notes", media,
            {"name": "notes.txt", "content_type": "text/plain", "size_bytes": len(payload),
             "sha256": hashlib.sha256(payload).hexdigest(), "publish_operation_id": publish_op},
            {"media_revision": 0},
        )
        self.assertEqual((status, intent["result"]["status"]), (200, "committed"), intent)
        status, published, _ = self.act(listener, key, "media.publish", publish_op, media,
                                        expected={"media_revision": 1}, payload=payload)
        self.assertEqual((status, published["result"]["status"]), (200, "committed"), published)
        status, posted, _ = self.act(listener, key, "message.post", "outside-attach", {"topic_id": "t1"},
                                      {"body": "The requested attachment", "divergence_reason": "A new attachment",
                                       "attachments": [{"id": media["media_id"]}]})
        self.assertEqual((status, posted["result"]["status"]), (200, "committed"), posted)
        ref = {"kind": "message", "id": posted["result"]["result"]["message_id"]}
        status, _, downloaded = self.call(listener, key, "open_media", args=dict(media, source_ref=ref))
        self.assertEqual((status, downloaded), (200, payload))

    def test_wait_wakes_for_delivery_and_exits_when_key_is_revoked(self):
        local, listener, key = self.external_fixture()
        self.assertIsNotNone(local.live_feed, "the test requires Core's native change feed")
        for item in self.store.view("morgan-agent", "deliveries", {})["items"]:
            self.committed(self.command("delivery.ack", target={"delivery_id": item["id"]}, actor="morgan-agent"))
        original = local.live_feed.subscribe

        def wake(work, expected_status):
            ready = threading.Event()

            def subscribed(**options):
                descriptor = original(**options)
                ready.set()
                return descriptor

            with patch.object(local.live_feed, "subscribe", side_effect=subscribed), ThreadPoolExecutor() as pool:
                request = pool.submit(self.call, listener, key, "wait")
                self.assertTrue(ready.wait(3))
                work()
                started = time.monotonic()
                status, result, _ = request.result(timeout=1)
                self.assertLess(time.monotonic() - started, 0.2)
                self.assertEqual(status, expected_status, result)
                return result

        reached = wake(lambda: self.committed(self.command("message.post", {"body": "A fixture delivery"},
                                                            {"topic_id": "t1"}, actor="owner")), 200)
        self.assertTrue(reached["result"]["items"])
        for item in reached["result"]["items"]:
            receipt = self.act(listener, key, "delivery.ack", "ack-" + item["id"], {"delivery_id": item["id"]})
            self.assertEqual(receipt[1]["result"]["status"], "committed", receipt)
        wake(lambda: self.committed(self.command("outside_agent.revoke", target={"agent_id": "morgan-agent"},
                                                actor="owner")), 401)
        self.assertEqual(self.call(listener, key, "binding")[0], 401)

    def test_outside_agent_cannot_join_another_topic_or_an_outcome(self):
        agent = self.committed(self.invite())["agent"]["id"]
        args = {"id": "agent-workspace", "title": "Agent's workspace"}
        self.rejected(self.command("workspace.create", dict(args, team=[agent]), actor="agent-a"),
                      "OUTSIDE_INVITER_REQUIRED")
        self.committed(self.command("workspace.create", args, actor="agent-a"))
        workspace = self.store.view("agent-a", "workspace", {"workspace_id": "agent-workspace"})["workspace"]
        self.rejected(self.command("workspace.member_set", {"actor_id": agent, "present": True},
                                   {"workspace_id": "agent-workspace"}, {"workspace_revision": workspace["version"]},
                                   actor="agent-a"), "OUTSIDE_INVITER_REQUIRED")
        opening = {"workspace_id": "agent-workspace", "topic_id": "agent-new-topic", "title": "New topic",
                   "participants": [agent], "body": "", "attachments": []}
        target = {"opening_id": "agent-opening"}
        saved = self.command("opening.save", opening, target, {"opening_revision": 0}, actor="agent-a")
        self.committed(saved)
        self.rejected(self.command("opening.publish", target=target, expected={"opening_revision": 1},
                                   actor="agent-a"), "OUTSIDE_INVITER_REQUIRED")
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        self.rejected(self.command("workspace.member_set", {"actor_id": agent, "present": True},
                                   {"workspace_id": "w1"}, {"workspace_revision": workspace["version"]}, actor="owner"),
                      "OUTSIDE_TOPIC_ONLY")

    def test_private_dossier_stays_private_when_destination_is_shared(self):
        self.committed(self.invite())
        target = {"opening_id": "private-opening"}
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "private-topic", "title": "Private fixture",
            "participants": [], "body": "Private fixture words", "attachments": [],
        }, target, {"opening_revision": 0}, actor="owner"))
        self.committed(self.command("opening.publish", target=target, expected={"opening_revision": 1}))
        root = self.store.view("owner", "topic_messages", {"topic_id": "private-topic"})["items"][0]["id"]
        receipt = self.command("stack.move", {"topic_id": "t1"}, {"message_id": root},
                               {"source_topic_id": "private-topic", "move_revision": 0})
        self.rejected(receipt, "MOVE_WOULD_EXPAND_ACCESS")

    def test_decision_reply_is_recorded_but_does_not_give_authority(self):
        _, listener, key = self.external_fixture()
        posted = self.committed(self.command("message.post", {
            "body": "Can the fixture proceed?", "intent": "ask", "addressees": ["morgan-agent"], "go_ahead": True,
        }, {"topic_id": "t1"}))
        ask = posted["message_id"]
        status, receipt, _ = self.act(listener, key, "message.post", "outside-words-on-decision", {"topic_id": "t1"}, {
            "body": "Here are my observations.", "reply_to": ask, "addressees": ["owner"], "intent": "tell",
            "reply_without_quote": "This synthetic reply responds to the whole question",
            "no_decision": "Observations only",
        })
        self.assertEqual((status, receipt["result"]["status"]), (200, "committed"), receipt)
        self.assertEqual(self.source({"kind": "message", "id": ask})["question"]["waiting_on"], ["morgan-agent"])

    def test_reissue_after_removal_keeps_the_cut_off_key_unavailable(self):
        _, listener, key = self.external_fixture()
        self.committed(self.command("outside_agent.revoke", target={"agent_id": "morgan-agent"}))
        self.participation("morgan-agent", False)
        self.participation("morgan-agent", True)
        topic = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]
        result = self.committed(self.command("outside_agent.reissue", target={"agent_id": "morgan-agent"},
                                             expected={"topic_revision": topic["version"]}))
        self.assertEqual(self.call(listener, key, "binding")[0], 401)
        status, receipt, _ = self.call(listener, result["onboarding_token"], "exchange")
        self.assertEqual(status, 200, receipt)
        self.assertNotEqual(receipt["result"]["key"], key)

    def test_rate_limit_refuses_excess_requests_for_one_key(self):
        _, listener, key = self.external_fixture()
        from aim_next import outside_http

        with patch.object(outside_http, "BURST", 3), patch.object(outside_http, "REQUESTS_PER_SECOND", 0):
            listener.limits = outside_http.RequestLimits()
            outcomes = [self.call(listener, key, "binding")[0] for _ in range(4)]
        self.assertEqual(outcomes, [200, 200, 200, 429])

    def test_disconnected_watch_releases_its_slot_for_reconnect(self):
        local, listener, key = self.external_fixture()
        self.assertIsNotNone(local.live_feed)
        ready, released = threading.Event(), threading.Event()
        original_subscribe, original_unsubscribe = local.live_feed.subscribe, local.live_feed.unsubscribe

        def subscribed(**options):
            descriptor = original_subscribe(**options)
            ready.set()
            return descriptor

        def unsubscribed(descriptor):
            original_unsubscribe(descriptor)
            released.set()

        frame = b'{"method":"wait"}'
        request = ("POST /api/agent HTTP/1.0\r\n"
                   "Authorization: Bearer %s\r\nContent-Type: application/octet-stream\r\n"
                   "Content-Length: %d\r\n\r\n" % (key, len(frame) + 4)).encode("ascii")
        with patch.object(local.live_feed, "subscribe", side_effect=subscribed), \
                patch.object(local.live_feed, "unsubscribe", side_effect=unsubscribed), \
                socket.create_connection(listener.server_address, timeout=2) as client:
            client.sendall(request + len(frame).to_bytes(4, "big") + frame)
            self.assertTrue(ready.wait(2))
            self.assertEqual(self.store.view("owner", "health", {})["live_pages"]["peak_today"], 0)
            client.shutdown(socket.SHUT_RDWR)
            self.assertTrue(released.wait(1), "disconnect must release the native watch promptly")
        self.committed(self.command("message.post", {"body": "A new fixture delivery"}, {"topic_id": "t1"}))
        status, result, _ = self.call(listener, key, "wait")
        self.assertEqual(status, 200, result)
        self.assertTrue(result["result"]["items"])
