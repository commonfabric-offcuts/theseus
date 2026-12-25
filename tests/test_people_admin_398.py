from __future__ import annotations

import hashlib
import json
import time
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

from aim_next.people_http import bearer
from aim_next.passkey_setup import encoded
from aim_next.passkey_sign_in import SESSION_MAX_IDLE
import test_people_http_352 as fixtures


class PeopleAdminCase(unittest.TestCase):
    setUp = fixtures.PeopleHTTPCase.setUp
    request = fixtures.PeopleHTTPCase.request
    call = fixtures.PeopleHTTPCase.call
    stop = fixtures.PeopleHTTPCase.stop
    sql = fixtures.PeopleHTTPCase.sql
    seed_session = fixtures.PeopleHTTPCase.seed_session

    def signed(self, actor, seed):
        token = self.seed_session(actor, seed)
        return dict(cookie=token, authorization=bearer(self.people.people_bearer_key, token.partition(".")[0]))

    def new_device(self, actor, seed, key, *, add_key=False, created=None, expires=None):
        now = int(time.time() * 1000)
        ident, secret = encoded(bytes([seed]) * 18), bytes([seed + 1]) * 32
        if add_key:
            self.sql("INSERT INTO person_passkeys(credential_id,person_id,user_handle,public_key,sign_count,"
                     "seen_nonzero,rp_id,added_ms) VALUES (?,?,?, ?,0,0,?,?)",
                     (key, actor, b"handle", b"key", fixtures.HOST, now))
        self.sql("INSERT INTO person_sessions(id,secret_digest,person_id,credential_id,authority_id,authority_epoch,"
                 "created_ms,last_used_ms,expires_ms) VALUES (?,?,?,?,?,?,?,?,?)",
                 (ident, hashlib.sha256(secret).digest(), actor, key, self.binding["authority_id"],
                  self.binding["authority_epoch"], created or now, created or now, expires or now + 800_000))
        return dict(cookie=ident + "." + encoded(secret), authorization=bearer(self.people.people_bearer_key, ident))

    def http(self, path, payload=None, session=None):
        if session is None:
            status, headers, raw = self.request(self.local, path, host=self.local.authority,
                                                origin=self.local.origin, payload=payload)
        else:
            status, headers, raw = self.call(path, payload=payload, **session)
        return status, headers, json.loads(raw)

    def view(self, name, args=None, session=None):
        status, _, answer = self.http("/api/view", {"name": name, "args": args or {}}, session)
        self.assertEqual(status, 200, answer)
        return answer

    def envelope(self, kind, op, target=None, args=None):
        return dict(v=1, instance_id=self.store.instance_id, operation_id=op, kind="people." + kind,
                    target=target or {}, args=args or {}, expected={"authority": self.pin})

    def command(self, envelope, session=None):
        status, _, answer = self.http("/api/command", envelope, session)
        self.assertEqual(status, 200, answer)
        self.assertEqual(answer["status"], "committed", answer)
        return answer["result"]

    def test_each_door_manages_people_with_same_records_and_one_time_setup_receipt(self):
        owner = self.signed("owner", 7)
        for session, suffix in ((None, "mac"), (owner, "people")):
            self.assertTrue(self.http("/api/bootstrap", session=session)[2]["people_admin"])
            directory = self.view("people_admin", {"limit": 1}, session)
            self.assertEqual(directory["items"][0]["id"], "alice")
            next_page = self.view("people_admin", {"cursor": directory["next_cursor"]}, session)
            self.assertTrue(next(row for row in next_page["items"] if row["id"] == "owner")["operator"])
            change_scope = {"kind": "actor", "id": "alice"}
            before = self.store.view("alice", "changes", {"scope": change_scope})["checkpoint"]
            register = self.envelope("register", "add-" + suffix, args={"name": "New Person " + suffix})
            registered = self.command(register, session)
            person = registered["person"]
            self.assertEqual(self.store.inspect_passkey_setup(urlsplit(registered["setup_url"]).fragment)["person_name"],
                             person["name"])
            retry = self.command(register, session)
            self.assertEqual(retry["person"], person)
            self.assertNotIn("setup_url", retry)
            after = self.store.view("alice", "changes", {"scope": change_scope, "cursor": before})
            self.assertEqual([row["resource_kind"] for row in after["items"] if row["resource_kind"] == "actors"], ["actors"])
            person_id = person["id"]
            target = {"person_id": person_id}
            setup = self.envelope("setup_link", "setup-" + suffix, target)
            status, headers, receipt = self.http("/api/command", setup, session)
            self.assertEqual(status, 200, receipt)
            self.assertEqual(headers["Cache-Control"], "no-store")
            url = receipt["result"]["setup_url"]
            self.assertEqual(url.split("/setup#")[0], fixtures.ORIGIN)
            facts = self.store.inspect_passkey_setup(urlsplit(url).fragment)
            self.assertEqual(facts["person_name"], person["name"])
            replay = self.command(setup, session)
            self.assertNotIn("setup_url", replay)
            self.assertEqual(replay, self.view("operation", {"operation_id": setup["operation_id"]}, session)["result"])
            self.assertEqual(self.sql("SELECT count(*) FROM person_setup_links WHERE person_id=?", (person_id,)), [(2,)])
            self.assertNotIn(url, self.sql("SELECT outcome FROM operations WHERE id=?", (setup["operation_id"],))[0][0])

            first = self.signed(person_id, 11 if suffix == "mac" else 21)
            passkeys = self.view("people_passkeys", target, session)["items"]
            self.assertEqual(len(passkeys), 1)
            key = passkeys[0]["credential_id"]
            self.assertIn("added_ms", passkeys[0])
            self.assertIn("last_used_ms", passkeys[0])
            self.assertNotIn("public_key", passkeys[0])
            self.assertEqual(self.view("people_sessions", target, session)["items"][0]["credential_id"], key)
            self.assertEqual(self.http("/api/bootstrap", session=first)[0], 200)
            self.assertEqual(self.command(self.envelope("sign_out_all", "out-" + suffix, target), session)["sessions_ended"], 1)
            self.assertEqual(self.http("/api/bootstrap", session=first)[0], 401)
            self.assertEqual(self.view("people_sessions", target, session)["items"], [])
            same_key = self.new_device(person_id, 12 if suffix == "mac" else 22, (person_id + "-key").encode())
            other_key = self.new_device(person_id, 13 if suffix == "mac" else 23, (person_id + "-other").encode(), add_key=True)
            revoked = self.command(self.envelope("revoke_passkey", "rev-" + suffix,
                                                dict(target, credential_id=key)), session)
            self.assertTrue(revoked["revoked"])
            self.assertEqual(revoked["sessions_ended"], 1)
            self.assertEqual(self.http("/api/bootstrap", session=same_key)[0], 401)
            self.assertEqual(self.http("/api/bootstrap", session=other_key)[0], 200)
            disabled = self.envelope("set_enabled", "off-" + suffix, target, {"enabled": False})
            enabled = self.envelope("set_enabled", "on-" + suffix, target, {"enabled": True})
            switched = self.command(disabled, session)
            self.assertFalse(switched["enabled"])
            self.assertEqual(switched["sessions_ended"], 1)
            self.assertEqual(self.http("/api/bootstrap", session=other_key)[0], 401)
            self.assertFalse(next(row for row in self.view("people_admin", session=session)["items"]
                                  if row["id"] == person_id)["enabled"])
            self.assertTrue(self.command(enabled, session)["enabled"])
            self.assertFalse(self.command(disabled, session)["enabled"], "a replay returns the recorded result")
            self.assertTrue(next(row for row in self.view("people_admin", session=session)["items"]
                                 if row["id"] == person_id)["enabled"], "a replay cannot switch the person off again")
            self.assertEqual(self.http("/api/bootstrap", session=first)[0], 401)
            self.assertEqual(self.http("/api/bootstrap", session=other_key)[0], 401)

    def test_message_length_is_personal_on_bootstrap(self):
        owner, other = self.signed("owner", 7), self.signed("alice", 8)
        self.assertEqual(self.http("/api/bootstrap", session=owner)[2]["prose"], "brief")
        change = dict(v=1, instance_id=self.store.instance_id, operation_id="prose-owner",
                      kind="person.prose_set", target={}, args={"mode": "detailed"}, expected={"authority": self.pin})
        self.assertEqual(self.command(change, owner)["prose"], "detailed")
        self.assertEqual(self.http("/api/bootstrap", session=owner)[2]["prose"], "detailed")
        self.assertEqual(self.http("/api/bootstrap", session=other)[2]["prose"], "brief")

    def test_new_people_start_in_one_dossier_without_changing_existing_preferences(self):
        field = "steady_dossier_order"
        owner = self.signed("owner", 7)
        existing = self.signed("alice", 8)
        self.sql("DELETE FROM metadata WHERE key=?", (field + ":alice",))
        enabled = {"enabled": True, "revision": 1}
        disabled = {"enabled": False, "revision": 0}
        change = dict(v=1, instance_id=self.store.instance_id, operation_id="existing-owner-one",
                      kind="dossier_order.set", target={}, args={"enabled": True},
                      expected={"authority": self.pin, "order_revision": 0})
        self.command(change, owner)

        register = self.envelope("register", "register-new-reader", args={"name": "New Reader"})
        person = self.command(register, owner)["person"]
        first = self.signed(person["id"], 9)
        self.assertEqual(self.http("/api/bootstrap", session=first)[2][field], enabled)
        self.assertEqual(self.http("/api/bootstrap", session=owner)[2][field], enabled)
        self.assertEqual(self.http("/api/bootstrap", session=existing)[2][field], disabled)

        self.command(dict(change, operation_id="new-reader-chooses-feed", args={"enabled": False},
                          expected={"authority": self.pin, "order_revision": 1}), first)
        self.assertEqual(self.command(register, owner)["person"], person)
        self.assertEqual(self.http("/api/bootstrap", session=first)[2][field],
                         {"enabled": False, "revision": 2})

    def test_add_is_atomic_and_names_are_unique_among_people(self):
        self.local.people_listener = None
        request = self.envelope("register", "no-people-origin", args={"name": "Never"})
        result = self.http("/api/command", request)[2]
        self.assertEqual(result["error"]["code"], "PASSKEY_ORIGIN_REQUIRED")
        self.assertEqual(self.sql("SELECT id FROM actors WHERE name='Never'"), [])
        self.local.people_listener = self.people
        duplicate = self.envelope("register", "duplicate-person", args={"name": " fixture alice "})
        self.assertEqual(self.http("/api/command", duplicate)[2]["error"]["code"], "PERSON_NAME_EXISTS")

    def test_receipt_counts_sessions_the_action_ended(self):
        self.signed("alice", 4)
        now = int(time.time() * 1000)
        self.new_device("alice", 5, b"alice-key", created=now - 10_000, expires=now - 5_000)
        self.new_device("alice", 6, b"alice-key", created=now - SESSION_MAX_IDLE - 1000)
        target = {"person_id": "alice"}
        self.assertEqual(len(self.view("people_sessions", target)["items"]), 1)
        receipt = self.command(self.envelope("sign_out_all", "out-with-expired", target))
        self.assertEqual(receipt["sessions_ended"], 1)
        self.assertCountEqual(self.sql("SELECT end_reason FROM person_sessions WHERE person_id='alice'"),
                              [("signed-out",), ("expired",), ("idle-expired",)])

    def test_operator_can_end_current_people_session_and_read_receipt(self):
        session = self.signed("owner", 7)
        receipt = self.command(self.envelope("sign_out_all", "operator-out", {"person_id": "owner"}), session)
        self.assertEqual(receipt["sessions_ended"], 1)
        self.assertEqual(self.http("/api/bootstrap", session=session)[0], 401)
        self.assertTrue(self.http("/api/bootstrap")[2]["people_admin"])

    def test_other_verified_people_and_unscoped_local_actors_are_refused(self):
        alice = self.signed("alice", 10)
        self.assertNotIn("people_admin", self.http("/api/bootstrap", session=alice)[2])
        target = {"person_id": "alice"}
        for name, args in (("people_admin", {}), ("people_passkeys", target), ("people_sessions", target)):
            self.assertEqual(self.view(name, args, alice)["error"]["code"], "FORBIDDEN")
            self.assertEqual(self.store.view("owner", name, args)["error"]["code"], "FORBIDDEN")
        attempts = (
            self.envelope("register", "denied-add", args={"name": "Forbidden"}),
            self.envelope("setup_link", "denied-setup", target),
            self.envelope("revoke_passkey", "denied-revoke", dict(target, credential_id=encoded(b"alice-key"))),
            self.envelope("sign_out_all", "denied-out", target),
            self.envelope("set_enabled", "denied-off", target, {"enabled": False}),
        )
        for request in attempts:
            status, _, receipt = self.http("/api/command", request, alice)
            self.assertEqual(status, 200, receipt)
            self.assertEqual((receipt["status"], receipt["recorded"], receipt["error"]["code"]),
                             ("rejected", False, "FORBIDDEN"))
            self.assertEqual(self.store.command("owner", request)["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.http("/api/view", {"name": "people_admin", "args": {}}, {})[0], 401)
        self.assertEqual(self.sql("SELECT id FROM operations WHERE id LIKE 'denied-%'"), [])
        self.assertEqual(self.http("/api/bootstrap", session=alice)[0], 200)

    def test_session_ended_after_http_authentication_refuses_operator_write(self):
        owner = self.signed("owner", 8)
        scope = type(self.store)._scope_people_operator

        def end_then_scope(store, *args):
            self.store.sign_out_person(owner["cookie"])
            return scope(store, *args)

        with patch.object(type(self.store), "_scope_people_operator", end_then_scope):
            status, _, answer = self.http("/api/command", self.envelope("register", "stale-owner",
                                                                       args={"name": "Never"}), owner)
        self.assertEqual((status, answer["error"]["code"]), (401, "PERSON_SESSION_REQUIRED"))
        self.assertEqual(self.sql("SELECT id FROM actors WHERE name='Never'"), [])
        self.assertEqual(self.sql("SELECT id FROM operations WHERE id='stale-owner'"), [])
