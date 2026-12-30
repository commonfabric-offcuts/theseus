from __future__ import annotations

from unittest.mock import patch

from reader_fixture import ReaderCase


OPEN = "topic_open_dossiers_by_tag"
ARCHIVE = "dossier_archive_by_tag"


class NarrowedDossiersCase(ReaderCase):
    def post(self, body, actor="owner", topic="t1", **args):
        return self.committed(self.command("message.post", dict(body=body, **args), {"topic_id": topic},
                                           actor=actor))["message_id"]

    def tag(self, root, name="Project"):
        self.committed(self.command("stack.tag", {"name": name, "applied": True}, {"message_id": root},
                                    {"tag_revision": 0}))

    def aside(self, root, revision=0, *, bring_back=False):
        sequence = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
        return self.committed(self.command("stack.aside", {"through": None if bring_back else sequence},
                                           {"message_id": root}, {"aside_revision": revision}))

    def view(self, view, actor="owner", *, topic="t1", **args):
        return self.store.view(actor, view, dict(topic_id=topic, **args))

    def narrowed(self, view, **args):
        answer = self.view(view, name=" PROJECT ", **args)
        self.assertNotIn("error", answer, answer)
        self.assertEqual(answer["key"], "project")
        return answer

    def collect(self, view, *, limit, identity):
        output, cursor = [], None
        for _ in range(10):
            page = self.narrowed(view, limit=limit, **({"cursor": cursor} if cursor is not None else {}))
            output.extend(page["items"])
            cursor = page["next_cursor"]
            if cursor is None:
                break
        self.assertIsNone(cursor)
        self.assertEqual(len({item[identity] for item in output}), len(output))
        return output

    def test_open_pages_date_the_same_latest_visible_member_that_supplies_the_sequence(self):
        self.participation("other-reader", True)
        with patch("aim_next.conversation._now_ms", return_value=1_765_000_000_000):
            earlier = self.post("Earlier opening")
        with patch("aim_next.conversation._now_ms", return_value=1_765_100_000_000):
            newer = self.post("Newer opening without replies")
        with patch("aim_next.conversation._now_ms", return_value=1_765_200_000_000):
            visible = self.post("Latest public update", reply_to=earlier)
        with patch("aim_next.conversation._now_ms", return_value=1_765_300_000_000):
            private = self.post("Private update", actor="other-reader", reply_to=earlier,
                                whisper=True, addressees=["agent-a"])
        self.tag(earlier)
        self.tag(newer)

        expected = {
            root: self.sql("SELECT seq,sent_ms FROM messages WHERE id=?", (message,))[0]
            for root, message in ((earlier, visible), (newer, newer))
        }
        for view, extra in (("topic_open_dossiers", {}), (OPEN, {"name": "Project"})):
            with self.subTest(view=view):
                page = self.view(view, limit=1, **extra)
                rows = {}
                while True:
                    self.assertNotIn("error", page, page)
                    for row in page["items"]:
                        if row["root_id"] in expected:
                            rows[row["root_id"]] = (row["placement"]["observed_through"], row["activity_ms"])
                    if page["next_cursor"] is None:
                        break
                    page = self.view(view, limit=1, cursor=page["next_cursor"], **extra)
                self.assertEqual(rows, expected)

        page = self.view("topic_open_dossiers", actor="agent-a", limit=10)
        row = next(row for row in page["items"] if row["root_id"] == earlier)
        self.assertEqual((row["placement"]["observed_through"], row["activity_ms"]),
                         self.sql("SELECT seq,sent_ms FROM messages WHERE id=?", (private,))[0])

    def test_open_pages_keep_legacy_rows_without_activity_dates(self):
        undated = self.post("Legacy opening")
        updated = self.post("Dated opening with an undated update")
        last = self.post("Legacy reply", reply_to=updated)
        dated = self.post("Dated opening without replies")
        for root in (undated, updated, dated):
            self.tag(root)

        # Model records from before messages stored their send times.
        self.sql("DROP TRIGGER immutable_messages_update")
        self.sql("UPDATE messages SET sent_ms=NULL WHERE id IN (?, ?)", (undated, last))
        sequence = self.sql("SELECT seq FROM messages WHERE id=?", (last,))[0][0]
        stamp = self.sql("SELECT sent_ms FROM messages WHERE id=?", (dated,))[0][0]

        for view, extra in (("topic_open_dossiers", {}), (OPEN, {"name": "Project"})):
            with self.subTest(view=view):
                page = self.view(view, limit=10, **extra)
                self.assertNotIn("error", page, page)
                rows = {row["root_id"]: row for row in page["items"]}
                self.assertNotIn("activity_ms", rows[undated])
                self.assertNotIn("activity_ms", rows[updated])
                self.assertEqual(rows[updated]["placement"]["observed_through"], sequence)
                self.assertEqual(rows[dated]["activity_ms"], stamp)

    def test_open_and_archive_page_their_own_rows_in_their_normal_order(self):
        matching = set()
        for i in range(14):
            root = self.post("Dossier %02d" % i)
            if i % 3 != 0:
                self.tag(root)
                matching.add(root)
            if i % 2:
                self.aside(root)
            if i in (5, 10):
                starred = self.post("Starred reply", reply_to=root) if i == 5 else root
                self.committed(self.command("message.star", {"starred": True}, {"message_id": starred},
                                            {"star_revision": 0}))
        for narrow, normal, identity in ((OPEN, "topic_open_dossiers", "root_id"),
                                         (ARCHIVE, "dossier_archive", "message_id")):
            with self.subTest(view=narrow):
                expected = [item for item in self.view(normal, limit=24)["items"]
                            if item[identity] in matching]
                self.assertGreater(len(expected), 2)
                first = self.narrowed(narrow, limit=2)
                self.assertEqual(first["items"], expected[:2])
                self.assertEqual(len(first["next_cursor"]), 3 if narrow == OPEN else 4)
                self.assertEqual(self.collect(narrow, limit=2, identity=identity), expected)
        current = self.narrowed(ARCHIVE, limit=2)["items"][0]
        self.assertIn("order_entry_key", current)
        self.aside(current["message_id"], revision=current["aside_revision"], bring_back=True)
        self.assertNotIn(current["message_id"], [row["message_id"] for row in self.narrowed(ARCHIVE)["items"]])
        self.assertIn(current["message_id"], [row["root_id"] for row in self.narrowed(OPEN)["items"]])

    def test_changed_reach_trash_and_a_new_reply_repartition_current_rows(self):
        self.participation("other-reader", True)
        archived = self.post("This dossier will reopen")
        removed = self.post("Remove this root")
        trashed = self.post("Trash this one")
        for root in (archived, removed, trashed):
            self.tag(root)
        self.aside(archived)
        self.aside(trashed)
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": trashed},
                                    {"trash_revision": 0}))
        self.committed(self.command("message.unsend", target={"message_id": removed}))
        self.assertEqual([row["message_id"] for row in self.narrowed(ARCHIVE)["items"]], [archived])
        self.assertEqual(self.narrowed(OPEN)["items"], [])
        self.post("Another reader replied", actor="other-reader", reply_to=archived)
        self.assertEqual(self.narrowed(ARCHIVE)["items"], [])
        self.assertEqual([row["root_id"] for row in self.narrowed(OPEN)["items"]], [archived])

    def test_conversation_shows_tagged_open_and_archived_dossiers(self):
        topic = self.sql("SELECT id FROM topics WHERE workspace_id='w1' AND kind='conversation'")[0][0]
        open_item = self.post("A Conversation item", topic=topic)
        archived = self.post("An archived Conversation item", topic=topic)
        self.tag(open_item)
        self.tag(archived)
        self.aside(archived)
        opened = self.narrowed(OPEN, topic=topic)
        self.assertEqual([row["root_id"] for row in opened["items"]], [open_item])
        self.assertIsNone(opened["next_cursor"])
        self.assertEqual([row["message_id"] for row in self.narrowed(ARCHIVE, topic=topic)["items"]], [archived])

    def test_reads_use_one_human_reader_topic_and_section_cursor(self):
        root = self.post("Private tagged root", whisper=True, addressees=["agent-a"])
        self.tag(root)
        self.assertEqual([row["root_id"] for row in self.narrowed(OPEN)["items"]], [root])
        for view in (OPEN, ARCHIVE):
            self.rejected(self.view(view, actor="agent-a", name="Project"), "FORBIDDEN")
            self.rejected(self.view(view, actor="other-reader", name="Project"), "FORBIDDEN")
        self.participation("other-reader", True)
        for view in (OPEN, ARCHIVE):
            self.assertEqual(self.narrowed(view, actor="other-reader")["items"], [])
        self.rejected(self.view(OPEN, name="Project", cursor=[0, 0, 0, 0]), "INVALID_ARGUMENT")
        self.rejected(self.view(ARCHIVE, name="Project", cursor=[0, 0, 0]), "INVALID_ARGUMENT")
        self.rejected(self.view(ARCHIVE, name="Project", cursor=[1, 10**20, 0, 0]), "INVALID_ARGUMENT")
        self.rejected(self.view(OPEN, name="Project", actor_id="other-reader"), "INVALID_ARGUMENT")

    def test_narrowed_sections_seek_the_tag_before_they_read_stars(self):
        root = self.post("Outside the tag")
        self.aside(root)
        self.committed(self.command("message.star", {"starred": True}, {"message_id": root}, {"star_revision": 0}))
        for view, module in ((ARCHIVE, "archive_projection"), (OPEN, "dossier_feed")):
            with patch("aim_next." + module + ".topic_stars", side_effect=AssertionError("unrelated star scan")):
                self.assertEqual(self.narrowed(view)["items"], [])
