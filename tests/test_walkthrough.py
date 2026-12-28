"""The ordinary check never opens the rehearsal seed or requires a browser."""
from __future__ import annotations

from collections import Counter
from contextlib import closing
from hashlib import sha256
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import secrets
import sqlite3
import time
from threading import Thread
import unittest
from unittest.mock import patch

from aim_next import piece_clock, read_connections, request_trace, store
from aim_next.server import create_server
from tools import walkthrough as walk, walkthrough_metrics as metrics
from tools.walkthrough_fixture import catalog
from tools.walkthrough_history import project
from tools.walkthrough_report import comparison, markdown


class WalkthroughTest(unittest.TestCase):
    def test_synthetic_request_and_cleanup_even_on_failure(self):
        cap = request_trace.MAX_BYTES
        setting = os.environ.get(request_trace.SETTING)
        original = request_trace.Connection
        connectors = store._read_connect, store._connect
        with self.assertRaisesRegex(RuntimeError, "exercise cleanup"):
            with walk.fixture() as (path, factory, plan, _):
                for key in ("home", "away", "filed"):
                    self.assertRegex(plan[key], r"^t-[0-9a-f]{32}$")
                token = secrets.token_urlsafe(32)
                web = Path(__file__).resolve().parents[1] / "web"
                with create_server(factory, plan["instance"], plan["actor"], web, token=token) as http:
                    with walk.capture(http, path) as rows:
                        # Exercise a warm checkout without warming the actual HTTP server.
                        with closing(read_connections.Pool()) as pool, pool.serving():
                            factory()
                            with patch.object(pool, "checkout", wraps=pool.checkout) as checkout:
                                opening = Counter()
                                token_slot = metrics._current.set(opening)
                                try:
                                    factory()
                                finally:
                                    metrics._current.reset(token_slot)
                                checkout.assert_not_called()
                                self.assertIsNone(request_trace.configuration.get())
                                factory()
                                checkout.assert_called_once()
                        self.assertGreater(opening["queries"], 1)
                        self.assertGreater(opening["sql_cpu"], 0)
                        thread = Thread(target=http.serve_forever, args=(0.01,))
                        thread.start()
                        try:
                            client = HTTPConnection(*http.server_address, timeout=5)
                            client.request("POST", "/api/view?request=fixture", json.dumps({"name": "topic_messages",
                                           "args": {"topic_id": plan["home"], "limit": 10}}),
                                           {"Content-Type": "application/json", "Authorization": "Bearer " + token,
                                            "X-Replay-Request": "17", "Origin": http.origin})
                            with client.getresponse() as response:
                                self.assertEqual(response.status, 200)
                            client.close()
                        finally:
                            http.shutdown()
                            thread.join()
                        row = rows[17]
                        self.assertEqual(row["name"], "topic_messages")
                        self.assertGreater(row["response_bytes"], 0)
                        self.assertGreater(row["sql_count"], 1)
                        self.assertGreater(row["sqlite_ms"], 0)
                        self.assertGreater(row["sqlite_cpu_ms"], 0)
                        self.assertGreater(row["python_cpu_ms"], 0)
                        for secret in (token, plan["home"], plan["actor"], plan["card"], *plan["options"]):
                            self.assertNotIn(secret, json.dumps(rows))
                        self.assertGreater(request_trace.MAX_BYTES, cap)
                        raise RuntimeError("exercise cleanup")
        self.assertEqual(cap, request_trace.MAX_BYTES)
        self.assertIs(original, request_trace.Connection)
        self.assertEqual(connectors, (store._read_connect, store._connect))
        self.assertEqual(setting, os.environ.get(request_trace.SETTING))
        self.assertFalse(path.parent.exists())

    def test_reader_catalog_excludes_third_party_whispers_and_unsent(self):
        with closing(sqlite3.connect(":memory:")) as db:
            db.executescript("""
                CREATE TABLE actors(id, kind, enabled);
                CREATE TABLE workspaces(id, owner_id);
                CREATE TABLE topics(id, workspace_id, archived, state, kind, replaced_by);
                CREATE TABLE messages(id, topic_id, author_id, private_to);
                CREATE TABLE message_removals(message_id, kind);
                CREATE TABLE pipeline_item_sources(message_id);
                CREATE TABLE folder_entries(topic_id, folder_id, alias);
                CREATE TABLE pipeline_done_topics(topic_id);
                INSERT INTO actors VALUES('reader','human',1);
                INSERT INTO workspaces VALUES('room','reader');
                INSERT INTO topics VALUES('t','room',0,'active','topic',NULL);
                INSERT INTO messages VALUES('open','t','a',NULL), ('to-reader','t','b','reader'),
                    ('invisible','t','a','b'), ('gone','t','reader',NULL);
                INSERT INTO message_removals VALUES('gone','unsent');
                INSERT INTO pipeline_item_sources VALUES('invisible'), ('gone');
            """)
            self.assertEqual(catalog(db), ("reader", [("t", 2, 0, 0)]))

    def test_projection_keeps_open_history_and_source(self):
        def stored_queue(connection):
            row = connection.execute("SELECT value FROM metadata WHERE key=?", (piece_clock.DUE,)).fetchone()
            self.assertIsNotNone(row)
            return json.loads(row[0])

        with walk.fixture() as (path, factory, plan, _):
            store = factory()
            actor, target = plan["actor"], {"topic_id": plan["filed"]}
            pin = {k: store.binding[k] for k in ("authority_id", "authority_epoch")}
            revision = store.view(actor, "topic", target)["topic"]["version"]
            receipt = store.command(actor, dict(v=1, instance_id=plan["instance"], kind="topic.update",
                                    operation_id="finish", args={"state": "done"}, target=target,
                                    expected=dict(authority=pin, topic_revision=revision)))
            self.assertEqual(receipt["status"], "committed")
            self.assertEqual(store.view(actor, "topic", target)["topic"]["state"], "done")
            with closing(sqlite3.connect(path)) as db:
                source = db.execute("SELECT id FROM messages WHERE topic_id=? LIMIT 1", (plan["filed"],)).fetchone()[0]
                db.execute("UPDATE topics SET source_message_id=? WHERE id=?", (source, plan["home"]))
                db.execute("UPDATE topics SET source_message_id=? WHERE id=?", (plan["card"], plan["away"]))
                db.execute("INSERT INTO pipelines VALUES('walkthrough-room',1,'Plan','item','items',0,0,'{}',1)")
                queue = [dict(piece_id=name, due_ms=i) for i, name in enumerate(("filed", "home"))]
                piece_clock.put(db, piece_clock.DUE, queue)
                for name in ("filed", "home"):
                    db.execute("INSERT INTO pipeline_pieces(id,workspace_id,kind,topic_id,version) "
                               "VALUES(?,'walkthrough-room','piece',?,1)", (name, plan[name]))
                    db.execute("INSERT INTO memory_notebooks VALUES ('topic',?,1)", (plan[name],))
                    db.execute("INSERT INTO memory_items(id,scope_kind,scope_id,creator_id,current_revision) "
                               "VALUES(?,'topic',?,?,1)", (name, plan[name], actor))
                    db.execute("INSERT INTO memory_revisions(item_id,revision,author_id,operation_id,title,body,attachments,refs) "
                               "VALUES(?,1,?,?,'Page','Sample','[]','[]')", (name, actor, name))
                db.execute("INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version) "
                           "VALUES('topic_knowledge',?,'topic_knowledge',?,1)", (plan["filed"], plan["filed"]))
                db.commit()
            other, count = project(path)
            self.assertGreater(count, 0)
            with closing(sqlite3.connect(other)) as db:
                self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
                self.assertEqual(db.execute("SELECT source_message_id FROM topics WHERE id=?",
                                            (plan["home"],)).fetchone(), (None,))
                self.assertEqual(db.execute("SELECT source_message_id FROM topics WHERE id=?",
                                            (plan["away"],)).fetchone(), (plan["card"],))
                self.assertEqual(stored_queue(db), queue[1:])
                self.assertEqual(db.execute("SELECT scope_id FROM memory_notebooks").fetchall(), [(plan["home"],)])
                self.assertEqual(db.execute("SELECT id FROM memory_items").fetchall(), [("home",)])
                self.assertEqual(db.execute("SELECT item_id FROM memory_revisions").fetchall(), [("home",)])
                self.assertEqual(db.execute("SELECT count(*) FROM topics WHERE id=?", (plan["filed"],)).fetchone(), (0,))
                self.assertEqual(db.execute("SELECT count(*) FROM messages WHERE topic_id=?", (plan["home"],)).fetchone(), (5,))
                for table in ("submissions", "drafts"):
                    self.assertIsNone(db.execute(f"SELECT 1 FROM {table} WHERE topic_id=?", (plan["filed"],)).fetchone())
                self.assertIsNone(db.execute("SELECT 1 FROM changes WHERE scope_kind IN ('topic','topic_knowledge') AND scope_id=?",
                                             (plan["filed"],)).fetchone())
                self.assertGreater(db.execute("SELECT count(*) FROM sqlite_schema WHERE type='trigger'").fetchone()[0], 0)
            self.assertEqual(store.view(actor, "topic", target)["topic"]["state"], "done")
            with closing(sqlite3.connect(path)) as original:
                self.assertEqual(stored_queue(original), queue)
                self.assertEqual(original.execute("SELECT source_message_id FROM topics WHERE id=?",
                                                  (plan["home"],)).fetchone(), (source,))
            with self.assertRaises(FileExistsError):
                project(path)
        self.assertFalse(other.exists())

    def test_background_writes_and_isolation(self):
        with walk.fixture() as (path, factory, plan, _):
            with walk.traffic(factory, True) as counts:
                time.sleep(0.6)
            self.assertGreaterEqual(counts["write_count"], 2)
            self.assertTrue(path.exists())
            self.assertEqual(len(factory().view(plan["actor"], "topic_messages",
                                              {"topic_id": plan["home"]})["items"]), 5)
        self.assertFalse(path.exists())

    def test_comparison_ranks_and_rejects_mismatched_samples(self):
        before = dict(server_cpu_ms=350, moves=[dict(move=n, frame="immediate_draw", first_frame_ms=16,
                      first_card_ms=100, settled_ms=390, sample_ms=121) for n in walk.MOVES], requests=[])
        after = json.loads(json.dumps(before))
        after["requests"].append(dict(move="fold", kind="command", name="stack.level", elapsed_ms=12,
                                 response_bytes=25, sql_count=6, admission_ms=1, sqlite_ms=5, sqlite_cpu_ms=2,
                                 python_cpu_ms=3, failed_count=1, server_busy_count=1, secret="confidential"))
        after["moves"][walk.MOVES.index("fold")]["first_card_ms"] += 5
        single = comparison(before)
        self.assertIn("Baseline timings", markdown(single))
        self.assertNotIn("→", markdown(single))
        result = comparison(before, after)
        self.assertEqual(result["ranked_moves"][0]["delta_ms"], 5)
        self.assertIn("stack.level", markdown(result))
        ranked = result["ranked_moves"][0]["after"]["ranked"][0]
        self.assertEqual(ranked["python_cpu_ms"], 3)
        self.assertEqual(ranked["server_busy_count"], 1)
        self.assertIn("| Failed |", markdown(result))
        self.assertNotIn("confidential", json.dumps(result))
        after["moves"].pop()
        with self.assertRaises(ValueError):
            comparison(before, after)

    def test_mode_and_position_checks_fail_closed(self):
        with self.assertRaises(ValueError):
            walk.run(writes=True, pruned=True)
        with self.assertRaises(ValueError):
            walk.run(pruned=True)
        before = dict(server_cpu_ms=10, moves=[dict(move=n, frame="blank", first_frame_ms=16,
                      first_card_ms=100, settled_ms=390, sample_ms=121) for n in
                      ("switch_0", "return_from_switches", *walk.MOVES)], requests=[])
        before["moves"][0].update(messages=3, linked_count=1, visible_count=2, departed_count=0)
        after = json.loads(json.dumps(before))
        before["moves"][0]["cover_first_count"] = 1
        self.assertIn("cover → message", markdown(comparison(before, after)))
        self.assertIn("message → cover", markdown(comparison(after, before)))
        for name in ("messages", "linked_count", "visible_count", "departed_count"):
            after = json.loads(json.dumps(before))
            after["moves"][0][name] += 1
            with self.assertRaises(ValueError):
                comparison(before, after)

    def test_ranking_counts_frequency_and_both_kinds(self):
        def event(kind, name, elapsed):
            return dict(kind=kind, name=name, elapsed_ms=elapsed, response_bytes=18, sql_count=5)

        table = walk.ranked([event("view", "topic", 8), event("command", "message.send", 12),
                             event("view", "topic", 7)])
        self.assertEqual([r["total_ms"] for r in table], [15, 12])
        self.assertEqual([r["count"] for r in table], [2, 1])

    def test_allowlist_and_missing_samples(self):
        moves = [dict(name=name, start=10 * i, stop=10 * i + 9, frame="blank", sample_ms=120,
                      first_frame_ms=5, first_card_ms=6, settled_ms=7, text="confidential", typing_ms=12001)
                 for i, name in enumerate(walk.MOVES)]
        start = moves[walk.MOVES.index("typing")]["start"]
        requests = [dict(seq=i, start=start+i, end=start+i+2, status=200, body="confidential") for i in (1, 2)]
        rows = {i: dict(kind="command", name="draft.save", response_bytes=10, sql_count=1) for i in (1, 2)}
        raw = dict(requests=requests, moves=moves)
        self.assertNotIn("confidential", json.dumps(walk.combine(raw, rows, [], sha256())))
        for key, bad in (("frame", "confidential"), ("name", "confidential"), ("first_frame_ms", float("nan"))):
            invalid = [dict(moves[0], **{key: bad}), *moves[1:]]
            with self.assertRaises(ValueError):
                walk.combine(dict(raw, moves=invalid), rows, [], sha256())
        with self.assertRaises(ValueError):
            walk.combine(raw, {}, [], sha256())
