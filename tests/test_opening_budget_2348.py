from __future__ import annotations

"""The response limit applies to the final, reader-specific opening."""

from contextlib import contextmanager
from copy import deepcopy
import sqlite3
from unittest.mock import patch

from aim_next.contract import LIMITS, _json
from aim_next.dossier_positions import FORMAT, pack_positions
from test_stacks import StackCase
import test_topic_images


def size(value):
    return len(_json(value).encode("utf-8"))


def essential(answer):
    value = deepcopy(answer)
    for name in ("reply_editor", "marks", "pipeline_row"):
        value.pop(name, None)
    value["editor"] = None
    value["feed"]["counts"].pop("waiting_roots", None)
    return value


class OpeningBudget(StackCase):
    def opening_page(self, actor="owner", **args):
        answer = self.store.view(actor, "topic_opening", dict(topic_id="t1", **args))
        self.assertNotIn("error", answer)
        self.assertLessEqual(size(answer), LIMITS["summary_utf8_bytes"])
        return answer

    @contextmanager
    def busy_counts(self, authors=360):
        # Isolate the late fields from the earlier card budget. Agents do
        # not get a person's waiting-by-author map in the exposure test.
        attention = self.store._topic_agent_attention

        def many(*args, **kwargs):
            counts = attention(*args, **kwargs)
            counts["unread_by_author"].update({"author-%03d" % i: 1 for i in range(authors)})
            return counts

        with patch.object(self.store, "_topic_agent_attention", many):
            yield

    def overflow(self, actor="owner", extra=0, **args):
        # A real reader must never have received the uncut page first.
        full = self.store._view(actor, "topic_opening", dict(topic_id="t1", **args), marks=False)
        self.assertNotIn("error", full)
        # Force the existing opening to page even after optional marks yield.
        minimum = essential(full)
        minimum["feed"].pop("done_recent", None)
        minimum["feed"].pop("done_recent_more", None)
        return patch.dict(LIMITS, summary_utf8_bytes=size(minimum) - extra - 1)

    def many_authors(self, actors):
        with sqlite3.connect(str(self.path)) as db:
            db.executemany("INSERT INTO actors(id,kind,name) VALUES (?,'agent',?)", [(a, a) for a in actors])
        for actor in actors:
            self.participation(actor, True)

    def test_full_128_kib_opening_on_cards(self):
        actors = ["worker-private-%02d" % i + "x" * 140 for i in range(14)]
        self.many_authors(actors)
        for i, actor in enumerate(actors):
            root = self.post("Is this ready %s?" % i, actor=actor, intent="ask", addressees=["owner"])
            for j in range(2):
                self.post("Update %s " % j + "é" * 435, actor=actor, reply_to=root, exchange="Scope")
        self.assertEqual(LIMITS["summary_utf8_bytes"], 131072)
        for _ in range(2):
            feed = self.opening_page()["feed"]
            self.assertEqual(len(feed["counts"]["waiting_by_author"]), 14)
            self.assertTrue(feed["dossiers"] and feed["next_cursor"])
            self.assertTrue(all(d["view"] == "cards" for d in feed["dossiers"]))

    def test_many_authors_and_exchanges_leave_an_exact_page_boundary(self):
        actors = ["private-worker-%02d-" % i + "a" * 120 for i in range(14)]
        self.many_authors(actors)
        roots, replies = [], []
        for actor in actors:
            root = self.post("Private question?", actor=actor, intent="ask", addressees=["owner"])
            roots.append(root)
            replies.append(self.post("Private words", actor=actor, reply_to=root, exchange="Private exchange"))
        full = self.opening_page()["feed"]
        self.assertEqual(len(full["counts"]["waiting_by_author"]), len(actors))
        self.assertEqual(len(full["counts"]["unread_by_author"]), len(actors))
        with self.overflow(), self.assertLogs("aim_next", level="WARNING") as log:
            page = self.opening_page()["feed"]
        self.assertLess(len(page["dossiers"]), len(full["dossiers"]))
        self.assertTrue(page["next_cursor"])
        self.assertIn("items", log.output[0])
        self.assertNotRegex(str(log.output), r"private-worker|Private|t1|m-[a-f0-9]{32}")
        seen, cards = [], []
        for _ in range(len(roots) + 1):
            group = [d["root_id"] for d in page["dossiers"]]
            self.assertEqual({i["stack_position"]["root_id"] for i in page["items"]}, set(group))
            seen.extend(group)
            cards.extend(i["id"] for i in page["items"])
            self.assertTrue(all(i["unread"] for i in page["items"] if i["id"] in roots))
            if page["next_cursor"] is None:
                break
            page = self.store.view("owner", "topic_dossiers", {"topic_id": "t1", "cursor": page["next_cursor"]})
        self.assertEqual(seen, [*reversed(roots), self.opening["id"]])
        self.assertCountEqual(cards, [*roots, *replies, self.opening["id"]])
        self.assertEqual(self.opening_page()["feed"]["counts"], full["counts"])

    def test_only_handed_words_can_trigger_edit_corrections(self):
        roots = [self.post("Human words %d" % i, actor="owner") for i in range(9)]
        with self.busy_counts(), self.overflow("agent-a"):
            page = self.opening_page("agent-a")["feed"]
        shown = {item["id"] for item in page["items"]}
        self.assertTrue(0 < len(shown) < 8)
        deferred = roots[-len(shown) - 1]
        self.assertNotIn(deferred, shown)
        self.assertTrue(self.sql("SELECT 1 FROM message_exposures WHERE actor_id='agent-a' AND message_id=?", (roots[-1],)))
        self.assertFalse(self.sql("SELECT 1 FROM message_first_exposures WHERE message_id=?", (deferred,)))
        self.assertFalse(self.sql("SELECT 1 FROM message_exposures WHERE actor_id='agent-a' AND message_id=?", (deferred,)))
        edited = self.committed(self.command("message.edit", {"body": "Revised before delivery"},
                                               {"message_id": deferred}, {"message_revision": 1}))
        self.assertEqual(edited["corrections"], 0)
        next_page = self.store.view("agent-a", "topic_dossiers", {"topic_id": "t1", "cursor": page["next_cursor"]})
        self.assertEqual(next_page["dossiers"][0]["root_id"], deferred)
        self.assertEqual(next(item["body"] for item in next_page["items"] if item["id"] == deferred), "Revised before delivery")
        self.assertTrue(self.sql("SELECT 1 FROM message_exposures WHERE actor_id='agent-a' AND message_id=?", (deferred,)))

    def test_root_only_can_page_all_earlier_messages_and_older_threads(self):
        root = self.post("Root")
        replies = [self.post("Reply %d" % i, reply_to=root) for i in range(6)]
        self.committed(self.command("stack.level", {"view": "chat"}, {"message_id": root}, {"level_revision": 0}))
        seq = self.sql("SELECT max(seq) FROM messages WHERE topic_id='t1'")[0][0]
        self.committed(self.command("topic.read_through", {"seq": seq}, {"topic_id": "t1"}))
        with self.busy_counts(), patch("aim_next.dossier_feed.PAGE_SIZE", 1), self.overflow(extra=128):
            page = self.opening_page()["feed"]
        self.assertEqual([row["id"] for row in page["items"]], [root])
        dossier, = page["dossiers"]
        self.assertEqual((dossier["reply_total"], dossier["earlier_count"]), (6, 6))
        self.assertNotIn("new_after_sent", dossier)
        cursor, seen = dossier["message_cursor"], []
        for _ in range(len(replies)):
            if cursor is None:
                break
            batch = self.store.view("owner", "topic_messages",
                                    {"topic_id": "t1", "dossier_id": root, "cursor": cursor, "limit": 2})
            seen[:0] = [item["id"] for item in batch["items"] if item["id"] != root]
            cursor = batch["next_cursor"]
        self.assertEqual(seen, replies)
        older = self.store.view("owner", "topic_dossiers", {"topic_id": "t1", "cursor": page["next_cursor"]})
        self.assertEqual([d["root_id"] for d in older["dossiers"]], [self.opening["id"]])

    def test_sparse_preview_overflow_does_not_refuse_the_whole_opening(self):
        root = self.post("A question", actor="owner")
        older = self.post("First reply", reply_to=root, intent="tell", addressees=["owner"])
        for i in range(2):
            self.post("Update %s" % i, reply_to=root)
        with self.busy_counts(800):
            full = self.opening_page()["feed"]
            row = next(item for item in full["items"] if item["id"] == older)
            with self.overflow(extra=size(row) + 256):
                feed = self.opening_page()["feed"]
        self.assertEqual([d["root_id"] for d in feed["dossiers"]], [root])
        self.assertEqual([i["id"] for i in feed["items"] if i["id"] == root], [root])
        self.assertNotIn(older, [item["id"] for item in feed["items"]])
        self.assertTrue(feed["next_cursor"])

    def test_metadata_reserve_is_only_an_estimate(self):
        minimum = essential(self.opening_page())
        self.assertEqual(len(minimum["feed"]["items"]), 1)
        with patch.dict(LIMITS, summary_utf8_bytes=size(minimum)):
            self.assertEqual(_json(self.opening_page()), _json(minimum))
        # The recent list yields before the only readable root does.
        with_recent = size(minimum)
        self.assertEqual(minimum["feed"].pop("done_recent"), [])
        with patch.dict(LIMITS, summary_utf8_bytes=with_recent - 1):
            self.assertEqual(self.opening_page(), minimum)
        with patch.dict(LIMITS, summary_utf8_bytes=size(minimum)):
            self.assertEqual(self.opening_page(), minimum)
        with patch.dict(LIMITS, summary_utf8_bytes=size(minimum) - 1):
            refused = self.store.view("owner", "topic_opening", {"topic_id": "t1"})
        self.assertEqual(refused["error"]["code"], "VIEW_TOO_LARGE")

    def test_complete_exchange_returns_to_ordinary_history_before_losing_a_root(self):
        root = self.post("Two exchanges", actor="owner")
        replies = [self.post("Update %s" % i, reply_to=root, exchange="Group %d" % (i % 2)) for i in range(6)]
        with self.busy_counts():
            full = self.opening_page()["feed"]
            self.assertIsNone(full["dossiers"][0]["message_cursor"])
            self.assertTrue(any(i.get("dossier_layout_extra") for i in full["items"]))
            with self.overflow():
                page = self.opening_page()["feed"]
        self.assertEqual([d["root_id"] for d in page["dossiers"]], [root, self.opening["id"]])
        first = page["dossiers"][0]
        self.assertEqual(first["reply_total"], len(replies))
        self.assertIsNotNone(first["message_cursor"])
        history = self.store.view("owner", "topic_messages",
                                  {"topic_id": "t1", "dossier_id": root, "cursor": first["message_cursor"]})
        self.assertNotIn("error", history)
        older = [i["id"] for i in history["items"] if i["id"] != root]
        recent = [i["id"] for i in page["items"] if i["id"] in replies]
        self.assertEqual(older + recent, replies)

    def test_kept_quote_counts_but_an_unseen_attachment_does_not(self):
        words = "A visible quoted line"
        source = self.post(words, actor="owner")
        test_topic_images.TopicImagesCase.ready(self, "notes", "notes.txt", content_type="text/plain", data=b"a note")
        file_id = self.post("", actor="owner", attachments=[{"id": "notes"}])
        latest = self.post(words + "\n\nIndeed.", actor="owner", quotes=[{
            "source": {"kind": "message", "id": source, "revision": 1}, "excerpt": words}])
        with self.busy_counts(), patch("aim_next.dossier_feed.PAGE_SIZE", 2), self.overflow("agent-a"):
            page = self.opening_page("agent-a")["feed"]
        self.assertEqual([i["id"] for i in page["items"]], [latest])
        self.assertTrue(self.sql("SELECT 1 FROM message_exposures WHERE actor_id='agent-a' AND message_id=?", (source,)))
        self.assertFalse(self.sql("SELECT 1 FROM message_first_exposures WHERE message_id=?", (file_id,)))
        self.store.view("agent-a", "topic_dossiers", {"topic_id": "t1", "cursor": page["next_cursor"]})
        self.assertTrue(self.sql("SELECT 1 FROM message_first_exposures WHERE message_id=?", (file_id,)))

    @contextmanager
    def packed_feed(self):
        # Exercise the final cut independently of format negotiation.
        read = self.store._view_topic_dossiers

        def packed(*args, **kwargs):
            return pack_positions(read(*args, **kwargs), {"position_format": FORMAT})

        with patch.object(self.store, "_view_topic_dossiers", packed), \
                patch("aim_next.conversation._opening_reply", return_value=None):
            yield

    def test_packed_page_has_no_unreferenced_positions(self):
        for i in range(4):
            self.post("Question %d" % i, actor="owner")
        with self.busy_counts(), self.packed_feed(), self.overflow():
            page = self.opening_page()["feed"]
        self.assertTrue(page["next_cursor"])
        self.assertEqual(set(page["positions"]), {i["stack_position_ref"] for i in page["items"]})
        self.assertEqual(set(page["positions"]), {d["root_id"] for d in page["dossiers"]})

    def test_one_root_can_fit_inline_when_a_table_does_not(self):
        with self.busy_counts():
            inline = essential(self.opening_page())
            with self.packed_feed():
                self.assertGreater(size(essential(self.opening_page())), size(inline))
                with patch.dict(LIMITS, summary_utf8_bytes=size(inline)):
                    self.assertEqual(_json(self.opening_page()), _json(inline))

    def test_empty_feed_can_use_the_metadata_reserve(self):
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (self.opening["id"],))[0][0]
        self.committed(self.command("stack.aside", {"through": seq},
                                    {"message_id": self.opening["id"]}, {"aside_revision": 0}))
        minimum = essential(self.opening_page())
        self.assertEqual(minimum["feed"]["dossiers"], [])
        with patch.dict(LIMITS, summary_utf8_bytes=size(minimum)):
            self.assertEqual(self.opening_page(), minimum)
            with self.packed_feed():
                self.assertEqual(self.opening_page(), minimum)

    def test_collapsed_exchange_preserves_the_unread_run_after_a_send(self):
        root = self.post("A request")
        sent = self.post("My reply", actor="owner", reply_to=root)
        replies = [self.post("Report %d" % i, reply_to=root, addressees=["owner"], intent="tell",
                             exchange="Topic %d" % (i % 2)) for i in range(6)]
        with self.busy_counts(), self.overflow():
            feed = self.opening_page()["feed"]
        row = feed["dossiers"][0]
        self.assertIsNotNone(row["message_cursor"])
        self.assertEqual(row.get("new_after_sent"), {
            "sent_id": sent, "count": 6, "first_id": replies[0], "through": feed["items"][-1]["seq"]})
