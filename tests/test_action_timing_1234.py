from __future__ import annotations

import copy
import io
import json
import sqlite3
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import test_store as fixtures
from aim_next import action_performance, cli, topic_open_timing
from aim_next.health import HANDOVER_MS
from aim_next.profile import write_profile


def reading(identity="action", sequence=1, **changes):
    row = dict(v=1, id=identity, tab="tab-one", sequence=sequence, kind="send", build="build-447",
               started_ms=1000000, elapsed_ms=20, outcome="complete", operations=["send-operation"], submission="submission-one",
               burden=dict(loaded_messages=30, retained_messages=300, rendered_cards=30, window_limit=300),
               phases=[dict(name="send_canonical_dom", at_ms=18, duration_ms=None, request=None, operation=None, clock="browser")],
               support=dict(long_tasks=False, resource_timing=False, frames=True), overhead_ms=0.1, dropped_phases=0, lost_records=0, report_failures=0, counts=dict(backend_puts=0, journal_writes=0, journal_transactions=0, requests=0, retries=0),
               long_tasks=dict(count=0, duration_ms=0), idle=dict(samples=0, maximum_gap_ms=None), failure=None)
    row.update(changes)
    return row


def opening(index, **changes):
    return dict(dict(v=1, id=f"open-{index}", kind="topic_open", opening="cold", topic_id="t1",
                     messages=30, build="dev-361", browser="webkit", device="desktop", started_ms=index,
                     elapsed_ms=20, document_ms=2, script_loaded_ms=5, script_ran_ms=9,
                     first_card_ms=16, burst_ms=14, ready_ms=20, dropped_reads=0,
                     reads=[dict(view="topic_opening", start_ms=10, end_ms=14)],
                     tasks=dict(source=None, busy_ms=None, script_ms=None, layout_ms=None)), **changes)


def opening_transport(**changes):
    return dict(dict(tries=2, aim_admission_ms=0, admission_samples=1, aim_store_ms=12.5, store_samples=2,
                     busy={"SERVER_BUSY": 1}, busy_waits=1, busy_wait_ms=251, refused=0, failed=1), **changes)


class ActionTimingCase(fixtures.StoreCase):
    def record(self, records, **kwargs):
        receipt = self.command("performance.record", {"records": records}, **kwargs)
        self.assertEqual(receipt["status"], "committed", receipt)
        return receipt

    def performance(self, actor="owner"):
        return self.store.view(actor, "health", {})["tab_performance"]

    def test_actual_command_receipt_replay_and_private_health_record(self):
        receipt = self.record([reading()], op="metrics-once")
        value = self.performance()
        self.assertEqual(value["counts"], dict(complete=1, failed=0, incomplete=0, running=0))
        self.assertEqual(value["slowest"][0]["id"], "action")
        self.assertEqual(value["slowest"][0]["elapsed_ms"], 20)
        stored = self.sql("SELECT key,value FROM metadata WHERE key LIKE 'tab_performance:owner:%' ORDER BY key")
        self.assertEqual(len(stored), 2)
        self.assertEqual(self.record([reading()], op="metrics-once"), receipt)
        self.assertEqual(self.store.view("owner", "operation", {"operation_id": "metrics-once"}), receipt)
        self.assertEqual(self.sql("SELECT key,value FROM metadata WHERE key LIKE 'tab_performance:owner:%' ORDER BY key"), stored)
        self.assertEqual(self.performance("agent-a")["counts"], dict(complete=0, failed=0, incomplete=0, running=0))
        self.assertEqual(self.performance("agent-a")["slowest"], [])

    def test_send_placement_and_pending_busy_spans_round_trip_with_older_rows(self):
        rows = [reading()]
        for path in ("send_projected", "send_page", "send_resident"):
            row = reading(path, build=path)
            row["support"]["long_tasks"] = True
            names = ("send_pending_busy", "send_persist", "send_center", path, "send_fold")
            row["phases"] = [dict(row["phases"][0], name=name, at_ms=i, duration_ms=1)
                             for i, name in enumerate(names)] + row["phases"]
            rows.append(row)
        self.record(rows)
        sends = {sample["id"]: sample["phases"] for sample in self.performance()["latest_sends"]}
        self.assertEqual(sends, {row["id"]: row["phases"] for row in rows})

    def test_completion_samples_keep_server_and_paint_phases_without_waking_live_views(self):
        self.create_topic()
        before = self.sql("SELECT value FROM metadata WHERE key='commit_seq'")
        samples = {"agents_open": "agents_grid_dom", "wiki_open": "wiki_content_dom", "fold": "fold_dom",
                   "star": "star_confirmed_dom", "choose": "choose_confirmed_dom"}
        for kind, endpoint in samples.items():
            row = reading(kind, kind=kind, phases=[
                dict(name="server_admission", at_ms=0, duration_ms=1.25, request="request", operation=None, clock="server"),
                dict(name="server_store", at_ms=0, duration_ms=5, request="request", operation=None, clock="server"),
                dict(name="module_load", at_ms=1, duration_ms=2, request=None, operation=None, clock="browser"),
                dict(name=endpoint, at_ms=15, duration_ms=None, request=None, operation=None, clock="browser"),
            ])
            if kind in ("star", "choose"):
                row.update(operations=[], submission=None)
            result = self.record([row, reading("idle", kind="idle")])["result"]
            self.assertEqual(result["accepted"], 2 if kind == "agents_open" else 1)
            kept = next(action for action in self.performance()["slowest"] if action["kind"] == kind)
            self.assertEqual(kept["phases"], row["phases"])
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='commit_seq'"), before)
        for kind, phases in [
            ("unsupported", []),
            ("agents_open", [dict(row["phases"][0], name="unsupported")]),
            ("wiki_open", [dict(row["phases"][0], duration_ms=3600001)]),
        ]:
            receipt = self.command("performance.record", {"records": [reading("bad", kind=kind, phases=phases)]})
            self.assertEqual(receipt.get("error", {}).get("code"), "INVALID_ARGUMENT", receipt)
        self.assertEqual(self.performance()["by_kind"], dict.fromkeys(samples, 1) |
                         {"idle": 1, "reply_open": 0, "send": 0, "thumb": 0, "edit_open": 0, "edit_save": 0})

    def test_private_actions_never_accept_command_or_submission_identifiers(self):
        for kind in ("star", "choose", "edit_open", "edit_save"):
            row = reading(kind, kind=kind, operations=[], submission=None, phases=[])
            for leak in ({"operations": ["private-operation"]}, {"submission": "private-submission"},
                         {"phases": [dict(name="fetch_dispatch", at_ms=2, duration_ms=None,
                                          request="request", operation="private-operation", clock="browser")]},
                         {"message_id": "private-message"}, {"option": "private words"}):
                with self.subTest(kind=kind, fields=leak.keys()):
                    receipt = self.command("performance.record", {"records": [dict(row, **leak)]})
                    self.assertEqual(receipt.get("error", {}).get("code"), "INVALID_ARGUMENT", receipt)

    def light(self):
        return json.loads(self.sql("SELECT value FROM metadata WHERE key='health_light'")[0][0])

    def test_private_uploads_preserve_content_with_independent_health_advancement(self):
        self.create_topic()
        for kind in ("send", "thumb", "reply_open", "idle", "edit_open", "edit_save"):
            for extra in ((), ("idle",), ("fold",), ("fold", "idle")):
                with self.subTest(kind=kind, extra=extra):
                    before = self.light()
                    batch = [reading(f"{self.serial}-{n}", kind=value, operations=[], submission=None, phases=[])
                             for n, value in enumerate((kind, *extra))]
                    receipt = self.record(batch)
                    self.assertEqual(receipt["result"]["accepted"], len(batch))
                    after = self.light()
                    self.assertEqual(after["browser_content"], before["browser_content"])
                    self.assertEqual(after["browser_for_you"], before["browser_for_you"])
                    self.assertEqual(after["seq"], before["seq"] + int("fold" not in extra))
                    self.assertEqual(self.performance()["retained"], receipt["result"]["retained"])
        before = self.light()
        self.record([opening(7), reading("legacy-send")])
        self.assertEqual(self.light()["browser_content"], before["browser_content"])
        self.assertGreater(self.light()["seq"], before["seq"])

    def test_first_display_survives_a_quiet_batch_with_send_and_topic_opening(self):
        self.create_topic()
        before = self.light()
        shown = dict(name="edit_shown", at_ms=6, duration_ms=None, clock="browser", request=None, operation=None)
        edit = reading("edit", kind="edit_save", submission=None, operations=[],
                       phases=[shown, dict(shown, name="edit_confirmed", at_ms=12),
                               dict(shown, name="edit_card_dom", at_ms=20)])
        receipt = self.record([reading("send"), opening(7), edit])
        self.assertEqual(receipt["result"]["accepted"], 3)
        after = self.light()
        self.assertEqual(after["browser_content"], before["browser_content"])
        self.assertEqual(after["seq"], before["seq"] + 1)
        health = self.performance()
        self.assertEqual(health["latest_sends"][0]["id"], "send")
        self.assertEqual(health["latest_edits"][0]["phases"], edit["phases"])
        self.assertEqual(self.store.view("owner", "topic_open_timings", {})["items"][0]["id"], "open-7")
        for invalid in (dict(edit, kind="edit_open"), dict(edit, phases=[shown, shown]),
                        dict(edit, phases=[dict(shown, clock="server")]), dict(edit, phases=[dict(shown, request="text")]),
                        dict(edit, phases=[dict(shown, name="unknown_phase")])):
            rejected = self.command("performance.record", {"records": [reading("other"), opening(8), invalid]})
            self.assertEqual(rejected["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.performance()["retained"], 2)
        self.assertEqual(len(self.store.view("owner", "topic_open_timings", {})["items"]), 1)

    def test_agent_sample_does_not_get_the_private_browser_exemption(self):
        self.create_topic()
        before = self.light()
        self.record([reading("agent-sample")], actor="agent-a")
        after = self.light()
        self.assertEqual(after["seq"], before["seq"] + 1)
        self.assertEqual(after["browser_content"], after["seq"])
        self.assertEqual(self.performance()["latest_sends"], [])
        self.assertEqual(self.performance("agent-a")["latest_sends"][0]["id"], "agent-sample")

    def test_private_upload_does_not_mask_an_unclassified_commit(self):
        self.create_topic()
        self.record([opening(3)])
        light = self.light()
        self.assertLess(light["browser_content"], light["seq"])
        self.sql("UPDATE metadata SET value=? WHERE key='health_light'", (json.dumps(dict(light, seq=light["seq"] - 1)),))
        self.record([reading("after-gap")])
        self.assertEqual(self.light()["browser_content"], light["seq"])

    def test_upload_at_runner_handover_publishes_a_real_notice_in_the_same_commit(self):
        self.create_topic()
        home = self.path.parent.resolve() / "fixture-agent"
        home.mkdir()
        with self.store.runner_guard("timing-fixture") as guard:
            route = self.store.provision_route_pin(guard, "agent-a", {
                "kind": "codex-queue-stdio", "protocol_version": 1, "codex_home": str(home),
                "thread_id": "12345678-1234-4234-8234-123456789abc"})
            self.assertEqual(route["status"], "provisioned")
            lease = self.store.acquire_runner(guard)
            self.assertEqual(lease["status"], "acquired")
            notice = "SELECT body FROM messages WHERE author_id='theseus' AND body LIKE 'Health: %'"
            self.assertEqual(self.sql(notice), [])
            before = self.light()
            with patch("aim_next.delivery._now_ms", return_value=lease["lease_until_ms"] + HANDOVER_MS):
                records = [reading("notice-control")]
                receipt = self.record(records, op="due")
                self.assertEqual(self.performance()["latest_sends"][0]["id"], "notice-control")
                after = self.light()
                self.assertEqual(after["seq"], before["seq"] + 1)
                self.assertEqual(after["browser_content"], after["seq"])
                self.assertEqual(after["browser_for_you"], after["seq"])
                self.assertEqual(self.record(records, op="due"), receipt)
                self.assertEqual(self.light(), after)
                [(body,)] = self.sql(notice)
                self.assertIn("agent runner stopped answering", body)

    def test_latest_edits_are_private_complete_and_independent_of_the_slowest_five(self):
        self.create_topic()
        def edit(key, kind, names, **changes):
            phases = [dict(name=name, at_ms=i, duration_ms=None, request=None, operation=None, clock="browser")
                      for i, name in enumerate(names)]
            return reading(key, kind=kind, operations=[], submission=None, phases=phases, **changes)
        opened = edit("focused", "edit_open", ["edit_focused"])
        saved = edit("saved", "edit_save", ["edit_prior_draft", "edit_draft_wait", "edit_confirmed",
                                            "edit_closed", "edit_read", "edit_card_dom"])
        reader = edit("reader", "edit_save", ["edit_confirmed", "edit_closed", "edit_reader_dom"], build="older")
        interrupted = edit("hidden", "edit_save", ["edit_confirmed"], outcome="incomplete", started_ms=1000100)
        self.record([reading(str(n), elapsed_ms=999) for n in range(5)] + [opened, saved, reader, interrupted])
        value = self.performance()
        self.assertTrue(all(row["kind"] == "send" for row in value["slowest"]))
        self.assertEqual({r["id"] for r in value["latest_edits"]}, {"focused", "saved", "reader"})
        self.assertEqual(value["unfinished"][0]["id"], "hidden")
        self.assertEqual(self.performance("agent-a")["latest_edits"], [])
        wrong_call = edit("wrong_call", "edit_save", ["fetch_dispatch"])
        wrong_call["phases"][0].update(request="trace", call="private.message")
        self.assertEqual(self.command("performance.record", {"records": [wrong_call]})["error"]["code"], "INVALID_ARGUMENT")
        bad = edit("bad", "edit_save", ["unrecognized_phase"])
        rejected = self.command("performance.record", {"records": [reading("not-written"), bad]})
        self.assertEqual(rejected["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.performance()["retained"], value["retained"])

    def test_only_fixed_clew_page_marker_survives_alongside_unmarked_openings(self):
        self.create_topic()
        self.record([opening(1), opening(2, page="clew", visible_at_start=True, hidden_ms=0, cards_shown_ms=14)])
        rows = self.store.view("owner", "topic_open_timings", {})["items"]
        self.assertEqual([row.get("page") for row in rows], ["clew", None])
        self.assertNotIn("page", rows[1])
        shown = topic_open_timing.display_rows({"items": rows})["items"]
        self.assertEqual(shown[0]["page"], "clew")
        self.assertNotIn("page", shown[1])
        for invalid in ("", "today", "private words", None, 1, ["clew"]):
            receipt = self.command("performance.record", {"records": [opening(3, page=invalid)]})
            self.assertEqual(receipt["error"]["code"], "INVALID_ARGUMENT")

    def test_document_phases_round_trip_alongside_older_openings(self):
        self.create_topic()
        phases = dict(document_dns_ms=0, document_connect_ms=1.25, document_tls_ms=None,
                      document_request_start_ms=1.5, document_response_start_ms=2, document_response_end_ms=2)
        rows = [opening(1), opening(2, **phases), opening(3, document_tls_ms=0),
                opening(4, opening="switch", document_ms=None)]
        self.record(rows)
        saved = self.store.view("owner", "topic_open_timings", {})["items"]
        self.assertEqual(len(saved), len(rows))
        for observed, expected in zip(saved, reversed(rows)):
            self.assertEqual(observed.pop("workspace_id"), "w1")
            self.assertIsInstance(observed.pop("received_ms"), int)
            self.assertEqual(observed, expected)

    def test_invalid_document_phases_refuse_the_whole_batch(self):
        self.create_topic()
        for key in ("document_dns_ms", "document_connect_ms", "document_tls_ms", "document_request_start_ms",
                    "document_response_start_ms", "document_response_end_ms"):
            for value in (True, -1, 21, "1"):
                with self.subTest(key=key, value=value):
                    result = self.command("performance.record", {"records": [opening(1), opening(2, **{key: value})]})
                    self.assertEqual((result.get("error") or {}).get("code"), "INVALID_ARGUMENT", result)
        for row in (opening(2, document_dns_ms=0, document_unknown_ms=1),
                    opening(3, opening="switch", document_ms=None, document_connect_ms=0)):
            result = self.command("performance.record", {"records": [opening(1), row]})
            self.assertEqual((result.get("error") or {}).get("code"), "INVALID_ARGUMENT", result)
        self.assertEqual(self.store.view("owner", "topic_open_timings", {})["items"], [])

    def test_startup_resources_preserve_unknown_zero_and_older_cold_openings(self):
        self.create_topic()
        build = "1234567890abcdef1234"
        app = dict(transfer_bytes=0, encoded_bytes=201, response_end_ms=4)
        chunk = dict(transfer_bytes=None, encoded_bytes=None, response_end_ms=None)
        rows = [opening(1)]
        for i, status in enumerate((None, "completed", "timed-out", "skipped", "failed", "pending"), 2):
            startup = dict(build=build, prefetch=status, app=app, startup_app=chunk, dependencies_end_ms=None)
            rows.append(opening(i, build=build, startup=startup))
        self.record(rows)
        saved = self.store.view("owner", "topic_open_timings", {})["items"]
        self.assertNotIn("startup", saved[-1])
        self.assertEqual([item["startup"] for item in saved[:-1]], [item["startup"] for item in rows[:0:-1]])

    def test_invalid_startup_refuses_actions_and_openings_together(self):
        self.create_topic()
        build = "1234567890abcdef1234"
        chunk = dict(transfer_bytes=330, encoded_bytes=30, response_end_ms=4)
        startup = dict(build=build, prefetch=None, app=chunk, startup_app=chunk, dependencies_end_ms=5)
        row = opening(3, build=build, startup=startup)
        bad = [dict(row, opening="switch", document_ms=None), dict(row, build="b" * 20),
               dict(row, build="unversioned", startup=dict(startup, build="unversioned"))]
        for value in (None, [], {}, dict(startup, url="/"), dict(startup, app=None),
                      dict(startup, prefetch="unknown"), dict(startup, prefetch=True),
                      dict(startup, dependencies_end_ms=21), dict(startup, dependencies_end_ms=3),
                      dict(startup, dependencies_end_ms=False), dict(startup, dependencies_end_ms=10 ** 400)):
            bad.append(dict(row, startup=value))
        for name in ("app", "startup_app"):
            for invalid in (dict(chunk, path="/"), {}, dict(chunk, transfer_bytes=False),
                            dict(chunk, transfer_bytes=-1), dict(chunk, encoded_bytes=1.5),
                            dict(chunk, encoded_bytes=2 ** 53), dict(chunk, response_end_ms=21),
                            dict(chunk, response_end_ms=10 ** 400), dict(chunk, response_end_ms=-1),
                            dict(chunk, response_end_ms="1")):
                bad.append(dict(row, startup=dict(startup, **{name: invalid})))
        self.record([opening(1)])
        before = self.store.view("owner", "topic_open_timings", {})["items"]
        for invalid in bad:
            with self.subTest(invalid=invalid):
                result = self.command("performance.record", {"records": [reading(), opening(2), invalid]})
                self.assertEqual((result.get("error") or {}).get("code"), "INVALID_ARGUMENT", result)
        self.assertEqual(self.store.view("owner", "topic_open_timings", {})["items"], before)
        self.assertEqual(self.performance()["retained"], 0)

    def test_startup_counts_toward_the_same_48_kib_opening_limit(self):
        from aim_next.contract import _json, Refusal

        build = "1234567890abcdef1234"
        part = dict(transfer_bytes=0, encoded_bytes=100, response_end_ms=2)
        startup = dict(build=build, prefetch="completed", app=part, startup_app=part, dependencies_end_ms=2)
        # Fill a valid row with long numbers, then adjust optional fields
        # and the observation ID to reach the exact encoded byte limit.
        mark = 1.2345678901234567e-123
        transport = opening_transport(tries=10000000, admission_samples=10000000, store_samples=10000000,
                                      busy={code: 1000000 for code in topic_open_timing.BUSY_CODES},
                                      busy_waits=10000000, refused=1000000, failed=1000000,
                                      aim_admission_ms=mark, aim_store_ms=mark, busy_wait_ms=mark, display_retry_ms=mark)
        reads = [dict(view="topic_opening", start_ms=mark, end_ms=mark, trigger="link_destination",
                      transport=transport.copy()) for _ in range(96)]
        row = opening(1, build=build, startup=startup, reads=reads)
        limit = 48 * 1024
        for read in reads:
            if len(_json(row).encode("utf-8")) <= limit:
                break
            del read["transport"]["display_retry_ms"]
        row["id"] += "x" * (limit - len(_json(row).encode("utf-8")))
        self.assertEqual(len(_json(row).encode("utf-8")), limit)
        self.assertIs(topic_open_timing.validate(row), row)
        with self.assertRaises(Refusal):
            topic_open_timing.validate(dict(row, visible_at_start=True, hidden_ms=0, cards_shown_ms=0))
        row["id"] += "x"
        with self.assertRaises(Refusal):
            topic_open_timing.validate(row)
        del row["startup"]
        self.assertIs(topic_open_timing.validate(row), row)

    def test_opening_visibility_keeps_raw_times_and_unknowns_across_storage_and_display(self):
        self.create_topic()
        samples = [
            ("unknown", {}),
            ("unknown", dict(visible_at_start=None, hidden_ms=None, cards_shown_ms=None)),
            ("unknown", dict(visible_at_start=True, hidden_ms=None, cards_shown_ms=8)),
            ("unknown", dict(hidden_ms=0)),
            ("visible", dict(visible_at_start=True, hidden_ms=0, cards_shown_ms=0)),
            ("interrupted", dict(visible_at_start=False, hidden_ms=0, cards_shown_ms=16)),
            ("interrupted", dict(visible_at_start=True, hidden_ms=16, cards_shown_ms=12.5)),
            ("interrupted", dict(hidden_ms=0.25)),
        ]
        rows = [opening(i, **values) for i, (_, values) in enumerate(samples, 1)]
        self.record(rows)
        answer = self.store.view("owner", "topic_open_timings", {})
        self.assertEqual(len(answer["items"]), len(rows))
        for stored, row in zip(answer["items"], reversed(rows)):
            self.assertEqual({key: stored[key] for key in row}, row)
            for key in ("visible_at_start", "hidden_ms", "cards_shown_ms"):
                self.assertEqual(key in stored, key in row)
        shown = topic_open_timing.display_rows(answer)["items"]
        self.assertEqual(len(shown), len(samples))
        for row, (group, values) in zip(reversed(shown), samples):
            self.assertEqual(row["visibility"], group)
            for field in ("visible_at_start", "hidden_ms", "cards_shown_ms"):
                self.assertEqual(row[field], values.get(field))
            self.assertEqual((row["card_after_reads_ms"], row["ready_after_card_ms"]), (2, 4))
            self.assertEqual((row["first_card_ms"], row["ready_ms"]), (16, 20))

    def test_opening_visibility_rejects_invalid_states_durations_and_identifiers(self):
        from aim_next.contract import Refusal
        for state in (0, 1, "visible", [], {}):
            with self.subTest(state=state), self.assertRaises(Refusal):
                topic_open_timing.validate(opening(1, visible_at_start=state))
        for key in ("hidden_ms", "cards_shown_ms"):
            for value in (-0.1, 16.01, True, False, "0", float("inf"), float("nan"), {}):
                with self.subTest(key=key, value=value), self.assertRaises(Refusal):
                    topic_open_timing.validate(opening(1, **{key: value}))
            with self.assertRaises(Refusal):
                topic_open_timing.validate(opening(1, first_card_ms=None, **{key: 0}))
        with self.assertRaises(Refusal):
            topic_open_timing.validate(opening(1, visibility_history=[{"tab": "private"}]))

    def test_topic_open_is_private_capped_and_readable_by_the_workspace_owner_designee(self):
        self.create_topic()
        def version():
            return json.loads(self.sql("SELECT value FROM metadata WHERE key='health_light'")[0][0])
        before = version()
        self.record([opening(index) for index in range(16)])
        after = version()
        self.assertGreater(after["seq"], before["seq"])
        self.assertEqual(after["browser_content"], before["browser_content"])
        waits = dict(journal_lock=5, journal_database=3, initial_editor=1, recovery_discovery=0.5)
        self.record([opening(index) for index in range(16, 21)] + [dict(opening(21), waits_ms=waits)])
        self.record([dict(opening(21), elapsed_ms=21)])
        self.assertEqual(self.performance()["retained"], 0)
        own = self.store.view("owner", "topic_open_timings", {})["items"]
        self.assertEqual([row["started_ms"] for row in own], list(range(21, 1, -1)))
        self.assertEqual(own[0]["elapsed_ms"], 20)
        self.assertEqual(own[0]["waits_ms"], waits)
        self.assertNotIn("waits_ms", own[1])
        self.assertEqual(self.store.view("agent-a", "topic_open_timings", {})["items"], [])
        scoped = {"workspace_id": "w1"}
        selected = {"reader": "owner"}
        self.assertEqual(self.store.view("owner", "topic_open_timings", selected)["items"], own)
        self.assertEqual(self.store.view("agent-a", "topic_open_timings", scoped)["error"]["code"], "FORBIDDEN")
        from aim_next import delegation
        with patch.object(delegation, "ENABLED", True):
            result = self.command("workspace.delegation_set", {"writer_id": "agent-a", "present": True}, scoped)
            self.assertEqual(result["status"], "committed", result)
            self.assertEqual(self.store.view("agent-a", "topic_open_timings", scoped)["items"], own)
            self.assertEqual(self.store.view("agent-a", "topic_open_timings", selected)["items"], own)
            self.assertEqual(self.store.view("agent-b", "topic_open_timings", selected)["error"]["code"], "FORBIDDEN")
            self.assertEqual(self.store.view("agent-b", "topic_open_timings", scoped)["error"]["code"], "FORBIDDEN")
            result = self.command("workspace.delegation_set", {"writer_id": "agent-a", "present": False}, scoped)
            self.assertEqual(result["status"], "committed", result)
            self.assertEqual(self.store.view("agent-a", "topic_open_timings", scoped)["error"]["code"], "FORBIDDEN")
            self.assertEqual(self.store.view("agent-a", "topic_open_timings", selected)["error"]["code"], "FORBIDDEN")
        candidate = dict(opening(23), title="a private title")
        result = self.command("performance.record", {"records": [reading(), candidate]})
        self.assertEqual(result["error"]["code"], "INVALID_ARGUMENT")
        for bad_waits in ({"unknown": 1}, {"journal_lock": 21}, {"journal_database": True}):
            result = self.command("performance.record", {"records": [dict(opening(23), waits_ms=bad_waits)]})
            self.assertEqual(result["error"]["code"], "INVALID_ARGUMENT")
        for bad_count in (True, -1, 3.4, {"count": 12}):
            result = self.command("performance.record", {"records": [opening(23, star_reads=bad_count)]})
            self.assertEqual(result["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.performance()["retained"], 0)

    def test_reader_selection_excludes_opens_from_another_outcome(self):
        self.create_topic()
        self.assertEqual(self.command("workspace.create", {"id": "private", "title": "Other outcome"})["status"], "committed")
        source = dict(kind="new_topic", id="private-opening", workspace_id="private")
        draft = self.save_draft("private-draft", source, "private-topic", "Private timing fixture",
                                opening=dict(workspace_id="private", title="Private timing topic", participants=[]))
        self.assertEqual(draft["status"], "committed", draft)
        prepared = self.prepare("private-draft", "private-topic", submission="private-submission", send_op="private-open")
        self.assertEqual(prepared["status"], "committed", prepared)
        created = self.command("topic.create_and_send", {"submission_id": "private-submission"},
                               target={"topic_id": "private-topic"}, op="private-open")
        self.assertEqual(created["status"], "committed", created)
        self.record([opening(1), opening(2, topic_id="private-topic")])
        self.assertEqual(len(self.store.view("owner", "topic_open_timings", {"reader": "owner"})["items"]), 2)
        from aim_next import delegation
        with patch.object(delegation, "ENABLED", True):
            grant = self.command("workspace.delegation_set", {"writer_id": "agent-a", "present": True}, {"workspace_id": "w1"})
            self.assertEqual(grant["status"], "committed", grant)
            visible = self.store.view("agent-a", "topic_open_timings", {"reader": "owner"})
            self.assertEqual([row["id"] for row in visible["items"]], ["open-1"])
            distinct = self.store.view("agent-a", "health", {})["speed"]
            self.assertEqual(distinct, {"text": "No openings recorded yet", "alert": False, "measures": []})

    def test_speed_medians_use_only_the_readers_recent_available_observations(self):
        self.create_topic()
        self.assertEqual(self.store.view("owner", "health", {})["speed"],
                         {"text": "No openings recorded yet", "alert": False, "measures": []})
        self.record([opening(1, first_card_ms=None)])
        missing = self.store.view("owner", "health", {})["speed"]
        self.assertFalse(missing["alert"])
        self.assertEqual(missing["text"], "No timings available in your last open")
        self.assertTrue(all("unavailable" in measure["text"] and not measure["alert"] for measure in missing["measures"]))
        stars = [dict(view=view, start_ms=1, end_ms=2)
                 for view in ("stars", "memory_stars", "outline_star_pages") for _ in range(9)]
        self.record([opening(2, elapsed_ms=1800, first_card_ms=320, ready_ms=1500, reads=stars,
                             star_reads=27, waits_ms={"journal_lock": 1100, "journal_database": 3}),
                     opening(3, opening="switch", document_ms=None, elapsed_ms=1800, first_card_ms=360,
                             visible_at_start=True, hidden_ms=300, cards_shown_ms=30,
                             ready_ms=1500, reads=stars, star_reads=27, dropped_reads=5,
                             waits_ms={"journal_lock": 1200, "initial_editor": 5}),
                     opening(4, elapsed_ms=4000, first_card_ms=1900, ready_ms=4000, reads=stars,
                             star_reads=27, waits_ms={"journal_lock": 3000})])
        speed = self.store.view("owner", "health", {})["speed"]
        self.assertTrue(speed["alert"])
        self.assertEqual(speed["measures"], [{"text": words, "alert": True} for words in (
            "First card after reads · 346 ms · target 300 ms", "Ready after first card · 1,180 ms · target 1,000 ms",
            "Star reads · 27 reads · target 24 reads", "Slowest wait (journal lock) · 1,200 ms · target 1,000 ms")])
        self.assertEqual(speed["text"], "Over target (median of your last 4 opens). "
                         "Slowest wait (journal lock) took 1,200 ms (target 1,000 ms) · +3 more.")
        self.record([opening(1, first_card_ms=None)], actor="agent-a")
        their_speed = self.store.view("agent-a", "health", {})["speed"]
        self.assertFalse(their_speed["alert"])
        self.assertIn("your last open", their_speed["text"])
        self.assertNotIn("346", their_speed["text"])

    def test_open_read_offsets_are_independent_of_card_and_ready_deltas(self):
        for ends, last, missing, dropped in (
            ([14], 14, 0, 0),
            ([19, 12, 17], 19, 0, 0),
            ([34.25, None, 11, None], 34.25, 2, 3),
            ([None, None], None, 2, 0),
            ([], None, 0, 4),
            ([0], 0, 0, 0),
        ):
            with self.subTest(ends=ends):
                reads = [dict(view="topic_messages", start_ms=n, end_ms=end) for n, end in enumerate(ends)]
                entry = opening(1, opening="switch", document_ms=None, reads=reads, dropped_reads=dropped)
                row = topic_open_timing.display_rows({"items": [entry]})["items"][0]
                self.assertEqual((row["burst_ms"], row["first_card_ms"], row["ready_ms"]), (14, 16, 20))
                self.assertEqual((row["card_after_reads_ms"], row["ready_after_card_ms"]), (2, 4))
                self.assertEqual((row["last_read_end_ms"], row["missing_read_ends"]), (last, missing))
                self.assertEqual((row["reads"], row["dropped_reads"]), (len(ends), dropped))

    def test_open_projection_never_includes_resource_identifiers(self):
        entry = opening(1, id="private-observation", topic_id="private-topic", workspace_id="private-workspace",
                        reads=[dict(view="topic_messages", start_ms=1, end_ms=9, message_id="private-message")])
        answer = {"items": [entry], "limit": 20, "resource_id": "private-resource"}
        before = copy.deepcopy(answer)
        result = topic_open_timing.display_rows(answer)
        self.assertNotIn("private-", json.dumps(result))
        self.assertEqual(result["limit"], 20)
        self.assertEqual(answer, before)

    def test_open_transport_keeps_zero_missing_headers_and_private_bounded_fields(self):
        self.create_topic()
        first = dict(view="topic_opening", start_ms=1, end_ms=9, transport=opening_transport())
        second = dict(view="topic", start_ms=10, end_ms=22, transport=opening_transport(
            tries=1, admission_samples=0, aim_admission_ms=None, store_samples=0, aim_store_ms=None,
            busy={}, busy_waits=0, busy_wait_ms=0, failed=0, display_retry_ms=750))
        self.record([opening(1), opening(2, reads=[first, second], busy_fallbacks=1)])
        raw = self.store.view("owner", "topic_open_timings", {})
        newer, older = topic_open_timing.display_rows(raw)["items"]
        self.assertNotIn("transport", older)
        self.assertEqual((newer["burst_ms"], newer["first_card_ms"], newer["ready_ms"]), (14, 16, 20))
        self.assertEqual(newer["transport"], dict(
            measured_reads=2, tries=3, aim_admission_ms=0, admission_samples=1, aim_store_ms=12.5,
            store_samples=2, busy_waits=1, busy_wait_ms=251, display_retries=1, display_retry_ms=750,
            busy_fallbacks=1, refused=0, failed=1, busy={"SERVER_BUSY": 1, "DATABASE_BUSY": 0, "AUTHORITY_BUSY": 0}))
        self.assertEqual(raw["items"][0]["reads"][1]["transport"]["aim_store_ms"], None)
        for invalid in ({"url": "private path"}, {"busy": {"private reason": 1}},
                        {"aim_admission_ms": None}, {"store_samples": 3}, {"tries": True},
                        {"display_retry_ms": -1}, {"failed": 2}):
            with self.subTest(invalid=invalid):
                read = dict(first, transport=dict(first["transport"], **invalid))
                receipt = self.command("performance.record", {"records": [opening(3, reads=[read])]})
                self.assertEqual(receipt["error"]["code"], "INVALID_ARGUMENT", receipt)
        maximum = [dict(first, transport=opening_transport(display_retry_ms=750)) for _ in range(96)]
        self.record([opening(4, reads=maximum, busy_fallbacks=0)])
        self.assertEqual(len(self.store.view("owner", "topic_open_timings", {})["items"][0]["reads"]), 96)

    def test_cache_passes_round_trip_only_on_completed_single_store_openings(self):
        self.create_topic()
        first = dict(front="miss", exchange="mixed")
        passes = [first, dict(front="hit", exchange="bypass")]
        single = opening_transport(tries=1, store_samples=1, busy={}, busy_waits=0, busy_wait_ms=0, failed=0)
        read = dict(view="topic_opening", start_ms=1, end_ms=9, transport=single)
        flagged = dict(read, transport=dict(single, cache_passes=passes))
        self.record([opening(1, reads=[read]), opening(2, reads=[flagged])])
        raw = self.store.view("owner", "topic_open_timings", {})
        self.assertEqual([row["reads"] for row in raw["items"]], [[flagged], [read]])
        newer, older = topic_open_timing.display_rows(raw)["items"]
        self.assertEqual(newer["transport"], older["transport"])
        invalid = [dict(flagged, view="topic"), dict(flagged, end_ms=None)]
        for value in ([], passes * 2, [dict(first, root="private")], [dict(first, front="mixed")],
                      [dict(first, exchange="private")], "hit", [None]):
            invalid.append(dict(read, transport=dict(single, cache_passes=value)))
        for change in (dict(tries=2), dict(failed=1), dict(refused=1), dict(aim_store_ms=None, store_samples=0)):
            invalid.append(dict(read, transport=dict(flagged["transport"], **change)))
        for bad in invalid:
            with self.subTest(read=bad):
                receipt = self.command("performance.record", {"records": [opening(3, reads=[bad])]})
                self.assertEqual(receipt["error"]["code"], "INVALID_ARGUMENT", receipt)

    def test_failed_openings_are_owner_only_and_do_not_displace_speed_samples(self):
        self.create_topic()
        self.record([opening(1)])
        speed = self.store.view("owner", "health", {})["speed"]
        read = dict(view="topic_opening", start_ms=2, end_ms=9, transport=opening_transport(
            busy={}, busy_waits=0, busy_wait_ms=0, refused=1, failed=0))
        terminal = dict(outcome="refused", topic_id=None, messages=0, reads=[read],
                        first_card_ms=None, burst_ms=None, ready_ms=None)
        self.record([opening(index, **terminal) for index in range(2, 18)])
        self.record([opening(index, **terminal, visible_at_start=False, hidden_ms=None, cards_shown_ms=None)
                     for index in range(18, 24)])
        own = self.store.view("owner", "topic_open_timings", {})
        projected = topic_open_timing.display_rows(own)
        self.assertEqual([row["started_ms"] for row in projected["items"]], [1])
        self.assertEqual([row["started_ms"] for row in projected["attempts"]], list(range(23, 3, -1)))
        self.assertEqual(projected["attempts"][0]["transport"]["refused"], 1)
        self.assertEqual(projected["attempts"][0]["visibility"], "interrupted")
        self.assertEqual(projected["attempts"][-1]["visibility"], "unknown")
        self.assertIsNone(projected["attempts"][0]["cards_shown_ms"])
        self.assertIsNone(projected["attempts"][0]["hidden_ms"])
        self.assertNotIn("topic_id", projected["attempts"][0])
        self.assertEqual(self.store.view("owner", "health", {})["speed"], speed)
        self.assertNotIn("attempts", self.store.view("owner", "topic_open_timings", {"workspace_id": "w1"}))
        from aim_next import delegation
        with patch.object(delegation, "ENABLED", True):
            result = self.command("workspace.delegation_set", {"writer_id": "agent-a", "present": True},
                                  {"workspace_id": "w1"})
            self.assertEqual(result["status"], "committed", result)
            self.assertNotIn("attempts", self.store.view("agent-a", "topic_open_timings", {"reader": "owner"}))
        for invalid in ({"topic_id": "t1"}, {"ready_ms": 12}, {"reads": []}):
            record = opening(24, **dict(terminal, **invalid))
            receipt = self.command("performance.record", {"records": [record]})
            self.assertEqual(receipt["error"]["code"], "INVALID_ARGUMENT", receipt)

    def test_opens_cli_projects_only_timings_and_health_reuses_the_speed_line(self):
        self.create_topic()
        self.record([opening(1, visible_at_start=True, hidden_ms=9, cards_shown_ms=12,
                             reads=[dict(view="topic_opening", start_ms=1, end_ms=30.25),
                                      dict(view="topic_messages", start_ms=2, end_ms=None),
                                      dict(view="bootstrap", start_ms=3, end_ms=11)]),
                     opening(2, first_card_ms=None, dropped_reads=4, waits_ms={"journal_database": 0},
                             reads=[dict(view="topic_opening", start_ms=1, end_ms=None)])])

        def run(actor, *args, status=0):
            profile = Path(self.temp.name).resolve() / f"{actor}.json"
            if not profile.exists():
                write_profile(profile, str(self.path.resolve()), "test-instance", actor, binding=self.binding)
            out, err = io.StringIO(), io.StringIO()
            self.assertEqual(cli.main(["--profile", str(profile), *args], stdout=out, stderr=err), status, err.getvalue())
            return out.getvalue(), err.getvalue()

        text, _ = run("owner", "opens")
        self.assertIn("Card after reads", text)
        self.assertIn("Recovery discovery", text)
        self.assertEqual(len(text.splitlines()), 4)
        self.assertEqual(text.splitlines()[1].split()[-9:],
                         ["Burst", "First", "card", "Ready", "Last", "read", "end", "Missing", "ends"])
        self.assertEqual(text.splitlines()[2].split()[-7:], ["1", "4", "14", "—", "20", "—", "1"])
        self.assertEqual(text.splitlines()[3].split()[-7:], ["3", "0", "14", "16", "20", "30.25", "1"])
        answer = json.loads(run("owner", "--json", "opens", "--reader", "owner")[0])
        self.assertEqual(answer["items"][0], dict(started_ms=2, browser="webkit", opening="cold", messages=30,
                                                 visibility="unknown", visible_at_start=None, hidden_ms=None, cards_shown_ms=None,
                                                 burst_ms=14, first_card_ms=None, ready_ms=20,
                                                 last_read_end_ms=None, missing_read_ends=1,
                                                 card_after_reads_ms=None, ready_after_card_ms=None,
                                                 waits_ms=dict(journal_lock=None, journal_database=0,
                                                               initial_editor=None, recovery_discovery=None),
                                                 reads=1, dropped_reads=4))
        self.assertEqual(answer["items"][1]["visibility"], "interrupted")
        self.assertIs(answer["items"][1]["visible_at_start"], True)
        self.assertEqual(answer["items"][1]["hidden_ms"], 9)
        self.assertEqual(answer["items"][1]["cards_shown_ms"], 12)
        self.assertEqual(answer["items"][1]["card_after_reads_ms"], 2)
        self.assertEqual(answer["items"][1]["ready_after_card_ms"], 4)
        self.assertEqual(answer["items"][1]["last_read_end_ms"], 30.25)
        self.assertEqual(answer["items"][1]["missing_read_ends"], 1)
        for hidden in ("Opening message", "open-1", "open-2", "t1", "w1", "topic_opening", "topic_messages"):
            self.assertNotIn(hidden, text)
            self.assertNotIn(hidden, json.dumps(answer))
        self.assertEqual(run("agent-a", "opens")[0], "No openings recorded.\n")
        self.assertIn("FORBIDDEN", run("agent-b", "opens", "--reader", "owner", status=2)[1])
        speed = self.store.view("owner", "health", {})["speed"]
        health = run("owner", "health")[0].splitlines()
        line = health.index("Speed: " + speed["text"])
        self.assertIn("your last 2 opens", health[line])
        self.assertEqual(health[line + 1:line + 5], ["  " + measure["text"] for measure in speed["measures"]])

    def test_newer_snapshot_updates_one_action_and_older_snapshot_cannot_replace_it(self):
        self.record([reading(outcome="running", elapsed_ms=5)])
        self.record([reading(sequence=3, outcome="failed", failure="transport", elapsed_ms=100)])
        self.record([reading(sequence=2, elapsed_ms=90)])
        value = self.performance()
        self.assertEqual(value["retained"], 1)
        self.assertEqual(value["counts"]["failed"], 1)
        self.assertEqual(value["slowest"][0]["sequence"], 3)
        self.assertEqual(value["slowest"][0]["failure"], "transport")

    def test_batch_validation_is_atomic_and_never_stores_writing_or_unknown_fields(self):
        self.record([reading()])
        before = self.sql("SELECT key,value FROM metadata WHERE key LIKE 'tab_performance:owner:%' ORDER BY key")
        for changes in [dict(body="private writing"), dict(elapsed_ms=True), dict(elapsed_ms=float("nan")),
                        dict(operations=["https://private.invalid/writing"]), dict(failure="arbitrary exception")]:
            bad = reading("bad", **changes)
            answer = self.command("performance.record", {"records": [reading("other"), bad]})
            self.assertNotEqual(answer["status"], "committed", answer)
            self.assertEqual(answer["error"]["code"], "INVALID_ARGUMENT")
            self.assertEqual(self.sql("SELECT key,value FROM metadata WHERE key LIKE 'tab_performance:owner:%' ORDER BY key"), before)

    def test_cap_and_expiry_keep_the_actual_recorded_window_and_drop_counts(self):
        with patch("aim_next.delivery._now_ms", return_value=1000000):
            for batch in range(17):
                self.record([reading("action-%d" % (batch * 16 + index)) for index in range(16)])
            value = self.performance()
            self.assertEqual(value["retained"], 256)
            self.assertEqual(value["cap_dropped"], 16)
            self.assertEqual(sum(value["counts"].values()), 256)
            stored = self.sql("SELECT value FROM metadata WHERE key LIKE 'tab_performance:owner:%'")
            self.assertEqual(len(stored), 257, "256 payload rows and one retention index")
            index = self.sql("SELECT value FROM metadata WHERE key='tab_performance:owner:index'")[0][0]
            self.assertLess(len(index.encode("utf-8")), 65536)
            self.assertNotIn('"phases"', index)
        with patch("aim_next.delivery._now_ms", return_value=4600001):
            value = self.performance()
            self.assertEqual(value["retained"], 0)
            self.assertEqual(value["slowest"], [])
            self.assertEqual(value["expired"], 256)

    def test_unfinished_and_failed_observations_are_not_successful_or_zero_duration(self):
        self.record([reading("running", outcome="running"), reading("failed", outcome="failed", failure="storage"),
                     reading("retired", outcome="incomplete", failure="retired"),
                     reading("idle", kind="idle", elapsed_ms=1000, idle=dict(samples=2, maximum_gap_ms=150))])
        value = self.performance()
        self.assertEqual(value["counts"], dict(complete=1, failed=1, incomplete=1, running=1))
        self.assertEqual({row["id"] for row in value["unfinished"]}, {"running", "retired"})
        self.assertEqual(len(value["slowest"]), 3)
        self.assertTrue(all(row["kind"] == "send" and row["elapsed_ms"] == 20 for row in value["slowest"]))
        self.assertTrue(all(row["idle"]["maximum_gap_ms"] is None for row in value["slowest"]))

    def test_slowest_keeps_interaction_slots_while_idle_stays_in_totals(self):
        kinds = ["reply_open"] * 3 + ["agents_open"] * 2 + ["send"]
        self.record([reading("idle-%d" % n, kind="idle", elapsed_ms=1000 + n) for n in range(6)] +
                    [reading("idle-running", kind="idle", outcome="running", elapsed_ms=2000)] +
                    [reading("action-%d" % n, kind=kind, elapsed_ms=100 - n) for n, kind in enumerate(kinds)])
        value = self.performance()
        self.assertEqual([row["kind"] for row in value["slowest"]], kinds[:5])
        self.assertEqual([row["id"] for row in value["latest_sends"]], ["action-5"])
        self.assertEqual([row["id"] for row in value["unfinished"]], ["idle-running"])
        self.assertEqual(value["by_kind"]["idle"], 7)
        self.assertEqual(value["counts"], dict(complete=12, failed=0, incomplete=0, running=1))

    def test_latest_sends_use_start_time_per_build_within_the_receipt_window(self):
        with patch("aim_next.delivery._now_ms", return_value=1000000):
            self.record([reading("old-build", build="old", started_ms=9, elapsed_ms=900),
                         reading("new-build", build="new", started_ms=20, elapsed_ms=25)])
        with patch("aim_next.delivery._now_ms", return_value=1000100):
            self.record([reading("late-upload", build="new", started_ms=15, elapsed_ms=800),
                         reading("failed-newer", build="new", started_ms=21, outcome="failed", failure="transport"),
                         reading("running-newer", build="new", started_ms=22, outcome="running")])
            value = self.performance()
        self.assertEqual([row["id"] for row in value["latest_sends"]], ["new-build", "old-build"])
        with patch("aim_next.delivery._now_ms", return_value=4600001):
            self.assertEqual([row["id"] for row in self.performance()["latest_sends"]], ["late-upload"])
        self.assertEqual(self.performance("agent-a")["latest_sends"], [])

    def test_recent_sends_keep_slow_command_receipt_and_read_after_five_slower_openings(self):
        self.save_draft("d1", self.create_topic(), "t1", "private writing")
        self.prepare("d1", "t1", submission="submission-one", send_op="send-operation")
        sent = self.command("message.send", {"submission_id": "submission-one"},
                            target={"topic_id": "t1"}, op="send-operation")
        self.assertEqual(sent["status"], "committed", sent)
        dispatch = dict(name="fetch_dispatch", at_ms=2, duration_ms=None, clock="browser",
                        request="r1", operation="send-operation", call="message.send")
        decoded = dict(name="response_decoded", at_ms=500, duration_ms=None, clock="browser",
                       request="r1", operation=None)
        phases = [dispatch, dict(decoded, name="server_store", clock="server", at_ms=0, duration_ms=480),
                  decoded, dict(decoded, name="send_persist", request=None, at_ms=501, duration_ms=10),
                  dict(decoded, name="followup_read", request="r2", at_ms=512),
                  dict(dispatch, request="r2", operation=None, call="topic_messages", at_ms=512),
                  dict(decoded, request="r2", at_ms=880),
                  dict(decoded, name="send_canonical_dom", request=None, at_ms=900)]
        self.record([reading("slow", started_ms=1000, elapsed_ms=900, phases=phases),
                     reading("fast", started_ms=2000)])
        self.record([reading(f"open-{n}", kind="reply_open", started_ms=3000 + n, elapsed_ms=1000 + n)
                     for n in range(5)])
        value = self.performance()
        self.assertEqual([r["id"] for r in value["latest_sends"]], ["fast"])
        self.assertEqual([r["kind"] for r in value["slowest"]], ["reply_open"] * 5)
        fast, slow = value["recent_sends"]
        self.assertNotIn("private writing", json.dumps(value["recent_sends"]))
        self.assertEqual(fast["started_ms"], 2000)
        marks = [{k: v for k, v in phase.items() if k != "operation"} for phase in phases]
        self.assertEqual(slow, dict(started_ms=1000, elapsed_ms=900, build="build-447", outcome="complete",
                                    failure=None, dropped_phases=0, phases=marks))
        self.assertEqual(self.performance()["recent_sends"], [fast, slow])

    def test_recent_sends_limit_after_filtering_across_builds_and_outcomes(self):
        rows = [reading(f"send-{n}", started_ms=n, build=f"build-{n % 2}") for n in range(23)]
        rows[0].update(build="earlier")  # Still the latest on this build, outside the recent 20.
        rows[-1].update(outcome="failed", failure="transport")
        rows[-2].update(outcome="incomplete", failure="retired")
        rows[-3].update(outcome="running")
        self.record(rows[12:] + [reading("later", started_ms=99, kind="thumb")])
        self.record(rows[:12])  # Older sends can arrive after newer ones.
        self.assertEqual(self.performance("agent-a")["recent_sends"], [])
        self.record([reading("send-22", started_ms=100, build="other")], actor="agent-a")
        value = self.performance()
        fields = ("started_ms", "build", "outcome", "failure")
        self.assertEqual([[r[k] for k in fields] for r in value["recent_sends"]],
                         [[r[k] for k in fields] for r in reversed(rows[-20:])])
        self.assertEqual([r["started_ms"] for r in value["latest_sends"]], [19, 18, 0])
        self.assertEqual([r["build"] for r in self.performance("agent-a")["recent_sends"]], ["other"])

    def test_recent_sends_break_start_ties_by_receipt_then_tab_and_id(self):
        with patch("aim_next.delivery._now_ms", return_value=1000000):
            self.record([reading("first", tab="a", elapsed_ms=1)])
        with patch("aim_next.delivery._now_ms", return_value=1000100):
            self.record([reading("z", tab="b", elapsed_ms=2), reading("a", tab="c", elapsed_ms=3),
                         reading("y", tab="b", elapsed_ms=4)])
            self.assertEqual([r["elapsed_ms"] for r in self.performance()["recent_sends"]], [4, 2, 3, 1])

    def test_recent_sends_expire_by_receipt_without_writes(self):
        with patch("aim_next.delivery._now_ms", return_value=1000000):
            self.record([reading("old", started_ms=1)])
        with closing(sqlite3.connect(self.path)) as db:
            db.execute("PRAGMA query_only=ON")
            self.assertEqual(len(action_performance.health(db, "owner", 4600000)["recent_sends"]), 1)
            self.assertEqual(action_performance.health(db, "owner", 4600001)["recent_sends"], [])
            self.assertEqual(db.total_changes, 0)

    def test_optional_fixed_call_names_belong_only_to_request_phases(self):
        phase = dict(name="response_headers", at_ms=8, duration_ms=None, request="request", operation=None, clock="browser")
        self.record([reading("old-tab", phases=[phase]),
                     reading("new-tab", phases=[dict(phase, call="topic_messages"), dict(phase, call="message.send")])])
        by_id = {row["id"]: row for row in self.performance()["slowest"]}
        self.assertNotIn("call", by_id["old-tab"]["phases"][0])
        self.assertEqual([row["call"] for row in by_id["new-tab"]["phases"]], ["topic_messages", "message.send"])
        bad_phases = [
            dict(phase, call=value) for value in ("", None, 1, "/api/view?topic=private", "text with spaces", "a" * 65)
        ] + [dict(phase, call="topic_messages", request=None), dict(phase, call="topic_messages", name="frame1")]
        for bad in bad_phases:
            answer = self.command("performance.record", {"records": [reading("bad-call", phases=[bad])]})
            self.assertEqual(answer.get("error", {}).get("code"), "INVALID_ARGUMENT", answer)
        self.assertEqual(self.performance()["retained"], 2)

    def test_foreign_actor_and_wrong_authority_cannot_update_the_owners_record(self):
        self.record([reading()])
        self.record([reading("agent-action")], actor="agent-a")
        self.assertEqual(self.performance()["retained"], 1)
        self.assertEqual(self.performance("agent-a")["slowest"][0]["id"], "agent-action")
        wrong = copy.deepcopy(self.pin)
        wrong["authority_epoch"] = "wrong"
        answer = self.store.command("owner", dict(v=1, instance_id="test-instance", operation_id="wrong-authority",
            kind="performance.record", target={}, expected=dict(authority=wrong), args=dict(records=[reading("wrong")])))
        self.assertFalse(answer["recorded"])
        self.assertEqual(self.performance()["retained"], 1)

    def test_only_the_batch_payload_is_written_and_other_record_bytes_are_untouched(self):
        self.record([reading("first"), reading("second")])
        self.sql("CREATE TABLE timing_write_audit (key TEXT, value TEXT)")
        for event in ("INSERT", "UPDATE"):
            self.sql("CREATE TRIGGER timing_%s AFTER %s ON metadata WHEN NEW.key LIKE 'tab_performance:%%' BEGIN INSERT INTO timing_write_audit VALUES (NEW.key,NEW.value); END" % (event.lower(), event))
        self.record([reading("first", sequence=2, elapsed_ms=25)])
        writes = self.sql("SELECT key,value FROM timing_write_audit")
        self.assertTrue(writes)
        self.assertFalse(any('"id":"second"' in value for _key, value in writes), "another action's payload must not be reserialized or rewritten")
        self.assertLessEqual(len(writes), 2, "one payload plus a bounded retention index")
        self.assertEqual(self.performance()["retained"], 2)
        self.sql("DELETE FROM timing_write_audit")
        self.record([reading("first", sequence=1)])
        self.assertEqual(self.sql("SELECT key,value FROM timing_write_audit"), [], "stale observations write no metadata")

    def test_recording_does_not_publish_a_performance_actor_scope_change(self):
        before = self.sql("SELECT seq FROM changes WHERE resource_kind='performance'")
        self.record([reading()])
        self.assertEqual(self.sql("SELECT seq FROM changes WHERE resource_kind='performance'"), before)


for _name in list(fixtures.StoreCase.__dict__):
    if _name.startswith("test_") and _name not in ActionTimingCase.__dict__:
        setattr(ActionTimingCase, _name, None)
