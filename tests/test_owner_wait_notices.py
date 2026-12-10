from __future__ import annotations

import sqlite3
import time
from unittest import mock

from aim_next import owner_wait_notices
from test_source_item_covers import Fixture
from test_wake_contract import own_cases


@own_cases
class OwnerWaitNoticeCase(Fixture):
    def cover_at(self, root, at, **fields):
        with mock.patch("aim_next.stacks._now_ms", return_value=at):
            return self.cover(root, **fields)

    def schedule_at(self, at):
        with sqlite3.connect(self.path) as db:
            owner_wait_notices.schedule(db, at)

    def settle_at(self, at):
        with mock.patch("aim_next.delivery._now_ms", return_value=at):
            return self.store.settle_health_due(at)

    def notices(self):
        return self.sql("SELECT id,body,private_to FROM messages "
                        "WHERE author_id='theseus' AND body LIKE 'Health: %dossier%wait on you%' ORDER BY seq")

    def test_daily_notice_is_private_and_ages_only_current_cover_waits(self):
        start = time.time_ns() // 1_000_000
        day = owner_wait_notices.DAY_MS
        old = self.post("An older dossier")
        new_wait = self.post("An older dossier with a new wait")
        cleared = self.post("A settled dossier")
        wait = [{"text": "Choose a bridge", "default": "Keep the bridge"}]
        self.cover_at(old, start, waiting=wait)
        self.cover_at(old, start + day // 2, stands="A later status update")
        self.cover_at(new_wait, start + day - 1, waiting=wait)
        self.cover_at(cleared, start, waiting=wait)
        self.cover_at(cleared, start + day - 1, waiting=[])
        due = start + day + 1
        self.schedule_at(due)

        self.assertEqual(self.settle_at(due)["status"], "settled")
        [(message_id, body, recipient)] = self.notices()
        self.assertEqual(recipient, "owner")
        self.assertIn(old, body)
        self.assertNotIn(new_wait, body)
        self.assertNotIn(cleared, body)
        args = {"source_ref": {"kind": "message", "id": message_id}}
        self.assertIn(old, self.store.view("owner", "source", args)["body"])
        self.assertEqual(self.store.view("agent-a", "source", args)["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.sql("SELECT recipient_id FROM deliveries WHERE message_id=?", (message_id,)), [("owner",)])
        self.settle_at(due)
        self.assertEqual(len(self.notices()), 1)

    def test_a_changed_snapshot_cannot_send_a_settled_wait(self):
        start = time.time_ns() // 1_000_000
        root = self.post("An old wait that is about to settle")
        self.cover_at(root, start, waiting=[{"text": "Choose a route", "default": "Keep the route"}])
        due = start + owner_wait_notices.DAY_MS + 1
        self.schedule_at(due)
        read_draft = self.store._read_owner_wait_notices

        def draft(db, fence, now):
            plan = read_draft(db, fence, now)
            self.cover_at(root, now, waiting=[])
            return plan

        with mock.patch.object(self.store, "_read_owner_wait_notices", draft):
            self.assertEqual(self.settle_at(due)["status"], "settled")
        self.assertEqual(self.notices(), [])
        self.assertEqual(self.settle_at(due + 1000)["status"], "settled")
        self.assertEqual(self.notices(), [])

    def test_a_new_payload_kind_ages_from_its_own_cover_revision(self):
        start = time.time_ns() // 1_000_000
        day = owner_wait_notices.DAY_MS
        root = self.post("An older deliverable")
        source = self.post("The deliverable", actor="agent-a", reply_to=root)
        payload = {"text": "Review the deliverable", "message_id": source}
        self.cover_at(root, start, payload=dict(payload, kind="answer"))
        self.cover_at(root, start + day - 1, payload=dict(payload, kind="decision"))

        due = start + day + 1
        self.schedule_at(due)
        self.assertEqual(self.settle_at(due)["status"], "settled")
        self.assertEqual(self.notices(), [])

        next_due = due + day
        self.assertEqual(self.settle_at(next_due)["status"], "settled")
        [(_, body, recipient)] = self.notices()
        self.assertEqual(recipient, "owner")
        self.assertIn(source, body)

    def test_an_old_preview_keeps_its_label_when_a_new_question_arrives(self):
        start = time.time_ns() // 1_000_000
        root = self.post("A mixed dossier")
        preview = self.post("The preview", actor="agent-a", reply_to=root)
        self.cover_at(root, start, payload={"text": "Review the preview", "message_id": preview,
                                           "kind": "preview"})
        question = "Can you also check the title?"
        ask_wait = {"root_id": root, "cover_revision": self.shown(root)["cover_revision"],
                    "questions": [{"actor_id": "owner", "text": question, "options": [], "default": None,
                                   "reason": "The title needs a free-text answer"}]}
        with mock.patch("aim_next.conversation._now_ms", return_value=start + owner_wait_notices.DAY_MS):
            ask = self.post(question, actor="agent-a", reply_to=root, intent="ask",
                            addressees=["owner"], ask_wait=ask_wait)

        due = start + 25 * 60 * 60_000
        self.schedule_at(due)
        self.assertEqual(self.settle_at(due)["status"], "settled")
        [(_, body, recipient)] = self.notices()
        self.assertEqual(recipient, "owner")
        self.assertIn(f"[Open item to accept](?topic=t1&message={preview}) · 25 hours", body)
        self.assertNotIn(ask, body)
