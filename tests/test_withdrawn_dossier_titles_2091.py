"""An Ask can stop naming its dossier for one reader without changing the source."""
from __future__ import annotations

from contextlib import closing

from aim_next import store
from aim_next.delivery import _now_ms
from aim_next.dossier_feed import dossier_openings
from reader_fixture import ReaderCase
import test_question_resolution_932 as questions
import test_topic_pins_1260 as pins


class WithdrawnDossierTitles(ReaderCase):
    ask = questions.QuestionResolution932.ask
    set_pin = pins.TopicPinsCase.set_pin
    pins = pins.TopicPinsCase.pins
    words = "Is the track open?"

    def setUp(self):
        super().setUp()
        self.root = self.ask(actor="owner", asked=["agent-a"], body=self.words)
        self.reply = self.ask(reply_to=self.root, body="Reopen tomorrow?")

    def withdraw(self):
        self.committed(self.command("message.withdraw", target={"message_id": self.root}))

    def rail(self, section="items"):
        page = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})
        return next(row["title"] for row in page[section] if row["root_id"] == self.root)

    def check_titles(self, expected):
        self.assertEqual(self.rail(), expected)
        page = self.store.view("owner", "for_you", {"workspace_id": "w1", "window": True})
        self.assertEqual(next(row["title"] for row in page["items"] if row["root_id"] == self.root), expected)
        page = self.store.view("owner", "topic_messages", {
            "topic_id": "t1", "message_ids": [self.reply], "include_dossier_title": True})
        item, = page["items"]
        self.assertEqual(item["stack_position"]["root_id"], self.root)
        self.assertEqual(item["dossier_title"], expected)

    def test_withdraw_then_name_and_clear_while_snoozed(self):
        self.check_titles(self.words)
        self.withdraw()
        self.check_titles("Dossier")
        self.committed(self.command("ask.snooze", {"until_ms": _now_ms() + 3600000}, {"message_id": self.reply}))
        self.assertEqual(self.rail("snoozed"), "Dossier")
        for revision, name in enumerate(("Harbor schedule", "")):
            self.committed(self.command("stack.name", {"name": name}, {"message_id": self.root},
                                        {"name_revision": revision}))
            self.assertEqual(self.rail("snoozed"), name or "Dossier")

    def test_minted_name_wins_for_both_readers(self):
        self.committed(self.command("stack.name", {"name": "Track schedule", "minted": True},
                                    {"message_id": self.root}, {"name_revision": 0}, actor="agent-a"))
        self.withdraw()
        self.check_titles("Track schedule")
        for reader in ("owner", "agent-a"):
            dossier = self.source({"kind": "message", "id": self.reply}, reader)["dossier"]
            self.assertEqual(dossier["name"]["text"], "Track schedule")

    def test_one_opening_read_per_batch_and_exact_source_for_both_readers(self):
        self.withdraw()
        db, _ = store._connect(self.path)
        with closing(db):
            for reader, expected in (("owner", "Dossier"), ("agent-a", self.words)):
                traced = []
                db.set_trace_callback(traced.append)
                _, titles = dossier_openings(db, reader, {"workspace_id": "w1"}, [self.root, self.opening["id"]], {})
                self.assertEqual(len(traced), 1, traced)
                self.assertEqual(titles[self.root], {"title": expected})
                source = self.source({"kind": "message", "id": self.root}, reader)
                self.assertEqual(source["body"], self.words)
                self.assertEqual(source["withdrawal"]["by"], "owner")
                dossier = self.source({"kind": "message", "id": self.reply}, reader)["dossier"]
                self.assertEqual(dossier["root_id"], self.root)
                self.assertEqual(dossier["first"]["body"], self.words)
                self.assertEqual(dossier["first"].get("own_withdrawn", False), reader == "owner")

    def test_star_and_dossier_pin_keep_root_without_changing_the_message_pin(self):
        self.committed(self.command("message.star", {"starred": True}, {"message_id": self.reply}, {"star_revision": 0}))
        for kind in ("dossier", "message"):
            self.committed(self.set_pin(self.root, kind))
        self.withdraw()
        star, = self.store.view("owner", "stars", {"topic_id": "t1"})["items"]
        self.assertEqual(star["dossier"]["id"], self.root)
        self.assertTrue(star["dossier"]["own_withdrawn"])
        self.assertEqual({pin["kind"]: pin["title"] for pin in self.pins()},
                         {"dossier": "Dossier", "message": "Withdrawn message"})
