from __future__ import annotations

"""Manual waits keep the cover writer and words, even across payload acceptance."""

from reader_fixture import ReaderCase
import test_dossier_covers


class ManualCoverWaitCase(ReaderCase):
    post = test_dossier_covers.CoverCase.post
    cover = test_dossier_covers.CoverCase.cover
    thumb = test_dossier_covers.CoverCase.thumb

    def check_wait(self, root, anchor, *, can_thumb):
        for args in ({}, {"window": True}):
            with self.subTest(args=args):
                page = self.store.view("owner", "for_you", args)
                self.assertEqual(page["count"], 1, page)
                item, = page["items"]
                self.assertEqual(item["root_id"], root)
                wait = item["wait"]
                self.assertEqual((wait["kind"], wait["message_id"], wait["can_thumb"]),
                                 ("message", anchor, can_thumb))
                self.assertEqual((wait["text"], wait["author_id"]), ("Choose a date (default: Keep Friday)", "agent-a"))
        counts = self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})["counts"]
        self.assertEqual(set(counts["waiting_by_author"]), {"agent-a"})
        self.assertEqual(counts["waiting_by_author"]["agent-a"]["first_message_id"], anchor)

    def test_old_owner_anchor_keeps_writer_after_owner_accepts_a_separate_report(self):
        root = self.post("Can you check the road?")
        report = self.post("The road is open.", actor="agent-a", reply_to=root)
        self.committed(self.cover(root, {
            "waiting": [{"text": "Choose a date", "default": "Keep Friday"}],
            "payload": {"kind": "answer", "message_id": report, "text": "Road report"},
        }))
        # Recreate a stored link that predates the write guard in this isolated fixture.
        self.sql("UPDATE message_acts SET value=json_set(value,'$.waiting[0].message_id',?) "
                 "WHERE message_id=? AND kind='cover' AND revision=1", (root, root))
        self.committed(self.thumb(report))
        current = self.store.view("owner", "dossier_cover", {"message_id": root})
        cover = current["cover"]
        self.assertEqual((cover["by"], cover["writer"]), ("owner", "agent-a"))
        self.assertEqual(cover["waiting"][0]["message_id"], root)
        self.assertEqual(cover["payload"]["done"]["how"], "thumb")
        self.check_wait(root, root, can_thumb=False)
        self.committed(self.cover(root, {"waiting": []}, revision=current["cover_revision"]))
        self.assertEqual(self.store.view("owner", "for_you", {"window": True})["items"], [])

    def test_unlinked_and_third_party_sources_keep_the_writer_and_the_real_thumb_target(self):
        self.participation("agent-b", True)
        root = self.post("When shall we go?")
        reply = self.post("I checked the forecast.", actor="agent-b", reply_to=root)
        wait = {"text": "Choose a date", "default": "Keep Friday"}
        self.committed(self.cover(root, {"waiting": [wait]}))
        self.check_wait(root, root, can_thumb=False)
        self.committed(self.cover(root, {"waiting": [dict(wait, message_id=reply)]}, revision=1))
        self.check_wait(root, reply, can_thumb=True)

    def test_new_owner_links_are_refused_atomically_with_an_ask_hint(self):
        for nested in (False, True):
            with self.subTest(nested=nested):
                root = self.post("Which day?")
                anchor = self.post("Any updates?", reply_to=root) if nested else root
                receipt = self.cover(root, {"stands": "Should not stick", "waiting": [
                    {"text": "Choose a date", "default": "Keep Friday", "message_id": anchor},
                ]})
                self.rejected(receipt, "INVALID_ARGUMENT")
                self.assertIn("Ask", receipt["error"]["message"])
                self.assertEqual(self.store.view("owner", "dossier_cover", {"message_id": root})["cover_revision"], 0)
