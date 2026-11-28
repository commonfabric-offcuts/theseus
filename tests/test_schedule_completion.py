from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
from unittest.mock import patch

from aim_next.authority import AuthorityError
from aim_next.contract import Refusal
from test_schedule_definitions import ScheduleFixture


class ScheduleCompletionCase(ScheduleFixture):
    def deliver(self):
        return self.committed(self.store._deliver_schedule_run("owner", "room-check", 1))

    def completion(self, run_id, disposition="published", outputs=None, coverage="covered", failure=None):
        args = {"disposition": disposition, "outputs": outputs if outputs is not None else [],
                "source_coverage": {"source_ref": self.definition["source_ref"], "status": coverage},
                "failure": failure}
        return self.envelope("schedule.complete", {"run_id": run_id}, args,
                             {"run_revision": 1}, op="schedule-complete:" + run_id)

    def terminal_rows(self):
        return self.sql("SELECT id,outcome FROM operations WHERE actor_id='theseus' AND kind='schedule.complete'")

    def reopen(self):
        return type(self.store)(self.path, "test-instance", expected_binding=self.binding)

    def refuse_completion(self, request, code, actor="agent-a"):
        with self.assertRaises(Refusal) as caught:
            self.store._complete_schedule_run(actor, request)
        self.assertEqual(caught.exception.code, code)
        return caught.exception

    def test_output_reply_and_ack_survive_reopen_before_one_published_completion(self):
        pinned = self.pin_for_delivery()
        delivered = self.deliver()
        self.committed(self.memory(item="output-page", body="Output at the pinned revision"))
        self.committed(self.memory(item="output-page", revision=1, body="A later draft of the output"))
        reply = self.committed(self.command("message.post",
                              {"body": "Here is the fixture result", "reply_to": delivered["message_id"],
                               "reply_without_quote": "The fixture records a reply before completion."},
                              {"topic_id": "t1"}, actor="agent-a"))
        self.assertTrue(self.committed(self.command("delivery.ack", target={"delivery_id": delivered["delivery_id"]},
                                                   actor="agent-a"))["acknowledged"])
        self.assertEqual(self.terminal_rows(), [])
        self.assertEqual(self.sql("SELECT id FROM schedule_runs"), [(pinned["run_id"],)])
        refs = [self.memory_ref("output-page"), {"kind": "message", "id": reply["message_id"], "revision": 1}]
        request = self.completion(pinned["run_id"], outputs=refs)
        reopened = self.reopen()
        before = self.public_state()
        with ThreadPoolExecutor(max_workers=2) as pool:
            receipt, retry = pool.map(lambda store: store._complete_schedule_run("agent-a", request),
                                      (self.store, reopened))
        self.assertEqual(receipt, retry)
        result = self.committed(receipt)
        self.assertEqual(result["run_revision"], 2)
        self.assertEqual(result["run_id"], pinned["run_id"])
        self.assertEqual(result["schedule_revision"], pinned["schedule_revision"])
        self.assertEqual(result["agent_id"], "agent-a")
        self.assertEqual(result["disposition"], "published")
        self.assertEqual(result["outputs"], refs)
        self.assertEqual(result["source_coverage"], request["args"]["source_coverage"])
        self.assertEqual([(operation, json.loads(body)) for operation, body in self.terminal_rows()],
                         [(request["operation_id"], receipt)])
        self.assertEqual(self.public_state(), before)

        self.committed(self.command("memory.delete", {"deleted": True}, {"item_id": "output-page"},
                                    {"item_revision": 2}, actor="agent-a"))
        self.assertEqual(reopened._complete_schedule_run("agent-a", request), receipt)
        self.refuse_completion(request, "FORBIDDEN", actor="agent-b")
        changed = self.completion(pinned["run_id"], outputs=refs[1:])
        refusal = self.refuse_completion(changed, "OPERATION_PAYLOAD_MISMATCH")
        self.assertEqual(refusal.current_versions, {"run_revision": 2})

    def test_partial_retains_exact_output_and_failure_evidence(self):
        run_id = self.pin_for_delivery()["run_id"]
        self.deliver()
        self.committed(self.memory(item="draft-output", body="Completed half"))
        self.committed(self.memory(item="failure-note", body="A fixture observed that the source export stopped"))
        failure = {"reason": "The source export stopped", "evidence": [self.memory_ref("failure-note")]}
        request = self.completion(run_id, "partial", outputs=[self.memory_ref("draft-output")],
                                  coverage="omitted", failure=failure)
        result = self.committed(self.store._complete_schedule_run("agent-a", request))
        self.assertEqual(result["disposition"], "partial")
        self.assertEqual(result["outputs"], [self.memory_ref("draft-output")])
        self.assertEqual(result["source_coverage"], {"source_ref": self.definition["source_ref"], "status": "omitted"})
        self.assertEqual(result["failure"], failure)

    def test_failed_completion_requires_committed_delivery_and_records_omitted_source(self):
        run_id = self.pin_for_delivery()["run_id"]
        failure = {"reason": "The input became unavailable", "evidence": []}
        request = self.completion(run_id, "failed", coverage="omitted", failure=failure)
        self.refuse_completion(request, "RUN_NOT_DELIVERED")
        self.assertEqual(self.terminal_rows(), [])
        self.deliver()
        self.committed(self.command("message.edit_open", {"holder": "fixture"},
                                    {"message_id": self.opening["id"]}))
        result = self.committed(self.store._complete_schedule_run("agent-a", request))
        self.assertEqual((result["disposition"], result["outputs"], result["failure"]), ("failed", [], failure))
        self.assertEqual(result["source_coverage"]["status"], "omitted")

    def test_wrong_binding_actor_and_stale_revision_leave_run_unfinished(self):
        run_id = self.pin_for_delivery()["run_id"]
        self.deliver()
        self.committed(self.memory(item="output-page"))
        request = self.completion(run_id, outputs=[self.memory_ref("output-page")])
        self.refuse_completion(request, "FORBIDDEN", actor="owner")
        self.refuse_completion(request, "FORBIDDEN", actor="agent-b")
        bad_authority = dict(self.pin, authority_epoch="different-fixture-epoch")
        with self.assertRaises(AuthorityError) as caught:
            self.store._complete_schedule_run("agent-a", dict(request, expected=dict(request["expected"],
                                              authority=bad_authority)))
        self.assertEqual(caught.exception.code, "AUTHORITY_CHANGED")
        stale = dict(request, expected=dict(request["expected"], run_revision=2))
        self.assertEqual(self.refuse_completion(stale, "REVISION_CONFLICT").current_versions, {"run_revision": 1})
        self.assertEqual(self.terminal_rows(), [])
        self.committed(self.store._complete_schedule_run("agent-a", request))

    def test_output_and_failure_evidence_require_reach_and_source_coverage_is_exact(self):
        run_id = self.pin_for_delivery()["run_id"]
        self.deliver()
        private = self.committed(self.command("message.post", {"body": "Private to another agent", "whisper": True,
                                                               "addressees": ["agent-b"]}, {"topic_id": "t1"}))
        unreadable = {"kind": "message", "id": private["message_id"], "revision": 1}
        request = self.completion(run_id, outputs=[unreadable])
        self.assertEqual(self.refuse_completion(request, "FORBIDDEN").details["pin"], "outputs")
        failure = {"reason": "Input unavailable", "evidence": [unreadable]}
        request = self.completion(run_id, "failed", coverage="omitted", failure=failure)
        self.assertEqual(self.refuse_completion(request, "FORBIDDEN").details["pin"], "failure.evidence")
        request["args"]["source_coverage"]["source_ref"] = dict(self.definition["source_ref"], revision=True)
        self.refuse_completion(request, "INVALID_ARGUMENT")
        self.assertEqual(self.terminal_rows(), [])

    def test_output_reachable_only_by_agent_cannot_become_terminal_evidence(self):
        run_id = self.pin_for_delivery()["run_id"]
        self.deliver()
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Another fixture scope", "team": ["agent-a"]},
                                    actor="other-reader"))
        self.committed(self.memory(item="separate-output", scope={"kind": "workspace", "id": "w2"}))
        self.source(self.memory_ref("separate-output"), actor="agent-a")
        request = self.completion(run_id, outputs=[self.memory_ref("separate-output")])
        self.assertEqual(self.refuse_completion(request, "FORBIDDEN").details["pin"], "outputs")
        self.assertEqual(self.terminal_rows(), [])

    def test_interruption_during_commit_keeps_the_run_open_for_retry(self):
        run_id = self.pin_for_delivery()["run_id"]
        self.deliver()
        request = self.completion(run_id, "failed", coverage="omitted",
                                  failure={"reason": "Fixture failure", "evidence": []})
        health_commit = self.store._health_commit

        def interrupt(db, now):
            self.assertIsNotNone(db.execute("SELECT id FROM operations WHERE actor_id='theseus' AND id=?",
                                            (request["operation_id"],)).fetchone())
            health_commit(db, now)
            raise RuntimeError("interrupted before durable completion")

        with patch.object(self.store, "_health_commit", side_effect=interrupt):
            with self.assertRaisesRegex(RuntimeError, "before durable completion"):
                self.store._complete_schedule_run("agent-a", request)
        self.assertEqual(self.terminal_rows(), [])
        self.assertEqual(self.sql("SELECT id FROM schedule_runs"), [(run_id,)])
        result = self.committed(self.reopen()._complete_schedule_run("agent-a", request))
        self.assertEqual((result["run_id"], result["run_revision"]), (run_id, 2))

    def test_fixture_completion_has_no_public_command_or_view(self):
        run_id = self.pin_for_delivery()["run_id"]
        self.deliver()
        request = self.completion(run_id, "failed", coverage="omitted",
                                  failure={"reason": "Fixture refused the input", "evidence": []})
        self.rejected(self.store.command("agent-a", request), "UNKNOWN_COMMAND")
        self.rejected(self.store.view("agent-a", "schedule_run", {"run_id": run_id}), "UNKNOWN_VIEW")
        self.assertEqual(self.terminal_rows(), [])
        self.committed(self.store._complete_schedule_run("agent-a", request))
        self.rejected(self.store.command("agent-a", request), "UNKNOWN_COMMAND")
