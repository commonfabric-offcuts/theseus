from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import sqlite3
from unittest.mock import patch

from aim_next.contract import Refusal
from aim_next.health import FAILING_AFTER
from aim_next.migrations import MigrationError, STEPS, migrate
from aim_next.schedule_definitions import SCHEDULE_UP
from reader_fixture import ReaderCase
from tests.historical_fixture import pre_delegation_message_rows, pre_retirement_delivery_rows, untimed_operation_fixture


class ScheduleFixture(ReaderCase):
    def setUp(self):
        super().setUp()
        self.committed(self.memory(item="prompt"))
        self.committed(self.memory(item="config"))
        source = dict(self.opening, revision=1)
        self.definition = {
            "active": False, "timing": {"kind": "once", "at": "2026-11-28T09:30:00.500-08:00"},
            "agent_id": "agent-a", "source_ref": source,
            "prompt_ref": self.memory_ref("prompt"), "config_ref": self.memory_ref("config"),
            "reply_target": {"topic_id": "t1", "message_ref": source},
        }

    def save(self, revision, actor="owner", **overrides):
        return self.command("schedule.save", dict(self.definition, **overrides),
                            {"schedule_id": "room-check"}, {"schedule_revision": revision}, actor=actor)

    def read(self, actor="owner", **args):
        return self.store.view(actor, "schedule_definition", dict(schedule_id="room-check", **args))

    def pin_for_delivery(self):
        due = self.committed(self.save(0))["due_ms"]
        with patch("aim_next.schedule_definitions._now_ms", return_value=due):
            return self.store._pin_due_schedule("owner", "room-check", 1)


class ScheduleDefinitionCase(ScheduleFixture):
    def test_an_inactive_definition_is_pinned_and_creates_no_work(self):
        before = self.public_state()
        envelope = self.envelope("schedule.save", {"schedule_id": "room-check"}, self.definition,
                                 {"schedule_revision": 0})
        receipt = self.store.command("owner", envelope)
        result = self.committed(receipt)
        self.assertEqual(result, {"schedule_id": "room-check", "schedule_revision": 1, "due_ms": 1795887000500})
        self.assertEqual(self.store.command("owner", envelope), receipt)
        original = self.read()
        self.assertEqual(original["instance_id"], "test-instance")
        for key, value in self.definition.items():
            self.assertEqual(original[key], value)
        self.assertEqual(self.public_state(), before)
        self.assertEqual(self.sql("SELECT count(*) FROM schedule_runs"), [(0,)])

        self.committed(self.memory(item="prompt", revision=1, body="Revised task"))
        self.assertEqual(self.read(), original)
        self.rejected(self.save(0), "REVISION_CONFLICT")
        self.committed(self.save(1, prompt_ref=self.memory_ref("prompt", 2)))
        self.assertEqual(self.read()["prompt_ref"]["revision"], 2)
        self.assertEqual(self.read(schedule_revision=1), original)

    def test_refuses_invalid_timestamp_activation_and_schedule_shapes(self):
        for moment in ("2026-11-28T09:30:00", "2026-11-28T09:30:00-00:00",
                       "2026-11-28T09:30:00+01:60", "2026-02-29T09:30:00Z",
                       "2026-11-28T09:30:00.0009Z", "0001-01-01T00:00:00+01:00"):
            with self.subTest(moment=moment):
                self.rejected(self.save(0, timing={"kind": "once", "at": moment}), "INVALID_ARGUMENT")
        self.rejected(self.save(0, active=True), "INVALID_ARGUMENT")
        self.rejected(self.save(0, active=0), "INVALID_ARGUMENT")
        self.rejected(self.save(0, timing=dict(self.definition["timing"], kind="weekly")), "INVALID_ARGUMENT")
        self.rejected(self.save(0, config_ref={"kind": "memory", "id": "config"}), "INVALID_ARGUMENT")
        self.rejected(self.save(0, config_ref={"kind": [], "id": "config", "revision": 1}), "INVALID_ARGUMENT")
        self.rejected(self.save(0, source_ref=dict(self.opening, revision=2)), "FORBIDDEN")
        self.rejected(self.save(0, agent_id="other-reader"), "INVALID_ARGUMENT")
        self.committed(self.save(0, timing={"kind": "once", "at": "2026-11-28T17:30:00Z"}))

    def test_only_the_owner_can_read_and_reach_is_checked_for_both_actors(self):
        self.rejected(self.save(0, actor="other-reader"), "FORBIDDEN")
        self.rejected(self.save(0, agent_id="outsider"), "FORBIDDEN")
        self.committed(self.memory(item="draft-task", actor="owner", draft=True))
        self.rejected(self.save(0, prompt_ref=self.memory_ref("draft-task")), "FORBIDDEN")
        self.committed(self.save(0))
        self.rejected(self.read("agent-a"), "FORBIDDEN")
        self.rejected(self.save(1, actor="agent-a"), "FORBIDDEN")
        self.committed(self.command("memory.delete", {"deleted": True}, {"item_id": "config"},
                                    {"item_revision": 1}, actor="agent-a"))
        self.rejected(self.read(), "PAGE_DELETED")

    def test_missing_expected_revision_or_incorrect_authority_cannot_register(self):
        envelope = self.envelope("schedule.save", {"schedule_id": "room-check"}, self.definition)
        self.rejected(self.store.command("owner", envelope), "INVALID_ARGUMENT")
        envelope["expected"]["schedule_revision"] = 0
        envelope["expected"]["authority"]["authority_epoch"] = "different-fixture-epoch"
        refused = self.store.command("owner", envelope)
        self.rejected(refused, "AUTHORITY_CHANGED")
        self.assertFalse(refused["recorded"])
        self.assertEqual(self.sql("SELECT count(*) FROM schedule_definitions"), [(0,)])

    def test_held_messages_and_private_sources_are_checked_at_registration_and_read(self):
        private = self.committed(self.command("message.post", {"body": "A private fixture", "whisper": True,
                                                               "addressees": ["agent-b"]}, {"topic_id": "t1"}))
        private_ref = {"kind": "message", "id": private["message_id"], "revision": 1}
        self.rejected(self.save(0, source_ref=private_ref), "FORBIDDEN")

        self.committed(self.save(0))
        edit_target = {"message_id": self.opening["id"]}
        self.committed(self.command("message.edit_open", {"holder": "fixture"}, edit_target))
        self.rejected(self.save(1), "MESSAGE_HELD")
        self.rejected(self.read(), "MESSAGE_HELD")
        self.committed(self.command("message.edit_close", {"holder": "fixture"}, edit_target))
        self.assertEqual(self.read()["source_ref"], self.definition["source_ref"])

    def test_reply_parent_must_be_in_the_destination(self):
        elsewhere = self.committed(self.command("message.post", {"body": "Another topic"},
                                                {"topic_id": self.conversation_id()}))["message_id"]
        self.rejected(self.save(0, reply_target={"topic_id": "t1",
                            "message_ref": {"kind": "message", "id": elsewhere, "revision": 1}}), "INVALID_REPLY")
        self.committed(self.save(0, reply_target={"topic_id": "t1", "message_ref": None}))

    def conversation_id(self):
        return self.sql("SELECT id FROM topics WHERE workspace_id='w1' AND id<>'t1'")[0][0]

    def test_upgrade_downgrade_and_guard_preserve_existing_records(self):
        before, after, *_ = next(step for step in STEPS if step[2] is SCHEDULE_UP)
        state = self.public_state()
        earlier_state = dict(state, messages=pre_delegation_message_rows(self.sql),
                             deliveries=pre_retirement_delivery_rows(self.sql))
        untimed_operation_fixture(self.path)
        for target in (before, after, before, after):
            result = migrate(self.path, "test-instance", self.binding, target)
            self.assertEqual(result["schema_version"], target)
            self.assertEqual(self.public_state(), earlier_state)
            self.assertEqual(len(self.sql("SELECT name FROM sqlite_schema WHERE name IN "
                                          "('schedule_definitions','schedule_revisions','schedule_runs')")),
                             3 if target == after else 0)

        # The current Store writes only after the historical round trip returns to its schema.
        migrate(self.path, "test-instance", self.binding)
        self.committed(self.save(0))
        untimed_operation_fixture(self.path)
        with self.assertRaisesRegex(MigrationError, "records that exist") as caught:
            migrate(self.path, "test-instance", self.binding, before)
        self.assertEqual(caught.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.read()["schedule_revision"], 1)
        self.assertEqual(self.public_state(), state)

    def test_run_key_is_unique_across_revisions_and_pins_an_existing_revision(self):
        self.committed(self.save(0))
        self.committed(self.save(1))
        with sqlite3.connect(str(self.path)) as db:
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("INSERT INTO schedule_runs VALUES ('run-1','room-check',1,'once')")
            with self.assertRaisesRegex(sqlite3.IntegrityError, "UNIQUE constraint failed"):
                db.execute("INSERT INTO schedule_runs VALUES ('run-2','room-check',2,'once')")
            with self.assertRaisesRegex(sqlite3.IntegrityError, "FOREIGN KEY constraint failed"):
                db.execute("INSERT INTO schedule_runs VALUES ('run-3','room-check',3,'another-slot')")
            with self.assertRaisesRegex(sqlite3.IntegrityError, "immutable schedule revision"):
                db.execute("UPDATE schedule_revisions SET due_ms=0")

    def test_due_boundary_pins_exact_inputs_and_racing_checks_keep_one_run(self):
        message = self.opening["id"]
        self.committed(self.command("message.edit", {"body": "The exact pinned words"},
                                    {"message_id": message}, {"message_revision": 1}))
        source = dict(self.opening, revision=2)
        target = {"topic_id": "t1", "message_ref": dict(self.opening, revision=1)}
        saved = self.committed(self.save(0, source_ref=source, reply_target=target))
        self.committed(self.command("message.edit", {"body": "A later edit"},
                                    {"message_id": message}, {"message_revision": 2}))
        self.committed(self.memory(item="prompt", revision=1, body="A later prompt"))
        self.committed(self.memory(item="config", revision=1, body="A later config"))
        before = self.public_state()
        due = saved["due_ms"]
        with patch("aim_next.schedule_definitions._now_ms", return_value=due - 1):
            self.assertIsNone(self.store._pin_due_schedule("owner", "room-check", 1))
        self.assertEqual(self.sql("SELECT id FROM schedule_runs"), [])

        reopened = type(self.store)(self.path, "test-instance", expected_binding=self.binding)
        with patch("aim_next.schedule_definitions._now_ms", return_value=due):
            with ThreadPoolExecutor(max_workers=2) as pool:
                run, retry = pool.map(lambda store: store._pin_due_schedule("owner", "room-check", 1),
                                      (self.store, reopened))
        self.assertIsNotNone(run)
        self.assertEqual(run, retry)
        self.assertEqual(run, {
            "run_id": run["run_id"], "logical_slot": "once",
            "schedule_id": "room-check", "schedule_revision": 1, "due_ms": due,
            "agent_id": "agent-a", "source_ref": source, "prompt_ref": self.memory_ref("prompt"),
            "config_ref": self.memory_ref("config"), "reply_target": target,
        })
        self.assertEqual(self.sql("SELECT id,schedule_id,schedule_revision,logical_slot FROM schedule_runs"),
                         [(run["run_id"], "room-check", 1, "once")])
        self.assertEqual(self.public_state(), before)

    def test_first_check_requires_latest_revision_and_a_pinned_slot_cannot_move(self):
        self.committed(self.save(0))
        self.committed(self.save(1, reply_target={"topic_id": "t1", "message_ref": None}))
        with patch("aim_next.schedule_definitions._now_ms", return_value=1795887000500):
            for actor, revision, code in (("owner", None, "INVALID_ARGUMENT"),
                                          ("agent-a", 2, "FORBIDDEN"), ("owner", 1, "REVISION_CONFLICT")):
                with self.subTest(actor=actor, revision=revision):
                    with self.assertRaises(Refusal) as caught:
                        self.store._pin_due_schedule(actor, "room-check", revision)
                    self.assertEqual(caught.exception.code, code)
                    if code == "REVISION_CONFLICT":
                        self.assertEqual(caught.exception.current_versions, {"schedule_revision": 2})
            self.assertEqual(self.sql("SELECT id FROM schedule_runs"), [])

            run = self.store._pin_due_schedule("owner", "room-check", 2)
            self.assertIsNone(run["reply_target"]["message_ref"])
            self.committed(self.save(2))
            with self.assertRaisesRegex(Refusal, "already pinned") as caught:
                self.store._pin_due_schedule("owner", "room-check", 3)
            self.assertEqual(caught.exception.current_versions, {"schedule_revision": 2})
            self.assertEqual(self.store._pin_due_schedule("owner", "room-check", 2), run)

    def test_refused_pins_are_specific_and_do_not_create_or_replace_a_run(self):
        parent = self.committed(self.command("message.post", {"body": "Reply to this"},
                                             {"topic_id": "t1"}))["message_id"]
        reply = {"topic_id": "t1", "message_ref": {"kind": "message", "id": parent, "revision": 1}}
        due = self.committed(self.save(0, reply_target=reply))["due_ms"]
        for message, field in ((self.opening["id"], "source_ref"), (parent, "reply_target")):
            with self.subTest(field=field):
                message_target = {"message_id": message}
                with patch("aim_next.delivery._now_ms", return_value=due - 1):
                    self.committed(self.command("message.edit_open", {"holder": "fixture"}, message_target))
                with patch("aim_next.schedule_definitions._now_ms", return_value=due):
                    with self.assertRaises(Refusal) as caught:
                        self.store._pin_due_schedule("owner", "room-check", 1)
                self.assertEqual((caught.exception.code, caught.exception.details["pin"]), ("MESSAGE_HELD", field))
                self.assertEqual(self.sql("SELECT id FROM schedule_runs"), [])
                self.committed(self.command("message.edit_close", {"holder": "fixture"}, message_target))

        with patch("aim_next.schedule_definitions._now_ms", return_value=due):
            run = self.store._pin_due_schedule("owner", "room-check", 1)
            self.committed(self.command("memory.delete", {"deleted": True}, {"item_id": "config"},
                                        {"item_revision": 1}, actor="agent-a"))
            with self.assertRaises(Refusal) as caught:
                self.store._pin_due_schedule("owner", "room-check", 1)
        self.assertEqual((caught.exception.code, caught.exception.details["pin"]), ("PAGE_DELETED", "config_ref"))
        self.assertEqual(self.sql("SELECT id FROM schedule_runs"), [(run["run_id"],)])

    def test_due_check_refuses_when_the_agent_loses_source_reach(self):
        due = self.committed(self.save(0, agent_id="agent-b"))["due_ms"]
        self.source(self.opening)
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "agent-b", "present": False},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        self.source(self.opening)
        before = self.public_state()
        with patch("aim_next.schedule_definitions._now_ms", return_value=due):
            with self.assertRaises(Refusal) as caught:
                self.store._pin_due_schedule("owner", "room-check", 1)
        self.assertEqual((caught.exception.code, caught.exception.details["pin"]), ("FORBIDDEN", "source_ref"))
        self.assertEqual(self.sql("SELECT id FROM schedule_runs"), [])
        self.assertEqual(self.public_state(), before)

    def test_pinning_dispatches_no_scheduled_work_and_settles_a_pending_health_notice(self):
        due = self.committed(self.save(0))["due_ms"]
        conversation = self.conversation_id()
        self.assertEqual(self.sql("SELECT id FROM messages WHERE author_id='theseus'"), [])
        with sqlite3.connect(str(self.path)) as db:
            db.execute("INSERT INTO wake_facts "
                       "(recipient_id,failed_wakes,failing_since_ms,failed_outcome,failed_reason) "
                       "VALUES ('agent-b',?,?,'error','deadline')", (FAILING_AFTER, due - 1))
        last_message = self.sql("SELECT max(seq) FROM messages")[0][0]
        last_delivery = self.sql("SELECT max(seq) FROM deliveries")[0][0]
        with patch("aim_next.schedule_definitions._now_ms", return_value=due):
            run = self.store._pin_due_schedule("owner", "room-check", 1)
        self.assertEqual(self.sql("SELECT id FROM schedule_runs"), [(run["run_id"],)])

        [(notice_id, topic, author, body)] = self.sql(
            "SELECT id,topic_id,author_id,body FROM messages WHERE seq>?", (last_message,))
        self.assertEqual((topic, author), (conversation, "theseus"))
        self.assertTrue(body.startswith("Health: agent-b can't be woken"), body)
        self.assertEqual(self.sql("SELECT message_id,recipient_id,state FROM deliveries "
                                  "WHERE seq>? ORDER BY recipient_id", (last_delivery,)),
                         [(notice_id, "agent-a", "pending"), (notice_id, "owner", "acknowledged")])

        before = self.public_state()
        with patch("aim_next.schedule_definitions._now_ms", return_value=due):
            self.assertEqual(self.store._pin_due_schedule("owner", "room-check", 1), run)
        self.assertEqual(self.public_state(), before)

    def test_a_pinned_run_recovers_before_send_and_read_ack_leaves_it_unfinished(self):
        self.participation("agent-b", True)
        run_id = self.pin_for_delivery()["run_id"]
        operation = "schedule-send:" + run_id
        self.assertEqual(self.sql("SELECT id FROM operations WHERE actor_id='theseus' AND id=?", (operation,)), [])
        self.assertEqual(self.sql("SELECT id FROM messages WHERE author_id='theseus' AND operation_id=?", (operation,)), [])
        self.committed(self.save(1, agent_id="agent-b",
                                 reply_target={"topic_id": self.conversation_id(), "message_ref": None}))

        reopened = type(self.store)(self.path, "test-instance", expected_binding=self.binding)
        with self.assertRaises(Refusal) as caught:
            reopened._deliver_schedule_run("agent-a", "room-check", 1)
        self.assertEqual(caught.exception.code, "FORBIDDEN")
        with self.assertRaises(Refusal) as caught:
            reopened._deliver_schedule_run("owner", "room-check", 2)
        self.assertEqual(caught.exception.code, "REVISION_CONFLICT")
        self.assertEqual(caught.exception.current_versions, {"schedule_revision": 1})
        with ThreadPoolExecutor(max_workers=2) as pool:
            receipt, retry = pool.map(lambda store: store._deliver_schedule_run("owner", "room-check", 1),
                                      (self.store, reopened))
        self.assertEqual(receipt, retry)
        delivered = self.committed(receipt)
        self.assertEqual(receipt["operation_id"], operation)
        self.assertEqual(delivered["run_id"], run_id)
        delivery_id, message_id = delivered["delivery_id"], delivered["message_id"]
        self.assertEqual(self.sql("SELECT id,topic_id,reply_to,body FROM messages "
                                  "WHERE author_id='theseus' AND operation_id=?", (operation,)),
                         [(message_id, "t1", None, "Scheduled run `%s`." % run_id)])
        item = reopened.view("agent-a", "delivery", {"delivery_id": delivery_id})["item"]
        self.assertEqual((item["message_id"], item["recipient_id"], item["state"], item["reasons"]),
                         (message_id, "agent-a", "pending", ["addressed", "subscription"]))
        self.assertEqual(self.sql("SELECT recipient_id,state FROM deliveries WHERE message_id=? ORDER BY recipient_id",
                                  (message_id,)), [("agent-a", "pending"), ("agent-b", "acknowledged"),
                                                   ("owner", "acknowledged")])

        pinned = self.sql("SELECT * FROM schedule_runs WHERE id=?", (run_id,))
        self.assertTrue(self.committed(self.command("delivery.ack", target={"delivery_id": delivery_id},
                                                   actor="agent-a"))["acknowledged"])
        self.assertEqual(reopened.view("agent-a", "delivery", {"delivery_id": delivery_id})["item"]["state"],
                         "acknowledged")
        self.assertEqual(reopened._deliver_schedule_run("owner", "room-check", 1), receipt)
        with self.assertRaises(Refusal) as caught:
            reopened._deliver_schedule_run("agent-a", "room-check", 1)
        self.assertEqual(caught.exception.code, "FORBIDDEN")
        self.assertEqual(self.sql("SELECT * FROM schedule_runs WHERE id=?", (run_id,)), pinned)

    def test_delivery_and_receipt_roll_back_together_before_commit(self):
        run_id = self.pin_for_delivery()["run_id"]
        before = self.public_state()
        publish = self.store._publish

        def interrupt_after_publication(db, *args, **kwargs):
            result, _ = publish(db, *args, **kwargs)
            self.assertIsNotNone(db.execute("SELECT id FROM deliveries WHERE message_id=?",
                                           (result["message_id"],)).fetchone())
            raise RuntimeError("interrupted before operation receipt")

        with patch.object(self.store, "_publish", side_effect=interrupt_after_publication):
            with self.assertRaisesRegex(RuntimeError, "before operation receipt"):
                self.store._deliver_schedule_run("owner", "room-check", 1)
        self.assertEqual(self.public_state(), before)
        self.assertEqual(self.sql("SELECT id FROM operations WHERE actor_id='theseus'"), [])
        self.assertEqual(self.sql("SELECT id FROM schedule_runs"), [(run_id,)])
        reopened = type(self.store)(self.path, "test-instance", expected_binding=self.binding)
        self.assertEqual(self.committed(reopened._deliver_schedule_run("owner", "room-check", 1))["run_id"], run_id)

    def test_a_lost_commit_result_recovers_the_same_receipt_without_sending(self):
        run_id = self.pin_for_delivery()["run_id"]
        write = self.store._operator_write

        def lose_result(*args, **kwargs):
            write(*args, **kwargs)
            raise TimeoutError("result lost after commit")

        with patch.object(self.store, "_operator_write", side_effect=lose_result):
            with self.assertRaisesRegex(TimeoutError, "after commit"):
                self.store._deliver_schedule_run("owner", "room-check", 1)
        operations = self.sql("SELECT id,outcome FROM operations WHERE actor_id='theseus'")
        self.assertEqual(len(operations), 1)
        [(operation, recorded)] = operations
        self.assertEqual(operation, "schedule-send:" + run_id)
        self.committed(self.command("memory.delete", {"deleted": True}, {"item_id": "config"},
                                    {"item_revision": 1}, actor="agent-a"))
        before = self.public_state()
        reopened = type(self.store)(self.path, "test-instance", expected_binding=self.binding)
        with patch.object(reopened, "_publish", side_effect=AssertionError("already sent")):
            self.assertEqual(reopened._deliver_schedule_run("owner", "room-check", 1), json.loads(recorded))
        self.assertEqual(self.public_state(), before)

    def test_a_first_send_refuses_missing_runs_lost_reach_and_closed_destinations(self):
        due = self.committed(self.save(0))["due_ms"]
        with self.assertRaises(Refusal) as caught:
            self.store._deliver_schedule_run("owner", "room-check", 1)
        self.assertEqual(caught.exception.code, "FORBIDDEN")
        with patch("aim_next.schedule_definitions._now_ms", return_value=due):
            self.store._pin_due_schedule("owner", "room-check", 1)
        self.committed(self.command("memory.delete", {"deleted": True}, {"item_id": "config"},
                                    {"item_revision": 1}, actor="agent-a"))
        with self.assertRaises(Refusal) as caught:
            self.store._deliver_schedule_run("owner", "room-check", 1)
        self.assertEqual((caught.exception.code, caught.exception.details["pin"]), ("PAGE_DELETED", "config_ref"))
        self.committed(self.command("memory.delete", {"deleted": False}, {"item_id": "config"},
                                    {"item_revision": 2}, actor="agent-a"))
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("outcome.end_set", {"state": "archived"}, {"workspace_id": "w1"},
                                    {"workspace_revision": version}))
        with self.assertRaises(Refusal) as caught:
            self.store._deliver_schedule_run("owner", "room-check", 1)
        self.assertEqual(caught.exception.code, "OUTCOME_ARCHIVED")
        self.assertEqual(self.sql("SELECT id FROM operations WHERE actor_id='theseus'"), [])
        self.assertEqual(self.sql("SELECT id FROM messages WHERE author_id='theseus'"), [])
