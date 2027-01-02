from __future__ import annotations

"""770 sources and privacy, through Core and CLI in isolated records."""

import sqlite3

from aim_next.cover_values import shown
from test_dossier_covers import CoverCase


class WaitSource770Case(CoverCase):
    def weekend_passage(self, root):
        # This fixture explicitly answers "weekend" in its known opening.
        return {"source": {"kind": "message", "id": root, "revision": 1}, "start": 6, "end": 13}

    def dossier(self):
        root = self.post("Which weekend suits the cabin trip?")
        passage = self.weekend_passage(root)
        answer = self.post("The second weekend: the lake is open and the road is clear.",
                           actor="agent-a", reply_to=root, reply_passage=passage)
        note = self.post("I checked the road report too.", actor="agent-b", reply_to=root, reply_passage=passage)
        return root, answer, note

    def wait(self, **fields):
        return dict(text="Choose a date", default="Keep the current date", **fields)

    def projected(self, wait):
        seq, author, sent = self.sql("SELECT seq,author_id,sent_ms FROM messages WHERE id=?",
                                     (wait.get("ask_id") or wait["message_id"],))[0]
        return dict(wait, source_seq=seq, author_id=author, sent_ms=sent)

    def test_recorded_source_roundtrips_all_cover_views_and_partial_updates(self):
        root, source, _ = self.dossier()
        wait = self.wait(message_id=source)
        self.committed(self.cover(root, {"waiting": [wait]}))
        self.assertEqual(self.rows()[-1][0]["waiting"], [wait])
        for actor in ("owner", "agent-a", "agent-b"):
            expected = [self.projected(wait) if actor == "owner" else wait]
            self.assertEqual(self.shown(root, actor)["waiting"], expected)
            self.assertEqual(self.store.view(actor, "dossier_cover", {"message_id": source})["cover"]["waiting"], expected)
            placed = self.store.view(actor, "stack_positions", {"topic_id": "t1", "message_ids": [source]})
            self.assertEqual(placed["items"][0]["stack_position"]["cover"]["waiting"], expected)
        self.committed(self.cover(root, {"stands": "A date is pending"}, revision=1))
        self.assertEqual(self.rows()[-1][0]["waiting"], [wait])

    def test_cli_records_the_supplied_reply_before_resolving_its_root(self):
        root, source, _ = self.dossier()
        code, out, err = self.run_cli("cover", source, "--nature", "Question", "--stands", "A date is pending.",
                                      "--waits", "Choose a date", "--default", "Keep the current date")
        self.assertEqual((code, err), (0, ""), out)
        self.assertEqual(self.shown(root)["waiting"], [self.projected(self.wait(message_id=source))])

    def test_cli_refuses_to_link_a_manual_wait_to_the_owners_own_root(self):
        root, _, _ = self.dossier()
        code, out, err = self.run_cli("cover", root, "--nature", "Question",
                                      "--waits", "Choose a date", "--default", "Keep the current date")
        self.assertEqual((code, out), (2, ""), err)
        self.assertIn("Send them an Ask instead", err)
        self.assertEqual(self.rows(), [])

    def test_omitted_and_null_sources_are_not_backfilled(self):
        root, _, _ = self.dossier()
        waits = [self.wait(), self.wait(message_id=None)]
        self.committed(self.cover(root, {"waiting": waits}))
        self.committed(self.cover(root, {"stands": "Still waiting"}, revision=1))
        self.assertEqual(self.shown(root)["waiting"], waits)
        self.assertEqual(self.rows()[-1][0]["waiting"], waits)

    def test_membership_and_whisper_refusals_are_atomic(self):
        root, source, _ = self.dossier()
        other = self.post("Another dossier")
        private = self.post("A private reply", reply_to=root, whisper=True, addressees=["agent-a"])
        self.committed(self.cover(root, {"waiting": [self.wait(message_id=source)]}))
        before = self.rows()
        for message, actor, code in ((other, "agent-a", "INVALID_ARGUMENT"),
                                     ("m-" + "0" * 32, "agent-a", "INVALID_ARGUMENT"),
                                     (private, "agent-a", "WHISPER_STAYS_PRIVATE"),
                                     (private, "agent-b", "INVALID_ARGUMENT")):
            with self.subTest(message=message, actor=actor):
                self.rejected(self.cover(root, {"stands": "Must not stick", "waiting": [self.wait(message_id=message)]},
                                         revision=1, actor=actor), code)
                self.assertEqual(self.rows(), before)

    def test_a_private_dossier_can_link_its_own_private_source(self):
        root = self.post("Private dossier", whisper=True, addressees=["agent-a"])
        source = self.post("Private detail", actor="agent-a", reply_to=root, whisper=True,
                           addressees=["owner"])
        self.committed(self.cover(root, {"waiting": [self.wait(message_id=source)]}))
        self.assertEqual(self.shown(root, "agent-a")["waiting"][0]["message_id"], source)
        self.assertEqual(self.shown(root, "agent-b"), "absent")

    def test_projection_filters_both_sources_without_mutating_the_record(self):
        root, public, _ = self.dossier()
        private = self.post("Private source", reply_to=root, whisper=True, addressees=["agent-a"])
        # Read-side defense against old/recovered values: even a stored hidden
        # source must not escape through a cover. No live records are changed.
        waits = [self.wait(message_id=private, ask_id=public), self.wait(ask_id=private),
                 self.wait(message_id=public, ask_id=private)]
        value = dict(stands=None, waiting=waits, payload=None)
        with sqlite3.connect(str(self.path)) as db:
            db.row_factory = sqlite3.Row
            owner = shown(db, "owner", value, "agent-a", 1, "owner", root=root)["waiting"]
            outsider = shown(db, "agent-b", value, "agent-a", 1, "owner", root=root)["waiting"]
        # The visible source is an ordinary reply. Its recovered ask_id
        # must not turn it into a question or offer a Check action.
        self.assertNotIn("check", owner[0])
        self.assertEqual(owner, [self.projected(wait) for wait in waits])
        self.assertEqual(outsider, [self.wait(ask_id=public), self.wait(), self.wait(message_id=public)])
        self.assertEqual(value["waiting"], waits, "reader projection never edits stored values")

        # Recreate the stale link in this fixture so a direct Check request
        # cannot post a follow-up question about the ordinary reply either.
        self.committed(self.cover(root, {"waiting": [self.wait()]}))
        self.sql("UPDATE message_acts SET value=json_set(value,'$.waiting[0].ask_id',?) "
                 "WHERE message_id=? AND kind='cover' AND revision=1", (public, root))
        self.rejected(self.command("for_you.check", target={"ask_id": public}), "ASK_NOT_WAITING")

    def test_existing_ask_and_answer_fence_survive_manual_wait_writes(self):
        root, source, _ = self.dossier()
        question = dict(actor_id="owner", text="Choose a date?", options=["Keep", "Move"], default="Keep", reason=None)
        ask = self.post("Choose a date?", actor="agent-a", reply_to=root, intent="ask", addressees=["owner"],
                        go_ahead=True, ask_wait=dict(root_id=root, cover_revision=0, questions=[question]),
                        reply_passage=self.weekend_passage(root))
        before = self.shown(root)["waiting"][0]
        self.assertEqual((before["ask_id"], before["go_ahead"], before["answer_revision"]), (ask, True, 0))
        manual = self.wait(message_id=source)
        self.committed(self.cover(root, {"waiting": [manual]}, revision=1))
        linked, preserved = self.shown(root)["waiting"]
        self.assertEqual({key: linked[key] for key in manual}, manual)
        self.assertEqual(preserved, before)
        self.assertNotIn("go_ahead", self.shown(root, "agent-b")["waiting"][1])
        self.committed(self.command("message.answer", {"answer": "yes"}, target={"message_id": ask},
                                    expected={"answer_revision": 0}, actor="owner"))
        self.assertEqual(self.shown(root)["waiting"], [linked])

