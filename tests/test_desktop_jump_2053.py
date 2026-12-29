from __future__ import annotations

import json
import sqlite3
import time
from unittest.mock import patch

import test_stacks
from reader_fixture import ReaderCase


class DesktopJump(ReaderCase):
    post, star = test_stacks.StackCase.post, test_stacks.StackCase.star
    act, name = test_stacks.StackCase.act, test_stacks.StackCase.name

    def today(self, actor="owner", **args):
        answer = self.store.view(actor, "jump_today", {"time_zone": "America/Los_Angeles", **args})
        self.assertNotIn("error", answer, answer)
        return answer

    def test_direct_replies_multiple_peers_and_stars_use_visible_canonical_root(self):
        start = self.post("Opening", actor="owner", addressees=["agent-a", "agent-b"], intent="tell")
        self.committed(self.name(start, "Budget"))
        reply = self.post("Reply to owner", reply_to=start, addressees=["owner"], intent="tell")
        self.post("Public discussion between agents", actor="agent-b", addressees=["agent-a"], intent="tell")
        self.committed(self.star(start))
        self.committed(self.star(reply))
        for _ in range(2):
            first = self.today(limit=1)
            second = self.today(cursor=first["next_cursor"], limit=1)
            self.assertIsNone(second["next_cursor"])
            inbound, outbound = first["items"][0], second["items"][0]
            self.assertEqual((inbound["message_id"], inbound["direction"]), (reply, "received"))
            self.assertEqual([a["id"] for a in inbound["agents"]], ["agent-a"])
            self.assertEqual((outbound["message_id"], outbound["direction"]), (start, "sent"))
            self.assertEqual({a["id"] for a in outbound["agents"]}, {"agent-a", "agent-b"})
            self.assertEqual(inbound["dossier_title"], "Budget")
            self.assertEqual(inbound["dossier_id"], start)
            self.assertIn("Reply to owner", inbound["words"])
            stars = self.store.view("owner", "stars", {"jump": True})["items"]
            self.assertEqual([(r["message_id"], r["dossier_title"]) for r in stars],
                             [(reply, "Budget"), (start, "Budget")])
            self.assertNotIn("dossier_title", self.store.view("owner", "stars", {})["items"][0])
            self.assertEqual(self.store.view("other-reader", "stars", {"jump": True})["items"], [])

    def test_private_public_addressed_and_unreadable_are_disjoint(self):
        root = self.post("Public root", actor="agent-b")
        secret = self.post("Private sum", actor="owner", addressees=["agent-a"], whisper=True, reply_to=root)
        back = self.post("Private answer", actor="agent-a", addressees=["owner"], whisper=True, reply_to=secret)
        self.post("Elsewhere", actor="agent-b", addressees=["agent-a"], intent="tell")
        for _ in range(2):
            page = self.today()
            self.assertEqual([m["message_id"] for m in page["items"]], [back, secret])
            self.assertEqual([[a["id"] for a in m["agents"]] for m in page["items"]], [["agent-a"], ["agent-a"]])
            self.assertEqual(self.today("other-reader")["items"], [])
            self.assertNotIn("Private", json.dumps(self.today("agent-b")))
            self.assertNotIn(secret, json.dumps(self.today("agent-b")))

    def test_current_words_and_direct_reply_without_a_named_recipient(self):
        root = self.post("Earlier text", actor="owner", addressees=["agent-a"], intent="tell")
        self.committed(self.command("message.edit", {"body": "Long " * 260 + "Surprise"},
                                    target={"message_id": root}, expected={"message_revision": 1}))
        reply = self.post("Acknowledged", reply_to=root)
        for _ in range(2):
            inbound, outbound = self.today(search="SURPRISE")["items"]
            self.assertEqual(inbound["message_id"], reply)
            self.assertFalse(inbound["matches"])
            self.assertTrue(outbound["truncated"])
            self.assertEqual(len(outbound["words"]), 1024)
            self.assertTrue(outbound["matches"])
            self.assertFalse(self.today(search="Earlier")["items"][1]["matches"])
            self.assertNotIn("Earlier text", str(self.today()))

    def test_edit_asks_join_original_recipients_before_paging(self):
        parent = self.post("From B", actor="agent-b")
        addressed = self.post("Initial", actor="owner", addressees=["agent-a"], intent="tell")
        direct = self.post("Response", actor="owner", reply_to=parent)
        unaddressed = self.post("Note", actor="owner")
        for mid in (addressed, direct, unaddressed):
            self.committed(self.command("message.edit", {"body": "Check @agent-b", "asks": ["agent-b"]},
                                        target={"message_id": mid}, expected={"message_revision": 1}))
        for _ in range(2):
            cursor = {}
            for expected, agents in [(unaddressed, ["agent-b"]), (direct, ["agent-b"]),
                                     (addressed, ["agent-a", "agent-b"])]:
                page = self.today(limit=1, **cursor)
                row, = page["items"]
                self.assertEqual(row["message_id"], expected)
                self.assertEqual(sorted(a["id"] for a in row["agents"]), agents)
                self.assertIn("Check @agent-b", row["words"])
                cursor = {"cursor": page["next_cursor"]}
            self.assertIsNone(cursor["cursor"])

    def test_no_stale_star_or_words_after_losing_access(self):
        root = self.post("Revoked", addressees=["agent-b"], intent="tell")
        self.committed(self.star(root, actor="agent-b"))
        self.assertEqual(self.today("agent-b")["items"][0]["message_id"], root)
        self.assertEqual(self.store.view("agent-b", "stars", {"jump": True})["items"][0]["message_id"], root)
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "agent-b", "present": False},
                                    target={"workspace_id": "w1"}, expected={"workspace_revision": version}))
        for _ in range(2):
            self.assertEqual(self.today("agent-b", search="Revoked")["items"], [])
            self.assertEqual(self.store.view("agent-b", "stars", {"jump": True})["items"], [])

    def test_removed_messages_and_malformed_scopes(self):
        item = self.post("Withdraw me", actor="owner", addressees=["agent-a"], intent="tell")
        self.committed(self.command("message.unsend", target={"message_id": item}))
        self.assertEqual(self.today()["items"], [])
        for args in ({}, {"time_zone": "made/up"}, {"time_zone": "UTC", "cursor": [True, 2]},
                     {"time_zone": "UTC", "actor": "agent-a"}, {"time_zone": "UTC", "limit": 0}):
            self.assertEqual(self.store.view("owner", "jump_today", args)["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.store.view("owner", "stars", {"jump": "yes"})["error"]["code"], "INVALID_ARGUMENT")

    def test_day_starts_at_local_midnight_and_long_history_uses_the_date_index(self):
        # 2026-03-08 in Los Angeles starts at 08 UTC and ends at 07 UTC.
        from datetime import datetime, timezone
        start = int(datetime(2026, 3, 8, 8, tzinfo=timezone.utc).timestamp() * 1000)
        end = start + 23 * 3600 * 1000
        wanted = []
        for sent in (start - 1, start, end - 1, end):
            with patch("aim_next.conversation._now_ms", return_value=sent), patch("aim_next.delivery._now_ms", return_value=sent):
                item = self.post("Clock", actor="owner", addressees=["agent-a"], intent="tell")
            if start <= sent < end:
                wanted.insert(0, item)

        self.committed(self.command("message.edit", {"body": "Clock @agent-b", "asks": ["agent-b"]},
                                    target={"message_id": wanted[0]}, expected={"message_revision": 1}))
        from aim_next import desktop_jump
        def measured():
            steps = []
            from aim_next import store
            connect = store._read_connect
            def counted(*args, **kwargs):
                db, runtime = connect(*args, **kwargs)
                db.set_progress_handler(lambda: steps.append(1), 100)
                return db, runtime
            began = time.monotonic()
            with patch.object(store, "_read_connect", counted), patch.object(desktop_jump, "_now_ms", return_value=end - 1):
                self.assertEqual([m["message_id"] for m in self.today()["items"]], wanted)
            return len(steps), time.monotonic() - began

        before = measured()
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO operations(actor_id,id,fingerprint,kind,outcome,recorded_ms) "
                           "VALUES ('owner',?,'old','message.post','{}',?)",
                           [(f"jump-old-op-{i}", start - 5000) for i in range(12000)])
            db.executemany("INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id,sent_ms) "
                           "VALUES (?,'t1','owner','Old','[]','[]','[\"agent-a\"]',?,?)",
                           [(f"old-{i}", f"jump-old-op-{i}", start - 5000) for i in range(12000)])
            db.execute("INSERT INTO message_addressees SELECT topic_id,'agent-a',seq FROM messages "
                       "WHERE id LIKE 'old-%'")
        after = measured()
        print("jump_today before and after 12000 older posts (100 VM steps, seconds)", before, after)
        self.assertGreater(before[0], 0)
        self.assertLessEqual(after[0], before[0] + 20)

    def test_public_parent_and_named_contacts_are_each_counted_once(self):
        self.participation("other-reader", True)
        root = self.post("Opening", actor="agent-a")
        cases = [(["agent-b"], ["agent-a", "agent-b"]),
                 (["other-reader"], ["agent-a"]),
                 (["agent-a", "agent-b"], ["agent-a", "agent-b"])]
        expected = {}
        for i, (names, peers) in enumerate(cases):
            mid = self.post("Following up %d" % i, actor="owner", reply_to=root,
                            addressees=names, intent="tell")
            expected[mid] = peers
        for _ in range(2):
            actual = {row["message_id"]: sorted(a["id"] for a in row["agents"])
                      for row in self.today()["items"] if row["direction"] == "sent"}
            self.assertEqual(actual, expected)
