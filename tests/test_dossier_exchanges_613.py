from __future__ import annotations

import io
import json
from pathlib import Path
import sqlite3
import time
from unittest.mock import patch

from aim_next import dossier_exchanges, reply_passages
from aim_next.cli import main
from aim_next.dossier_exchanges import EXCHANGE_UP
from aim_next.contract import LIMITS
from aim_next.migrations import STEPS, MigrationError, migrate
from aim_next.profile import write_profile
from aim_next.store import Store
from reader_fixture import ReaderCase
from tests.historical_fixture import post_fields
from tools.landing.rehearsal_checks import changed_tables, migrate as observed_migrate, snapshot


class ExchangeCase(ReaderCase):
    def reply(self, parent, body="Check complete.", actor="agent-a", topic="t1", **args):
        fields = post_fields(self, actor, dict(body=body, reply_to=parent, **args))
        return self.command("message.post", fields, target={"topic_id": topic}, actor=actor)

    def dossier(self, root, actor="owner", topic="t1", **args):
        return self.store.view(actor, "topic_messages", dict(topic_id=topic, dossier_id=root, exchanges=True, **args))

    def tell(self, parent, **args):
        return self.committed(self.reply(parent, **args))["message_id"]

    def test_label_is_shared_in_the_same_post(self):
        root = self.opening["id"]
        message = self.committed(self.reply(root, exchange="  Google  sign-ins  "))["message_id"]
        self.assertEqual(self.sql("SELECT actor_id,revision,label,label_key FROM message_exchanges WHERE message_id=?",
                                  (message,)), [("agent-a", 1, "Google  sign-ins", "google sign-ins")])
        page = self.store.view("owner", "topic_messages", {"topic_id": "t1"})
        item = next(item for item in page["items"] if item["id"] == message)
        self.assertEqual(item["exchange"], "Google  sign-ins")

    def test_feed_carries_complete_exchange_members_when_labels_are_older_than_the_preview(self):
        root = self.opening["id"]
        supplies = self.tell(root, exchange="Supplies")
        signs = self.tell(root, exchange="Signs")
        supplies_detail = self.tell(supplies)
        signs_detail = self.tell(signs)
        recent_supplies = self.tell(supplies_detail, no_exchange="Exercise inherited grouping.", body="Use the supplies by the door.")
        recent_signs = self.tell(signs_detail, no_exchange="Exercise inherited grouping.", body="The signs are finished.")
        feed = self.store.view("owner", "topic_dossiers", {"topic_id": "t1"})
        by_id = {row["id"]: row for row in feed["items"]}
        self.assertTrue(by_id[supplies]["dossier_layout_extra"])
        self.assertTrue(by_id[signs]["dossier_layout_extra"])
        self.assertNotIn("dossier_layout_extra", by_id[recent_signs])
        self.assertIsNone(next(row["message_cursor"] for row in feed["dossiers"] if row["root_id"] == root))
        summary = by_id[recent_supplies]["dossier_exchange"]
        self.assertEqual((summary["id"], summary["label"], summary["count"], summary["state"]),
                         (supplies, "Supplies", 3, "settled"))
        self.assertEqual(summary["answer"]["body"], "Use the supplies by the door.")
        self.assertNotIn("dossier_exchange", by_id[root])
        anchored = self.store.view("owner", "topic_messages", {
            "topic_id": "t1", "dossier_id": root, "exchange_layout": True, "limit": 3,
        })
        self.assertEqual(next(row["dossier_exchange"]["id"] for row in anchored["items"]
                              if row["id"] == recent_signs), signs)
        self.assertEqual({row["id"] for row in anchored["items"]}, set(by_id))
        self.assertIsNone(anchored["next_cursor"])
        next_question = self.tell(recent_signs, actor="owner", body="Where do they go?")
        live = self.store.view("owner", "topic_messages", {
            "topic_id": "t1", "limit": 1, "direction": "after", "cursor": by_id[recent_signs]["seq"],
        })
        self.assertEqual(live["items"][0]["id"], next_question)
        self.assertEqual(live["items"][0]["dossier_exchange"]["state"], "open")

    def test_layout_uses_newest_visible_answer_with_prose(self):
        root = self.opening["id"]
        earlier = self.tell(root, exchange="Reply reason", body="An earlier update.")
        reason = self.tell(earlier, reply_without_quote="This follows the whole ask.\u2028This is still the reason.",
                           body="Two updates for the workshop.\nThe second line stays in the message.")
        passage = "Check the signs.\u2028Keep this inside the quote."
        ask = self.tell(root, actor="owner", body=passage)
        quoted = self.tell(ask, exchange="Quoted passage", body="The signs are ready.",
                           reply_passage={"source": {"kind": "message", "id": ask, "revision": 1},
                                          "start": 0, "end": len(passage)})
        prior = self.tell(root, exchange="Earlier answer", actor="agent-b", body="Use the earlier answer.")
        reason_only = self.tell(prior, no_exchange="Exercise inherited grouping.", reply_without_quote="This only names a reason.", body="")
        newest = self.tell(reason_only, no_exchange="Exercise inherited grouping.", reply_without_quote="This only names another reason.\rStill the reason.", body="")
        empty = self.tell(root, exchange="No prose", reply_without_quote="This has no answer.", body="")

        select = reply_passages.select
        def old_reason(source, snapshot):
            basis = select(source, snapshot)
            basis.pop("reason_format", None)
            return basis

        with patch("aim_next.reply_passages.select", side_effect=old_reason):
            legacy = self.tell(root, exchange="Legacy reply", reply_without_quote="A historical reply reason.",
                               body="The older format has prose too.")

        views = [
            self.store.view("owner", "topic_dossiers", {"topic_id": "t1"}),
            self.store.view("owner", "topic_messages",
                            {"topic_id": "t1", "dossier_id": root, "exchange_layout": True, "limit": 2}),
        ]
        for view, page in zip(("feed", "dossier"), views):
            by_id = {item["id"]: item["dossier_exchange"] for item in page["items"]
                     if "dossier_exchange" in item}
            for selected, author, body in [
                (reason, "agent-a", "Two updates for the workshop."),
                (quoted, "agent-a", "The signs are ready."),
                (reason_only, "agent-b", "Use the earlier answer."),
                (legacy, "agent-a", "The older format has prose too."),
                (empty, "agent-a", ""),
            ]:
                with self.subTest(view=view, body=body):
                    self.assertEqual(by_id[selected]["state"], "settled")
                    self.assertEqual(by_id[selected]["answer"], {"author_id": author, "body": body})

        layout = {"topic_id": "t1", "dossier_id": root, "exchange_layout": True}

        def answer_after_read():
            page = self.store.view("owner", "topic_messages", layout)
            return next(item["dossier_exchange"]["answer"] for item in page["items"] if item["id"] == newest)

        with patch("aim_next.dossier_exchanges.current_words", wraps=dossier_exchanges.current_words) as reads:
            self.assertEqual(answer_after_read(), {"author_id": "agent-b", "body": "Use the earlier answer."})
            self.assertIn(prior, [call.args[1] for call in reads.call_args_list])
            self.assertNotIn(newest, [call.args[1] for call in reads.call_args_list])
            self.assertNotIn(reason_only, [call.args[1] for call in reads.call_args_list])

        basis = self.source({"kind": "message", "id": newest}, actor="agent-a")["reply_basis"]
        self.committed(self.command("message.edit", {"body": reply_passages.prefix(basis) + "An answer was added."},
                                    target={"message_id": newest}, expected={"message_revision": 1}, actor="agent-a"))
        self.assertEqual(answer_after_read(), {"author_id": "agent-a", "body": "An answer was added."})

    def test_layout_lands_on_oldest_member_within_the_existing_page_bounds(self):
        root = self.opening["id"]
        oldest = self.tell(root, exchange="Oldest")
        newest = self.tell(root, exchange="Newest")
        for _ in range(42):
            newest = self.tell(newest, no_exchange="Exercise inherited grouping.", body="Keep the existing replies.")
        scoped = {"topic_id": "t1", "dossier_id": root, "limit": 12}
        ordinary = self.store.view("owner", "topic_messages", scoped)
        self.assertIsNotNone(ordinary["next_cursor"])
        self.assertNotIn(oldest, {item["id"] for item in ordinary["items"]})
        layout = self.store.view("owner", "topic_messages", dict(scoped, exchange_layout=True))
        self.assertIsNone(layout["next_cursor"])
        self.assertEqual(len(layout["items"]), 45)
        self.assertEqual(next(row["dossier_exchange"]["label"] for row in layout["items"]
                              if row["id"] == oldest), "Oldest")

    def test_only_agent_public_replies_can_label_one_line(self):
        root = self.opening["id"]
        before = self.public_state()
        for label in (None, "", "  ", "g" * 41, "one\ntwo", "one\u2028two", 1):
            with self.subTest(label=label):
                self.rejected(self.reply(root, exchange=label), "INVALID_ARGUMENT")
        self.rejected(self.reply(root, actor="owner", exchange="Google"), "INVALID_ARGUMENT")
        self.rejected(self.reply(root, continues=root), "INVALID_ARGUMENT")
        self.rejected(self.reply(root, exchange="Google", continues=root), "INVALID_CONTINUATION")
        self.assertEqual(self.public_state(), before)
        self.assertEqual(self.sql("SELECT id FROM message_exchanges"), [])
        self.committed(self.reply(root, exchange="🐠" * 40))

    def test_migration_rehearsal_preserves_rows_and_sequence_and_fences_rollback(self):
        root = self.opening["id"]
        before_exchange, after_exchange, *_ = next(step for step in STEPS if step[2] is EXCHANGE_UP)
        self.assertEqual(migrate(self.path, "test-instance", self.binding, before_exchange)["schema_version"], before_exchange)
        acts = 21667
        with sqlite3.connect(self.path) as db:
            db.executemany(
                "INSERT INTO message_acts(kind,message_id,topic_id,seq,owner,actor_id,value,at_ms,revision) "
                "SELECT 'star',id,topic_id,seq,'owner','owner',?,0,? FROM messages WHERE id=?",
                ((json.dumps({"starred": bool(index % 2)}), index, root) for index in range(1, acts + 1)),
            )
            # A reserved cursor may be above every remaining physical act.
            db.execute("UPDATE sqlite_sequence SET seq=seq+100 WHERE name='message_acts'")
        before = self.sql("SELECT * FROM message_acts ORDER BY id")
        seq = self.sql("SELECT seq FROM sqlite_sequence WHERE name='message_acts'")
        self.assertGreaterEqual(len(before), acts)
        original = snapshot(self.path)
        existing = sorted(original["tables"])
        start = time.perf_counter()
        result, written, replaced = observed_migrate(self.path, "test-instance", self.binding, after_exchange, existing)
        self.assertEqual(result["schema_version"], after_exchange)
        print("exchange migration rehearsal: %d rows in %.3fs" % (len(before), time.perf_counter() - start))
        upgraded = snapshot(self.path, original)
        self.assertEqual(set(upgraded["tables"]) - set(existing), {"message_exchanges"})
        self.assertEqual(changed_tables(original, upgraded, written=written, replaced=replaced), [])
        self.assertEqual(self.sql("SELECT * FROM message_acts ORDER BY id"), before)
        self.assertEqual(self.sql("SELECT seq FROM sqlite_sequence WHERE name='message_acts'"), seq)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
        plan = self.sql("EXPLAIN QUERY PLAN SELECT id FROM message_exchanges WHERE continues=?", (root,))
        self.assertTrue(any("exchange_continues" in row[3] for row in plan), plan)
        result, written, replaced = observed_migrate(self.path, "test-instance", self.binding, before_exchange, existing)
        self.assertEqual(result["schema_version"], before_exchange)
        self.assertEqual(changed_tables(original, snapshot(self.path, original), written=written,
                                        replaced=replaced, restored=True), [])
        self.assertEqual(self.sql("SELECT * FROM message_acts ORDER BY id"), before)
        self.assertEqual(self.sql("SELECT seq FROM sqlite_sequence WHERE name='message_acts'"), seq)
        self.assertEqual(self.sql("SELECT name FROM sqlite_master WHERE name='exchange_continues'"), [])
        migrate(self.path, "test-instance", self.binding, STEPS[-1][1])
        message = self.committed(self.reply(root, exchange="Google"))["message_id"]
        with self.assertRaises(MigrationError) as error:
            migrate(self.path, "test-instance", self.binding, before_exchange)
        self.assertEqual(error.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.sql("SELECT count(*) FROM message_exchanges WHERE message_id=?",
                                  (message,)), [(1,)])

    def test_braided_dossier_has_three_stable_exchanges_across_pages(self):
        root = self.opening["id"]
        google_q = self.tell(root, actor="owner", body="Please check sign-ins.")
        google = self.tell(google_q, exchange="Google  sign-ins")
        senders_q = self.tell(google, actor="owner", body="I sent it. Do you have the approved list?")
        senders = self.tell(senders_q, exchange="Approved senders")
        google_2 = self.tell(senders_q, exchange="google sign-ins")
        signal_q = self.tell(root, actor="owner", body="Please set up Signal.")
        signal = self.tell(signal_q, exchange="Signal", addressees=["owner"], intent="ask",
                           body="Which device should I use for Signal?")
        parents = [google_2, senders, signal]
        for index in range(22):
            group = index % len(parents)
            parents[group] = self.tell(parents[group], no_exchange="Exercise inherited grouping.", body="Later update %d." % index)
        page = self.dossier(root, limit=100)
        self.assertNotIn("error", page, page.get("error"))
        by_id = {item["id"]: item for item in page["items"]}
        self.assertEqual(len(by_id), 30)
        self.assertNotIn("dossier_exchange", by_id[root])
        self.assertNotIn("exchange", by_id[senders_q])
        self.assertEqual(by_id[google_q]["dossier_exchange"], by_id[google_2]["dossier_exchange"])
        self.assertEqual(by_id[senders_q]["dossier_exchange"], by_id[senders]["dossier_exchange"])
        self.assertEqual({i["dossier_exchange"]["id"] for k, i in by_id.items() if k != root},
                         {google, senders, signal})
        self.assertEqual(by_id[google]["dossier_exchange"]["label"], "Google  sign-ins")
        self.assertEqual(by_id[senders]["dossier_exchange"]["state"], "settled")
        self.assertEqual(by_id[signal]["dossier_exchange"]["state"], "open")

        latest = self.dossier(root, limit=5)
        self.assertIn(root, {item["id"] for item in latest["items"]})
        reopened_store = Store(self.path, "test-instance", expected_binding=self.binding)
        with patch("aim_next.dossier_exchanges._membership", side_effect=AssertionError("Unexpected member walk")):
            older = reopened_store.view("owner", "topic_messages", {
                "topic_id": "t1", "dossier_id": root, "exchanges": True,
                "limit": 5, "cursor": latest["next_cursor"],
            })
            ordinary = reopened_store.view("owner", "topic_messages", {"topic_id": "t1", "dossier_id": root, "limit": 5})
        self.assertEqual([item["id"] for item in ordinary["items"]], [item["id"] for item in latest["items"]])
        self.assertFalse(any("dossier_exchange" in item for item in ordinary["items"]))
        self.assertNotIn(root, {item["id"] for item in older["items"]})
        for item in latest["items"] + older["items"]:
            self.assertEqual(item.get("dossier_exchange"), by_id[item["id"]].get("dossier_exchange"))
        own = self.tell(senders, actor="owner", body="One more name to add.")
        new_page = self.dossier(root, limit=8)
        self.assertEqual(next(item["dossier_exchange"]["state"] for item in new_page["items"]
                              if item["id"] == own), "open")

    def test_agent_exposure_commits_reuse_the_member_walk_across_pages(self):
        root = self.opening["id"]
        labelled = self.tell(root, actor="agent-b", exchange="Delivery")
        for index in range(139):
            self.tell(labelled, actor="owner", body="Delivery update %d." % index)
        args = {"topic_id": "t1", "dossier_id": root, "exchanges": True}
        seen = set()
        cursor = None
        with patch.object(dossier_exchanges, "_membership", wraps=dossier_exchanges._membership) as walk:
            for expected in (LIMITS["page_default"], LIMITS["page_default"], 141 - 2 * LIMITS["page_default"]):
                before = self.sql("SELECT value FROM metadata WHERE key='commit_id'")
                exposed = self.sql("SELECT count(*) FROM message_exposures WHERE actor_id='agent-a'")[0][0]
                store = Store(self.path, "test-instance", expected_binding=self.binding)
                page = store.view("agent-a", "topic_messages", args if cursor is None else dict(args, cursor=cursor))
                self.assertNotIn("error", page, page.get("error"))
                self.assertEqual(len(page["items"]), expected)
                self.assertNotEqual(self.sql("SELECT value FROM metadata WHERE key='commit_id'"), before)
                self.assertGreater(self.sql("SELECT count(*) FROM message_exposures WHERE actor_id='agent-a'")[0][0], exposed)
                seen.update(item["id"] for item in page["items"])
                for item in page["items"]:
                    if item["id"] != root:
                        self.assertEqual(item["dossier_exchange"], {"id": labelled, "label": "Delivery", "state": "open"})
                cursor = page["next_cursor"]
        self.assertIsNone(cursor)
        self.assertEqual(len(seen), 141)
        self.assertEqual(walk.call_count, 1)

    def test_member_label_and_ask_resolution_refresh_a_warm_projection(self):
        root = self.opening["id"]
        question = self.tell(root, actor="owner", body="When will it arrive?")

        def summary():
            return next(item["dossier_exchange"] for item in self.dossier(root, actor="agent-b")["items"]
                        if item["id"] == question)

        self.assertEqual(summary(), {"id": question, "label": "When will it arrive?", "state": "open"})
        ask = self.tell(question, exchange="Delivery", intent="ask", addressees=["owner"])
        self.assertEqual(summary(), {"id": ask, "label": "Delivery", "state": "open"})
        self.committed(self.command("message.resolve", {}, target={"message_id": ask}, actor="agent-a"))
        self.assertEqual(summary(), {"id": ask, "label": "Delivery", "state": "settled"})

    def test_unstamped_commits_refresh_a_warm_projection(self):
        root = self.opening["id"]
        reply = self.tell(root, exchange="First")

        def label():
            return next(item["dossier_exchange"]["label"] for item in self.dossier(root)["items"]
                        if item["id"] == reply)

        self.assertEqual(label(), "First")
        for changed in ("Second", "Third"):
            with sqlite3.connect(self.path) as db:
                db.execute("UPDATE message_exchanges SET label=?,label_key=? WHERE message_id=?",
                           (changed, changed.casefold(), reply))
                # Simulate an older writer advancing the commit without a content stamp.
                Store._advance_commit_seq(db)
            self.assertEqual(label(), changed)

    def test_retracted_continuation_root_keeps_link_without_opening_words(self):
        root = self.opening["id"]
        source = self.tell(root, exchange="Shipment")
        self.tell(root, exchange="Inventory")
        title = "Afternoon shipment notes"
        destination = self.committed(self.command("message.post", {"body": title},
                                                  target={"topic_id": "t1"}, actor="owner"))["message_id"]
        self.tell(destination, exchange="Next shipment", continues=source)

        def continuation():
            page = self.store.view("owner", "topic_messages", {
                "topic_id": "t1", "dossier_id": root, "exchange_layout": True,
            })
            return next(item["dossier_exchange"] for item in page["items"] if item["id"] == source)

        self.assertEqual(continuation()["continues_title"], title)
        self.committed(self.command("message.retract", target={"message_id": destination}, actor="owner"))
        summary = continuation()
        self.assertEqual(summary["state"], "moved_on")
        self.assertEqual(summary["continues_in"], destination)
        self.assertEqual(summary["continues_topic"], "t1")
        self.assertEqual(summary["continues_title"], "")

    def test_provisional_title_and_public_continuation_use_dossier_access(self):
        root = self.opening["id"]
        question = self.tell(root, actor="owner", body="Please check the old shipment.")
        provisional = next(item for item in self.dossier(root)["items"] if item["id"] == question)
        self.assertEqual(provisional["dossier_exchange"], {
            "id": question, "label": "Please check the old shipment.", "state": "open",
        })
        source = self.tell(question, exchange="Shipment")
        other = self.tell(root, exchange="Unrelated")
        destination = "private-613"
        self.committed(self.save_draft("private-draft", {"kind": "new_topic", "id": "private-source", "workspace_id": "w1"},
                                      destination, "Continuation dossier",
                                      opening={"workspace_id": "w1", "title": "Continuation", "participants": ["agent-a"]}))
        self.committed(self.prepare("private-draft", destination, submission="private-opening", send_op="open-private"))
        private_root = self.committed(self.command("topic.create_and_send", {"submission_id": "private-opening"},
                                                   target={"topic_id": destination}, op="open-private"))["message_id"]
        before = next(item["dossier_exchange"] for item in self.dossier(root)["items"] if item["id"] == source)
        self.assertEqual(before, {"id": source, "label": "Shipment", "state": "settled"})
        target = self.tell(private_root, topic=destination, exchange="Shipment", continues=question)
        moved_summary = next(item["dossier_exchange"] for item in self.dossier(root)["items"] if item["id"] == source)
        self.assertEqual(moved_summary, {"id": source, "label": "Shipment", "state": "moved_on", "continues_in": private_root})
        self.assertNotIn("continues_in", next(item["dossier_exchange"] for item in self.dossier(root)["items"]
                                            if item["id"] == other))
        self.assertEqual(self.sql("SELECT continues FROM message_exchanges WHERE message_id=?",
                                  (target,)), [(question,)])
        self.participation("other-reader", True)
        closed = next(item["dossier_exchange"] for item in self.dossier(root, actor="other-reader")["items"] if item["id"] == source)
        self.assertEqual(closed, {"id": source, "label": "Shipment", "state": "settled"})
        self.committed(self.command("participation.set", {"actor_id": "other-reader", "present": True},
                                    target={"topic_id": destination}))
        accessible = next(item["dossier_exchange"] for item in self.dossier(root, actor="other-reader")["items"]
                          if item["id"] == source)
        self.assertEqual(accessible, moved_summary)
        latest = self.tell(source, actor="owner", body="Please recheck the old shipment.")
        reopened = next(item["dossier_exchange"] for item in self.dossier(root)["items"] if item["id"] == latest)
        self.assertEqual(reopened, {"id": source, "label": "Shipment", "state": "open"})

    def test_cli_reply_and_dossier_read_render_the_exchange(self):
        root = self.opening["id"]
        profile = Path(self.temp.name) / "dossier-613.json"
        write_profile(profile, str(self.path), "test-instance", "agent-a", binding=self.binding)

        def call(*args):
            output, errors = io.StringIO(), io.StringIO()
            code = main(["--profile", str(profile), *args], stdin=io.BytesIO(), stdout=output, stderr=errors)
            self.assertEqual(code, 0, errors.getvalue())
            return output.getvalue()

        call("reply", root, "--exchange", "Google sign-ins", "--without-quote", "Isolated CLI fixture.",
             "The sign-in check passed.")
        self.assertIn("[exchange: Google sign-ins]", call("read", "t1"))
        self.assertIn("[exchange: Google sign-ins · settled]", call("read", "t1", "--dossier", root))
