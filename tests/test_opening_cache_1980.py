from unittest.mock import patch

from aim_next import topic_open_timing
from test_stacks import StackCase


class OpeningCaches(StackCase):
    def observed(self, actor="owner"):
        with topic_open_timing.observe_caches() as passes:
            answer = self.store.view(actor, "topic_opening", {"topic_id": "t1"})
        self.assertNotIn("error", answer, answer)
        self.assertIsNone(topic_open_timing.begin_cache_pass())
        return answer, [(p.front, p.exchange) for p in passes]

    def labelled(self, root):
        for label in ("Supplies", "Signs"):
            self.post(label, reply_to=root, exchange=label)

    def test_cold_and_warm_keep_the_same_body_and_commit(self):
        self.labelled(self.opening["id"])
        cold, first = self.observed()
        warm, second = self.observed()
        self.assertEqual(first, [("miss", "miss")])
        self.assertEqual(second, [("hit", "hit")])
        self.assertEqual(cold, warm)
        self.assertEqual(warm, self.store.view("owner", "topic_opening", {"topic_id": "t1"}))
        self.post("Another root")
        self.assertEqual(self.observed()[1], [("miss", "miss")])

    def test_only_one_of_two_dossiers_is_warm(self):
        root = self.opening["id"]
        self.labelled(root)
        self.labelled(self.post("Another root"))
        page = self.store.view("owner", "topic_messages", dict(topic_id="t1", dossier_id=root, exchanges=True))
        self.assertNotIn("error", page, page)
        self.assertEqual(self.observed()[1], [("miss", "mixed")])
        self.assertEqual(self.observed()[1], [("hit", "hit")])

    def test_expired_front_page_misses_and_no_lookup_is_a_bypass(self):
        with patch("aim_next.dossier_feed._front_page_key", return_value=None):
            self.assertEqual(self.observed()[1], [("bypass", "bypass")])
        expired = ((), (), {}, (), ((0, "expired", 1),))
        with patch("aim_next.dossier_feed._get_front_page", return_value=expired):
            self.assertEqual(self.observed()[1], [("miss", "bypass")])
        self.assertEqual(self.observed()[1], [("hit", "bypass")])

    def test_exposure_reread_cannot_overwrite_the_initial_miss(self):
        self.participation("other-reader", True)
        self.labelled(self.opening["id"])
        self.assertEqual(self.observed("other-reader")[1], [("miss", "miss"), ("hit", "hit")])
        self.assertEqual(self.sql("SELECT count(*) FROM message_first_exposures WHERE message_id=?",
                                  (self.opening["id"],)), [(1,)])
        self.assertEqual(self.observed("other-reader")[1], [("hit", "hit")])
