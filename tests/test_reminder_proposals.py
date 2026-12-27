from __future__ import annotations

"""Synthetic event files, native Theseus choices and a temporary Core only."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timezone
import io
import json
import unittest
from unittest.mock import patch

from aim_next import imessage_reply, reminder_proposals as proposals
from aim_next.cadence_plan import HOUR_MS as HOUR, MINUTE_MS as MINUTE
from aim_next.contract import Refusal
from aim_next.reminder_time import display_time, suggested_time
from test_imessage_intake import ASSISTANT, GUID, OTHER, RELAY, IntakeFixture
from tools.review_imessage_reply import main


def utc(text):
    return int(datetime.fromisoformat(text).replace(tzinfo=timezone.utc).timestamp() * 1000)


TZ = "America/Los_Angeles"
SENT = utc("2026-12-24T17:15")
OLD = SENT + 4 * HOUR
MOVE = SENT + HOUR
LEAVE = "Leave unchanged"


class TimeCase(unittest.TestCase):
    def test_elapsed_time_crosses_dates_and_clock_changes(self):
        spring = utc("2027-03-14T09:30")
        self.assertEqual(display_time(suggested_time("in an hour", spring, TZ), TZ),
                         "2027-03-14 03:30-07:00 America/Los_Angeles")
        stamp = utc("2026-12-31T07:45:03.123")
        self.assertEqual(suggested_time("in 45 minutes", stamp, TZ), stamp + 45 * MINUTE)
        self.assertEqual(suggested_time("Tomorrow at 3 pm", stamp, TZ), utc("2026-12-31T23:00"))
        self.assertEqual(suggested_time("tomorrow 15:00", stamp, "UTC"), utc("2027-01-01T15:00"))
        self.assertEqual(suggested_time("2027-01-02 at 12:00 am", stamp, TZ), utc("2027-01-02T08:00"))

    def test_unclear_or_impossible_dates_and_extra_words_have_no_target(self):
        for words in ("2027-03-14 02:30", "2027-11-07 01:30", "2027-02-29 14:00", "tomorrow 3:45",
                      "tomorrow at 13 pm", "tomorrow 30:00", "10:30 am", "in 0 minutes", "in an hour\nyes",
                      "in an hour and send it", "yes", "stop", "yesterday", "next Thursday"):
            with self.subTest(words=words):
                self.assertIsNone(suggested_time(words, SENT, TZ))


class TeamCase(IntakeFixture):
    def test_configure_refuses_a_shared_outcome_even_with_only_one_extra_agent(self):
        self.committed(self.command("workspace.create", dict(id="review", title="Shared", team=[ASSISTANT, "agent-b"])))
        with self.assertRaises(Refusal):
            proposals.configure(self.store, person="owner", workspace="review", alias="synthetic")
        self.assertFalse(self.sql("SELECT 1 FROM metadata WHERE key=?", (proposals.ROUTE,)))
        self.assertFalse(self.sql("SELECT 1 FROM topics WHERE workspace_id='review' AND kind<>'conversation'"))


class ReviewCase(IntakeFixture):
    def setUp(self):
        self.now = SENT - MINUTE
        clock = patch("time.time", side_effect=lambda: self.now / 1000)
        clock.start()
        self.addCleanup(clock.stop)
        super().setUp()
        self.data.update(text="in an hour", sent_ms=SENT)
        self.put(self.file, self.data)
        self.committed(self.command("participation.set", {"actor_id": "agent-b", "present": True},
                                    target={"topic_id": "t1"}))
        self.root_id = self.opening["id"]
        self.target = {"message_id": self.root_id}
        self.actions = [dict(id="groceries", text="Groceries", owner=ASSISTANT),
                        dict(id="dentist", text="Dentist", owner=ASSISTANT),
                        dict(id="another", text="Not mine", owner="agent-b"),
                        dict(id="warned", text="Shopping list", owner=ASSISTANT, risky="External message.")]
        self.cover(self.actions)
        self.config()
        self.committed(self.command("workspace.create", dict(id="review", title="Private reminders", team=[ASSISTANT])))
        self.assertTrue(proposals.configure(self.store, person="owner", workspace="review", alias="synthetic"))
        self.review_topic = self.sql("SELECT id FROM topics WHERE workspace_id='review' AND kind<>'conversation'")[0][0]

    def test_group_cannot_reach_direct_reminder_review_even_when_alias_matches(self):
        imessage_reply.configure(self.store, person="owner", alias="fixture-direct", recipient="fixture@example.invalid")
        imessage_reply.configure_group(self.store, alias="synthetic", display="Fixture Chat",
                                       members={"first": "owner", "second": "other-reader"})
        self.event(v=2, **{"from": "second"})
        self.assertEqual(self.assistant.read(GUID)["reply_context"]["sender_id"], "other-reader")
        with self.assertRaises(Refusal):
            proposals.review(self.assistant, GUID)
        self.assertFalse(self.messages())
        self.assertFalse(self.receipt.exists())

    def cover(self, actions, revision=0):
        return self.committed(self.command("stack.cover", {"nature": "Tracking", "actions": actions},
                                           self.target, {"cover_revision": revision}, actor=ASSISTANT))

    def config(self, action="groceries", value=None, *, remove=False):
        schedule = value or dict(kind="once", once_at=OLD, tz=TZ)
        return self.committed(self.command("action.schedule",
                                           dict(action_id=action, schedule=None if remove else schedule),
                                           self.target, {"cover_revision": 1}))

    def state(self, action="groceries"):
        return json.loads(self.sql("SELECT value FROM metadata WHERE key=?",
                                   ("action-schedule:" + self.root_id + ":" + action,))[0][0])

    def event(self, guid=GUID, text="in an hour", **fields):
        self.now = max(SENT + 5 * MINUTE, self.now)
        self.put(self.status, dict(self.lease, expires_ms=self.now + MINUTE))
        self.put(self.replies / (guid + ".json"), dict(self.data, guid=guid, text=text, **fields))
        self.receiver.receive(guid)

    def offer(self, guid=GUID, **kwargs):
        self.event(guid, **kwargs)
        return proposals.review(self.assistant, guid)["proposal_id"]

    def choose(self, ask, ordinal=0, actor="owner", op=None, revision=1):
        return self.command("message.choose", {"ordinal": ordinal}, {"message_id": ask},
                            {"message_revision": revision}, actor, op)

    def question(self, ask):
        active, value = self.sql("SELECT active,value FROM ask_cover_links WHERE ask_id=?", (ask,))[0]
        self.assertTrue(active)
        return json.loads(value)

    def messages(self):
        return self.sql("SELECT id,body FROM messages WHERE topic_id=? AND author_id=? ORDER BY seq",
                        (self.review_topic, ASSISTANT))

    def moves(self):
        return self.sql("SELECT id FROM operations WHERE kind='action.schedule' AND id LIKE 'reminder-move-%'")

    def test_reply_and_forward_are_private_identical_proposals_until_an_explicit_choice(self):
        prior = self.state()
        with patch("aim_next.owner_signal.record_ask") as external:
            first, second = self.offer(), self.offer(OTHER)
            external.assert_not_called()
        self.assertNotEqual(first, second)
        self.assertEqual(self.state(), prior)
        self.assertEqual(self.moves(), [])
        for ask in (first, second):
            question = self.question(ask)
            self.assertEqual(question["default"], LEAVE)
            self.assertEqual(question["options"], ["Move to 2026-12-24 10:15-08:00 America/Los_Angeles", LEAVE])
            self.assertIn("Groceries", question["text"])
            self.assertEqual(self.sql("SELECT recipient_id FROM deliveries WHERE message_id=?", (ask,)), [("owner",)])
            for actor in ("agent-b", "other-reader", "outsider"):
                self.rejected(self.store.view(actor, "topic_messages", {"topic_id": self.review_topic}), "FORBIDDEN")
        self.committed(self.choose(first, 1))
        self.assertEqual(self.state(), prior)
        answer = self.committed(self.choose(second, op="save-reply"))
        self.assertEqual(self.committed(self.choose(second, op="save-reply")), answer)
        self.assertEqual(self.state()["once_at"], MOVE)
        self.assertEqual(self.state()["next_due_ms"], MOVE)
        self.assertEqual(self.moves(), [("reminder-move-" + answer["choice"]["reply_id"],)])
        saved = json.loads(self.sql("SELECT value FROM metadata WHERE key=?", (proposals.ASK + second,))[0][0])
        moved = self.sql("SELECT value FROM metadata WHERE key=?", (proposals.MOVED + saved["matches"][0]["revision"],))
        self.assertEqual(moved, [(json.dumps(answer["choice"]["reply_id"]),)])
        self.assertIn("Saved. Groceries moved to 2026-12-24 10:15", self.messages()[-1][1])

    def test_select_then_confirm_exact_target(self):
        self.config("dentist", dict(kind="once", tz="UTC", once_at=OLD + HOUR))
        ask = self.offer()
        q = self.question(ask)
        self.assertEqual(q["default"], LEAVE)
        self.assertIn("Dentist", q["options"][1])
        self.committed(self.choose(ask, 1))
        self.assertEqual(self.state("dentist")["once_at"], OLD + HOUR)
        confirm = self.messages()[-1][0]
        self.assertEqual(self.question(confirm)["options"], ["Move to 2026-12-24 18:15+00:00 UTC", LEAVE])
        self.committed(self.choose(confirm))
        self.assertEqual(self.state("dentist")["once_at"], MOVE)
        self.assertEqual(self.state()["once_at"], OLD)

    def test_ineligible_schedules_and_untrusted_inputs_only_report_information(self):
        self.config("another")
        self.config("dentist", dict(kind="every_hours", every_hours=3, tz=TZ))
        self.config(value=dict(paused=True))
        for i, text in enumerate(("in an hour", "yes", "stop", "10 am", "forward this to somebody")):
            ask = self.offer(GUID[:-1] + str(i), text=text)
            self.assertEqual(self.sql("SELECT active FROM ask_cover_links WHERE ask_id=?", (ask,)), [])
            self.assertIn("Nothing moved", self.messages()[-1][1])
            self.assertNotIn(text, self.messages()[-1][1])
        self.assertEqual(self.moves(), [])

    def test_repeated_delivery_and_restart_after_reader_cleanup(self):
        self.event()
        with patch.object(type(self.spool), "acknowledge", side_effect=OSError):
            with self.assertRaises(OSError):
                proposals.review(self.assistant, GUID)
        self.assertFalse(self.receipt.exists())
        original = self.messages()
        self.assertEqual(len(original), 1)
        self.assertEqual(proposals.review(self.intake(ASSISTANT), GUID)["proposal_id"], original[0][0])
        self.assertEqual(self.receipt.read_text(), GUID)
        self.file.unlink()
        self.assertEqual(proposals.review(self.intake(ASSISTANT), GUID)["proposal_id"], original[0][0])
        self.assertEqual(self.messages(), original)
        self.assertEqual(self.moves(), [])

    def test_concurrent_choices_against_one_revision_only_move_once(self):
        asks = (self.offer(), self.offer(OTHER))
        with ThreadPoolExecutor(2) as pool:
            answers = list(pool.map(lambda ask: self.choose(ask, op=ask), asks))
        for answer in answers:
            self.committed(answer)
        self.assertEqual(len(self.moves()), 1)
        self.assertEqual(self.state()["once_at"], MOVE)
        reports = [text for _, text in self.messages()[2:]]
        self.assertEqual(sum("Saved." in text for text in reports), 1)
        self.assertEqual(sum(text.endswith(proposals.STALE) for text in reports), 1)

    def test_schedule_only_change_restored_to_identical_settings_invalidates_old_choice(self):
        ask = self.offer()
        self.config(value=dict(paused=True))
        self.config(value=dict(paused=False))
        prior = self.state()
        self.committed(self.choose(ask))
        self.assertEqual(self.state(), prior)
        self.assertTrue(self.messages()[-1][1].endswith(proposals.STALE))
        self.assertFalse(self.moves())

    def test_deleted_and_recreated_action_cannot_reuse_a_choice(self):
        ask = self.offer()
        self.config(remove=True)
        self.config()
        self.committed(self.choose(ask))
        self.assertEqual(self.state()["once_at"], OLD)
        self.assertFalse(self.moves())

    def test_changed_cover_and_renamed_action_do_not_inherit_the_choice(self):
        ask = self.offer()
        self.cover([dict(self.actions[0], text="New purpose")], revision=1)
        self.committed(self.choose(ask))
        self.assertTrue(self.messages()[-1][1].endswith(proposals.STALE))
        self.assertEqual(self.state()["once_at"], OLD)

    def test_target_expiring_during_the_schedule_command_is_reported_privately(self):
        ask = self.offer()
        self.now = MOVE - 1

        def tick():
            self.now = MOVE
            return self.now

        with patch("aim_next.cover_runs._now_ms", side_effect=tick):
            self.committed(self.choose(ask))
        self.assertTrue(self.messages()[-1][1].endswith(proposals.STALE))
        self.assertFalse(self.moves())
        self.assertEqual(self.state()["once_at"], OLD)

    def test_elapsed_target_and_elapsed_reminder_are_both_rechecked_at_confirmation(self):
        first = self.offer()
        second = self.offer(OTHER, text="in 8 hours")
        self.now = MOVE
        self.committed(self.choose(first))
        self.now = OLD
        self.committed(self.choose(second))
        self.assertEqual(sum(s.endswith(proposals.STALE) for _, s in self.messages()), 2)
        self.assertEqual(self.state()["once_at"], OLD)
        self.assertFalse(self.moves())

    def test_delayed_reply_cannot_pick_up_a_later_reminder_or_a_past_target(self):
        self.now = SENT + 2 * HOUR
        self.offer()
        self.config(value={"once_at": OLD + HOUR})
        self.offer(OTHER, text="in 5 hours")
        self.assertTrue(all("Nothing moved" in text for _, text in self.messages()))
        self.assertFalse(self.moves())

    def test_closing_and_reopening_a_stale_choice_never_restores_consent(self):
        ask = self.offer()
        target = {"message_id": ask}
        reply = self.committed(self.command("message.close_stale", {"generation": 0},
                                            target, {"message_revision": 1}))["choice"]["reply_id"]
        self.committed(self.command("message.reopen_stale", {"reply_id": reply}, target))
        self.committed(self.choose(ask))
        self.assertEqual(self.state()["once_at"], OLD)
        self.assertTrue(self.messages()[-1][1].endswith(proposals.STALE))

    def test_editing_the_proposal_cannot_redirect_confirmation(self):
        ask = self.offer()
        self.committed(self.command("message.edit", {"body": "Different words"}, {"message_id": ask},
                                    {"message_revision": 1}, actor=ASSISTANT))
        self.rejected(self.choose(ask), "REVISION_CONFLICT")
        self.committed(self.choose(ask, revision=2))
        self.assertEqual(self.state()["once_at"], OLD)
        self.assertFalse(self.moves())

    def test_only_the_enrolled_human_can_choose_and_a_plain_reply_never_counts(self):
        ask = self.offer()
        self.rejected(self.choose(ask, actor=ASSISTANT), "NOT_ASKED")
        self.rejected(self.choose(ask, actor="other-reader"), "FORBIDDEN")
        self.rejected(self.command("participation.set", {"actor_id": "other-reader", "present": True},
                                   {"topic_id": self.review_topic}), "FORBIDDEN")
        self.committed(self.command("message.post", {"body": "yes", "reply_to": ask,
                                                     "intent": "tell", "addressees": [ASSISTANT]},
                                    {"topic_id": self.review_topic}))
        self.rejected(self.choose(ask), "QUESTION_NOT_WAITING")
        self.assertEqual(self.state()["once_at"], OLD)
        self.assertFalse(self.moves())

    def test_review_history_cannot_gain_an_extra_reader(self):
        self.offer()
        target = {"workspace_id": "review"}
        version = self.store.view("owner", "workspace", target)["workspace"]["version"]
        for member in ("agent-b", "other-reader"):
            self.rejected(self.command("workspace.member_set", dict(actor_id=member, present=True),
                                       target, {"workspace_revision": version}), "FORBIDDEN")
            self.rejected(self.command("participation.set", dict(actor_id=member, present=True),
                                       {"topic_id": self.review_topic}), "FORBIDDEN")
            self.rejected(self.store.view(member, "topic_messages", {"topic_id": self.review_topic}), "FORBIDDEN")
        self.assertEqual(self.store.view("owner", "workspace", target)["workspace"]["version"], version)
        self.assertFalse(self.sql("SELECT 1 FROM dm_pairs"))

    def test_private_outcome_refuses_agent_invitation_without_creating_a_seat(self):
        args = {"name": "Extra reviewer", "harness": "codex"}
        self.rejected(self.command("workspace.agent_invite", args, {"workspace_id": "review"},
                                   {"workspace_revision": 1}), "FORBIDDEN")
        self.assertFalse(self.sql("SELECT 1 FROM actors WHERE name='Extra reviewer'"))
        self.assertEqual(self.sql("SELECT version FROM workspaces WHERE id='review'"), [(1,)])

    def test_new_topics_cannot_open_the_dedicated_outcome_to_another_agent(self):
        source = {"kind": "new_topic", "id": "review-extra", "workspace_id": "review"}
        self.committed(self.save_draft("extra-draft", source, "extra", "Unrelated",
                                      opening={"workspace_id": "review", "title": "Extra", "participants": ["agent-b"]}))
        self.committed(self.prepare("extra-draft", "extra", submission="extra-submission", send_op="send-extra"))
        self.rejected(self.command("topic.create_and_send", {"submission_id": "extra-submission"},
                                   {"topic_id": "extra"}, op="send-extra"), "FORBIDDEN")
        self.assertFalse(self.sql("SELECT 1 FROM topics WHERE id='extra'"))

    def test_team_drift_stops_publication_and_confirmation(self):
        ask = self.offer()
        self.event(OTHER)
        self.sql("INSERT INTO workspace_members VALUES ('review','agent-b')")
        with self.assertRaises(Refusal):
            proposals.configure(self.store, person="owner", workspace="review", alias="synthetic")
        with self.assertRaises(Refusal):
            proposals.review(self.assistant, OTHER)
        self.assertFalse((self.acks / OTHER).exists())
        self.rejected(self.choose(ask), "FORBIDDEN")
        self.assertEqual(len(self.messages()), 1)
        self.assertTrue(self.question(ask))
        self.assertFalse(self.moves())
        self.assertEqual(self.state()["once_at"], OLD)

    def test_participant_drift_stops_publication_without_ack(self):
        self.sql("INSERT INTO topic_participants(topic_id,actor_id,active,epoch) VALUES (?, 'other-reader',1,1)",
                 (self.review_topic,))
        self.event()
        with self.assertRaises(Refusal):
            proposals.review(self.assistant, GUID)
        self.assertFalse(self.receipt.exists())
        self.assertFalse(self.messages())

    def test_same_time_never_offers_a_noop_or_silently_reduces_ambiguity(self):
        self.offer(text="in 4 hours")
        second_sent = self.now + MINUTE
        self.config("dentist", dict(kind="once", tz=TZ, once_at=second_sent + 5 * HOUR))
        self.now = second_sent + MINUTE
        self.offer(OTHER, text="in 5 hours", sent_ms=second_sent)
        for mid, body in self.messages():
            self.assertIn("already set for that time. Nothing moved", body)
            self.assertFalse(self.sql("SELECT 1 FROM ask_cover_links WHERE ask_id=?", (mid,)))
        self.assertEqual(len(self.messages()), 2)
        self.assertFalse(self.moves())

    def test_operator_binding_and_local_tool_do_not_accept_user_supplied_routes(self):
        self.assertFalse(proposals.configure(self.store, person="owner", workspace="review", alias="synthetic"))
        with self.assertRaises(Refusal):
            proposals.configure(self.store, person="owner", workspace="review", alias="elsewhere")
        self.event()
        with patch("tools.review_imessage_reply.Spool.hosted", return_value=self.spool), \
                redirect_stderr(io.StringIO()) as err, redirect_stdout(io.StringIO()) as out:
            for actor in (RELAY, "owner", "agent-b"):
                self.assertEqual(main(["--profile", str(self.profile(actor)), GUID]), 1)
            args = ["--profile", str(self.profile(ASSISTANT)), GUID]
            self.assertEqual(main(args + ["--topic", "t1"]), 1)
            self.assertEqual(out.getvalue(), "")
            self.assertFalse(self.receipt.exists())
            self.assertEqual(main(args), 0)
            self.assertEqual(main(args), 0)
        self.assertEqual(out.getvalue().splitlines(), [self.messages()[0][0]] * 2)
        self.assertNotIn(GUID, err.getvalue())
        self.assertNotIn("in an hour", err.getvalue())
        self.assertEqual(len(self.messages()), 1)

    def test_wrong_alias_is_held_without_publication_or_ack(self):
        self.event(alias="someone-else")
        with self.assertRaises(Refusal):
            proposals.review(self.assistant, GUID)
        self.assertFalse(self.receipt.exists())
        self.assertFalse(self.messages())
        self.assertFalse(self.moves())

    def test_failed_result_publication_rolls_back_the_answer_and_schedule(self):
        ask = self.offer()
        before = self.state()
        with patch.object(proposals, "_publish", side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.choose(ask, op="lost-result")
        self.assertTrue(self.question(ask))
        self.assertEqual(self.state(), before)
        self.assertFalse(self.moves())
        self.committed(self.choose(ask, op="lost-result"))
        self.assertEqual(len(self.moves()), 1)

    def add_reminders(self, entries):
        # For equal times the queue orders by root. Assign labels in that
        # order to exercise a collision across the first and last pages.
        roots = []
        for i in range(len(entries)):
            message = self.committed(self.command("message.post", {"body": f"Reminder {i}"}, {"topic_id": "t1"}))
            roots.append(message["message_id"])
        roots.sort()
        for root, (title, when) in zip(roots, entries):
            target = {"message_id": root}
            self.committed(self.command("stack.cover", {"nature": "Tracking", "actions": [
                dict(id="extra", text=title, owner=ASSISTANT)]}, target, {"cover_revision": 0}, ASSISTANT))
            settings = dict(kind="once", once_at=when, tz=TZ)
            self.committed(self.command("action.schedule", dict(action_id="extra", schedule=settings),
                                        target, {"cover_revision": 1}))
        return roots

    def test_identical_reminders_in_two_dossiers_only_produce_a_private_note(self):
        self.config(remove=True)
        self.add_reminders([("Call back", OLD), ("Call back", OLD)])
        schedules = "SELECT key,value FROM metadata WHERE key LIKE 'action-schedule:%' ORDER BY key"
        before = self.sql(schedules)
        self.assertEqual(len(before), 2)
        note = self.offer()
        self.assertEqual(proposals.review(self.assistant, GUID)["proposal_id"], note)
        self.assertEqual(len(self.messages()), 1)
        self.assertIn("same name and time", self.messages()[0][1])
        self.assertEqual(self.sql("SELECT recipient_id FROM deliveries WHERE message_id=?", (note,)), [("owner",)])
        self.assertFalse(self.sql("SELECT 1 FROM ask_cover_links WHERE ask_id=?", (note,)))
        self.assertFalse(self.sql("SELECT 1 FROM metadata WHERE key=?", (proposals.ASK + note,)))
        self.rejected(self.choose(note), "QUESTION_NOT_WAITING")
        self.assertEqual(self.sql(schedules), before)
        self.assertFalse(self.moves())

    def test_duplicate_labels_on_different_pages_do_not_leave_a_partial_choice(self):
        self.config(remove=True)
        self.add_reminders([("Call back", OLD), ("Dentist", OLD), ("Lunch", OLD), ("Call  back", OLD)])
        note = self.offer()
        self.assertIn("same name and time", self.messages()[0][1])
        self.assertFalse(self.sql("SELECT 1 FROM ask_cover_links WHERE ask_id=?", (note,)))
        self.assertFalse(self.moves())

    def test_same_name_at_distinct_times_remains_selectable(self):
        self.config(remove=True)
        roots = self.add_reminders([("Call back", OLD), ("Call back", OLD + HOUR)])
        ask = self.offer()
        options = self.question(ask)["options"]
        self.assertIn("13:15", options[0])
        self.assertIn("14:15", options[1])
        self.committed(self.choose(ask, 1))
        confirm = self.messages()[-1][0]
        self.assertIn("14:15", self.question(confirm)["text"])
        self.assertFalse(self.moves())
        self.committed(self.choose(confirm))
        for root, when in zip(roots, (OLD, MOVE)):
            key = "action-schedule:" + root + ":extra"
            state = json.loads(self.sql("SELECT value FROM metadata WHERE key=?", (key,))[0][0])
            self.assertEqual(state["once_at"], when)

    def test_multi_page_selection_is_a_choice_of_reminder_only(self):
        self.add_reminders([(f"Extra {i}", OLD + (i + 1) * HOUR) for i in range(4)])
        ask = self.offer()
        self.assertEqual(self.question(ask)["options"][2:], ["More reminders", LEAVE])
        self.committed(self.choose(ask, 2))
        more = self.messages()[-1][0]
        self.assertIn("Extra 3", self.question(more)["options"][2])
        self.committed(self.choose(more, 2))
        confirm = self.messages()[-1][0]
        self.assertIn("Extra 3", self.question(confirm)["text"])
        self.assertEqual(self.moves(), [])
        self.committed(self.choose(confirm))
        self.assertEqual(len(self.moves()), 1)
        self.assertIn("Saved. Extra 3 moved", self.messages()[-1][1])
        self.assertEqual(self.state()["once_at"], OLD)

    def test_outside_the_bound_topic_and_skipped_once_are_ineligible(self):
        self.config(value={"skip_next_ms": OLD})
        other = self.committed(self.command("dm.open", {"person_id": "other-reader"}))["topic_id"]
        root = self.committed(self.command("message.post", {"body": "Unrelated"}, {"topic_id": other}))
        target = {"message_id": root["message_id"]}
        self.committed(self.command("stack.cover", {"nature": "Tracking", "actions": [self.actions[0]]},
                                    target, {"cover_revision": 0}))
        self.committed(self.command("action.schedule", dict(action_id="groceries",
                                                            schedule=dict(kind="once", once_at=OLD, tz=TZ)),
                                    target, {"cover_revision": 1}))
        self.offer()
        self.assertIn("Nothing moved", self.messages()[-1][1])
        self.assertFalse(self.moves())

    def test_two_repeated_confirmed_changes_keep_all_non_time_settings(self):
        self.config(value=dict(confirm_first=True, tell_when_done=False))
        for i, guid in enumerate((GUID, OTHER), start=1):
            self.now = SENT + i * 10 * MINUTE
            ask = self.offer(guid, sent_ms=self.now - MINUTE)
            self.committed(self.choose(ask))
            self.assertEqual(self.state()["once_at"], self.now - MINUTE + HOUR)
            self.assertTrue(self.state()["confirm_first"])
            self.assertFalse(self.state()["tell_when_done"])
            self.assertEqual(len(self.moves()), i)
            self.assertEqual(len(self.sql("SELECT key FROM metadata WHERE key GLOB 'action-schedule-due:*'")), 1)

    def test_unavailable_consent_and_ordinary_commands_cannot_start_review(self):
        self.event()
        self.put(self.status, dict(self.lease, enabled=False))
        with self.assertRaises(Refusal):
            proposals.review(self.assistant, GUID)
        self.rejected(self.command("imessage.review", {"guid": GUID}, actor=ASSISTANT), "UNKNOWN_COMMAND")
        self.rejected(self.command("dm.open", {"person_id": ASSISTANT}), "FORBIDDEN")
        self.assertFalse(self.receipt.exists())
        self.assertFalse(self.messages())

    def test_choice_from_the_web_person_session_uses_only_the_saved_proposal(self):
        import test_people_http_352 as web

        ask = self.offer()
        token = web.PeopleHTTPCase.seed_session(self, "owner", 30)
        scoped, _ = self.store.for_person_session(token)
        with patch.object(self, "store", scoped), patch.object(type(self.spool), "payload", side_effect=AssertionError):
            self.committed(self.choose(ask))
        self.assertEqual(self.state()["once_at"], MOVE)
        self.assertEqual(len(self.moves()), 1)

    def test_native_reader_choice_is_person_only_and_does_not_wake_the_assistant(self):
        ask = self.offer()
        source = {"kind": "message", "id": ask}
        row = self.source(source)["question"]["choice_rows"][0]
        self.assertTrue(row["can_choose"])
        self.assertEqual(row["default"], LEAVE)
        self.assertFalse(self.source(source, ASSISTANT)["question"]["choice_rows"][0]["can_choose"])
        self.assertIn(ask, json.dumps(self.store.view("owner", "for_you", {})))
        for viewer in ("other-reader", "agent-b"):
            self.assertNotIn(ask, json.dumps(self.store.view(viewer, "for_you", {})))
            self.assertNotIn(ask, json.dumps(self.store.view(viewer, "deliveries", {})))
        self.committed(self.choose(ask))
        pending = self.store.view(ASSISTANT, "deliveries", {})["items"]
        self.assertNotIn(self.review_topic, json.dumps(pending))
        self.assertEqual(len(self.moves()), 1)

    def test_another_person_setting_the_same_schedule_does_not_transfer_consent(self):
        self.committed(self.command("participation.set", {"actor_id": "other-reader", "present": True},
                                    target={"topic_id": "t1"}))
        ask = self.offer()
        self.committed(self.command("action.schedule", dict(action_id="groceries", schedule=dict(paused=False)),
                                    self.target, {"cover_revision": 1}, "other-reader"))
        self.committed(self.choose(ask))
        self.assertEqual(self.state()["set_by"], "other-reader")
        self.assertEqual(self.state()["once_at"], OLD)
        self.offer(OTHER, sent_ms=self.now)
        self.assertIn("Nothing moved", self.messages()[-1][1])
        self.assertFalse(self.moves())

    def test_thumbs_and_other_text_are_not_native_confirmations(self):
        ask = self.offer()
        self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": ask},
                                    {"thumb_revision": 0}))
        self.assertEqual(self.state()["once_at"], OLD)
        self.assertFalse(self.moves())

    def test_ambiguous_and_embedded_time_commands_stay_private_and_informational(self):
        for i, text in enumerate(("in an hour and message the team", "yes", "stop", "5:15", "today at 8 am")):
            self.offer(GUID[:-1] + str(i), text=text)
        self.assertTrue(all("Nothing moved" in text for _, text in self.messages()))
        self.assertEqual(self.sql("SELECT ask_id FROM ask_cover_links"), [])
        self.assertEqual(self.state()["once_at"], OLD)
        self.assertFalse(self.moves())

    def test_a_refused_run_approval_does_not_blame_a_stale_reminder(self):
        ask = self.offer()
        prior = self.state()
        refusal = Refusal("SCHEDULE_REFUSED_RISKY", "Choose Ask me before it runs for this action")
        with patch.object(self.store, "_command_action_schedule", side_effect=refusal):
            self.committed(self.choose(ask))
        self.assertTrue(self.messages()[-1][1].endswith("This reminder needs your run approval again. Nothing moved."))
        self.assertEqual(self.state(), prior)
        self.assertFalse(self.moves())
        self.assertFalse(self.sql("SELECT 1 FROM metadata WHERE key LIKE 'imessage-moved:%'"))

    def test_a_warning_preserves_the_existing_separate_run_approval(self):
        self.config(remove=True)
        self.config("warned", dict(kind="once", once_at=OLD, tz=TZ, confirm_first=True))
        ask = self.offer()
        self.assertIn("Shopping list", self.question(ask)["text"])
        self.committed(self.choose(ask))
        self.assertEqual(self.state("warned")["once_at"], MOVE)
        self.assertTrue(self.state("warned")["confirm_first"])
        self.assertEqual(self.sql("SELECT id FROM operations WHERE kind IN ('action.confirm','action.run')"), [])
        self.now = MOVE
        with self.store.runner_guard("synthetic-reminder") as guard:
            runner = self.store.acquire_runner(guard, lease_ms=1000)
            self.store.renew_runner(guard, runner["runner_token"], lease_ms=1000)
        self.assertEqual(len(self.sql("SELECT id FROM operations WHERE kind='action.confirm'")), 1)
        self.assertEqual(self.sql("SELECT id FROM operations WHERE kind='action.run'"), [])
