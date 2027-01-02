"""Opening and dossier positions share the existing page-local wire format."""

from unittest.mock import patch

from aim_next import conversation
from aim_next.contract import LIMITS, _json
from aim_next.message_edit import plain
from test_dossier_position_format_1271 import FORMAT, expanded
from test_stacks import StackCase

READS = ("topic_opening", "topic_dossiers")


def size(value):
    return len(_json(value).encode("utf-8"))


class FeedPositions(StackCase):
    def cover(self, root, length, section=False):
        args = {"nature": "Question", "stands": "s" * length}
        if section:
            args["sections"] = {"what": "w" * length}
        revision = self.store.view("owner", "dossier_cover", {"message_id": root})["cover_revision"]
        self.committed(self.command("stack.cover", args, target={"message_id": root},
                                    expected={"cover_revision": revision}, actor="agent-a"))

    def read(self, name, packed=True, actor="owner", **args):
        if packed:
            args["position_format"] = FORMAT
        result = self.store.view(actor, name, dict(topic_id="t1", **args))
        self.assertNotIn("error", result, result.get("error"))
        self.assertLessEqual(size(result), LIMITS["summary_utf8_bytes"])
        feed = result.get("feed", result)
        if "positions" in feed:
            self.assertEqual(set(feed["positions"]), {item["stack_position_ref"] for item in feed["items"]})
        return result

    def test_separate_offer_and_only_exact_format(self):
        formats = self.store.view("owner", "capabilities", {})["read_formats"]
        self.assertEqual(formats["topic_feed_positions"], [FORMAT])
        self.assertEqual(formats["dossier_positions"], [FORMAT])
        for name in READS:
            for value in (None, True, [], "root-table-v2"):
                result = self.store.view("owner", name, {"topic_id": "t1", "position_format": value})
                self.assertEqual(result["error"]["code"], "INVALID_ARGUMENT")

    def test_cards_exchange_layout_landing_and_scoped_checkpoints_round_trip(self):
        root = self.opening["id"]
        supplies = self.post(reply_to=root, exchange="Supplies")
        signs = self.post(reply_to=root, exchange="Signs")
        self.post(reply_to=supplies)
        latest = self.post(reply_to=signs)
        self.cover(root, 2600)
        for name, args in (("topic_dossiers", {}), ("topic_opening", {}), ("topic_opening", {"message_id": signs})):
            legacy = self.read(name, False, **args)
            wire = self.read(name, **args)
            feed = wire.get("feed", wire)
            self.assertLess(size(wire), size(legacy))
            self.assertEqual(dict(wire, feed=expanded(feed)) if "feed" in wire else expanded(wire), legacy)
            labels = {row["dossier_exchange"]["label"] for row in feed["items"] if "dossier_exchange" in row}
            self.assertEqual(labels, {"Supplies", "Signs"})
            if "feed" in wire:
                self.assertEqual(wire["reply_editor"]["source_ref"]["id"], args.get("message_id", latest))

    def test_large_first_cover_fits_once_and_both_cursors_preserve_unseen_messages(self):
        earlier = [self.post("Earlier %d" % n) for n in range(9)]
        root = self.post("Current dossier", actor="owner")
        replies = [self.post("Reply %d" % n, reply_to=root, addressees=["owner"], intent="tell") for n in range(15)]
        self.cover(root, 32000, section=True)
        self.assertEqual(LIMITS["summary_utf8_bytes"], 131072)
        before = self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})
        for name in READS:
            refused = self.store.view("owner", name, {"topic_id": "t1"})
            self.assertEqual(refused.get("error", {}).get("code"), "VIEW_TOO_LARGE")
            wire = self.read(name)
            feed = wire.get("feed", wire)
            self.assertEqual(_json(wire).count("s" * 32000), 1)
            self.assertEqual(_json(wire).count("w" * 32000), 1)
            self.assertEqual(feed["dossiers"][0]["root_id"], root)
            rows = {row["id"]: row for row in feed["items"]}
            self.assertEqual(rows[root]["acts"]["cover_ref"], root)
            self.assertNotIn(replies[8], rows)
            self.assertIsNotNone(feed["next_cursor"])
            page = self.read("topic_dossiers", cursor=feed["next_cursor"])
            self.assertIn(earlier[0], {row["id"] for row in page["items"] if row["unread"]})
            cursor = feed["dossiers"][0]["message_cursor"]
            self.assertEqual(cursor, rows[replies[-2]]["seq"])
            history = self.read("topic_messages", dossier_id=root, cursor=cursor)
            self.assertIn(replies[8], {row["id"] for row in history["items"] if row["unread"]})
            if "feed" in wire:
                self.assertEqual(wire["reply_editor"]["source_ref"]["id"], replies[-1])
        self.assertEqual(self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"}), before)

    def test_private_roots_and_unseen_words_stay_out_of_agent_exposures(self):
        self.participation("agent-b", True)
        for name in READS:
            hidden = self.post("Private", actor="owner", whisper=True, addressees=["agent-a"])
            self.cover(hidden, 700)
            roots = [self.post("Public %d" % n, actor="owner") for n in range(9)]
            wire = self.read(name, actor="agent-b")
            feed = wire.get("feed", wire)
            self.assertNotIn(hidden, _json(wire))
            self.assertNotIn("s" * 700, _json(wire))
            self.assertEqual(set(feed["positions"]), set(roots[-8:]))
            exposed = self.sql("SELECT message_id FROM message_exposures WHERE actor_id='agent-b'")
            self.assertEqual({mid for mid, in exposed} & set([hidden, *roots]), set(roots[-8:]))

    def test_busy_topic_restores_threads_and_prunes_split_sent_group(self):
        roots = []
        for index in range(8):
            root = self.post("Group %d" % index)
            roots.append(root)
            self.post("My answer", actor="owner", reply_to=root)
            self.post("A reply", reply_to=root)
            self.cover(root, 8000)
        for name in READS:
            old = self.read(name, False)
            new = self.read(name)
            feed = new.get("feed", new)
            self.assertEqual(set(feed["positions"]), set(roots))
            self.assertLess(len(old.get("feed", old)["dossiers"]), len(feed["dossiers"]))
            # The next root alone would fit. The sent reply needs the whole
            # group, so defer that root too and exclude its position.
            with patch.dict(LIMITS, summary_utf8_bytes=30000):
                trimmed = self.read(name)
                page = trimmed.get("feed", trimmed)
                self.assertEqual(set(page["positions"]), {roots[-1]})
                self.assertEqual(len(page["items"]), 3)
                self.assertIsNotNone(page["next_cursor"])
            following = self.read("topic_dossiers", cursor=page["next_cursor"])
            self.assertEqual(following["dossiers"][0]["root_id"], roots[-2])

    def test_editor_displaces_only_optional_replies_and_retains_shared_cover(self):
        root = self.post("Saved writing", actor="owner")
        for n in range(12):
            self.post("Older %d " % n + "é" * 900, reply_to=root, addressees=["owner"], intent="tell",
                      long_reason="Keep the full preview when measuring the editor budget.")
        recent = [self.post("Recent", actor="owner", reply_to=root) for _ in range(2)]
        self.cover(root, 12000)
        draft = "Saved draft " + "d" * 90000
        self.committed(self.save_draft("draft", {"kind": "topic", "id": "t1"}, "t1", draft))
        full = self.read("topic_opening")
        self.assertEqual(full["reply_editor"]["source_ref"]["id"], recent[-1])
        required = {k: v for k, v in full.items() if k not in ("marks", "pipeline_row", "reply_editor")}
        required["feed"]["counts"].pop("waiting_roots")
        required["feed"].pop("done_recent", None)
        rows = full["feed"]["items"]
        self.assertGreater(len(rows), 5)
        # One byte more than a single optional row and its comma can free.
        over = size(rows[-3]) + 2
        with patch.dict(LIMITS, summary_utf8_bytes=size(required) - over):
            small = self.read("topic_opening")
        self.assertEqual(small["editor"]["draft"]["body"], draft)
        self.assertEqual(small["feed"]["positions"], full["feed"]["positions"])
        self.assertEqual(small["feed"]["dossiers"], full["feed"]["dossiers"])
        self.assertEqual(len(small["feed"]["items"]), len(rows) - 2)
        self.assertEqual(small["reply_editor"]["source_ref"]["id"], recent[-1])

    def test_sparse_page_prefers_inline_and_preserves_reply_selection(self):
        # Measure the real one-row input and give it exactly the inline budget.
        original = conversation._bounded_topic_messages

        def inline_limit(answer, args, byte_limit, **scope):
            return original(answer, args, size(plain(answer)), **scope)

        for name in READS:
            legacy = self.read(name, False)
            with patch.object(conversation, "_bounded_topic_messages", inline_limit):
                self.assertEqual(self.read(name), legacy)
