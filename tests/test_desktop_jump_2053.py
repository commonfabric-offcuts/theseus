from __future__ import annotations

import json
import sqlite3
import time
from unittest.mock import patch

import test_media
import test_stacks
from reader_fixture import ReaderCase


class DesktopJump(ReaderCase):
    post, star = test_stacks.StackCase.post, test_stacks.StackCase.star
    act, name = test_stacks.StackCase.act, test_stacks.StackCase.name
    begin, publish, ready = test_media.MediaCase.begin, test_media.MediaCase.publish, test_media.MediaCase.ready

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
            self.assertEqual([r["message_id"] for r in self.recent("agent-b") if r["direction"] == "received"],
                             [unaddressed, direct, addressed])
            self.assertEqual([r["name_count"] for r in self.recent() if r["direction"] == "sent"], [1, 1, 2])

    def test_no_stale_star_or_words_after_losing_access(self):
        root = self.post("Revoked", addressees=["agent-b"], intent="tell")
        self.committed(self.star(root, actor="agent-b"))
        self.assertEqual(self.today("agent-b")["items"][0]["message_id"], root)
        self.assertIn(root, [m["message_id"] for m in self.recent("agent-b")])
        self.assertEqual(self.store.view("agent-b", "stars", {"jump": True})["items"][0]["message_id"], root)
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "agent-b", "present": False},
                                    target={"workspace_id": "w1"}, expected={"workspace_revision": version}))
        for _ in range(2):
            self.assertEqual(self.today("agent-b", search="Revoked")["items"], [])
            self.assertEqual(self.recent("agent-b"), [])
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

    def recent(self, actor="owner"):
        answer = self.today(actor, recent=True)
        self.assertIsNone(answer["next_cursor"])
        self.assertLessEqual(len(answer["items"]), 6)
        return answer["items"]

    def test_new_read_after_leaving_topic_keeps_readable_replies_and_excludes_other_whispers(self):
        self.participation("other-reader", True)
        parent = self.post("Public original", actor="owner")
        self.participation("owner", False)  # Still the workspace owner, no longer subscribed.
        answer = self.post("Readable reply", actor="other-reader", reply_to=parent)
        self.assertFalse(self.sql("SELECT 1 FROM deliveries WHERE message_id=? AND recipient_id='owner'", (answer,)))
        hidden = self.post("Only for A", actor="other-reader", reply_to=parent, whisper=True, addressees=["agent-a"])
        self.assertEqual([row["message_id"] for row in self.recent() if row["direction"] == "received"], [answer])
        self.assertEqual(self.today()["items"], [])
        self.assertNotIn(hidden, str(self.recent()))
        self.assertIn(hidden, [row["message_id"] for row in self.recent("other-reader")])
        self.participation("other-reader", False)  # No independent grant remains.
        self.assertEqual(self.recent("other-reader"), [])

    def test_retracted_non_root_parent_drops_only_the_reply_that_needed_it(self):
        self.participation("other-reader", True)
        root = self.post("Original", actor="other-reader")
        parent = self.post("Earlier public reply", actor="owner", reply_to=root)
        for i in range(3):
            self.post(f"Newer send {i}", actor="owner")
        older, newer = [self.post(f"Message {i}", actor="other-reader", addressees=["owner"], intent="tell")
                        for i in range(2)]
        indirect = self.post("Reply only", reply_to=parent)
        direct = self.post("Also addressed", reply_to=parent, addressees=["owner"], intent="tell")
        rows = self.recent()
        self.assertNotIn(parent, [row["message_id"] for row in rows])
        received = [row for row in rows if row["direction"] == "received"]
        self.assertEqual([m["message_id"] for m in received], [direct, indirect, newer])
        self.assertEqual([m["message_id"] for m in self.today()["items"]], [direct, indirect])
        self.committed(self.command("message.retract", target={"message_id": parent}))
        after = [row for row in self.recent() if row["direction"] == "received"]
        self.assertEqual([m["message_id"] for m in after], [direct, newer, older])
        self.assertEqual([m["message_id"] for m in self.today()["items"]], [direct])

    def test_stand_in_delivery_alone_does_not_make_a_direct_exchange(self):
        self.committed(self.command("outcome.unfollow_set", {"unfollowed": True, "stand_in": "agent-b"},
                                    {"workspace_id": "w1"}, {"unfollow_revision": 0}))
        addressed = self.post("To owner", actor="agent-a", addressees=["owner"], intent="tell")
        self.assertTrue(self.sql("SELECT 1 FROM deliveries WHERE message_id=? AND recipient_id='agent-b'", (addressed,)))
        self.assertNotIn(addressed, [row["message_id"] for row in self.recent("agent-b")])
        self.assertIn(addressed, [row["message_id"] for row in self.recent()])

    def test_recent_person_and_topic_posts_do_not_join_the_agent_counts(self):
        self.participation("other-reader", True)
        old = self.post("For everyone", actor="owner")
        named = self.post("Private plans", actor="owner", addressees=["other-reader"], intent="tell")
        reply = self.post("Reply without naming anyone", actor="other-reader", reply_to=old)
        both = self.post("Reply and address", actor="other-reader", reply_to=named,
                         addressees=["owner"], intent="tell")
        whisper = self.post("For you", actor="other-reader", addressees=["owner"], whisper=True)
        self.post("General news", actor="other-reader")
        self.post("Elsewhere", actor="other-reader", addressees=["agent-a"], whisper=True)
        self.assertEqual(self.today()["items"], [])
        rows = self.recent()
        self.assertEqual([r["message_id"] for r in rows if r["direction"] == "received"], [whisper, both, reply])
        by_id = {r["message_id"]: r for r in rows}
        self.assertEqual(by_id[old]["names"], [])
        self.assertEqual(by_id[named]["names"], ["Other fixture reader"])
        self.assertEqual(by_id[reply]["names"], ["Other fixture reader"])
        self.assertNotIn("Elsewhere", str(rows))
        self.assertNotIn(whisper, str(self.recent("agent-a")))
        self.participation("other-reader", False)
        self.assertEqual(self.recent("other-reader"), [])

    def test_recent_crosses_midnight_independently_and_excludes_unavailable_before_limiting(self):
        outgoing, incoming = [], []
        for i in range(4):
            outgoing.append(self.post(f"Out {i}", actor="owner", addressees=["agent-a"], intent="tell"))
            incoming.append(self.post(f"Back {i}", reply_to=outgoing[-1], addressees=["owner"], intent="tell"))
        gone = self.post("Gone", actor="owner", addressees=["agent-a"], intent="tell")
        self.committed(self.command("message.unsend", target={"message_id": gone}))
        self.committed(self.command("message.edit_open", {"holder": "desk"}, {"message_id": outgoing[-1]}))
        with patch("aim_next.desktop_jump._now_ms", return_value=int(time.time() * 1000) + 3 * 86400000):
            self.assertEqual(self.today()["items"], [])
            rows = self.recent()
            self.assertEqual([r["message_id"] for r in rows if r["direction"] == "received"], incoming[3:0:-1])
            self.assertEqual([r["message_id"] for r in rows if r["direction"] == "sent"], outgoing[3:0:-1])
            agent = self.recent("agent-a")
            self.assertEqual([r["message_id"] for r in agent if r["direction"] == "received"], outgoing[2::-1])
            self.assertNotIn(gone, str(agent))
            self.assertNotIn("Out 3", str(agent))
        for invalid in [dict(recent=1), dict(recent=True, cursor=[1, 2]), dict(recent=True, search="a")]:
            answer = self.store.view("owner", "jump_today", {"time_zone": "UTC", **invalid})
            self.assertEqual(answer["error"]["code"], "INVALID_ARGUMENT")

    def test_recent_refill_rechecks_visibility_below_the_opening_sequence(self):
        out = [self.post(f"Sent {i}", actor="owner") for i in range(4)]
        self.participation("other-reader", True)
        incoming = [self.post(f"In {i}", actor="other-reader", addressees=["owner"], intent="tell") for i in range(4)]
        ceiling = max(row["seq"] for row in self.recent())
        self.post("Later direct", addressees=["owner"], intent="tell")
        self.post("Later reply", reply_to=out[0])
        self.post("Later post", actor="owner")
        self.committed(self.command("message.unsend", target={"message_id": out[2]}))
        self.committed(self.command("message.retract", actor="other-reader", target={"message_id": incoming[2]}))
        self.committed(self.command("message.edit", {"body": "Changed"}, target={"message_id": out[3]},
                                    expected={"message_revision": 1}))
        page = self.today(recent=True, through_seq=ceiling)["items"]
        self.assertEqual([m["message_id"] for m in page],
                         [incoming[3], incoming[1], incoming[0], out[3], out[1], out[0]])
        self.assertEqual(page[3]["words"], "Changed")
        self.assertEqual(self.today(recent=True, through_seq=0)["items"], [])
        self.assertEqual(self.recent()[0]["words"], "Later post")
        for args in ({"through_seq": 1}, *({"recent": True, "through_seq": v} for v in (-1, True, 2**63, "2"))):
            answer = self.store.view("owner", "jump_today", {"time_zone": "UTC", **args})
            self.assertEqual(answer["error"]["code"], "INVALID_ARGUMENT")

    def test_recent_own_unaddressed_reply_and_removed_filename(self):
        root = self.post("Station map", actor="owner")
        note = self.post("No names in this reply", actor="owner", reply_to=root)
        self.ready()
        picture = self.post("", actor="owner", reply_to=root, attachments=[{"id": "media-one"}])
        for _ in range(2):
            sent = [r for r in self.recent() if r["direction"] == "sent"]
            self.assertEqual([r["message_id"] for r in sent], [picture, note, root])
            self.assertTrue(all(not r["names"] and r["name_count"] == 0 for r in sent))
            self.assertEqual(sent[0]["filename"], "fixture.txt")
            self.assertEqual(sent[1]["dossier_id"], root)
            self.assertEqual(self.today()["items"], [])
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO attachment_removals VALUES ('media-one', 'owner', 1234, 'remove-one')")
        self.assertIsNone(self.recent()[0]["filename"])
        self.assertNotIn("fixture.txt", str(self.recent()))

    def test_recent_wordless_file_and_latest_words(self):
        self.ready()
        file = self.post("", actor="owner", attachments=[{"id": "media-one"}])
        first = self.recent()[0]
        self.assertEqual((first["message_id"], first["filename"]), (file, "fixture.txt"))
        self.committed(self.command("message.edit", {"body": "Read this"}, target={"message_id": file},
                                    expected={"message_revision": 1}))
        row = self.recent()[0]
        self.assertEqual(row["words"], "Read this")
        self.assertIsNone(row["filename"])

    def test_recent_seeks_a_sparse_reader_and_checks_replies_to_old_writing(self):
        from aim_next import store
        self.participation("other-reader", True)
        only = self.post("Only note", actor="other-reader")
        first = self.post("First question", actor="owner")
        connect = store._read_connect

        def measured(actor):
            steps = []
            def counted(*args, **kwargs):
                db, runtime = connect(*args, **kwargs)
                db.set_progress_handler(lambda: steps.append(1), 100)
                return db, runtime
            start = time.monotonic()
            with patch.object(store, "_read_connect", counted):
                result = self.recent(actor)
            return result, len(steps), time.monotonic() - start

        before = measured("other-reader")
        now = int(time.time() * 1000)
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO operations(actor_id,id,fingerprint,kind,outcome,recorded_ms) "
                           "VALUES ('owner',?,'synthetic','message.post','{}',?)",
                           ((f"jump-load-{i}", now) for i in range(30000)))
            db.executemany("INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id,sent_ms) "
                           "VALUES (?,'t1','owner','Other work','[]','[]','[\"agent-a\"]',?,?)",
                           ((f"load-{i}", f"jump-load-{i}", now) for i in range(30000)))
            db.execute("INSERT INTO message_addressees SELECT topic_id,'agent-a',seq FROM messages WHERE id LIKE 'load-%'")
        sparse = measured("other-reader")
        self.assertEqual([r["message_id"] for r in sparse[0]], [only])
        self.assertEqual(before[0], sparse[0])
        self.assertGreater(before[1], 0)
        self.assertLessEqual(sparse[1], before[1] + 30, (before[1:], sparse[1:]))
        self.assertLess(sparse[1], 500)
        late = self.post("Returning to the first question", reply_to=first)
        busy = measured("owner")
        self.assertIn(late, [r["message_id"] for r in busy[0]])
        print("Cmd-K recent (100 VM steps, seconds), sparse before/after and prolific reader",
              before[1:], sparse[1:], busy[1:])
