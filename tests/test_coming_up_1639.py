from __future__ import annotations

"""Upcoming work shares one reader fence and one clock with the rail."""

from contextlib import closing
import http.client
import json
from threading import Thread
import time
from unittest.mock import patch

from aim_next import action_schedules, delegation, snoozes, store as storage
from aim_next.server import create_server
from test_action_schedules_1637 import ScheduleCase, HOUR, MINUTE, NOW, HOURLY
from test_cover_actions_1449 import CHECK, SEND
import test_message_edit as edits
import test_outline_order as outline
import test_question_resolution_932 as questions


class ComingUpCase(ScheduleCase):
    member = edits.EditCase.member

    def upcoming(self, actor="owner", now=NOW, **args):
        with self.clock(now):
            page = self.store.view(actor, "coming_up", args)
        self.assertNotIn("error", page, page)
        return page

    def rail(self, actor="owner", now=NOW):
        with self.clock(now):
            page = self.store.view(actor, "workspace_topics", {"workspace_id": "w1"})
        self.assertNotIn("error", page, page)
        return next(row["coming_up"] for row in page["items"] if row["id"] == "t1")

    def wiki(self, purpose="keeps", at="07:30", name="Ships", topic="t1"):
        with patch("aim_next.wiki_records._now_ms", return_value=NOW):
            return self.committed(self.command("wiki.create", dict(
                name=name, purpose=purpose, keeper_id="agent-a", cadence="daily",
                schedule=dict(at=at, timezone="UTC", aim="start")), {"topic_id": topic}))["wiki_id"]

    def snooze(self, message, until, now=NOW):
        with patch("aim_next.snoozes._now_ms", return_value=now):
            self.committed(self.command("ask.snooze", {"until_ms": until}, {"message_id": message}))

    def traced_read(self, read):
        statements = []
        connect = storage._connect

        def traced(*args, **kwargs):
            db, facts = connect(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db, facts

        with patch.object(storage, "_connect", side_effect=traced):
            result = read()
        return result, statements

    def test_store_and_http_match_the_bound_instance_with_and_without_rows(self):
        instance = self.store.instance_id
        server = create_server(lambda: storage.Store(self.path, instance, expected_binding=self.binding),
                               instance, "owner", self.path.parent, token="fixture-session")
        self.addCleanup(server.server_close)
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        headers = {"Origin": server.origin, "Authorization": "Bearer fixture-session",
                   "Content-Type": "application/json"}
        for total in (0, 1):
            if total:
                self.committed(self.config(HOURLY, now=int(time.time() * 1000)))
            for scope in (None, "reader", "t1", "w1", {"kind": "topic", "id": "t1"},
                          {"kind": "workspace", "id": "w1"}):
                args = {"scope": scope} if scope else {}
                with self.subTest(total=total, scope=scope):
                    direct = self.store.view("owner", "coming_up", args)
                    with closing(http.client.HTTPConnection(*server.server_address, timeout=3)) as conn:
                        conn.request("POST", "/api/view", json.dumps({"name": "coming_up", "args": args}), headers)
                        response = conn.getresponse()
                        self.assertEqual(response.status, 200)
                        served = json.loads(response.read())
                    self.assertEqual(served, direct)
                    self.assertEqual(served.get("instance_id"), instance)
                    self.assertEqual(served["total"], total)
                    self.assertEqual(len(served["items"]), total)

    def test_merge_before_limit_and_exclude_another_readers_timers(self):
        self.committed(self.config(HOURLY))
        wiki = self.wiki()
        research = self.wiki("learns", "06:30", "Currents")
        ask = questions.QuestionResolution932.ask(self, body="Time to leave?")
        self.snooze(ask, NOW + 15 * MINUTE)
        delivery = self.post("Draft", actor="agent-a", reply_to=self.root, intent="tell", addressees=["owner"])
        self.committed(self.cover(self.root, {"payload": dict(kind="preview", message_id=delivery, text="Review")}, 1))
        self.snooze(delivery, NOW + 2 * HOUR)
        page = self.upcoming(scope="reader")
        self.assertEqual(page["total"], 5)
        items = page["items"]
        self.assertEqual([(i["kind"], i["next_ms"]) for i in items],
                         [(kind, NOW + offset * MINUTE) for kind, offset in
                          [("snooze", 15), ("research", 30), ("action", 60), ("wiki", 90), ("snooze", 120)]])
        self.assertEqual([i["target"] for i in items], [
            dict(message_id=ask, until_ms=NOW + 15 * MINUTE, snooze_kind="ask"), dict(wiki_id=research),
            dict(root_id=self.root, action_id="check", cover_revision=2), dict(wiki_id=wiki),
            dict(message_id=delivery, until_ms=NOW + 2 * HOUR, snooze_kind="preview")])
        self.assertIn("Review", items[-1]["what"])
        for scope in ("w1", "t1", "reader"):
            limited = self.upcoming(scope=scope, limit=2)
            self.assertEqual((limited["total"], limited["items"]), (5, items[:2]))
        self.assertEqual(self.rail(), [
            dict(kind="snooze", snooze_kind="ask", what="agent-a: Time to leave?", next_ms=NOW + 15 * MINUTE, waiting=False),
            dict(kind="research", what="Currents", next_ms=NOW + 30 * MINUTE, waiting=False),
            dict(kind="action", what=CHECK["text"], next_ms=NOW + HOUR, waiting=False)])
        self.member("other-reader", True)
        self.assertEqual([row["kind"] for row in self.upcoming("other-reader")["items"]], ["research", "action", "wiki"])
        self.assertNotIn("Review", str(self.rail("other-reader")))

    def test_rail_distinguishes_same_words_before_and_during_confirmation(self):
        title = "agent-a: Check the draft?"
        self.committed(self.cover(self.root, {"actions": [dict(CHECK, text=title)]}, 1))
        self.committed(self.config(dict(HOURLY, confirm_first=True), revision=2))
        ask = questions.QuestionResolution932.ask(self, body="Check the draft?")
        self.snooze(ask, NOW + 2 * HOUR)
        snooze = dict(kind="snooze", snooze_kind="ask", what=title, next_ms=NOW + 2 * HOUR, waiting=False)
        due = NOW + HOUR
        self.assertEqual(self.rail(), [dict(kind="action", what=title, next_ms=due, waiting=False), snooze])
        self.tick(due)
        confirmation = self.action(due)["ask_id"]
        self.assertEqual(self.rail(now=due), [
            dict(kind="action", what=title, next_ms=due, waiting=True, ask_id=confirmation), snooze])

    def test_warning_changes_keep_the_slot_but_removed_paused_skipped_and_polling_plans_have_no_run(self):
        for plan in (dict(HOURLY, paused=True), dict(HOURLY, paused=False, skip_next_ms=NOW + HOUR),
                     dict(kind="after_activity", min_gap_hours=2, tz="UTC")):
            self.committed(self.config(plan))
            self.assertEqual(self.upcoming()["total"], 0)
        self.committed(self.config(HOURLY))
        self.assertEqual(self.upcoming()["total"], 1)
        self.committed(self.cover(self.root, {"actions": [dict(CHECK, risky="Check first"), SEND]}, 1))
        self.assertEqual(self.upcoming()["total"], 1)
        self.committed(self.config({"confirm_first": False}, revision=2))
        self.assertEqual(self.upcoming()["total"], 1)
        self.assertEqual(self.rail()[0]["next_ms"], NOW + HOUR)
        self.committed(self.cover(self.root, {"actions": [SEND]}, 2))
        self.assertEqual(self.rail(), [])

    def test_once_confirmation_survives_removal_of_due_key_until_answer(self):
        due = NOW + HOUR
        self.committed(self.config(dict(kind="once", once_at=due, tz="UTC", confirm_first=True)))
        self.tick(due)
        ask = self.action(due)["ask_id"]
        now = due + MINUTE
        item, = self.upcoming(now=now)["items"]
        self.assertTrue(item["waiting"] and item["can_run"] and item["can_skip"])
        self.assertFalse(item["can_pause"])
        self.assertEqual(item["ask_id"], ask)
        self.assertEqual(self.rail(now=now),
                         [dict(kind="action", what=CHECK["text"], next_ms=now, waiting=True, ask_id=ask)])
        self.assertEqual(self.upcoming("agent-b", now)["items"], [])
        with self.clock(now):
            self.committed(self.command("message.choose", {"ordinal": 1}, {"message_id": ask}, {"message_revision": 1}))
        self.assertEqual(self.upcoming(now=now)["total"], 0)

    def test_unavailable_confirmation_does_not_offer_choices(self):
        due = NOW + HOUR
        self.committed(self.config(dict(kind="once", once_at=due, tz="UTC", confirm_first=True)))
        self.tick(due)
        ask = self.action(due)["ask_id"]
        self.assertEqual(self.upcoming(now=due)["items"][0]["ask_id"], ask)
        with self.subTest(reason="withheld"), patch("aim_next.message_edit.withheld", side_effect=lambda mid: mid == ask):
            self.assertEqual(self.upcoming(now=due)["total"], 0)
            self.assertEqual(self.rail(now=due), [])
        # Even if the link still looks active, the withdrawn Ask is unavailable.
        with closing(storage._connect(self.path)[0]) as db, db:
            db.execute("INSERT INTO message_withdrawals VALUES (?,?,?)", (ask, "agent-a", due))
        with self.subTest(reason="withdrawn"):
            self.assertEqual(self.upcoming(now=due)["total"], 0)
            self.assertEqual(self.rail(now=due), [])

    def test_direct_message_timer_has_the_readers_title(self):
        self.participation("other-reader", True)
        topic = self.committed(self.command("dm.open", {"person_id": "other-reader"}))["topic_id"]
        ask = self.committed(self.command("message.post", dict(
            body="Is it ready?", addressees=["owner"], intent="ask"), {"topic_id": topic},
            actor="other-reader"))["message_id"]
        self.snooze(ask, NOW + HOUR)
        item, = self.upcoming()["items"]
        self.assertEqual(item["topic_title"], self.store.view("owner", "topic", {"topic_id": topic})["topic"]["title"])
        self.assertEqual(self.upcoming("other-reader")["total"], 0)
        self.assertEqual(self.upcoming("agent-a")["total"], 0)

    def pending_once(self):
        due = NOW + HOUR
        self.committed(self.config(dict(kind="once", once_at=due, tz="UTC", confirm_first=True)))
        self.tick(due)
        ask = self.action(due)["ask_id"]
        self.assertEqual(self.upcoming(now=due)["items"][0]["ask_id"], ask)
        return due, ask

    def assert_hidden_confirmation(self, due):
        self.assertEqual(self.upcoming(now=due)["total"], 0)
        self.assertEqual(self.rail(now=due), [])

    def test_archived_or_trashed_confirmation_is_hidden(self):
        due, ask = self.pending_once()
        through = self.sql("SELECT seq FROM messages WHERE id=?", (ask,))[0][0]
        self.committed(self.command("stack.aside", {"through": through}, self.target, {"aside_revision": 0}))
        self.assert_hidden_confirmation(due)
        self.post("Please check", actor="agent-a", reply_to=ask, intent="tell", addressees=["owner"])
        self.assertEqual(self.upcoming(now=due)["items"][0]["ask_id"], ask)
        self.committed(self.command("stack.trash", {"trashed": True}, self.target, {"trash_revision": 0}))
        self.assert_hidden_confirmation(due)

    def test_displaced_stamp_cannot_offer_confirmation(self):
        due, ask = self.pending_once()
        with closing(storage._connect(self.path)[0]) as db, db:
            db.execute("UPDATE metadata SET value=json_set(value,'$.slot_ms',?) WHERE key=?",
                       (due - 1, "action-confirm:" + ask))
        self.assert_hidden_confirmation(due)

    def test_edited_confirmation_is_not_actionable(self):
        due, ask = self.pending_once()
        with closing(storage._connect(self.path)[0]) as db, db:
            db.execute("INSERT INTO message_revisions(message_id,revision,author_id,operation_id,body,edited_ms) "
                       "SELECT id,2,author_id,'fixture-edited-confirmation','Changed?',? FROM messages WHERE id=?",
                       (due, ask))
        self.assert_hidden_confirmation(due)

    def test_snoozed_words_record_exposure_only_on_the_returned_page(self):
        self.participation("other-reader", True)
        ids = [self.post("Ask " + str(i), actor="other-reader", intent="ask", addressees=["owner"])
               for i in range(2)]
        for i, mid in enumerate(ids):
            self.snooze(mid, NOW + HOUR + i)
        self.post("Newer than both snoozed messages")
        def seen():
            return {mid for mid, in self.sql("SELECT message_id FROM message_first_exposures WHERE by='owner'")}
        self.assertFalse(seen().intersection(ids))
        first, = self.upcoming(limit=1)["items"]
        self.assertEqual(first["what"], "other-reader: Ask 0")
        self.assertEqual(seen().intersection(ids), {ids[0]})
        self.assertEqual(self.rail()[1]["what"], "other-reader: Ask 1")
        self.assertEqual(seen().intersection(ids), set(ids))

    def test_explicit_scope_selects_colliding_topic_workspace_and_reader_names(self):
        self.committed(self.config(HOURLY))
        for key in ("t1", "reader"):
            self.committed(self.command("workspace.create", {"id": key, "title": "Empty", "team": []}))
        for scope in ("reader", "t1", "w1", {"kind": "topic", "id": "t1"}, {"kind": "workspace", "id": "w1"}):
            with self.subTest(scope=scope):
                self.assertEqual(self.upcoming(scope=scope), self.upcoming())
        for key in ("t1", "reader"):
            with self.subTest(workspace=key):
                self.assertEqual(self.upcoming(scope={"kind": "workspace", "id": key})["total"], 0)

    def test_explicit_scope_never_falls_back_to_the_other_namespace(self):
        self.committed(self.config(HOURLY))
        self.committed(self.command("workspace.create", {"id": "t1", "title": "Private", "team": []}))
        self.participation("other-reader", True)
        self.assertEqual(self.upcoming("other-reader", scope="t1")["total"], 1)
        errors = []
        for kind, key in (("workspace", "t1"), ("workspace", "w1"), ("topic", "w1"), ("topic", "missing")):
            page = self.store.view("other-reader", "coming_up", {"scope": {"kind": kind, "id": key}})
            self.rejected(page, "FORBIDDEN")
            errors.append(page["error"])
        self.assertEqual(errors, [errors[0]] * len(errors))

    def answered_delivery(self):
        self.participation("other-reader", True)
        question = self.post("Already answered?", actor="other-reader", intent="ask", addressees=["owner"])
        self.post("Yes", reply_to=question, intent="tell", addressees=["other-reader"])
        self.post("Still open?", actor="other-reader", intent="ask", addressees=["owner"])
        self.committed(self.cover(question, {"payload": dict(kind="answer", message_id=question, text="Read this")}))
        self.snooze(question, NOW + HOUR)
        self.assertEqual(self.upcoming(scope="t1")["items"][0]["target"]["snooze_kind"], "preview")
        return question

    def test_answered_delivery_cannot_bypass_unfollow_on_another_question(self):
        self.answered_delivery()
        # The fixture coordinator received the original delivery and would
        # otherwise cover this Ask even with no explicit stand-in.
        version = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": None}, {"workspace_id": "w1"},
                                    {"workspace_revision": version}))
        self.committed(self.command("outcome.unfollow_set", {"unfollowed": True},
                                    {"workspace_id": "w1"}, {"unfollow_revision": 0}))
        with self.clock(NOW):
            self.assertEqual(self.store.view("owner", "for_you", {})["snoozed"]["count"], 0)
        self.assertEqual(self.upcoming()["total"], 0)
        self.assertEqual(self.upcoming(scope="w1")["total"], 1)
        self.assertEqual(len(self.rail()), 1)

    def test_answered_delivery_cannot_become_an_ask_after_transfer(self):
        self.member("other-reader", True)
        self.answered_delivery()
        version = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        self.committed(self.command("workspace.owner_set", {"owner_id": "other-reader"}, {"workspace_id": "w1"},
                                    {"workspace_revision": version}))
        for scope in ("reader", "t1", "w1"):
            with self.subTest(scope=scope):
                self.assertEqual(self.upcoming(scope=scope)["items"], [])
        self.assertEqual(self.rail(), [])

    def test_thumbed_delivery_cannot_restore_an_ask_with_a_stale_timer(self):
        self.participation("other-reader", True)
        question = self.post("Ready?", actor="other-reader", intent="ask", addressees=["owner"])
        self.committed(self.cover(question, {"payload": dict(kind="answer", message_id=question, text="Read this")}))
        self.snooze(question, NOW + HOUR)
        key = snoozes.record_key("owner", question)
        value, = self.sql("SELECT value FROM metadata WHERE key=?", (key,))[0]
        self.committed(self.thumb(question))
        self.post("Still open?", actor="other-reader", intent="ask", addressees=["owner"])
        self.sql("INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)", (key, value))
        self.assertEqual(self.upcoming()["items"], [])
        self.assertEqual(self.rail(), [])

    def test_timers_check_each_reply_in_one_batch(self):
        self.participation("other-reader", True)
        expected = []
        def pair():
            for answer in (True, False):
                mid = self.post("A question?", actor="other-reader", intent="ask", addressees=["owner"])
                self.snooze(mid, NOW + HOUR + len(expected))
                if answer:
                    key = snoozes.record_key("owner", mid)
                    value, = self.sql("SELECT value FROM metadata WHERE key=?", (key,))[0]
                    self.post("Done", reply_to=mid, intent="tell", addressees=["other-reader"])
                    self.sql("INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)", (key, value))
                else:
                    expected.append(mid)
            self.post("Latest message")
        def measured():
            page, statements = self.traced_read(self.upcoming)
            self.assertEqual([r["target"]["message_id"] for r in page["items"]], expected)
            # First-exposure inserts (and their triggers) grow with new human
            # snippets. The projection must use a fixed number of reads.
            return sum(q.lstrip().upper().startswith(("SELECT", "WITH")) for q in statements)
        pair()
        one = measured()
        for _ in range(4):
            pair()
        self.assertEqual(measured(), one)
        self.assertEqual(len(self.rail()), 3)

    def test_an_open_record_ask_keeps_its_timer_until_settlement(self):
        outcome = {"workspace_id": "w1"}
        def version():
            checks = self.store.view("owner", "outcome_checks", outcome)
            return {"target_revision": checks["relevant_versions"]["checks"]}
        self.committed(self.command("target.propose", {"text": "Initial words"}, outcome, version(), actor="agent-a"))
        mid = questions.QuestionResolution932.ask(self, go_ahead=True)
        proposal = self.committed(self.command("target.propose", {"text": "New words", "ask_message_id": mid},
                                               outcome, version(), actor="agent-a"))
        self.snooze(mid, NOW + HOUR)
        self.assertEqual([r["target"]["message_id"] for r in self.upcoming()["items"]], [mid])
        key = snoozes.record_key("owner", mid)
        value, = self.sql("SELECT value FROM metadata WHERE key=?", (key,))[0]
        self.committed(self.command("target.settle", {"revision": proposal["revision"], "outcome": "accepted"},
                                    outcome, version()))
        questions.QuestionResolution932.ask(self)
        self.sql("INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)", (key, value))
        self.assertEqual(self.upcoming()["items"], [])
        self.assertEqual(self.rail(), [])

    def test_reader_snoozes_follow_unfollow_but_local_clocks_keep_previews(self):
        self.preview_timer()
        ask = questions.QuestionResolution932.ask(self)
        self.snooze(ask, NOW + HOUR)
        self.committed(self.command("outcome.unfollow_set", {"unfollowed": True},
                                    {"workspace_id": "w1"}, {"unfollow_revision": 0}))
        self.assertEqual([r["target"]["message_id"] for r in self.upcoming()["items"]], [ask])
        self.assertEqual(self.upcoming(scope="t1")["total"], 2)
        self.assertEqual(self.upcoming(scope="w1")["total"], 2)
        self.assertEqual(len(self.rail()), 2)
        _, baseline = self.traced_read(self.upcoming)
        for i in range(4):
            self.preview_timer()
            self.snooze(questions.QuestionResolution932.ask(self), NOW + HOUR + i)
        page, many = self.traced_read(self.upcoming)
        self.assertEqual(page["total"], 5)
        self.assertEqual(len(many), len(baseline))

    def test_unfollow_uses_the_actual_stand_in_delivery(self):
        self.committed(self.command("outcome.unfollow_set", {"unfollowed": True, "stand_in": "agent-b"},
                                    {"workspace_id": "w1"}, {"unfollow_revision": 0}))
        ask = questions.QuestionResolution932.ask(self)
        self.snooze(ask, NOW + HOUR)
        self.assertEqual(self.upcoming()["total"], 0)
        self.assertEqual(self.upcoming(scope="t1")["total"], 1)
        self.assertEqual(len(self.rail()), 1)

    def test_unfollow_only_keeps_a_preview_that_asks_this_reader(self):
        first, second = self.post("First"), self.post("Second")
        own = questions.QuestionResolution932.ask(self, reply_to=first)
        other = self.post("Check copy", actor="agent-a", reply_to=second, intent="ask", addressees=["agent-b"])
        for root, message in ((first, own), (second, other)):
            revision = self.store.view("owner", "dossier_cover", {"message_id": root})["cover_revision"]
            self.committed(self.cover(root, {"payload": dict(kind="preview", message_id=message, text="Ready")}, revision))
            self.snooze(message, NOW + HOUR)
        self.committed(self.command("outcome.unfollow_set", {"unfollowed": True},
                                    {"workspace_id": "w1"}, {"unfollow_revision": 0}))
        self.assertEqual([r["target"]["message_id"] for r in self.upcoming()["items"]], [own])
        self.assertEqual(self.upcoming(scope="t1")["total"], 2)

    def test_recurring_confirmation_replaces_successor_until_expiry_and_respects_snooze(self):
        self.committed(self.config(dict(HOURLY, confirm_first=True)))
        due = NOW + HOUR
        self.tick(due)
        ask = self.action(due)["ask_id"]
        item, = self.upcoming(now=due)["items"]
        self.assertEqual(item["ask_id"], ask)
        self.assertNotIn(ask, str(self.upcoming("agent-b", due)))
        self.snooze(ask, due + MINUTE, now=due)
        self.assertEqual([i["kind"] for i in self.upcoming(now=due)["items"]], ["snooze"])
        self.assertTrue(self.upcoming(now=due + MINUTE)["items"][0]["waiting"])
        self.assertFalse(self.upcoming(now=due + HOUR)["items"][0]["waiting"])

    def test_rail_rolling_day_is_half_open(self):
        due = NOW + 24 * HOUR
        self.committed(self.config(dict(kind="once", once_at=due, tz="UTC")))
        self.assertEqual(self.upcoming()["total"], 1)
        self.assertEqual(self.rail(), [])
        self.assertEqual(self.rail(now=NOW + 1),
                         [dict(kind="action", what=CHECK["text"], next_ms=due, waiting=False)])
        self.assertEqual(self.rail(now=due), self.rail(now=NOW + 1))
        self.assertEqual(self.rail(now=due + 1), [])

    def test_topic_access_and_write_permissions(self):
        self.committed(self.config(HOURLY))
        self.wiki()
        self.assertEqual(self.upcoming("outsider")["total"], 0)
        for scope in ("w1", "t1"):
            self.rejected(self.store.view("outsider", "coming_up", {"scope": scope}), "FORBIDDEN")
        self.member("outsider", True)
        self.assertEqual(self.upcoming("outsider")["total"], 2)
        self.assertFalse(any(r[key] for r in self.upcoming("outsider")["items"]
                             for key in ("can_skip", "can_pause", "can_run")))
        self.participation("outsider", True)
        action = self.upcoming("outsider")["items"][0]
        self.assertTrue(action["can_run"])
        self.assertFalse(action["can_pause"] or action["can_skip"])
        self.assertTrue(all(self.upcoming()["items"][0][key] for key in ("can_skip", "can_pause", "can_run")))
        self.post("I wrote here", actor="outsider")
        self.participation("outsider", False)
        self.assertTrue(self.upcoming("outsider")["items"][0]["can_run"])
        self.member("outsider", False)
        self.assertEqual(self.upcoming("outsider")["total"], 0)
        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("topic.update", {"archived": True}, {"topic_id": "t1"}, {"topic_revision": version}))
        self.assertEqual(self.upcoming()["total"], 0)

    def test_topic_outcome_and_incremental_rows_have_the_same_scope(self):
        outline.OutlineOrderCase.topic(self, "t2")
        self.committed(self.config(HOURLY))
        self.wiki(topic="t2")
        self.assertEqual(self.upcoming(scope="w1")["total"], 2)
        self.assertEqual([r["kind"] for r in self.upcoming(scope="t2")["items"]], ["wiki"])
        self.assertEqual([r["kind"] for r in self.upcoming(scope="t1")["items"]], ["action"])
        self.preview_timer()
        with self.clock(NOW):
            scope = {"kind": "workspace", "id": "w1"}
            cursor = self.store.view("owner", "changes", {"scope": scope})["checkpoint"]
            self.post("A fresh update")
            delta = self.store.view("owner", "changes", dict(windows=[dict(scope=scope, cursor=cursor)], project=True))
            changed, = delta["topics"]
            self.assertEqual(changed["coming_up"], [
                dict(kind="action", what=CHECK["text"], next_ms=NOW + HOUR, waiting=False),
                dict(kind="snooze", snooze_kind="preview", what="agent-a: Review", next_ms=NOW + HOUR, waiting=False)])
            self.assertEqual(changed["coming_up"], self.rail())
            page = self.store.view("owner", "workspace_topics", dict(workspace_id="w1", limit=1, build=False))
            first, = page["items"]
            self.assertEqual(first["id"], "t2")
            self.assertEqual([(row["kind"], row["what"]) for row in first["coming_up"]], [("wiki", "Ships")])
            self.assertEqual(page["conversation_topic"]["coming_up"], [])

    def test_topic_only_access_does_not_grant_wiki_access(self):
        self.committed(self.config(HOURLY))
        self.wiki()
        self.participation("other-reader", True)
        self.assertEqual([i["kind"] for i in self.upcoming("other-reader", scope="t1")["items"]], ["action"])
        self.rejected(self.store.view("other-reader", "coming_up", {"scope": "w1"}), "FORBIDDEN")

    def test_timer_lookup_seeks_the_cover_payload_index_and_uses_current_words(self):
        ask = questions.QuestionResolution932.ask(self, body="Original question?")
        self.snooze(ask, NOW + HOUR)
        self.committed(self.command("message.edit", {"body": "Revised question?"}, {"message_id": ask},
                                    {"message_revision": 1}, actor="agent-a"))
        page, statements = self.traced_read(self.upcoming)
        item, = page["items"]
        self.assertEqual(item["what"], "agent-a: Revised question?")
        query, = [q for q in statements if "INDEXED BY cover_payloads" in q]
        with closing(storage._connect(self.path)[0]) as db:
            plan = [r[3] for r in db.execute("EXPLAIN QUERY PLAN " + query)]
        self.assertTrue(any("SEARCH" in line and "cover_payloads" in line for line in plan), plan)
        self.assertEqual(self.upcoming(now=NOW + HOUR)["total"], 0)
        self.assertEqual(self.rail(now=NOW + HOUR), [])

    def preview_timer(self, root=None):
        root = root or self.post("A proposal")
        mid = self.post("Draft", actor="agent-a", reply_to=root, intent="tell", addressees=["owner"])
        self.committed(self.cover(root, {"payload": dict(kind="preview", message_id=mid, text="Review")}))
        self.snooze(mid, NOW + HOUR)
        return root, mid

    def test_snoozed_preview_requires_current_outcome_owner(self):
        self.member("other-reader", True)
        self.preview_timer()
        root = self.post("Second proposal")
        other = self.post("Check copy", actor="agent-a", reply_to=root, intent="ask", addressees=["agent-b"])
        self.committed(self.cover(root, {"payload": dict(kind="preview", message_id=other, text="Ready")}))
        self.snooze(other, NOW + HOUR)
        self.assertEqual(self.upcoming()["total"], 2)
        version = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        self.committed(self.command("workspace.owner_set", {"owner_id": "other-reader"}, {"workspace_id": "w1"},
                                    {"workspace_revision": version}))
        self.assertEqual(self.upcoming()["total"], 0)
        self.assertEqual(self.rail(), [])
        self.assertEqual(self.upcoming("other-reader")["total"], 0)

    def test_dossier_with_a_wake_time_keeps_its_snoozed_ask(self):
        # Keep both the placement check and command effects on the fixture day.
        with patch("time.time", return_value=(NOW + HOUR) / 1000):
            due, confirmation = self.pending_once()
            cover_revision = self.store.view("owner", "dossier_cover", self.target)["cover_revision"]
            wake = due + 15 * MINUTE
            ask = questions.QuestionResolution932.ask(self, body="Time to leave?")
            research = self.wiki("learns", "07:30", "Currents")
            wiki = self.wiki(at="08:00")
            self.snooze(ask, wake, now=due)
            self.assertEqual(self.sql(
                "SELECT json_extract(value,'$.until_ms') FROM message_acts "
                "WHERE kind='aside' AND message_id=? AND owner='owner' ORDER BY revision DESC LIMIT 1",
                (ask,)), [(wake,)])

            for scope in ("reader", "w1", "t1"):
                with self.subTest(view="coming_up", scope=scope):
                    page = self.upcoming(now=due, scope=scope)
                    self.assertEqual(page["total"], 4)
                    self.assertEqual([(item["kind"], item["target"]) for item in page["items"]], [
                        ("action", dict(root_id=self.root, action_id="check", cover_revision=cover_revision)),
                        ("snooze", dict(message_id=ask, until_ms=wake, snooze_kind="ask")),
                        ("research", dict(wiki_id=research)),
                        ("wiki", dict(wiki_id=wiki)),
                    ])
            with self.subTest(view="rail"):
                self.assertEqual(self.rail(now=due), [
                    dict(kind="action", what=CHECK["text"], next_ms=due, waiting=True, ask_id=confirmation),
                    dict(kind="snooze", snooze_kind="ask", what="agent-a: Time to leave?", next_ms=wake, waiting=False),
                    dict(kind="research", what="Currents", next_ms=due + 30 * MINUTE, waiting=False),
                ])

    def test_hidden_wait_sources_do_not_leave_a_clock(self):
        with patch("time.time", return_value=NOW / 1000):
            ask = questions.QuestionResolution932.ask(self)
            self.snooze(ask, NOW + HOUR)
            with self.subTest(state="visible before hiding"):
                self.assertEqual(self.upcoming()["total"], 1)
            with patch("aim_next.message_edit.withheld", side_effect=lambda mid: mid == ask):
                self.assertEqual(self.upcoming()["total"], 0)
                self.assertEqual(self.rail(), [])
            through = self.sql("SELECT seq FROM messages WHERE id=?", (ask,))[0][0]
            revision = self.sql("SELECT max(revision) FROM message_acts WHERE message_id=? "
                                "AND kind='aside' AND owner='owner'", (ask,))[0][0]
            self.committed(self.command("stack.aside", {"through": through},
                                        {"message_id": ask}, {"aside_revision": revision}))
            self.assertEqual(self.upcoming()["total"], 0)
            self.assertEqual(self.rail(), [])
            self.post("Please take a look", actor="agent-a", reply_to=ask, intent="tell", addressees=["owner"])
            self.assertEqual(self.upcoming()["total"], 1)
            self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": ask}, {"trash_revision": 0}))
            self.assertEqual(self.upcoming()["total"], 0)
            self.assertEqual(self.rail(), [])

    def test_snoozed_deliveries_and_reader_placements_are_batched(self):
        def measure():
            # Trace the clock separately from existing cover wait counts.
            read_count = len(self.traced_read(self.upcoming)[1])
            attach, statements = storage.coming_up.attach, []

            def traced(store, db, actor, rows, timers):
                db.set_trace_callback(statements.append)
                try:
                    attach(store, db, actor, rows, timers)
                finally:
                    db.set_trace_callback(None)

            with patch.object(storage.coming_up, "attach", side_effect=traced) as clock:
                self.rail()
                clock.assert_called_once()
            self.assertTrue(statements)
            return read_count, len(statements)

        self.committed(self.command("stack.trash", {"trashed": True}, self.target, {"trash_revision": 0}))
        self.preview_timer()
        before = measure()
        for _ in range(4):
            self.preview_timer()
        self.assertEqual(self.upcoming()["total"], 5)
        self.assertEqual(len(self.rail()), 3)
        self.assertEqual(measure(), before)

    def test_settled_preview_does_not_return_with_a_stale_timer(self):
        for method in ("thumb", "reply"):
            root, delivery = self.preview_timer()
            ask = questions.QuestionResolution932.ask(self, reply_to=root)
            timer = snoozes.record_key("owner", delivery)
            saved = self.sql("SELECT value FROM metadata WHERE key=?", (timer,))[0][0]
            if method == "thumb":
                self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": ask},
                                            {"thumb_revision": 0}))
            else:
                self.post("Looks fine", reply_to=ask, intent="tell", addressees=["agent-a"])
            self.sql("INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)", (timer, saved))
            self.assertEqual(self.upcoming()["total"], 0)
            self.assertEqual(self.rail(), [])

    def test_delegated_reader_does_not_get_schedule_controls(self):
        self.committed(self.config(HOURLY))
        token = delegation.current_act.set(delegation.Act("agent-a", "owner", "w1", 1))
        try:
            item, = self.upcoming()["items"]
            self.assertFalse(item["can_skip"] or item["can_pause"])
        finally:
            delegation.current_act.reset(token)
        item, = self.upcoming()["items"]
        self.assertTrue(item["can_skip"] and item["can_pause"])

    def test_displaced_or_incomplete_recurring_confirmation_is_not_actionable(self):
        self.committed(self.config(dict(HOURLY, confirm_first=True)))
        due = NOW + HOUR
        self.tick(due)
        self.assertTrue(self.upcoming(now=due)["items"][0]["waiting"])
        key = action_schedules.STATE + self.root + ":check"
        for field, value in (("last_target_ms", due - 1), ("next_due_ms", None)):
            with self.subTest(field=field):
                with closing(storage._connect(self.path)[0]) as db, db:
                    state = action_schedules.read_state(db, self.root, "check")
                    state.update(last_target_ms=due)
                    state[field] = value
                    action_schedules._put(db, key, storage._json(state))
                self.assertFalse(any(item["waiting"] for item in self.upcoming(now=due)["items"]))
                self.assertFalse(any(item["waiting"] for item in self.rail(now=due)))

    def test_unreadable_scopes_and_missing_ids_have_one_refusal(self):
        errors = [self.store.view("outsider", "coming_up", {"scope": scope})["error"]
                  for scope in ("t1", "w1", "no-such-scope")]
        self.assertEqual(errors[0]["code"], "FORBIDDEN")
        self.assertEqual(errors, [errors[0]] * 3)

    def test_invalid_arguments(self):
        for args in (dict(actor="other-reader"), dict(scope=[]), dict(scope=""), dict(limit=True), dict(limit=0),
                     dict(scope={"kind": "actor", "id": "other-reader"}), dict(scope={"kind": "topic"}),
                     dict(scope={"kind": "workspace", "id": "w1", "extra": 1}), dict(scope={"kind": "topic", "id": 1})):
            self.rejected(self.store.view("owner", "coming_up", args), "INVALID_ARGUMENT")

    def test_rail_exposure_looks_up_the_page_instead_of_author_history(self):
        self.committed(self.config(HOURLY))
        self.member("other-reader", True)
        message = self.post("Read me once")
        first, statements = self.traced_read(lambda: self.rail("other-reader"))
        self.assertEqual(first, self.rail("other-reader"))
        self.assertEqual(self.sql("SELECT by FROM message_first_exposures WHERE message_id=?", (message,)),
                         [("other-reader",)])
        query = next(q for q in statements if "FROM message_first_exposures e" in q and message in q)
        with closing(storage._connect(self.path)[0]) as db:
            # The optimizer can choose author_messages after it learns how
            # few authors there are compared with the message history.
            db.execute("ANALYZE")
            plan = [r[3] for r in db.execute("EXPLAIN QUERY PLAN " + query)]
        self.assertTrue(any("SEARCH m " in step and "(id=?" in step for step in plan), plan)

    def test_fixed_query_count_for_many_scheduled_rows(self):
        def measured(read):
            _, statements = self.traced_read(read)
            self.assertEqual(sum("FROM json_each(" in q and "AS writer" in q for q in statements), 1)
            return len(statements)

        self.wiki()
        baseline = [measured(read) for read in (self.upcoming, self.rail)]
        for i in range(8):
            topic = f"other-{i}"
            outline.OutlineOrderCase.topic(self, topic)
            self.wiki(name=f"Ships {i}", topic=topic)
        self.wiki(name="First")
        self.wiki(name="Second")
        self.wiki(name="Third")
        self.assertEqual(self.upcoming()["total"], 12)
        self.assertEqual(len(self.rail()), 3)
        self.assertEqual([measured(read) for read in (self.upcoming, self.rail)], baseline)

    def test_run_now_repeats_after_keeper_read_without_moving_the_weekly_slot(self):
        with self.clock(NOW), patch("aim_next.wiki_records._now_ms", return_value=NOW):
            wiki = self.committed(self.command("wiki.create", dict(
                name="Logs", purpose="keeps", keeper_id="agent-a", cadence="weekly"), {"topic_id": "t1"}))
            target = {"wiki_id": wiki["wiki_id"]}
            first = self.committed(self.command("wiki.tell_keeper", {}, target))["keeper_tell"]
        before, = self.upcoming()["items"]
        self.source({"kind": "message", "id": first["message_id"]}, actor="agent-a")
        # The second Tell falls on a different Pacific weekday.
        later = NOW + 24 * HOUR
        with self.clock(later):
            self.assertEqual(self.committed(self.command("wiki.tell_keeper", {}, target))["keeper_tell"], first)
            repeat = self.command("wiki.tell_keeper", {"ask_again": True}, target, op="repeat-logs")
            second = self.committed(repeat)["keeper_tell"]
            self.assertNotEqual(second["message_id"], first["message_id"])
            self.assertEqual(self.command("wiki.tell_keeper", {"ask_again": True}, target, op="repeat-logs"), repeat)
            duplicate = self.committed(self.command("wiki.tell_keeper", {"ask_again": True}, target))
            self.assertFalse(duplicate["changed"])
            self.assertEqual(duplicate["keeper_tell"], second)
        self.assertEqual(self.upcoming(now=later)["items"], [before])
        self.assertEqual(self.sql("SELECT recipient_id,state FROM deliveries WHERE message_id=?",
                                  (second["message_id"],)), [("agent-a", "pending")])
        self.source({"kind": "message", "id": second["message_id"]}, actor="agent-a")
        self.renew(later)
        self.renew(before["next_ms"])
        self.assertEqual(self.sql("SELECT sent_ms FROM messages WHERE author_id='theseus' AND intent='tell'"),
                         [(before["next_ms"],)])
        scheduled, = self.upcoming(now=before["next_ms"])["items"]
        self.assertIs(scheduled["can_run"], False)

    def test_run_now_preserves_ready_by_and_never_credits_manual_completion(self):
        with self.clock(NOW), patch("aim_next.wiki_records._now_ms", return_value=NOW):
            wiki = self.committed(self.command("wiki.create", dict(
                name="Logs", purpose="keeps", keeper_id="agent-a", cadence="daily",
                schedule=dict(at="14:00", timezone="UTC", aim="ready")), {"topic_id": "t1"}))
        target = {"wiki_id": wiki["wiki_id"]}

        def plan():
            return self.sql("SELECT key,value FROM metadata WHERE key LIKE 'wiki-keeper-schedule:%' "
                            "OR key LIKE 'wiki-keeper-due:%' OR key='wiki-keeper-next-due' ORDER BY key")

        before = plan()
        initial, = self.upcoming()["items"]
        for offset in (MINUTE, 2 * MINUTE):
            now = NOW + offset
            with self.clock(now), patch("aim_next.wiki_records._now_ms", return_value=now):
                tell = self.committed(self.command("wiki.tell_keeper", {"ask_again": True}, target))
                self.assertTrue(tell["changed"])
                self.source({"kind": "message", "id": tell["keeper_tell"]["message_id"]}, actor="agent-a")
                self.committed(self.command("wiki.ran", {}, target, actor="agent-a"))
            self.assertEqual(self.upcoming(now=now)["items"], [initial])
            self.assertEqual(plan(), before)

    def test_run_now_requires_the_current_keeper_to_read_or_the_tell_to_be_removed(self):
        target = dict(wiki_id=self.wiki())

        def check(allowed):
            item, = self.upcoming()["items"]
            self.assertEqual(item["target"], target)
            self.assertIs(item["can_run"], allowed)
            self.assertIs(item.get("can_ask_again"), allowed)
            self.assertTrue(item["can_pause"])
            self.assertFalse(item["can_skip"])

        check(True)
        first = self.committed(self.command("wiki.tell_keeper", {}, target))["keeper_tell"]
        ref = {"kind": "message", "id": first["message_id"]}
        self.source(ref, actor="agent-b")
        check(False)
        self.source(ref, actor="agent-a")
        check(True)
        new = self.committed(self.command("wiki.tell_keeper", {"ask_again": True}, target))["keeper_tell"]
        check(False)
        self.committed(self.command("message.unsend", {}, {"message_id": new["message_id"]}))
        check(True)
        self.assertTrue(self.committed(self.command("wiki.tell_keeper", {"ask_again": True}, target))["changed"])

    def test_run_now_checks_permissions_keeper_availability_and_guard(self):
        target = dict(wiki_id=self.wiki())
        args = {"ask_again": True}
        for actor, code in (("agent-b", "FORBIDDEN"), ("agent-a", "INVALID_RECIPIENT")):
            item, = self.upcoming(actor)["items"]
            self.assertIs(item["can_run"], False)
            self.assertIs(item.get("can_ask_again"), False)
            self.assertEqual(item["can_pause"], actor == "agent-a")
            self.rejected(self.command("wiki.tell_keeper", args, target, actor=actor), code)
        self.rejected(self.command("wiki.tell_keeper", dict(args, keeper_id="agent-b"), target), "REVISION_CONFLICT")
        self.rejected(self.command("wiki.tell_keeper", dict(args, finish_setup=True), target), "INVALID_ARGUMENT")
        self.sql("INSERT INTO hosted_seats(id,workspace_id,agent_id,inviter_id,owner_id,role,state,stage,version,created_ms) "
                 "VALUES ('seat','w1','agent-a','owner','owner','Keeper','ready','ready',1,0)")
        self.assertTrue(self.upcoming()["items"][0]["can_run"])
        self.sql("UPDATE hosted_seats SET end_state='ended' WHERE id='seat'")
        item, = self.upcoming()["items"]
        self.assertIs(item["can_run"], False)
        self.assertIs(item["can_ask_again"], False)
        self.assertTrue(item["can_pause"])
        self.rejected(self.command("wiki.tell_keeper", args, target), "INVALID_RECIPIENT")

    def test_run_now_requires_an_enabled_keeper_in_the_outcome(self):
        target = dict(wiki_id=self.wiki())
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        self.assertIs(self.upcoming()["items"][0]["can_run"], False)
        self.sql("UPDATE actors SET enabled=1 WHERE id='agent-a'")
        self.assertIs(self.upcoming()["items"][0]["can_run"], True)
        self.sql("DELETE FROM workspace_members WHERE actor_id='agent-a' AND workspace_id='w1'")
        item, = self.upcoming()["items"]
        self.assertIs(item["can_run"], False)
        self.assertIs(item["can_ask_again"], False)
        self.assertTrue(item["can_pause"])
        self.rejected(self.command("wiki.tell_keeper", {"ask_again": True}, target), "INVALID_RECIPIENT")

    def test_run_now_action_risk_is_boolean_for_future_and_waiting_rows(self):
        for action in ("send", "check"):
            self.committed(self.config(dict(HOURLY, confirm_first=True), action=action))
        for now in (NOW, NOW + HOUR):
            if now != NOW:
                self.tick(now)
            items = self.upcoming(now=now)["items"]
            self.assertEqual(len(items), 2)
            for item in items:
                self.assertIs(item.get("risky"), item["target"]["action_id"] == "send")
                self.assertIs(item["waiting"], now != NOW)
                self.assertNotIn(SEND["risky"], str(item))
            self.assertTrue(all("risky" not in row for row in self.rail(now=now)))

    def test_run_now_before_runner_registration_preserves_original_tell_weekday(self):
        with self.clock(NOW), patch("aim_next.wiki_records._now_ms", return_value=NOW):
            wiki = self.committed(self.command("wiki.create", dict(
                name="Logs", purpose="keeps", keeper_id="agent-a", cadence="weekly"), {"topic_id": "t1"}))
            target = {"wiki_id": wiki["wiki_id"]}
            tell = self.committed(self.command("wiki.tell_keeper", {}, target))["keeper_tell"]
        due = self.upcoming()["items"][0]["next_ms"]
        self.source({"kind": "message", "id": tell["message_id"]}, actor="agent-a")
        self.sql("DELETE FROM metadata WHERE key LIKE 'wiki-keeper-schedule:%' OR key LIKE 'wiki-keeper-due:%'")
        later = NOW + 24 * HOUR
        with self.clock(later):
            self.committed(self.command("wiki.tell_keeper", {"ask_again": True}, target))
        self.renew(later)
        self.assertEqual(self.upcoming(now=later)["items"][0]["next_ms"], due)

    def test_run_now_is_unavailable_under_a_delegated_writing_grant(self):
        self.wiki()
        token = delegation.current_act.set(delegation.Act("agent-a", "owner", "w1", 1))
        try:
            item, = self.upcoming()["items"]
            self.assertFalse(item["can_run"] or item["can_pause"] or item["can_ask_again"])
        finally:
            delegation.current_act.reset(token)

    def test_run_now_looks_up_only_managed_wikis_on_the_returned_page(self):
        first = self.wiki(at="07:00")
        later = self.wiki(name="Later", at="08:00")

        def batches(read):
            _, statements = self.traced_read(read)
            return [q for q in statements if "wiki-keeper-tell:" in q and "message_exposures" in q]

        queries = batches(lambda: self.upcoming(limit=1))
        self.assertEqual(len(queries), 1)
        self.assertIn(first, queries[0])
        self.assertNotIn(later, queries[0])
        self.assertEqual(batches(lambda: self.upcoming("agent-b")), [])
        self.assertEqual(batches(self.rail), [])
        with closing(storage._connect(self.path)[0]) as db:
            db.execute("ANALYZE")
            plan = [r[3] for r in db.execute("EXPLAIN QUERY PLAN " + queries[0])]
        self.assertTrue(any("SEARCH w " in step and "(id=?" in step for step in plan), plan)
