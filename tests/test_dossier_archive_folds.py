from __future__ import annotations

from unittest.mock import patch

from aim_next import archive_projection
from reader_fixture import ReaderCase


class ArchiveFoldsCase(ReaderCase):
    def read(self, view, **args):
        page = self.store.view("owner", view, {"topic_id": "t1", **args})
        self.assertNotIn("error", page, page)
        return page

    def archive(self, done):
        target = {"topic_id": "t1"}
        root = self.committed(self.command("message.post", {"body": "Dossier %d" % self.serial}, target))["message_id"]
        message = {"message_id": root}
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
        self.committed(self.command("stack.aside", {"through": seq, **({"done": True} if done else {})},
                                    message, {"aside_revision": 0}))
        return root

    def check_pages(self, view, expected, **args):
        # The first twenty candidates can all belong to the other fold.
        # Even the lone oldest match must appear on the first read.
        cursor = None
        for start in range(0, max(1, len(expected)), 5):
            page = self.read(view, limit=5, **args, **({"cursor": cursor} if cursor else {}))
            rows = page["items"]
            self.assertEqual([r["message_id"] for r in rows], expected[start:start + 5])
            if "fold" in args:
                for row in rows:
                    self.assertEqual("aside_done" in row, args["fold"] == "done")
            left = len(expected) - start - len(rows)
            self.assertEqual(page["remaining"], left if left <= 8 else None)
            cursor = page["next_cursor"]
            if left:
                last = rows[-1]
                self.assertEqual(cursor, [int(last["starred"]), last["order_key"], last["order_tie"], last["seq"]])
            else:
                self.assertIsNone(cursor)

    def check_distribution(self, oldest_done):
        oldest = self.archive(oldest_done)
        newer = [self.archive(not oldest_done) for _ in range(24)][::-1]
        done, archived = ([oldest], newer) if oldest_done else (newer, [oldest])
        view = "dossier_archive"
        for fold, roots in (("done", done), ("archived", archived)):
            with patch.object(archive_projection, "_dossier_totals",
                              wraps=archive_projection._dossier_totals) as totals:
                self.check_pages(view, roots, fold=fold)
            self.assertEqual({call.args[2] for call in totals.call_args_list}, set(roots))
        self.check_pages(view, newer + [oldest])
        for view in ("topic_dossiers", "topic_dossier_counts", "topic_open_dossiers"):
            with self.subTest(view=view):
                counts = self.read(view)["counts"]
                self.assertEqual(counts["archived"], 25)
                self.assertEqual(counts["done"], len(done))

    def test_one_done_behind_twenty_four_archived(self):
        self.check_distribution(True)

    def test_one_archived_behind_twenty_four_done(self):
        self.check_distribution(False)

    def test_done_tracks_current_shelf_placement(self):
        first = self.archive(True)
        other = self.archive(True)
        self.archive(False)
        self.assertEqual(self.read("topic_dossier_counts")["counts"]["done"], 2)
        self.committed(self.command("message.star", {"starred": True}, {"message_id": first}, {"star_revision": 0}))
        self.check_pages("dossier_archive", [other], fold="done")
        self.committed(self.command("stack.aside", {"through": None}, {"message_id": other}, {"aside_revision": 1}))
        self.check_pages("dossier_archive", [], fold="done")
        counts = self.read("topic_dossier_counts")["counts"]
        self.assertEqual((counts["archived"], counts["done"]), (1, 0))

    def test_only_done_and_archived_are_valid_when_fold_is_present(self):
        view = "dossier_archive"
        for invalid in (None, "", "Done", "all", False, 1, [], {}):
            with self.subTest(view=view, fold=invalid):
                self.rejected(self.store.view("owner", view, dict(topic_id="t1", fold=invalid)),
                              "INVALID_ARGUMENT")
