from __future__ import annotations

from contextlib import closing
from unittest.mock import patch

from aim_next import cover_values, snoozes, store
from aim_next.delivery import _now_ms
from reader_fixture import ReaderCase
import test_question_resolution_932 as questions
import test_message_edit as edits


class CoverSnoozeCase(ReaderCase):
    ask = questions.QuestionResolution932.ask
    member = edits.EditCase.member

    def test_one_visible_batch_per_cover_and_separate_timers_on_the_same_ask(self):
        self.member("other-reader", True)
        ask = self.ask(asked=["owner", "other-reader"])
        until = _now_ms() + 3600000
        target = {"message_id": ask}
        for index, reader in enumerate(("owner", "other-reader")):
            self.committed(self.command("ask.snooze", {"until_ms": until + index}, target, actor=reader))

        def waits(actor):
            cover = self.store.view(actor, "dossier_cover", target)["cover"]
            return {wait["actor_id"]: wait.get("snoozed") for wait in cover["waiting"]}

        with patch.object(snoozes, "badges", wraps=snoozes.badges) as batch:
            self.assertEqual(waits("agent-a"), {
                "owner": [{"actor_id": "owner", "until_ms": until}],
                "other-reader": [{"actor_id": "other-reader", "until_ms": until + 1}],
            })
            batch.assert_called_once()
        with patch("aim_next.snoozes._now_ms", return_value=until):
            self.assertEqual(waits("owner"), {"owner": None, "other-reader": [
                {"actor_id": "other-reader", "until_ms": until + 1}]})
        self.committed(self.command("ask.unsnooze", {"if_until_ms": until}, target))
        self.assertIsNone(waits("owner")["owner"])

    def test_hidden_or_unlinked_sources_never_supply_a_badge(self):
        ask = self.ask()
        private = self.committed(self.command("message.post", {
            "body": "Private", "whisper": True, "addressees": ["agent-a"], "reply_to": ask
        }, {"topic_id": "t1"}))["message_id"]
        # Exercise a stored link that is no longer visible to the reader.
        value = dict(cover_values.EMPTY_COVER, waiting=[
            {"text": "Hidden", "ask_id": private, "actor_id": "owner"},
            {"text": "Unlinked", "message_id": ask},
            {"text": "Owner", "ask_id": ask}])
        pairs = []
        until = _now_ms() + 3600000

        def timers(db, keys):
            pairs.extend(keys)
            return {pair: until for pair in pairs}

        with closing(store._connect(self.path)[0]) as db, patch.object(snoozes, "badges", timers):
            rows = cover_values.shown(db, "agent-b", value, "agent-a", _now_ms(), "owner", root=ask)["waiting"]
        self.assertNotIn("ask_id", rows[0])
        self.assertEqual(pairs, [("owner", ask)])
        self.assertNotIn("snoozed", rows[0])
        self.assertNotIn("snoozed", rows[1])
        self.assertEqual(rows[2]["snoozed"], [{"actor_id": "owner", "until_ms": until}])
