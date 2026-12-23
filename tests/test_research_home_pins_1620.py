from __future__ import annotations

from unittest.mock import patch

from aim_next.topic_pins import MAX_PINS, _key
from reader_fixture import ReaderCase
import test_topic_pins_1260 as topic_pins
import test_wiki_page_pins_1546 as wiki_pins


class ResearchHomePinCase(ReaderCase):
    pins = topic_pins.TopicPinsCase.pins
    post = topic_pins.TopicPinsCase.post
    set_pin = topic_pins.TopicPinsCase.set_pin
    wiki_pin = wiki_pins.WikiPagePinsCase.wiki_pin
    member = wiki_pins.WikiPagePinsCase.member

    def setUp(self):
        super().setUp()
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-b"}, {"workspace_id": "w1"}))
        self.wiki = self.committed(self.command("wiki.create", {
            "name": "Estuary", "purpose": "learns", "cadence": "on_request",
        }, {"topic_id": "t1"}))["wiki_id"]

    def home(self):
        return self.committed(self.command("knowledge.wiki_questions", {
            "questions": ["When did the eelgrass return?"],
        }, {"wiki_id": self.wiki}))["home_page_id"]

    def finish(self, op=None):
        return self.command("wiki.ran", target={"wiki_id": self.wiki}, actor="agent-b", op=op)

    def change_owner(self, owner):
        revision = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        self.committed(self.command("workspace.owner_set", {"owner_id": owner}, {"workspace_id": "w1"},
                                    {"workspace_revision": revision}))

    def test_first_run_prepends_once_and_respects_unpin_and_replay(self):
        home = self.home()
        manual = [self.post(f"Survey {n}") for n in range(5)]
        for message in manual:
            self.committed(self.set_pin(message))
        before = self.pins()
        result = self.finish("first-run")
        at = self.committed(result)["last_run_ms"]
        first, *others = self.pins()
        self.assertEqual((first["kind"], first["id"], first["pinned_ms"]), ("wiki_page", home, at))
        self.assertEqual(others, before)
        self.committed(self.wiki_pin(home, False))
        self.assertEqual(self.finish("first-run"), result)
        self.committed(self.finish())
        self.assertEqual(self.pins(), before)
        self.committed(self.wiki_pin(home))
        self.assertEqual([pin["id"] for pin in self.pins()], [*manual, home])

    def test_current_human_owner_only_and_only_in_the_wiki_topic(self):
        home = self.home()
        self.member(True)
        self.committed(self.set_pin(self.opening["id"]))
        before = self.pins()
        self.change_owner("other-reader")
        self.committed(self.finish())
        self.assertEqual(self.pins(), before)
        self.assertEqual([p["id"] for p in self.pins("other-reader")], [home])
        conversation = self.sql("SELECT id FROM topics WHERE workspace_id='w1' AND kind='conversation'")[0][0]
        self.assertEqual(self.pins("other-reader", conversation), [])

    def test_existing_home_stays_in_its_original_position(self):
        home = self.home()
        self.committed(self.set_pin(self.opening["id"]))
        self.committed(self.wiki_pin(home))
        before = self.pins()
        self.committed(self.finish())
        self.assertEqual(self.pins(), before)

    def test_full_list_preserves_manual_pins_and_skips_later_retries(self):
        self.home()
        for n in range(MAX_PINS):
            self.committed(self.set_pin(self.post(f"Survey {n}")))
        before = self.pins()
        self.committed(self.finish())
        self.assertEqual(self.pins(), before)
        self.committed(self.set_pin(before[0]["id"], pinned=False))
        self.committed(self.finish())
        self.assertEqual(self.pins(), before[1:])

    def test_stale_manual_target_frees_the_last_slot_before_the_limit_check(self):
        home = self.home()
        manual = [self.post(f"Survey {n}") for n in range(MAX_PINS)]
        for message in manual:
            self.committed(self.set_pin(message))
        self.committed(self.command("message.unsend", target={"message_id": manual[-1]}))
        self.committed(self.finish())
        self.assertEqual([p["id"] for p in self.pins()], [home, *manual[:-1]])

    def test_retired_home_is_skipped(self):
        home = self.home()
        self.sql("UPDATE knowledge_pages SET state='retired' WHERE id=?", (home,))
        self.committed(self.finish())
        self.assertEqual(self.pins(), [])

    def test_keeps_wiki_does_not_attempt_a_first_run_pin(self):
        wiki = self.committed(self.command("wiki.create", {
            "name": "Inventory", "purpose": "keeps", "keeper_id": "agent-a",
        }, {"topic_id": "t1"}))["wiki_id"]
        with patch.object(self.store, "_research_home", wraps=self.store._research_home) as lookup:
            self.committed(self.command("wiki.ran", target={"wiki_id": wiki}, actor="agent-a"))
            lookup.assert_not_called()
        self.assertEqual(self.pins(), [])

    def test_missing_home_does_not_pin_a_page_created_after_the_first_run(self):
        self.committed(self.finish())
        self.home()
        self.committed(self.finish())
        self.assertEqual(self.pins(), [])

    def test_only_a_current_home_at_position_zero_qualifies(self):
        home = self.home()
        self.sql("UPDATE knowledge_wiki_pages SET position=1 WHERE page_id=?", (home,))
        self.committed(self.finish())
        self.assertEqual(self.pins(), [])

    def test_agent_owner_does_not_receive_private_pins(self):
        self.home()
        self.change_owner("agent-a")
        self.committed(self.finish())
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key=?", (_key("agent-a", "t1"),)), [])
        self.assertEqual(self.pins(), [])

    def test_closed_outcome_keeps_the_existing_run_refusal_and_does_not_try_to_pin(self):
        self.home()
        revision = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        self.committed(self.command("outcome.end_set", {"state": "archived"}, {"workspace_id": "w1"},
                                    {"workspace_revision": revision}))
        with patch.object(self.store, "_check_new_pin", wraps=self.store._check_new_pin) as check:
            self.rejected(self.finish(), "OUTCOME_ARCHIVED")
            check.assert_not_called()
        self.assertEqual(self.pins(), [])

    def test_unreadable_saved_pins_do_not_block_or_get_replaced_by_a_run(self):
        self.home()
        key = _key("owner", "t1")
        self.sql("INSERT INTO metadata(key,value) VALUES (?,?)", (key, "{}"))
        self.committed(self.finish())
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key=?", (key,)), [("{}",)])
