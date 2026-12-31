from __future__ import annotations

"""Automatic source-item cover rows, through real synthetic Core commands."""

import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from aim_next.dossier_feed import _stage
from test_pipeline_steering import PipelineCase
from tests.historical_fixture import untimed_operation_fixture


WAIT = [{"text": "Choose the cabin", "default": "Keep the current booking"}]


class Fixture(PipelineCase):
    def post(self, body, actor="owner", topic="t1", **args):
        # Human reports have no agent divergence cover. Agent replies retain
        # the current explicit passage contract in this isolated fixture.
        if actor != "owner" and args.get("reply_to"):
            args.setdefault("reply_without_quote", "Synthetic source-cover fixture follow-up")
        return super().post(body, actor=actor, topic=topic, **args)

    def setUp(self):
        super().setUp()
        self.committed(self.on())
        self.stages({"stage_id": "build", "name": "Build"},
                    {"stage_id": "preview", "name": "Preview"},
                    {"stage_id": "review", "name": "Review"},
                    {"stage_id": "wait", "name": "Wait"})

    def cover(self, message, **fields):
        current = self.shown(message)
        if current["cover_revision"] == 0:
            fields.setdefault("nature", "Tracking")
        return self.committed(self.command("stack.cover", fields,
                              {"message_id": current["root_id"]},
                              {"cover_revision": current["cover_revision"]}, actor="agent-a"))

    def shown(self, message, actor="owner"):
        result = self.store.view(actor, "dossier_cover", {"message_id": message})
        self.assertNotIn("error", result, result)
        return result

    def file(self, title, *messages):
        return self.add(title, section="now", size="small",
                        sources=[{"message_id": message} for message in messages])

    def topic(self, topic_id):
        return self.build_topic(topic_id, "Synthetic work topic")

    def start(self, number, topic=None, stage="build"):
        if topic is None:
            topic = "work-757-" + str(number)
            if not self.sql("SELECT 1 FROM topics WHERE id=?", (topic,)):
                self.topic(topic)
        return self.committed(self.command("pipeline.piece_start",
                              {"numbers": [number], "topic_id": topic, "stage_id": stage},
                              {"workspace_id": "w1"}))["piece_id"]


class ShippedPreviewCase(Fixture):
    def deliver(self, root, preview, kind="preview", waiting=()):
        self.cover(root, payload={"text": "Open the original preview", "kind": kind,
                                 "message_id": preview, "link": "https://example.test/preview"},
                   waiting=list(waiting))

    def ship(self, release, *items, deployed_at=None):
        record = {"release": release, "commit": "%040x" % release, "items": list(items),
                  "deployed_at": deployed_at or datetime.now(timezone.utc).isoformat(), "source": "deploy"}
        self.assertTrue(self.store.record_release(record)["recorded"])

    def waiting(self):
        topic = self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})
        team = self.store.view("owner", "workspace_team", {"workspace_id": "w1", "workspace_waits": True})
        outline = self.store.view("owner", "workspace_counts", {"workspace_ids": ["w1"]})
        return (topic["counts"]["waiting_by_author"].get("agent-a", {}).get("count", 0),
                team["waiting_on_you"].get("agent-a", {}).get("count", 0),
                outline["items"][0]["cover_waiting"])

    def test_piece_payload_settles_at_its_last_shipment_and_keeps_the_ask(self):
        self.committed(self.on(ships_in_releases=True))
        self.stages({"stage_id": "build", "name": "Build"}, {"stage_id": "wait", "name": "Wait"},
                    {"stage_id": "checks", "name": "Checks", "scope": "release"})
        self.topic("release-notes")
        self.topic("piece-work")
        first, last = [self.file(title) for title in ("First repair", "Last repair")]
        piece = self.committed(self.command("pipeline.piece_start",
            {"numbers": [first, last], "topic_id": "piece-work", "stage_id": "wait"},
            {"workspace_id": "w1"}))["piece_id"]
        version = self.sql("SELECT version FROM pipeline_pieces WHERE id=?", (piece,))[0][0]
        self.committed(self.command("pipeline.freeze", {"base_commit": "a" * 40, "head_commit": "b" * 40,
            "files": ["web/stage-fixture.mjs"]}, {"piece_id": piece}, {"piece_revision": version}))
        self.committed(self.command("pipeline.combine", {"piece_ids": [piece], "topic_id": "release-notes"},
                                    {"workspace_id": "w1"}))
        root = self.post("A choice for both repairs", topic="piece-work")
        source = self.post("Here is the decision", actor="agent-a", topic="piece-work", reply_to=root,
                           subjects=[{"kind": "item", "ref": first}])
        self.deliver(root, source, kind="decision")
        pending = self.shown(root)
        def counts():
            return self.store.view("owner", "topic_dossier_counts", {"topic_id": "piece-work"})["counts"]["wait_counts"]
        self.assertEqual(counts(), {"questions": 0, "to_accept": 1})
        self.ship(1, first)
        self.assertIsNone(self.shown(root)["cover"]["payload"]["done"])
        ask = self.post("Check the words too?", actor="agent-a", topic="piece-work", reply_to=root,
                        intent="ask", addressees=["owner"],
                        ask_wait={"root_id": root, "cover_revision": pending["cover_revision"], "questions": [
                            {"actor_id": "owner", "text": "Check the words too?",
                             "options": ["Keep the words", "Change the words"], "default": "Keep the words", "reason": None},
                        ]})
        authored_revision = self.shown(root)["cover_revision"]
        self.ship(2, last)
        for _ in range(2):
            self.assertEqual(self.shown(root)["cover"]["payload"]["done"],
                             {"how": "release", "release": 2, "item": last, "workspace_id": "w1"})
            self.assertEqual(counts(), {"questions": 1, "to_accept": 0})
            entries = self.store.view("owner", "topic_open_dossiers", {"topic_id": "piece-work"})["items"]
            row = next(entry for entry in entries if entry["root_id"] == root)
            self.assertEqual((row["waits"], row["stage"]), (True, "Live · Release 2"))
        until = int((datetime.now(timezone.utc) + timedelta(hours=1)).timestamp() * 1000)
        self.committed(self.command("ask.snooze", {"until_ms": until}, {"message_id": ask}))
        for args in ({}, {"one_dossier": True}):
            page = self.store.view("owner", "topic_open_dossiers", dict(args, topic_id="piece-work"))
            self.assertNotIn(root, [row["root_id"] for row in page["items"]])
            sleeping = next(row for row in page["snoozed"] if row["root_id"] == root)
            self.assertEqual(sleeping["until_ms"], until)
        self.assertEqual(counts(), {"questions": 0, "to_accept": 0})
        self.assertEqual(_stage(self.shown(root)["cover"], None, snoozed=True), "Live · Release 2")
        self.assertEqual(self.shown(root)["cover_revision"], authored_revision)

    def test_piece_payload_sent_between_shipments_and_after_both(self):
        self.committed(self.on(ships_in_releases=True))
        self.topic("piece-work")
        first, last = [self.file(title) for title in ("First repair", "Last repair")]
        self.committed(self.command("pipeline.piece_start",
            {"numbers": [first, last], "topic_id": "piece-work", "stage_id": "build"},
            {"workspace_id": "w1"}))
        before = datetime.now(timezone.utc) - timedelta(minutes=1)
        self.ship(1, first, deployed_at=before.isoformat())
        root = self.post("Delivery for the remaining work", topic="piece-work")
        source = self.post("The answer", actor="agent-a", topic="piece-work", reply_to=root)
        self.deliver(root, source, kind="answer")
        self.assertIsNone(self.shown(root)["cover"]["payload"]["done"])
        self.ship(2, last)
        self.assertEqual(self.shown(root)["cover"]["payload"]["done"]["release"], 2)
        with patch("aim_next.conversation._now_ms", return_value=int(datetime.now(timezone.utc).timestamp()*1000) + 1000):
            newer = self.post("A new answer after the shipment", actor="agent-a", topic="piece-work", reply_to=root)
        self.deliver(root, newer, kind="answer")
        self.assertIsNone(self.shown(root)["cover"]["payload"]["done"])

    def test_explicit_item_subject_reuses_the_original_payload_acceptance(self):
        self.committed(self.on(ships_in_releases=True))
        item = self.file("A separate repair")
        root = self.post("A decision outside the build topic")
        source = self.post("Here is the decision", actor="agent-a", reply_to=root,
                           subjects=[{"kind": "item", "ref": item}])
        self.deliver(root, source, kind="decision")
        self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": source}, {"thumb_revision": 0}))
        accepted = self.shown(root)["cover"]["payload"]["done"]
        self.ship(1, item)
        delivery = self.shown(root)["cover"]["payload"]
        self.assertEqual(delivery["done"], accepted)
        self.assertEqual(delivery["shipment"], {"how": "release", "release": 1, "item": item, "workspace_id": "w1"})
        entries = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})["items"]
        row = next(entry for entry in entries if entry["root_id"] == root)
        self.assertEqual((row["waits"], row["stage"]), (False, "Live · Release 1"))

    def test_an_answered_preview_keeps_both_its_answer_and_its_shipment(self):
        self.committed(self.on(ships_in_releases=True))
        for release, ship_first in ((1, False), (2, True)):
            with self.subTest(ship_first=ship_first):
                item = self.file("The previewed repair")
                root = self.post("Review the repair")
                source = self.post("Here is the preview", actor="agent-a", reply_to=root,
                                   subjects=[{"kind": "item", "ref": item}])
                self.deliver(root, source)
                revision = self.shown(root)["cover_revision"]
                ask = self.post(
                    "Which version should we use?", actor="agent-a", reply_to=root, intent="ask", addressees=["owner"],
                    ask_wait={"root_id": root, "cover_revision": revision, "questions": [{
                        "actor_id": "owner", "text": "Which version should we use?", "options": ["First", "Second"],
                        "default": "First", "reason": None,
                    }]},
                )
                if ship_first:
                    self.ship(release, item)
                    self.assertEqual(self.shown(root)["cover"]["payload"]["done"]["how"], "release")
                chosen = self.committed(self.command("message.choose", {"ordinal": 1},
                    {"message_id": ask}, {"message_revision": 1}))["choice"]["reply_id"]
                if not ship_first:
                    self.assertEqual(self.shown(root)["cover"]["payload"]["done"]["message_id"], chosen)
                    self.ship(release, item)
                cover = self.shown(root)["cover"]
                payload = cover["payload"]
                self.assertEqual((payload["done"]["how"], payload["done"]["message_id"]), ("answer", chosen))
                self.assertEqual(payload["shipment"], {"how": "release", "release": release, "item": item, "workspace_id": "w1"})
                self.assertEqual(cover["waiting"], [])
                self.assertEqual(self.store.view("owner", "for_you", {})["count"], 0)

    def test_abandoned_piece_topic_does_not_settle_from_its_old_item_subject(self):
        self.committed(self.on(ships_in_releases=True))
        self.topic("old-work")
        number = self.file("The repair")
        self.start(number, topic="old-work")
        root = self.post("A decision about the old work", topic="old-work")
        source = self.post("Keep this decision open", actor="agent-a", topic="old-work", reply_to=root,
                           subjects=[{"kind": "item", "ref": number}])
        self.deliver(root, source, kind="decision")
        self.committed(self.move(number, section="dropped", underway_confirmed=True))
        self.committed(self.move(number, section="now"))
        self.start(number)
        self.ship(1, number)

        self.assertIsNone(self.shown(root)["cover"]["payload"]["done"])
        counts = self.store.view("owner", "topic_dossier_counts", {"topic_id": "old-work"})["counts"]["wait_counts"]
        self.assertEqual(counts, {"questions": 0, "to_accept": 1})

    def test_release_payload_has_a_live_line_without_an_owner_wait(self):
        from aim_next.cli_covers import cover_lines
        from test_release_cards_1288 import payload as release_card

        self.committed(self.on(ships_in_releases=True))
        self.topic("release-notes")
        root = self.post("Ship the result")
        source = self.post("Release 9 is live", actor="agent-a", reply_to=root)
        item = self.file("Ship the result", root)
        card = self.committed(self.command(
            "release_card.create", {"payload": release_card(commit="%040x" % 9),
                                    "divergence_reason": "A distinct synthetic release"},
            target={"topic_id": "release-notes"}))["message_id"]
        self.ship(9, item)
        self.committed(self.command("release_card.update", {"payload": release_card(commit="%040x" % 9, state="live")},
                                    target={"message_id": card}, expected={"message_revision": 1}))
        link = "?topic=release-notes&message=" + card

        for waits in [[], [{"text": "Review the delivery", "default": "Keep working", "message_id": source}]]:
            self.cover(root, payload={"text": "Live in Release 9", "message_id": source, "link": link, "kind": "release"},
                       waiting=waits)
            for scope in ({}, {"workspace_id": "w1"}):
                inbox = self.store.view("owner", "for_you", dict(scope, window=True))
                self.assertEqual(inbox["count"], 0, inbox)
            self.assertEqual(self.waiting(), (0, 0, 0))
            cover = self.shown(root)["cover"]
            self.assertEqual(cover["waiting"], [])
            self.assertIsNone(cover["payload"]["done"])
            self.assertEqual(cover["payload"]["shipment"],
                             {"release": 9, "workspace_id": "w1", "topic_id": "release-notes", "message_id": card})
            self.assertNotIn("payload proposed", "\n".join(cover_lines(root, 1, cover, "owner")))
            entries = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})["items"]
            row = next(entry for entry in entries if entry["root_id"] == root)
            self.assertEqual((row["waits"], row["stage"]), (False, "Live · Release 9"))

        self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": source}, {"thumb_revision": 0}))
        cover = self.shown(root)["cover"]
        self.assertEqual(cover["payload"]["done"]["how"], "thumb")
        self.assertEqual(cover["payload"]["shipment"]["release"], 9)
        other = self.post("Check the wording too", actor="agent-a", reply_to=root)
        self.cover(root, waiting=[{"text": "Check the wording", "default": "Keep it", "message_id": other}])
        self.assertEqual(self.waiting(), (1, 1, 1))

    def test_mention_of_an_unrelated_release_keeps_only_the_authored_delivery(self):
        from aim_next.cli_covers import cover_lines

        self.committed(self.on(ships_in_releases=True))
        released = self.post("Desktop scope")
        self.ship(9, self.file("Desktop scope", released))
        root = self.post("Phone scope")
        text = "Release 9 shipped the desktop scope. The phone work is still pending."
        source = self.post(text, actor="agent-a", reply_to=root)
        link = "https://example.test/phone-draft"
        self.cover(root, payload={"text": text, "message_id": source, "link": link, "kind": "release"},
                   waiting=[{"text": "Review the delivery", "default": "Keep working", "message_id": source}])

        cover = self.shown(root)["cover"]
        self.assertNotIn("shipment", cover["payload"])
        self.assertEqual((cover["payload"]["text"], cover["payload"]["link"]), (text, link))
        lines = "\n".join(cover_lines(root, 1, cover, "owner"))
        self.assertIn(text, lines)
        self.assertNotIn("Live in Release 9", lines)
        entries = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})["items"]
        row = next(entry for entry in entries if entry["root_id"] == root)
        self.assertEqual((row["waits"], row["stage"]), (False, "Release"))
        self.assertEqual(self.waiting(), (0, 0, 0))
        self.assertEqual(self.store.view("owner", "for_you", {"window": True})["count"], 0)

    def test_late_pinned_preview_uses_the_message_time(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("A linked design")
        item = self.file("Ship the design", root)
        deployed = datetime.now(timezone.utc) - timedelta(minutes=1)
        with patch("aim_next.conversation._now_ms", return_value=int(deployed.timestamp()*1000) - 1000):
            preview = self.post("Preview before shipment", actor="agent-a", reply_to=root)
        self.ship(1, item, deployed_at=deployed.isoformat())
        self.deliver(root, preview)
        self.assertEqual(self.shown(root)["cover"]["payload"]["done"]["release"], 1)
        self.assertEqual(self.waiting(), (0, 0, 0))

        newer = self.post("Preview after shipment", actor="agent-a", reply_to=root)
        self.deliver(root, newer, kind="page")
        self.assertIsNone(self.shown(root)["cover"]["payload"]["done"])
        self.assertEqual(self.waiting()[:2], (1, 1))

    def test_verified_release_settles_the_visible_dossier_for_its_owner_without_an_act(self):
        from aim_next.cli_covers import cover_lines
        from test_release_cards_1288 import payload

        self.committed(self.on(ships_in_releases=True))
        root = self.post("Proposal for a reading fix")
        preview = self.post("Here is the preview", actor="agent-a", reply_to=root)
        sibling = self.post("File this improvement")
        self.committed(self.command("stack.join", {"into": root}, {"message_id": sibling}, {"join_revision": 0}))
        self.deliver(root, preview, waiting=[{"text": "Review the preview", "default": "Keep working", "message_id": preview}])
        item = self.file("Improve reading", sibling)
        self.topic("release-notes")
        card = self.committed(self.command(
            "release_card.create", {"payload": payload(commit="%040x" % 9),
                                    "divergence_reason": "A distinct synthetic release"},
            target={"topic_id": "release-notes"}))["message_id"]
        self.ship(8)
        pending = self.shown(root)
        reader = self.shown(root, "agent-b")["cover"]["payload"]
        self.assertIsNone(pending["cover"]["payload"]["done"])
        self.assertEqual(self.waiting(), (1, 1, 1))
        before = self.sql("SELECT revision,value FROM message_acts WHERE message_id=? AND kind='cover'", (root,))
        self.ship(9, item)
        shipped = {"how": "release", "release": 9, "item": item, "workspace_id": "w1"}
        self.assertEqual(self.shown(root)["cover"]["payload"]["done"], shipped,
                         "a still-going-out card leaves the verified shipment's item link in place")
        self.committed(self.command("release_card.update", {"payload": payload(commit="%040x" % 9, state="live")},
                                    target={"message_id": card}, expected={"message_revision": 1}))

        for _ in range(2):
            shown = self.shown(root)
            delivery = shown["cover"]["payload"]
            self.assertEqual(shown["cover_revision"], pending["cover_revision"])
            self.assertEqual(delivery["done"], dict(shipped, topic_id="release-notes", message_id=card))
            self.assertEqual(delivery["link"], pending["cover"]["payload"]["link"])
            self.assertEqual(shown["cover"]["waiting"], [])
            self.assertEqual(self.shown(root, "agent-b")["cover"]["payload"], reader)
            self.assertEqual(self.waiting(), (0, 0, 0))
            self.assertIn("Live in Release 9", "\n".join(cover_lines(root, shown["cover_revision"], shown["cover"], "owner")))
            page = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})
            row = next(entry for entry in page["items"] if entry["root_id"] == root)
            self.assertEqual((row["waits"], row["stage"]), (False, "Live · Release 9"))
        self.assertEqual(self.sql("SELECT revision,value FROM message_acts WHERE message_id=? AND kind='cover'", (root,)), before)
        self.committed(self.command("stack.cover", {"stands": "Still editable"},
                                    {"message_id": root}, {"cover_revision": pending["cover_revision"]}, actor="agent-a"))
        self.assertEqual(self.shown(root)["cover"]["payload"]["done"]["release"], 9,
                         "editing other cover fields keeps the payload's first delivery time")
        self.committed(self.command("stack.join", {"into": None}, {"message_id": sibling}, {"join_revision": 1}))
        self.assertIsNone(self.shown(root)["cover"]["payload"]["done"],
                          "splitting off the unique linked source restores the wait")

    def test_page_settles_only_its_wait_and_a_manual_acceptance_keeps_its_receipt(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("Design notes")
        page = self.post("Page to open", actor="agent-a", reply_to=root)
        other = self.post("Answer this too", actor="agent-a", reply_to=root)
        self.deliver(root, page, kind="page", waiting=[
            {"text": "Check the page", "default": "Keep it", "message_id": page},
            {"text": "Check the wording", "default": "Keep it", "message_id": other},
        ])
        reviewed = self.post("Preview under review")
        prior = self.post("Already accepted", actor="agent-a", reply_to=reviewed)
        self.deliver(reviewed, prior)
        self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": prior}, {"thumb_revision": 0}))
        acceptance = self.shown(prior)["cover"]["payload"]["done"]
        question = self.post("An open question")
        answer = self.post("An answer", actor="agent-a", reply_to=question)
        self.deliver(question, answer, kind="answer")
        item = self.file("Ship the page", page, prior, answer)
        self.ship(1, item)

        cover = self.shown(root)["cover"]
        self.assertEqual(cover["payload"]["done"], {"how": "release", "release": 1, "item": item, "workspace_id": "w1"})
        self.assertEqual([wait["message_id"] for wait in cover["waiting"]], [other])
        self.assertEqual(cover["quote_wait_indices"], [1])
        self.assertEqual(self.waiting(), (2, 2, 1),
                         "the question and the pending answer payload each keep one dossier waiting")
        self.assertEqual(acceptance["how"], "thumb")
        self.assertEqual(self.shown(prior)["cover"]["payload"]["done"], acceptance)
        self.assertIsNone(self.shown(answer)["cover"]["payload"]["done"])

    def test_new_preview_follows_its_own_item_subject_and_ignores_old_or_sibling_releases(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("Explore several ideas")
        self.topic("elsewhere")
        source = self.post("Second idea came from elsewhere", topic="elsewhere")
        item_a = self.file("A prior idea", root)
        item_b = self.file("The previewed idea", source)
        disambiguate = self.file("Another idea from this dossier", root)
        old = "2026-11-26T16:00:00-08:00"
        self.ship(1, item_a, deployed_at=old)
        preview = self.post("Preview without a recorded item", actor="agent-a", reply_to=root)
        self.deliver(root, preview)
        self.assertIsNone(self.shown(root)["cover"]["payload"]["done"])
        self.ship(2, disambiguate)
        self.assertIsNone(self.shown(root)["cover"]["payload"]["done"],
                          "another released source does not resolve the ambiguous preview")
        historical = self.post("New preview for already released item A", actor="agent-a", reply_to=root,
                               subjects=[{"kind": "item", "ref": item_a}])
        self.deliver(root, historical)
        self.assertIsNone(self.shown(root)["cover"]["payload"]["done"],
                          "even the direct subject's old release predates this payload")
        preview = self.post("Preview for item B", actor="agent-a", reply_to=root,
                            subjects=[{"kind": "item", "ref": item_b}])
        self.deliver(root, preview)
        also = self.post("A second dossier for the same verified change")
        second = self.post("A second preview for B", actor="agent-a", reply_to=also,
                           subjects=[{"kind": "item", "ref": item_b}])
        self.deliver(also, second)
        self.assertEqual(self.waiting()[:2], (2, 2))
        args = {"topic_id": "t1", "message_ids": [root]}
        args["message_ids"].append(also)
        def positions():
            return [entry["stack_position"] for entry in self.store.view("owner", "stack_positions", args)["items"]]
        before = positions()
        self.ship(3, item_b)
        for earlier, after in zip(before, positions()):
            self.assertGreater(after["cover_read_seq"], earlier["cover_read_seq"])
            self.assertEqual(after["cover_revision"], earlier["cover_revision"])
            self.assertEqual(after["cover"]["payload"]["done"]["release"], 3)
        self.assertEqual(self.waiting()[:2], (0, 0))
        live = positions()
        self.committed(self.on(ships_in_releases=False))
        for earlier, after in zip(live, positions()):
            self.assertGreater(after["cover_read_seq"], earlier["cover_read_seq"])
            self.assertIsNone(after["cover"]["payload"]["done"])
        self.assertEqual(self.waiting()[:2], (2, 2))

    def test_release_in_nonshipping_pipeline_does_not_settle_an_implicit_wait(self):
        root = self.post("Work in an ordinary pipeline")
        preview = self.post("An unaccepted preview", actor="agent-a", reply_to=root)
        self.deliver(root, preview)
        item = self.file("Ordinary work", preview)
        self.ship(1, item)
        self.assertIsNone(self.shown(preview)["cover"]["payload"]["done"])
        self.assertEqual(self.waiting()[:2], (1, 1))


class ReaderFreshnessCase(Fixture):
    def fresh(self, source):
        answer = self.store.view("agent-b", "stack_positions", {"topic_id": "t1", "message_ids": [source]})
        self.assertNotIn("error", answer, answer)
        return answer["items"][0]["stack_position"]

    def projection(self, source, actor="agent-b"):
        # Compare every public field, including the fence, across actual writes.
        return {
            "cover": self.shown(source, actor),
            "page": self.store.view(actor, "topic_messages", {"topic_id": "t1", "limit": 100})["items"],
            "positions": self.store.view(actor, "stack_positions", {"topic_id": "t1", "message_ids": [source]}),
        }

    def test_hidden_and_unrelated_writes_leave_exact_public_projection_unchanged(self):
        source = self.post("A public source")
        before = self.projection(source)
        self.post("Hidden question", actor="owner", whisper=True, addressees=["agent-a"], reply_to=source)
        self.assertEqual(self.projection(source), before, "hidden whisper leaves exact public projection unchanged")
        self.topic("t-other-757")
        self.post("Unrelated topic work", topic="t-other-757")
        self.assertEqual(self.projection(source), before, "unrelated topic leaves exact public projection unchanged")
        self.committed(self.command("workspace.create", {"id": "private-757", "title": "Private destination", "team": []}))
        self.committed(self.command("pipeline.configure", {"enabled": True}, {"workspace_id": "private-757"}, {"pipeline_revision": 0}))
        number = self.committed(self.command("pipeline.item_add", {"title": "Private item", "sources": [{"message_id": source}]}, {"workspace_id": "private-757"}))["number"]
        self.assertEqual(self.projection(source), before, "unreadable destination filing leaves exact public projection unchanged")
        self.committed(self.command("pipeline.item_edit", {"title": "Private revision"}, {"workspace_id": "private-757", "number": number}, {"item_revision": 1}))
        self.assertEqual(self.projection(source), before, "private item edit leaves exact public projection unchanged")

    def test_visible_message_item_manual_and_lifecycle_changes_advance_fence(self):
        source = self.post("A public report")
        before = self.fresh(source)
        def advanced(label):
            nonlocal before
            after = self.fresh(source)
            self.assertGreater(after["cover_read_seq"], before["cover_read_seq"], label)
            before = after
        number = self.file("Make the reader clearer", source)
        advanced("readable item filing advances freshness")
        self.post("Visible follow-up", reply_to=source)
        advanced("visible message advances cover freshness")
        self.cover(source, stands="Cabin is booked", waiting=WAIT)
        advanced("manual cover advances freshness")
        self.committed(self.edit(number, title="A clearer reader"))
        advanced("visible item edit advances freshness")
        self.assertEqual(before["cover"]["items"][0]["title"], "A clearer reader")
        piece = self.start(number)
        advanced("piece start advances freshness")
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"}, {"piece_id": piece}))
        advanced("committed lifecycle advances freshness")
        self.assertEqual(before["cover"]["items"][0]["state"], "Review")
        self.assertEqual(before["cover"]["waiting"], WAIT)

    def test_other_dossier_item_changes_leave_exact_source_position_unchanged(self):
        source = self.post("Report with its own dossier")
        other = self.post("Independent dossier in the same topic")
        before = self.fresh(source)
        number = self.file("Other work", other)
        self.assertEqual(self.fresh(source), before, "another dossier's item filing cannot move this exact projection")
        self.committed(self.edit(number, title="Other work revised"))
        self.assertEqual(self.fresh(source), before, "another dossier's item edit cannot move this exact projection")

    def test_split_advances_fence_when_newest_member_leaves(self):
        source = self.post("Original report")
        self.file("Original item", source)
        joined = self.post("Newer independent report")
        self.file("Other item", joined)
        self.committed(self.command("stack.join", {"into": source}, {"message_id": joined}, {"join_revision": 0}))
        before = self.fresh(source)
        self.committed(self.command("stack.join", {"into": None}, {"message_id": joined}, {"join_revision": 1}))
        after = self.fresh(source)
        self.assertGreater(after["cover_read_seq"], before["cover_read_seq"], "split advances despite fewer visible members")
        self.assertEqual(len(before["cover"]["items"]), 2)
        self.assertEqual(len(after["cover"]["items"]), 1)

    def test_destination_revocation_and_readmission_advance_redaction_fence(self):
        source = self.post("Public report")
        self.committed(self.command("workspace.create", {"id": "destination-757", "title": "Destination", "team": ["agent-b"]}))
        self.committed(self.command("pipeline.configure", {"enabled": True}, {"workspace_id": "destination-757"}, {"pipeline_revision": 0}))
        self.committed(self.command("pipeline.item_add", {"title": "Admitted item", "sources": [{"message_id": source}]}, {"workspace_id": "destination-757"}))
        before = self.fresh(source)
        self.assertEqual(before["cover"]["items"][0]["title"], "Admitted item")
        for present in (False, True):
            revision = self.store.view("owner", "workspace", {"workspace_id": "destination-757"})["workspace"]["version"]
            self.committed(self.command("workspace.member_set", {"actor_id": "agent-b", "present": present}, {"workspace_id": "destination-757"}, {"workspace_revision": revision}))
            after = self.fresh(source)
            self.assertGreater(after["cover_read_seq"], before["cover_read_seq"], "access change advances even when cover rows disappear")
            self.assertEqual(after["cover"] is not None, present)
            before = after


class SourceRowsCase(Fixture):
    def rows(self, message, actor="owner"):
        return (self.shown(message, actor)["cover"] or {}).get("items", [])

    def test_filing_derives_real_item_row_preserving_wait(self):
        source = self.post("File a clearer reader")
        self.cover(source, waiting=WAIT)
        number = self.file("A clearer reader", source)
        self.assertEqual(self.shown(source)["cover"]["waiting"], WAIT)
        rows = self.rows(source)
        self.assertEqual(len(rows), 1, "filing automatically projects one actual item row")
        self.assertEqual((rows[0]["workspace_id"], rows[0]["number"], rows[0]["title"], rows[0]["state"]),
                         ("w1", number, "A clearer reader", "Now"))
        self.assertEqual(rows[0]["sources"], [source])
        self.assertIsNone(rows[0]["piece_id"])

    def test_real_stage_change_derives_review_preserving_manual_fields(self):
        source = self.post("File a faster feed")
        self.cover(source, stands="Cabin is booked", waiting=WAIT,
                   payload={"text": "Cabin decision", "message_id": source})
        manual = self.shown(source)["cover"]
        number = self.file("A faster feed", source)
        piece = self.start(number)
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"}, {"piece_id": piece}))
        self.assertEqual(self.item(number)["stage"]["name"], "Review")
        cover = self.shown(source)["cover"]
        for key in ("stands", "waiting", "payload", "by", "at_ms"):
            self.assertEqual(cover[key], manual[key])
        self.assertEqual([row["state"] for row in self.rows(source)], ["Review"], "cover follows the committed stage")


class ContractControls(Fixture):
    def test_same_source_can_hold_two_independent_stages_beside_manual_payload(self):
        root = self.post("Two independent improvements")
        answer = self.post("The agreed cabin decision", reply_to=root)
        self.cover(root, stands="Cabin is booked", waiting=WAIT,
                   payload={"text": "Cabin decision", "message_id": answer,
                            "link": "https://example.test/cabin", "kind": "decision"})
        before = self.shown(root)
        first = self.file("Make the reader clearer", root)
        second = self.file("Speed up the feed", root)
        self.assertNotEqual(first, second)
        self.assertEqual(self.sql("SELECT number,message_id FROM pipeline_item_sources ORDER BY number"),
                         [(first, root), (second, root)], "two actual items retain the same source")
        self.start(first)
        self.topic("t2")
        self.start(second, topic="t2", stage="review")
        self.assertEqual([self.item(n)["stage"]["name"] for n in (first, second)], ["Build", "Review"])
        after = self.shown(root)
        for key in before["cover"]:
            self.assertEqual(after["cover"][key], before["cover"][key], "manual fields are unchanged")
        self.assertEqual([row["state"] for row in after["cover"]["items"]], ["Build", "Review"])

    def test_joined_sources_share_one_cover_and_all_actual_sources_remain(self):
        root = self.post("First report")
        joined = self.post("Second report")
        unrelated = self.post("Third report in another dossier")
        self.cover(root, stands="Keep the existing summary", waiting=WAIT)
        self.committed(self.command("stack.join", {"into": root}, {"message_id": joined},
                                   {"join_revision": 0}))
        self.assertEqual(self.shown(joined)["root_id"], root, "joined source uses the actual root")
        self.assertEqual(self.shown(joined)["cover"], self.shown(root)["cover"])
        item = self.file("One item, three actual messages", root, joined, unrelated)
        self.assertEqual(self.sql("SELECT message_id FROM pipeline_item_sources WHERE number=? ORDER BY position", (item,)),
                         [(root,), (joined,), (unrelated,)], "every actual message source is retained")
        another = self.file("Another item from the joined message", joined)
        self.assertEqual(self.item(another)["sources"]["shown"][0]["message_id"], joined)
        self.assertEqual(self.shown(joined)["root_id"], root)

    def test_partial_cover_write_keeps_wait_default_and_existing_payload(self):
        source = self.post("A report")
        self.cover(source, waiting=WAIT, payload={"text": "Existing answer", "message_id": source})
        before = self.shown(source)["cover"]
        self.cover(source, stands="A new manual summary")
        after = self.shown(source)["cover"]
        self.assertEqual(after["waiting"], WAIT, "wait and its named default survive a partial cover write")
        self.assertEqual(after["payload"], before["payload"], "unrelated manual payload survives")

    def test_source_readers_need_not_read_destination_item(self):
        source = self.post("A source shared with the original team")
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Private destination", "team": []}))
        self.committed(self.command("pipeline.configure", {"enabled": True}, {"workspace_id": "w2"}, {"pipeline_revision": 0}))
        number = self.committed(self.command("pipeline.item_add", {
            "title": "Confidential destination title", "sources": [{"message_id": source}]},
            {"workspace_id": "w2"}))["number"]
        self.shown(source, actor="agent-a")
        refused = self.store.view("agent-a", "pipeline_item", {"workspace_id": "w2", "number": number})
        self.assertEqual(refused.get("error", {}).get("code"), "FORBIDDEN", "source access grants no destination access")

    def test_filing_has_real_item_identity_before_any_work_topic_is_assigned(self):
        source = self.post("File this for later")
        number = self.file("A filed item", source)
        item = self.item(number)
        self.assertEqual(item["number"], number)
        self.assertIsNone(item["piece"])
        self.assertIsNone(item["stage"])
        self.assertEqual(item["pieces"], [])
        self.assertEqual(self.sql("SELECT id FROM pipeline_pieces"), [])


class IntegrationCase(Fixture):
    rows = SourceRowsCase.rows
    def enter(self, piece, stage, **args):
        return self.committed(self.command("pipeline.stage_enter", dict(stage_id=stage, left_outcome="passed", **args), {"piece_id": piece}))

    def state(self, source):
        return self.rows(source)[0]["state"]

    def test_joined_multiple_sources_deduplicate_items_keep_identities_and_split(self):
        root, joined, other = [self.post(s) for s in ("First source", "Joined source", "Separate source")]
        first = self.file("Same title", root, joined, other)
        second = self.file("Same title", joined)
        self.committed(self.command("stack.join", {"into": root}, {"message_id": joined}, {"join_revision": 0}))
        rows = self.rows(root)
        self.assertEqual([row["number"] for row in rows], [first, second])
        self.assertEqual(rows[0]["sources"], [root, joined], "joined cover retains all actual identities")
        self.assertEqual(rows[1]["sources"], [joined])
        self.assertEqual(self.rows(other)[0]["sources"], [other])
        self.assertEqual(self.rows(joined), rows)
        self.committed(self.command("stack.join", {"into": None}, {"message_id": joined}, {"join_revision": 1}))
        self.assertEqual([r["number"] for r in self.rows(root)], [first])
        self.assertEqual([r["number"] for r in self.rows(joined)], [first, second])
        # A source added later joins the readback immediately, no post or cover act.
        later = self.post("Later actual source")
        self.committed(self.command("pipeline.source_add", {"sources": [{"message_id": later}]}, {"workspace_id": "w1", "number": second}))
        self.assertEqual(self.rows(later)[0]["number"], second)
        self.assertIsNone(self.shown(root)["cover"]["by"], "generated rows invent no attributed writer")
        self.assertEqual(self.sql("SELECT count(*) FROM message_acts WHERE kind='cover'"), [(0,)])

    def test_core_privacy_on_every_projection_and_access_revocation(self):
        import json
        source = self.post("Public source")
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Private destination", "team": ["agent-a"]}))
        self.committed(self.command("pipeline.configure", {"enabled": True}, {"workspace_id": "w2"}, {"pipeline_revision": 0}))
        self.committed(self.command("pipeline.item_add", {"title": "Secret destination title", "sources": [{"message_id": source}]}, {"workspace_id": "w2"}))
        self.assertEqual(self.rows(source, "agent-a")[0]["title"], "Secret destination title")
        # Revoke destination membership, while source membership stays intact.
        rev = self.store.view("owner", "workspace", {"workspace_id": "w2"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "agent-a", "present": False}, {"workspace_id": "w2"}, {"workspace_revision": rev}))
        self.assertEqual(self.rows(source, "agent-a"), [], "Core removes unreadable item fields before handing out a cover")
        for view, args in (("dossier_cover", {"message_id": source}),
                           ("topic_messages", {"topic_id": "t1"}),
                           ("message_acts", {"topic_id": "t1"}),
                           ("stack_positions", {"topic_id": "t1", "message_ids": [source]})):
            result = self.store.view("agent-a", view, args)
            self.assertNotIn("error", result)
            self.assertNotIn("Secret destination title", json.dumps(result), view)
            self.assertNotIn('"workspace_id": "w2"', json.dumps(result), view)
        self.assertEqual(len(self.rows(source)), 1, "owner still reads actual destination")

    def test_configured_rounds_renames_build_preview_review_wait(self):
        source = self.post("Status source")
        self.stages({"stage_id": "build", "name": "Build", "rounds": "together"},
                    {"stage_id": "preview", "name": "Preview"},
                    {"stage_id": "review", "name": "Review", "rounds": "split"},
                    {"stage_id": "wait", "name": "Wait"})
        number = self.file("An improvement", source)
        piece = self.start(number)
        self.assertEqual(self.state(source), "Build, round 1")
        self.enter(piece, "build", round=2)
        self.assertEqual(self.state(source), "Build, round 2")
        self.enter(piece, "preview")
        self.assertEqual(self.state(source), "Preview")
        self.enter(piece, "review", round=2)
        self.assertEqual(self.state(source), "Review, round 2")
        self.stages({"stage_id": "build", "name": "Making"}, {"stage_id": "preview", "name": "Try it"},
                    {"stage_id": "review", "name": "Read together", "rounds": "split"}, {"stage_id": "wait", "name": "Wait"})
        self.assertEqual(self.state(source), "Read together, round 2")
        self.enter(piece, "wait")
        self.assertEqual(self.state(source), "Wait")

    def test_set_aside_drop_undo_and_placements_are_not_open_stages(self):
        source = self.post("Placement source")
        number = self.file("An improvement", source)
        self.start(number)
        aside = self.committed(self.move(number, section="later", note="Other work first"))
        self.assertEqual(self.state(source), "Later · set aside")
        self.committed(self.move(number, undo_of=aside["event"]))
        self.assertEqual(self.state(source), "Now · set aside", "Undo never restarts the old piece")
        piece = self.start(number)
        self.assertEqual(self.state(source), "Build")
        drop = self.committed(self.move(number, section="dropped", underway_confirmed=True))
        self.assertEqual(self.state(source), "Dropped")
        self.committed(self.move(number, undo_of=drop["event"]))
        self.assertEqual(self.state(source), "Now")
        self.committed(self.move(number, section="candidates", candidate_group="Next year"))
        self.assertEqual(self.state(source), "Candidates · Next year")
        self.committed(self.move(number, section="next"))
        self.assertEqual(self.state(source), "Next")

    def test_nonrelease_done_and_actual_release_live_including_no_piece(self):
        source = self.post("Finish source")
        number = self.file("An improvement", source)
        piece = self.start(number)
        self.committed(self.command("pipeline.piece_finish", {}, {"piece_id": piece}))
        self.assertEqual(self.state(source), "Done", "non-release completion is not Live")
        self.committed(self.on(ships_in_releases=True))
        second_source = self.post("No work topic yet")
        second = self.file("Never started", second_source)
        record = {"release": 1, "commit": "4" * 40, "deployed_at": "2026-11-06T05:28:35-08:00", "items": [number, second], "source": "backfill"}
        self.assertTrue(self.store.record_release(record)["recorded"])
        before = self.records()
        self.assertFalse(self.store.record_release(record)["recorded"])
        self.assertEqual(self.records(), before, "release replay has no second generated effect")
        self.assertEqual(self.state(source), "Live · release 1")
        self.assertEqual(self.state(second_source), "Live · release 1")
        self.assertIsNone(self.rows(second_source)[0]["piece_id"])

    def test_combine_release_stages_and_record_overtaking_drop(self):
        self.committed(self.on(ships_in_releases=True))
        self.stages({"stage_id": "build", "name": "Build"}, {"stage_id": "wait", "name": "Wait"},
                    {"stage_id": "checks", "name": "Check candidate", "scope": "release"},
                    {"stage_id": "deploy", "name": "Deploy", "scope": "release"})
        source = self.post("Release source")
        number = self.file("Ships together", source)
        piece = self.start(number, stage="wait")
        release = self.committed(self.command("pipeline.combine", {"piece_ids": [piece], "topic_id": "t1"}, {"workspace_id": "w1"}))["piece_id"]
        self.assertEqual((self.state(source), self.rows(source)[0]["piece_id"]), ("Check candidate", release))
        self.enter(release, "deploy")
        self.assertEqual(self.state(source), "Deploy", "deployment stage is not a Live record")
        self.committed(self.move(number, section="dropped", underway_confirmed=True))
        self.assertEqual(self.state(source), "Dropped")
        self.store.record_release({"release": 1, "commit": "5" * 40, "deployed_at": "2026-11-06T05:28:35-08:00", "items": [number], "source": "backfill"})
        self.assertEqual(self.state(source), "Live · release 1", "actual record overtakes the drop")

    def test_filing_replay_refusal_and_failure_are_atomic(self):
        import sqlite3
        source = self.post("Retry source")
        args = {"title": "File exactly once", "sources": [{"message_id": source}]}
        first = self.command("pipeline.item_add", args, {"workspace_id": "w1"}, op="file-once")
        self.committed(first)
        before = self.records()
        self.assertEqual(self.command("pipeline.item_add", args, {"workspace_id": "w1"}, op="file-once"), first)
        self.assertEqual(self.records(), before)
        self.assertEqual(len(self.rows(source)), 1)
        self.assertEqual(self.records(), before, "cover reads write no records")
        self.rejected(self.command("pipeline.item_add", {"title": "Refused", "sources": [{"message_id": source}]}, {"workspace_id": "w1"}, actor="outsider"), "FORBIDDEN")
        self.assertEqual(len(self.rows(source)), 1)
        # Actual late-transaction failure after item/source/event writes: all
        # roll back, including opaque source refresh intent.
        with sqlite3.connect(str(self.path)) as db:
            db.execute("CREATE TRIGGER fail_cover_intent BEFORE INSERT ON changes WHEN NEW.resource_kind='source_cover' BEGIN SELECT RAISE(ABORT,'fixture intent failure'); END")
        refused = self.command("pipeline.item_add", {"title": "Must roll back", "sources": [{"message_id": source}]}, {"workspace_id": "w1"}, op="retry-failure")
        self.rejected(refused, "INTERNAL_ERROR")
        self.assertFalse(refused["recorded"])
        self.assertEqual(self.sql("SELECT title FROM pipeline_items"), [("File exactly once",)])
        self.assertEqual(self.sql("SELECT count(*) FROM operations WHERE id='retry-failure'"), [(0,)])
        with sqlite3.connect(str(self.path)) as db:
            db.execute("DROP TRIGGER fail_cover_intent")
        self.committed(self.command("pipeline.item_add", {"title": "Must roll back", "sources": [{"message_id": source}]}, {"workspace_id": "w1"}, op="retry-failure"))
        self.assertEqual(len(self.rows(source)), 2)

    def test_invalidation_is_source_scoped_and_attributed_acts_untouched(self):
        source = self.post("Changed source")
        before = self.sql("SELECT * FROM message_acts")
        scope = {"kind": "actor", "id": "agent-a"}
        checkpoint = self.store.view("agent-a", "changes", {"scope": scope})["checkpoint"]
        number = self.file("Improvement", source)
        answer = self.store.view("agent-a", "changes", {"scope": scope, "cursor": checkpoint})
        keys = [key for key in answer["items"] if key["resource_kind"] == "source_cover"]
        self.assertEqual([(key["resource_id"], key["version"]) for key in keys], [("t1", 1)], "source refresh intent commits with filing")
        self.assertEqual(self.sql("SELECT * FROM message_acts"), before)
        position = self.store.view("agent-a", "stack_positions", {"topic_id": "t1", "message_ids": [source]})["items"][0]["stack_position"]
        self.assertEqual(position["cover"]["items"][0]["number"], number)
        self.assertIn("cover_read_seq", position)

    def test_read_cost_is_independent_of_unrelated_items_and_releases(self):
        import sqlite3
        from aim_next.source_item_covers import project
        from aim_next.store import _connect
        source = self.post("Relevant source")
        self.file("Relevant item", source)
        def cost():
            db, _ = _connect(self.path)
            steps = [0]
            def tick():
                steps[0] += 1
                return 0
            db.set_progress_handler(tick, 1)
            try:
                rows = project(db, "owner", source, None)["items"]
                self.assertEqual(len(rows), 1)
                return steps[0]
            finally:
                db.close()
        self.committed(self.on(ships_in_releases=True))
        before = cost()
        # Isolated fixture history, deliberately unrelated to the loaded cover.
        with sqlite3.connect(str(self.path)) as db:
            for n in range(2, 502):
                db.execute("INSERT INTO pipeline_items VALUES ('w1',?,?,'',NULL,NULL,'','later','',?,'[]','',NULL,1)", (n, "Unrelated", n))
                db.execute("INSERT INTO pipeline_item_sources VALUES ('w1',?,1,NULL,NULL,'unrelated','owner',1)", (n,))
        for n in range(1, 31):
            self.store.record_release({"release": n, "commit": "%040x" % n, "deployed_at": "2026-11-06T05:28:35-08:00", "items": [1000+n], "source": "backfill"})
        after = cost()
        print("757 read-cost VM instructions: before=%d after=%d; 500 unrelated items + 30 releases" % (before, after))
        self.assertLessEqual(after, before + 50, "unrelated 500-item growth adds at most 50 SQLite VM instructions")
        with sqlite3.connect(str(self.path)) as db:
            plan = db.execute("EXPLAIN QUERY PLAN SELECT * FROM pipeline_item_sources INDEXED BY source_cover_items WHERE message_id=?", (source,)).fetchall()
        self.assertTrue(any("SEARCH" in row[3] and "source_cover_items" in row[3] for row in plan), "reverse source lookup must seek its index")

    def test_index_migration_backfills_existing_release_links_and_reverses(self):
        from aim_next.migrations import SOURCE_COVER_SCHEMA, STEPS, migrate
        before, after = next(step[:2] for step in STEPS if step[2] is SOURCE_COVER_SCHEMA)
        record = {"release": 1, "commit": "6" * 40, "deployed_at": "2026-11-06T05:28:35-08:00", "items": [777], "source": "backfill"}
        self.store.record_release(record)
        untimed_operation_fixture(self.path)
        self.assertTrue(migrate(self.path, "test-instance", target=before, binding=self.binding)["migrated"])
        self.assertEqual(self.sql("SELECT name FROM sqlite_master WHERE name='source_cover_releases'"), [])
        self.assertTrue(migrate(self.path, "test-instance", target=after, binding=self.binding)["migrated"])
        self.assertEqual(self.sql("SELECT item,release FROM source_cover_releases"), [(777, 1)])
        self.assertFalse(migrate(self.path, "test-instance", target=after, binding=self.binding)["migrated"])

    def test_private_source_membership_and_same_number_in_different_outcomes(self):
        source = self.post("Shared dossier")
        hidden = self.post("Owner's private source", actor="owner", whisper=True, addressees=["agent-a"], reply_to=source)
        number = self.file("Private source work", hidden)
        self.assertEqual(self.rows(source, "agent-a")[0]["sources"], [hidden])
        self.assertEqual(self.rows(source, "agent-b"), [], "unreadable source cannot contribute a generated item row")
        self.committed(self.command("workspace.create", {"id": "w0", "title": "Other outcome", "team": ["agent-a"]}))
        self.committed(self.command("pipeline.configure", {"enabled": True}, {"workspace_id": "w0"}, {"pipeline_revision": 0}))
        other = self.committed(self.command("pipeline.item_add", {"title": "Same number", "sources": [{"message_id": source}]}, {"workspace_id": "w0"}))["number"]
        self.assertEqual(other, number)
        self.assertEqual([(r["workspace_id"], r["number"]) for r in self.rows(source)], [("w0", 1), ("w1", 1)], "default ordering keeps actual outcome identities even when numbers coincide")
        self.assertEqual([(r["workspace_id"], r["number"]) for r in self.rows(source, "agent-b")], [])

    def test_release_record_failure_rolls_back_record_relation_intent_then_retries(self):
        import sqlite3
        self.committed(self.on(ships_in_releases=True))
        source = self.post("Release with no work piece")
        number = self.file("One actual record", source)
        record = {"release": 1, "commit": "7" * 40, "deployed_at": "2026-11-06T05:28:35-08:00", "items": [number], "source": "backfill"}
        with sqlite3.connect(str(self.path)) as db:
            db.execute("CREATE TRIGGER fail_release_intent BEFORE INSERT ON changes WHEN NEW.resource_kind='source_cover' BEGIN SELECT RAISE(ABORT,'fixture release intent failure'); END")
        before = self.records()
        from aim_next.contract import StoreError
        with self.assertRaises(StoreError):
            self.store.record_release(record)
        self.assertEqual(self.records(), before, "release, normalized relationship and refresh intent roll back together")
        self.assertEqual(self.state(source), "Now")
        with sqlite3.connect(str(self.path)) as db:
            db.execute("DROP TRIGGER fail_release_intent")
        self.assertTrue(self.store.record_release(record)["recorded"])
        self.assertEqual(self.sql("SELECT item,release FROM source_cover_releases"), [(number, 1)])
        self.assertEqual(self.state(source), "Live · release 1")
