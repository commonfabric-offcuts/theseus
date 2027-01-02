from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from reader_fixture import ReaderCase


class DraftRevision(ReaderCase):
    def save(self, draft, revision, body, *, check=True):
        return self.envelope("draft.save", {"draft_id": draft},
                             {"source_ref": self.opening, "topic_id": "t1", "body": body,
                              "generation": "g-" + draft},
                             {"draft_revision": revision, "check_draft_revision": check})

    def current(self):
        return self.store.view("owner", "editor_state", {"source_ref": self.opening, "topic_id": "t1"})["draft"]

    def test_stale_edit_preserves_words_and_replays_the_original_conflict(self):
        first = self.save("a", 0, "First")
        self.committed(self.store.command("owner", first))
        stale = self.save("a", 1, "Old tab")
        second = self.save("a", 1, "Winner")
        saved = self.store.command("owner", second, draft_echo=True)
        self.assertEqual(self.committed(saved)["draft_revision"], 2)
        self.assertIn("reply_commit_seq", saved)
        before = self.current()
        self.assertEqual(before["body"], "Winner")
        refused = self.store.command("owner", stale, draft_echo=True)
        self.rejected(refused, "REVISION_CONFLICT")
        self.assertTrue(refused["recorded"])
        self.assertEqual(refused["error"]["current_versions"]["draft_revision"], 2)
        self.assertNotIn("reply_commit_seq", refused)
        for revision in (0, 3):
            self.rejected(self.store.command("owner", self.save("a", revision, "Mismatch")), "REVISION_CONFLICT")
        self.assertEqual(self.current(), before)
        self.committed(self.store.command("owner", self.save("a", 2, "Newer")))
        self.assertEqual(self.store.command("owner", stale), refused)
        self.assertEqual(self.current()["body"], "Newer")

    def test_competing_first_ids_have_one_winner(self):
        start = Barrier(2)

        def write(envelope):
            start.wait(timeout=5)
            return self.store.command("owner", envelope)

        attempts = [self.save("a", 0, "One"), self.save("b", 0, "Two")]
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(write, attempts))
        self.assertCountEqual([r["status"] for r in results], ["committed", "rejected"])
        index = next(i for i, result in enumerate(results) if result["status"] == "committed")
        loser = results[1 - index]
        self.rejected(loser, "REVISION_CONFLICT")
        self.assertEqual(loser["error"]["current_versions"]["draft_revision"], 1)
        winner = attempts[index]
        draft = self.current()
        self.assertEqual((draft["id"], draft["generation"], draft["body"], draft["revision"]),
                         (winner["target"]["draft_id"], winner["args"]["generation"], winner["args"]["body"], 1))
        for envelope, result in zip(attempts, results):
            self.assertEqual(self.store.command("owner", envelope), result)
        self.assertEqual(self.current(), draft)

    def test_explicit_false_still_joins_and_accepts_lagged_saves(self):
        self.committed(self.store.command("owner", self.save("a", 0, "First")))
        for draft, revision, body in (("b", 0, "Joined"), ("a", 1, "Lagged")):
            result = self.committed(self.store.command("owner", self.save(draft, revision, body, check=False)))
            self.assertEqual((result["draft_id"], result["generation"]), ("a", "g-a"))
            self.assertEqual(self.current()["body"], body)
        self.assertEqual(self.current()["revision"], 3)

    def test_checked_save_still_requires_the_right_identity_and_generation(self):
        self.committed(self.store.command("owner", self.save("a", 0, "Before")))
        before = self.current()
        wrong_generation = self.save("a", 1, "Wrong generation")
        wrong_generation["args"]["generation"] = "other"
        for attempt in (wrong_generation, self.save("b", 1, "Unknown id")):
            self.rejected(self.store.command("owner", attempt), "REVISION_CONFLICT")
        self.assertEqual(self.current(), before)

    def test_only_boolean_flags_and_explicit_revisions(self):
        for invalid in (None, 0, 1, "true", [], {}):
            with self.subTest(invalid=invalid):
                self.rejected(self.store.command("owner", self.save("a", 0, "No", check=invalid)), "INVALID_ARGUMENT")
        missing = self.save("a", 0, "No")
        del missing["expected"]["draft_revision"]
        self.rejected(self.store.command("owner", missing), "INVALID_ARGUMENT")
        self.assertIsNone(self.current())
