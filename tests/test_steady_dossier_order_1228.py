from __future__ import annotations

import hashlib
import json
import unittest

from aim_next.passkey_setup import encoded
from aim_next.people_http import bearer
from aim_next.store import Store
import test_dossier_order as dossier
import test_people_http_352 as people
import test_stack_aside as aside_fixtures
from test_stacks import StackCase


class SteadyDossierOrderCase(StackCase):
    aside = aside_fixtures.AsideCase.aside
    latest = aside_fixtures.AsideCase.latest
    position = aside_fixtures.AsideCase.position
    order = dossier.DossierOrderCase.order

    def switch(self, enabled, revision=0, *, actor="owner", op=None):
        return self.command("dossier_order.set", {"enabled": enabled},
                            expected={"order_revision": revision}, actor=actor, op=op)

    def place(self, root, key, revision=0):
        self.committed(self.act("stack.place", root, {"key": key}, revision=revision))

    def test_enable_sorts_each_topic_once_and_new_roots_still_enter_at_the_top(self):
        old, middle, latest = [self.post(label) for label in ("Old", "Middle", "Latest")]
        self.post("An ordinary reply raises Old", reply_to=old)
        self.place(middle, 1000)
        self.assertEqual(self.order([old, middle, latest]), [middle, old, latest])

        lifted = self.post("Lift this into another topic", actor="owner")
        result = self.committed(self.command("stack.move", {"new_topic": {"title": "Lifted", "followers": ["agent-a"]}},
                                             target={"message_id": lifted},
                                             expected={"source_topic_id": "t1", "move_revision": 0}))
        topic = result["topic_id"]
        neighbor = self.post("Another dossier in the second topic", topic=topic)
        self.place(lifted, 2000)
        schema = self.sql("SELECT type,name,sql FROM sqlite_schema ORDER BY type,name")
        self.committed(self.switch(True))
        self.assertEqual(self.sql("SELECT type,name,sql FROM sqlite_schema ORDER BY type,name"), schema)
        self.assertEqual(self.order([old, middle, latest]), [latest, middle, old])
        other_topic = self.store.view("owner", "stack_positions", {"topic_id": topic, "message_ids": [lifted, neighbor]})
        positions = {item["message_id"]: item["stack_position"] for item in other_topic["items"]}
        self.assertLess(positions[lifted]["order_key"], positions[neighbor]["order_key"])

        self.post("A general reply stays put", reply_to=old)
        self.post("An addressed reply stays put", reply_to=old, addressees=["owner"], intent="tell")
        self.assertEqual(self.order([old, middle, latest]), [latest, middle, old])
        self.assertEqual(self.order([old, middle, latest], "agent-b"), [old, latest, middle])
        newest = self.post("A new dossier")
        self.assertEqual(self.order([old, middle, latest, newest]), [newest, latest, middle, old])

    def test_manual_move_survives_replies_redundant_enable_and_replay(self):
        first, second, third = [self.post(label) for label in ("First", "Second", "Third")]
        initial = self.switch(True, op="enable-steady")
        self.committed(initial)
        key = (self.position(second)["order_key"] + self.position(third)["order_key"]) / 2
        self.place(first, key)
        self.post("Reply to the moved dossier", reply_to=first, addressees=["owner"], intent="tell")
        self.post("Reply to the other dossier", reply_to=second)
        self.assertEqual(self.order([first, second, third]), [third, first, second])
        self.assertFalse(self.committed(self.switch(True, 1))["changed"])
        self.assertEqual(self.switch(True, op="enable-steady"), initial)
        self.assertEqual(self.order([first, second, third]), [third, first, second])

        self.committed(self.switch(False, 1))
        self.assertEqual(self.switch(True, op="enable-steady"), initial)
        self.assertEqual(self.order([first, second, third]), [third, first, second])
        self.post("Reply with the switch off", reply_to=second)
        self.assertEqual(self.order([first, second, third]), [second, third, first])
        self.rejected(self.switch(True, 1), "REVISION_CONFLICT")
        self.committed(self.switch(True, 2))
        self.assertEqual(self.order([first, second, third]), [third, second, first])

    def test_only_the_first_reply_that_returns_an_archived_dossier_raises_it(self):
        root = self.post("Dossier to archive")
        mine = self.post("A message from the reader", actor="owner", reply_to=root)
        self.post("A newer dossier")
        self.committed(self.switch(True))
        self.committed(self.aside(root, self.latest()))
        archived = self.position(root)
        self.assertTrue(archived["below"])
        self.post("General reply while archived", reply_to=root)
        self.participation("other-reader", True)
        self.post("Private reply outside the reader", actor="other-reader", reply_to=root,
                  whisper=True, addressees=["agent-a"])
        still_archived = self.position(root)
        self.assertTrue(still_archived["below"])
        self.assertEqual(still_archived["order_key"], archived["order_key"])
        self.post("Answer to the reader's message", reply_to=mine)
        self.assertFalse(self.position(root)["below"])

        # The first qualifying return can fall outside the recent SQL window.
        # Later replies to the same open dossier must still keep its place.
        for i in range(64):
            latest = self.post("New dossier %s" % i)
        self.post("Addressed long after the return", reply_to=root, addressees=["owner"], intent="tell")
        self.assertLess(self.position(root)["order_key"], self.position(latest)["order_key"])
        self.committed(self.aside(root, self.latest(), revision=1))
        self.post("New addressed return", reply_to=root, addressees=["owner"], intent="tell")
        self.assertGreater(self.position(root)["order_key"], self.position(latest)["order_key"])

    def test_reset_position_cannot_restore_a_pre_switch_joined_place(self):
        source, destination = self.post("Source"), self.post("Destination")
        self.place(source, 1000)
        self.committed(self.join(source, destination))
        self.committed(self.switch(True))
        self.assertIsNone(self.acts(source)["placed"])
        self.assertEqual(self.acts(source)["place_revision"], 1)
        self.assertEqual(self.position(destination)["places"], [])
        self.place(destination, 2000)
        self.place(destination, None, revision=1)
        self.assertEqual(self.position(destination)["order_key"], self.position(destination)["order_entry_key"])
        self.committed(self.switch(False, 1))
        self.place(destination, 3000, revision=2)
        self.place(destination, None, revision=3)
        self.assertEqual(self.position(destination)["order_key"], self.position(destination)["order_entry_key"])

    def test_enable_does_not_raise_a_dossier_that_had_already_returned(self):
        old = self.post("Old")
        self.committed(self.aside(old, self.latest()))
        self.post("The first directed reply returns it", reply_to=old, addressees=["owner"], intent="tell")
        self.assertFalse(self.position(old)["below"])
        self.committed(self.switch(True))
        newest = self.post("New top dossier")
        self.post("Another directed reply", reply_to=old, addressees=["owner"], intent="tell")
        self.assertEqual(self.order([old, newest]), [newest, old])

    def test_only_a_person_can_set_their_own_switch(self):
        self.rejected(self.switch(True, actor="agent-a"), "FORBIDDEN")
        self.rejected(self.switch(1), "INVALID_ARGUMENT")
        self.rejected(self.command("dossier_order.set", {"enabled": True}, {"actor_id": "other-reader"},
                                   {"order_revision": 0}), "INVALID_ARGUMENT")
        self.rejected(self.command("dossier_order.set", {"enabled": True}), "INVALID_ARGUMENT")
        self.assertNotIn("steady_dossier_order", self.store.view("agent-a", "capabilities", {}))
        self.assertEqual(self.store.view("owner", "capabilities", {})["steady_dossier_order"],
                         {"enabled": False, "revision": 0})

    def clear(self, root, through, *, actor="owner", op=None):
        return self.command("stack.clear_new", {"through_message_id": through}, {"message_id": root},
                            actor=actor, op=op)

    def unread(self):
        return self.store.view("owner", "workspace_counts", {"workspace_ids": ["w1"]})["items"][0]["unread"]

    def test_clear_new_reaches_unloaded_and_folded_replies_but_keeps_open_questions(self):
        root = self.post("The dossier to put away")
        self.post("A different unread dossier")
        self.committed(self.switch(True))
        first = self.post("Folded reply", reply_to=root)
        self.committed(self.fold(first))
        self.committed(self.command("message.mark", {"marked": True}, {"message_id": first}, {"mark_revision": 0}))
        for i in range(58):
            self.post("Unloaded reply %s" % i, reply_to=root)
        last_seen = self.post("An open ask for the reader?", reply_to=root, addressees=["owner"], intent="ask")
        self.post("New reply beyond the observed boundary", reply_to=root)
        before = self.position(root)
        asks = self.sql("SELECT active,value FROM ask_cover_links WHERE ask_id=?", (last_seen,))
        self.assertTrue(asks)
        self.assertEqual(self.unread(), 63)
        receipt = self.clear(root, last_seen, op="put-away-seen-root")
        self.assertEqual(self.committed(receipt)["cleared_new"],
                         {"through": self.latest() - 1, "deliveries": 61, "marks": 1})
        self.assertEqual(self.unread(), 2)
        self.assertEqual(self.position(root), before)
        self.assertEqual(self.sql("SELECT active,value FROM ask_cover_links WHERE ask_id=?", (last_seen,)), asks)
        self.assertEqual(self.clear(root, last_seen, op="put-away-seen-root"), receipt)
        self.assertEqual(self.committed(self.clear(root, last_seen))["cleared_new"]["deliveries"], 0)

    def test_clear_refuses_an_unobserved_boundary_and_requires_the_switch(self):
        root, other = self.post("First"), self.post("Second")
        self.rejected(self.clear(root, root), "INVALID_ARGUMENT")
        self.committed(self.switch(True))
        self.rejected(self.clear(root, root, actor="agent-a"), "FORBIDDEN")
        self.participation("other-reader", True)
        private = self.post("Private reply", actor="other-reader", reply_to=root, whisper=True, addressees=["agent-a"])
        self.rejected(self.clear(root, private), "FORBIDDEN")
        self.rejected(self.clear(root, other), "STACK_CHANGED")
        self.committed(self.join(root, other))
        self.rejected(self.clear(root, root), "STACK_CHANGED")


class SteadyDossierOrderHTTPCase(unittest.TestCase):
    setUp = people.PeopleHTTPCase.setUp
    sql = people.PeopleHTTPCase.sql
    request = people.PeopleHTTPCase.request
    stop = people.PeopleHTTPCase.stop
    call = people.PeopleHTTPCase.call
    seed_session = people.PeopleHTTPCase.seed_session

    def session(self, token):
        return {"cookie": token, "authorization": bearer(self.people.people_bearer_key, token.partition(".")[0])}

    def read(self, path, session, payload=None):
        status, _, raw = self.call(path, payload=payload, **session)
        self.assertEqual(status, 200, raw)
        return json.loads(raw)

    def view(self, name, args, session):
        return self.read("/api/view", session, {"name": name, "args": args})

    def test_bootstrap_and_actor_changes_sync_between_two_signed_in_devices(self):
        alice_token = self.seed_session("alice", 10)
        alice, bob = self.session(alice_token), self.session(self.seed_session("bob", 20))
        ident, secret = encoded(b"second" * 3), b"device" * 5 + b"12"
        self.sql("INSERT INTO person_sessions(id,secret_digest,person_id,credential_id,authority_id,authority_epoch,"
                 "created_ms,last_used_ms,expires_ms) SELECT ?,?,person_id,credential_id,authority_id,authority_epoch,"
                 "created_ms,last_used_ms,expires_ms FROM person_sessions WHERE id=?",
                 (ident, hashlib.sha256(secret).digest(), alice_token.partition(".")[0]))
        other_device = self.session(ident + "." + encoded(secret))
        field = "steady_dossier_order"
        # Model readers who already existed before registration saved a default.
        self.sql("DELETE FROM metadata WHERE key IN (?,?)", (field + ":alice", field + ":bob"))
        off, on = {"enabled": False, "revision": 0}, {"enabled": True, "revision": 1}
        self.assertEqual(self.read("/api/bootstrap", alice)[field], off)
        self.assertEqual(self.read("/api/bootstrap", other_device)[field], off)
        scope = {"kind": "actor", "id": "alice"}
        checkpoint = self.view("changes", {"scope": scope}, other_device)["checkpoint"]
        envelope = {"v": 1, "kind": "dossier_order.set", "instance_id": self.store.instance_id,
                    "target": {}, "operation_id": "enable-steady-on-device",
                    "args": {"enabled": True}, "expected": {"authority": self.pin, "order_revision": 0}}
        receipt = self.read("/api/command", alice, envelope)
        self.assertEqual(receipt["status"], "committed", receipt)
        changes = self.view("changes", {"scope": scope, "cursor": checkpoint}, other_device)
        self.assertEqual([(row["resource_kind"], row["resource_id"], row["version"]) for row in changes["items"]],
                         [(field, "alice", 1)])
        self.store = Store(self.path, self.store.instance_id, expected_binding=self.binding)
        self.assertEqual(self.read("/api/bootstrap", other_device)[field], on)
        self.assertEqual(self.view("capabilities", {}, other_device)[field], on)
        self.assertEqual(self.read("/api/bootstrap", bob)[field], off)
        self.assertEqual(self.read("/api/command", other_device, envelope), receipt)
