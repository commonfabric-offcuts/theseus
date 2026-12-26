"""Bounded refresh of the messages already loaded by a topic reader."""
from contextlib import closing
from unittest.mock import patch

from aim_next import stacks
from aim_next.contract import LIMITS, _json
import test_stacks as fixtures


class NamedActReads(fixtures.StackCase):
    def read(self, actor="owner", **options):
        return self.store.view(actor, "message_acts", {"topic_id": "t1", **options})

    def test_one_lookup_includes_empty_replies_and_omits_another_readers_star(self):
        head = self.opening["id"]
        plain = self.post(reply_to=head)
        starred = self.post(reply_to=head)
        self.committed(self.star(starred))
        self.committed(self.star(plain, actor="agent-a"))
        self.committed(self.star(head))
        page = self.read()
        with patch.object(stacks, "current_acts", wraps=stacks.current_acts) as lookup:
            batch = self.read(message_ids=[starred, plain, "unknown"])
        lookup.assert_called_once()
        self.assertEqual(lookup.call_args.args[1:], ("owner", [starred, plain]))
        self.assertEqual(lookup.call_args.kwargs, {"page_lookup": True})
        self.assertEqual(batch, {
            "instance_id": "test-instance", "topic_id": "t1", "version": page["version"],
            "items": [next(row for row in page["items"] if row["message_id"] == starred),
                      {"message_id": plain, "seq": self.sql("SELECT seq FROM messages WHERE id=?", (plain,))[0][0],
                       "acts": stacks.EMPTY}]})

    def test_hidden_unknown_and_other_topic_ids_are_omitted_without_disclosing_acts(self):
        here = self.opening["id"]
        secret = self.post("Between us", actor="owner", addressees=["agent-a"], whisper=True)
        self.committed(self.star(secret, actor="owner"))
        source = {"kind": "new_topic", "id": "opening-two", "workspace_id": "w1"}
        self.committed(self.save_draft("second", source, "t2", "Elsewhere",
                                       opening={"workspace_id": "w1", "title": "Elsewhere", "participants": ["agent-a"]}))
        self.committed(self.prepare("second", "t2", submission="opening-two", send_op="open-two"))
        there = self.committed(self.command("topic.create_and_send", {"submission_id": "opening-two"},
                                             target={"topic_id": "t2"}, op="open-two"))["message_id"]
        excluded = [secret, "unknown", there]
        self.assertEqual(self.read("agent-b", message_ids=excluded)["items"], [])
        self.assertEqual(self.read("agent-b", message_ids=excluded + [here]), self.read("agent-b", message_ids=[here]))
        self.assertEqual([r["message_id"] for r in self.read(message_ids=excluded)["items"]], [secret])
        self.rejected(self.read("other-reader", message_ids=[here]), "FORBIDDEN")

    def test_personal_tags_and_last_removal_match_pages(self):
        root = self.opening["id"]
        for revision, applied in enumerate((True, False)):
            self.committed(self.command("stack.tag", {"name": "Shore", "applied": applied},
                                        {"message_id": root}, {"tag_revision": revision}))
            page, batch = self.read(), self.read(message_ids=[root])
            self.assertEqual(batch["version"], page["version"])
            row, = batch["items"]
            self.assertEqual(row, next(item for item in page["items"] if item["message_id"] == root))
            self.assertEqual([tag["name"] for tag in row["acts"]["tags"]], ["Shore"] if applied else [])
            self.assertNotIn("tags", self.read("agent-a", message_ids=[root])["items"][0]["acts"])

    def test_one_hundred_ids_allowed_and_all_other_modes_exclusive(self):
        ids = [self.opening["id"]] + ["unknown-%d" % n for n in range(99)]
        self.assertEqual(self.read(message_ids=ids), self.read(message_ids=ids[:1]))
        self.assertEqual(len(self.read(message_ids=ids)["items"]), 1)
        for bad in (None, ids[0], {}, [], ids + ["one-more"], [ids[0], ids[0]], [""], [None],
                    [True], [0], [[]], [{}], ["m\n"], ["x" * 201]):
            with self.subTest(ids=bad):
                self.rejected(self.read(message_ids=bad), "INVALID_ARGUMENT")
        for option, value in (("cursor", 1), ("limit", 1), ("versions", [1])):
            for forbidden in (value, None):
                with self.subTest(option=option, value=forbidden):
                    self.rejected(self.read(message_ids=ids[:1], **{option: forbidden}), "INVALID_ARGUMENT")

    def test_oversized_answer_never_silently_drops_visible_ids(self):
        ids = [self.opening["id"], self.post()]
        with patch.dict(LIMITS, summary_utf8_bytes=256):
            self.rejected(self.read(message_ids=ids), "VIEW_TOO_LARGE")


class TopicSwitchReads(fixtures.StackCase):
    def measured(self, view, ids=None, **options):
        from aim_next import store
        connect = store._connect
        queries, ticks = [], []

        def trace(*args, **kwargs):
            db, flags = connect(*args, **kwargs)
            db.set_trace_callback(queries.append)
            db.set_progress_handler(lambda: ticks.append(1), 100)
            return db, flags

        if ids is not None:
            options["message_ids"] = ids
        with patch.object(store, "_connect", trace):
            result = self.store.view("owner", view, {"topic_id": "t1", **options})
        self.assertNotIn("error", result, result)
        return result, len(queries), len(ticks) * 100

    def history(self, mid, count):
        self.sql("""WITH RECURSIVE edits(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM edits WHERE n<?)
                    INSERT INTO message_acts(message_id,topic_id,seq,kind,owner,actor_id,revision,value,at_ms)
                    SELECT m.id,m.topic_id,m.seq,'name','','agent-a',e.n,json_object('name','Edit '||e.n),e.n
                    FROM messages m CROSS JOIN edits e WHERE m.id=?""", (count, mid))
        return self.sql("SELECT max(id) FROM message_acts")[0][0]

    def test_old_root_edits_seek_only_latest_visible_revision(self):
        old, newer = self.opening["id"], self.post()
        self.committed(self.star(newer))
        latest = self.history(old, 4000)
        for view, ids in (("message_acts", [newer, old]), ("message_acts", None), ("stack_positions", [newer, old])):
            with self.subTest(view=view, ids=ids):
                answer, _, steps = self.measured(view, ids)
                row = answer["items"][1]
                fields = row["acts"] if view == "message_acts" else row["stack_position"]
                self.assertEqual(fields["name"]["text"], "Edit 4000")
                self.assertEqual(fields["name_revision"], 4000)
                self.assertEqual(fields["cover_read_seq"][0], latest)
                self.assertEqual(answer.get("version", fields.get("at", {}).get("acts")), latest)
                self.assertLess(steps, 30000, "work should not grow with obsolete revisions")

    def test_default_message_fields_seek_latest_edits_and_keep_private_stars(self):
        from aim_next import store

        off_page = self.opening["id"]
        hot, adjacent = self.post("Visible edited message"), self.post("Visible plain message")
        self.history(off_page, 6000)
        self.history(hot, 4000)
        self.committed(self.star(hot, actor="owner"))
        self.committed(self.star(adjacent, actor="agent-a"))

        with closing(store._connect(self.path)[0]) as db:
            ids = [adjacent, hot]
            expected = stacks.current_acts(db, "owner", ids, page_lookup=True)
            ticks = []
            db.set_progress_handler(lambda: ticks.append(1), 100)
            try:
                rows = stacks._current_rows(db, "owner", ids, page_lookup=False, summary=False)
            finally:
                db.set_progress_handler(None, 0)
            self.assertEqual({(row["message_id"], row["kind"], row["revision"]) for row in rows},
                             {(hot, "name", 4000), (hot, "star", 1), (hot, "cover", 1), (adjacent, "cover", 1)})
            self.assertLess(len(ticks) * 100, 5000, "the default read should skip obsolete on-page and off-page acts")
            self.assertEqual(stacks.current_acts(db, "owner", ids), expected)

        args = {"topic_id": "t1", "audience": "all", "direction": "before", "limit": 2}
        for actor, starred in (("owner", hot), ("agent-a", adjacent)):
            with self.subTest(actor=actor):
                answer = self.store.view(actor, "topic_messages", args)
                self.assertNotIn("error", answer, answer)
                self.assertEqual([row["id"] for row in answer["items"]], [hot, adjacent])
                by_id = {row["id"]: row["acts"] for row in answer["items"]}
                self.assertEqual(by_id[hot]["name"]["text"], "Edit 4000")
                self.assertEqual(by_id[hot]["name_revision"], 4000)
                self.assertEqual({mid for mid, acts in by_id.items() if acts["starred"]}, {starred})

    def test_visible_clock_survives_a_long_invisible_suffix(self):
        root = self.opening["id"]
        self.participation("other-reader", True)
        secret = self.post("Private", actor="other-reader", addressees=["agent-b"], whisper=True)
        self.committed(self.star(root))
        latest = self.sql("SELECT max(id) FROM message_acts")[0][0]
        hidden = self.history(secret, 256)
        self.committed(self.fold(root, actor="agent-a"))
        self.assertEqual(self.measured("message_acts", [root])[0]["version"], latest)
        self.assertEqual(self.measured("stack_positions", [root])[0]["items"][0]["stack_position"]["at"]["acts"], latest)
        self.assertEqual(self.store.view("agent-b", "message_acts", {"topic_id": "t1"})["version"], hidden)
        exact = self.store.view("owner", "message_acts", {"topic_id": "t1", "versions": [hidden, latest, latest]})
        self.assertEqual([row["version"] for row in exact["items"]], [latest])

    def test_scattered_replies_batch_positions_and_keep_first_occurrence(self):
        self.sql("""WITH RECURSIVE ids(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM ids WHERE i<399)
                    INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id,reply_to)
                    SELECT 'm-'||i,'t1','agent-a','Reply','[]','[]','[]','op-'||i,
                           CASE WHEN i%4<>0 THEN 'm-'||(i-1) END FROM ids""")
        ids = ["m-%s" % i for i in range(399, 0, -4)]
        page, queries, _ = self.measured("stack_positions", ids, reading=True, position_format="root-table-v1")
        self.assertEqual([item["message_id"] for item in page["items"]], ids)
        self.assertEqual([item["stack_position_ref"] for item in page["items"]],
                         ["m-%s" % i for i in range(396, -1, -4)])
        self.assertTrue(all(pos["has_other_messages"] and pos["can_move"] for pos in page["positions"].values()))
        self.assertLess(queries, 70, "a page must not re-read each topic, ancestry or move scope separately")
        duplicate, _, _ = self.measured("stack_positions", [ids[4], ids[0], ids[4]])
        self.assertEqual([item["message_id"] for item in duplicate["items"]], [ids[4], ids[0]])

    def test_batch_refuses_the_first_bad_position_in_input_order(self):
        here = self.opening["id"]
        private = self.post("Private", actor="owner", addressees=["agent-a"], whisper=True)
        removed = self.post("Removed", actor="owner")
        self.committed(self.command("message.unsend", target={"message_id": removed}))
        for mid in (private, removed, "missing"):
            for ids, code in (([here, mid, ""], "FORBIDDEN"), ([here, "", mid], "INVALID_ARGUMENT")):
                with self.subTest(ids=ids):
                    self.rejected(self.store.view("agent-b", "stack_positions", {"topic_id": "t1", "message_ids": ids}), code)

    def test_deep_tail_follows_visible_edges_in_one_batch(self):
        self.sql("""WITH RECURSIVE ids(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM ids WHERE i<299)
                    INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id,reply_to)
                    SELECT 'deep-'||i,'t1','agent-a','Reply','[]','[]','[]','deep-op-'||i,
                           CASE WHEN i>0 THEN 'deep-'||(i-1) END FROM ids""")
        self.committed(self.star("deep-100"))
        for view in ("stack_positions", "message_acts"):
            with self.subTest(view=view):
                answer, queries, _ = self.measured(view, ["deep-299"])
                row, = answer["items"]
                if view == "stack_positions":
                    self.assertEqual(row["stack_position"]["root_id"], "deep-0")
                    self.assertEqual(row["stack_position"]["starred"], ["deep-100"])
                self.assertLess(queries, 55)

        self.sql("""INSERT INTO message_acts(message_id,topic_id,seq,kind,owner,actor_id,revision,value,at_ms)
                    SELECT id,topic_id,seq,'place','owner','owner',1,json_object('key',32),42
                    FROM messages WHERE id='deep-299'""")
        page, queries, _ = self.measured("stack_positions", ["deep-0"])
        position = page["items"][0]["stack_position"]
        self.assertEqual(position["starred"], ["deep-100"])
        self.assertEqual([row["message_id"] for row in position["places"]], ["deep-299"])
        self.assertLess(queries, 55, "hidden parts of a loaded dossier need batched paths too")

    def test_unrelated_placement_history_does_not_expand_a_small_topic(self):
        src = {"kind": "new_topic", "id": "opening-two", "workspace_id": "w1"}
        self.committed(self.save_draft("second", src, "t2", "Elsewhere",
                                       opening={"workspace_id": "w1", "title": "Elsewhere", "participants": ["agent-a"]}))
        self.committed(self.prepare("second", "t2", submission="opening-two", send_op="open-two"))
        self.committed(self.command("topic.create_and_send", {"submission_id": "opening-two"}, target={"topic_id": "t2"}, op="open-two"))
        here = self.opening["id"]
        self.sql("""WITH RECURSIVE edits(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM edits WHERE n<8000)
                    INSERT INTO message_acts(message_id,topic_id,seq,kind,owner,actor_id,revision,value,at_ms)
                    SELECT m.id,m.topic_id,m.seq,'place','owner','owner',e.n,json_object('key',e.n),e.n
                    FROM messages m CROSS JOIN edits e WHERE m.topic_id='t2'""")
        self.committed(self.star(here))
        page, _, steps = self.measured("stack_positions", [here])
        self.assertEqual(page["items"][0]["stack_position"]["places"], [])
        self.assertLess(steps, 20000)

    def test_utf8_page_boundary_and_cursor_across_revisions(self):
        root = self.opening["id"]
        latest = self.post()
        self.committed(self.star(root))
        self.committed(self.name(latest, "First"))
        self.committed(self.name(latest, "Café", revision=1))
        first, _, _ = self.measured("message_acts", limit=1)
        self.assertEqual(first["items"][0]["message_id"], latest)
        self.assertEqual(first["items"][0]["acts"]["name"]["text"], "Café")
        size = len(_json(first).encode("utf-8"))
        with patch.dict(LIMITS, summary_utf8_bytes=size):
            self.assertEqual(self.measured("message_acts", limit=2)[0], first)
        with patch.dict(LIMITS, summary_utf8_bytes=size - 1):
            self.rejected(self.store.view("owner", "message_acts", {"topic_id": "t1", "limit": 2}), "VIEW_TOO_LARGE")
        second, _, _ = self.measured("message_acts", cursor=first["next_cursor"])
        self.assertEqual([item["message_id"] for item in second["items"]], [root])
        self.assertIsNone(second["next_cursor"])
