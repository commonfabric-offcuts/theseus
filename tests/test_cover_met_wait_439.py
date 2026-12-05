from __future__ import annotations

from test_source_item_covers import Fixture as SourceCoverFixture


class MetWaitCase(SourceCoverFixture):
    def write_wait(self, source, words, default="Keep the current plan"):
        self.cover(source, waiting=[{"text": words, "default": default}])

    def position(self, source, actor="agent-b"):
        positions = self.store.view(actor, "stack_positions", {"topic_id": "t1", "message_ids": [source]})
        return positions["items"][0]["stack_position"]

    def actual_release(self, *numbers):
        record = {"release": 1, "commit": "4" * 40, "deployed_at": "2026-11-06T05:28:35-08:00",
                  "items": list(numbers), "source": "backfill"}
        self.assertTrue(self.store.record_release(record)["recorded"])

    def test_real_done_marks_wait_and_refreshes_open_positions_without_writing_a_cover_act(self):
        source = self.post("Wait for the next pilot")
        number = self.file("Prepare the pilot", source)
        words = f"Waits on item:{number} before opening the pilot."
        self.write_wait(source, words)
        self.stages({"stage_id": "build", "name": "Done"})
        piece = self.start(number)
        before = self.position(source)
        wait = before["cover"]["waiting"][0]
        self.assertEqual(before["cover"]["items"][0]["state"], "Done")
        self.assertNotIn("met", wait, "a stage name is display text")
        scope = {"kind": "actor", "id": "agent-b"}
        checkpoint = self.store.view("agent-b", "changes", {"scope": scope})["checkpoint"]
        stored = self.sql("SELECT * FROM message_acts WHERE message_id=?", (source,))

        self.committed(self.command("pipeline.piece_finish", {}, {"piece_id": piece}))
        changes = self.store.view("agent-b", "changes", {"scope": scope, "cursor": checkpoint})
        self.assertIn("t1", [item["resource_id"] for item in changes["items"]
                             if item["resource_kind"] == "source_cover"])
        refreshed = self.position(source)
        self.assertGreater(refreshed["cover_read_seq"], before["cover_read_seq"])
        expected = [dict(wait, met=True)]
        self.assertEqual(refreshed["cover"]["waiting"], expected)
        self.assertEqual(self.shown(source, "agent-b")["cover"]["waiting"], expected)
        self.assertEqual(self.position(source), refreshed, "a second read makes no change")
        self.assertEqual(refreshed["cover_revision"], before["cover_revision"])
        self.assertEqual(self.sql("SELECT * FROM message_acts WHERE message_id=?", (source,)), stored)

    def test_live_marks_only_one_valid_reference_to_a_linked_item(self):
        self.committed(self.on(ships_in_releases=True))
        source = self.post("Wait for a deployed improvement")
        linked = self.file("Deployed improvement", source)
        elsewhere = self.post("Independent deployed improvement")
        unlinked = self.file("Not this dossier's item", elsewhere)
        self.actual_release(linked, unlinked)
        words = f"Waits on (item:{linked})."
        self.write_wait(source, words)
        cover = self.shown(source)["cover"]
        self.assertEqual(cover["items"][0]["state"], "Live · release 1")
        self.assertEqual(cover["waiting"], [{"text": words, "default": "Keep the current plan", "met": True}])

        for unsupported in (
            f"Waits on item:{unlinked}.",
            f"Waits on #{linked}.",
            f"Waits on item:0{linked}.",
            f"Waits on item:{linked}.5.",
            f"Waits on subitem:{linked}.",
            f"Waits on https://example.test/item:{linked}.",
            f"Waits on https://example.test/lookup?key=item:{linked} to resolve.",
            f"Wait for the post marked blocked-item:{linked} to arrive.",
            f"Waits until item:{linked}-2 has shipped.",
            f"Fix the `verify item:{linked} dry-run` example.",
            rf"Fix the \\`verify item:{linked} dry-run` example.",
            f"Waits on item:{linked}`dry-run`.",

            f"Fix the ``verify `literal` item:{linked} dry-run`` example.",
            f"Waits on item:{linked} or item:{unlinked}.",
            f"Waits on item:{linked} and then item:{linked}.",
            f"Waits on item:{linked} and **item:{unlinked}**.",
            f"Waits on item:{linked} and __item:{unlinked}__.",
            f"Waits on item:{linked},item:{unlinked}.",
            f"Waits on item:{linked} and item:{unlinked},item:{unlinked}.",
            f"Waits on blocked–item:{linked}.",
            f"Waits on item:{unlinked}—and on item:{linked}.",
            f"Wait for [status](<https://example.test/lookup?key=x item:{linked} y>) to resolve.",
            "Waits on a person.",
        ):
            with self.subTest(words=unsupported):
                default = f"If needed, use item:{linked}."
                self.write_wait(source, unsupported, default)
                self.assertEqual(self.shown(source)["cover"]["waiting"],
                                 [{"text": unsupported, "default": default}])

        words = (f"Waits on item:{linked} after checking the URL https://example.test/?key=item:{unlinked} "
                 f"and the command `verify item:{unlinked} dry-run`.")
        self.write_wait(source, words)
        self.assertTrue(self.shown(source)["cover"]["waiting"][0]["met"])
        self.write_wait(source, rf"The literal \`` note still waits on item:{linked}.")
        self.assertTrue(self.shown(source)["cover"]["waiting"][0]["met"])
        for words in (f"Waits on **item:{linked}** before launching.",
                      f"Waits on __item:{linked}__.",
                      f"Waits on item:{linked}: the pilot follows.",
                      f"Waits on item:{linked}…"):
            with self.subTest(words=words):
                self.write_wait(source, words)
                self.assertTrue(self.shown(source)["cover"]["waiting"][0]["met"])

    def test_bare_url_stops_at_quotes_and_ellipsis_before_a_second_wait_reference(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("Wait for two linked items")
        live = self.file("Already deployed", root)
        pending = self.file("Still pending", root)
        self.actual_release(live)

        for opening, closing in (("“", "”"), ("‘", "’"), ('"', '"'), ("'", "'"), ("", "…")):
            with self.subTest(opening=opening, closing=closing):
                quoted_url = opening + "https://example.test/status" + closing
                words = f"Waits on item:{live}. See {quoted_url}—item:{pending} must also finish."
                self.write_wait(root, words)
                cover = self.shown(root)["cover"]
                self.assertEqual([row["state"] for row in cover["items"]], ["Live · release 1", "Now"])
                self.assertNotIn("met", cover["waiting"][0])

                url_with_reference = opening + f"https://example.test/status?key=item:{pending}" + closing
                self.write_wait(root, f"Waits on item:{live}. See {url_with_reference}.")
                self.assertTrue(self.shown(root)["cover"]["waiting"][0]["met"])

                url_with_reference = opening + f"https://example.test/status?key=item:{live}" + closing
                self.write_wait(root, f"See {url_with_reference}.")
                self.assertNotIn("met", self.shown(root)["cover"]["waiting"][0])

    def test_quote_and_ellipsis_inside_authored_url_destinations_stay_literal(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("Wait alongside an authored link")
        live = self.file("Already deployed", root)
        pending = self.file("Still pending", root)
        self.actual_release(live)

        for address in (f"https://example.test/lookup?search='item:{live}'",
                        f"https://example.test/lookup?search=…item:{live}",
                        f"https://example.test/lookup/(detail)?search='item:{live}'"):
            with self.subTest(address=address):
                self.write_wait(root, f"See [status]({address}) to resolve this.")
                self.assertNotIn("met", self.shown(root)["cover"]["waiting"][0])

        address = f"https://example.test/lookup/(detail)?search='item:{pending}'"
        self.write_wait(root, f"See [status]({address})—item:{live} is the wait.")
        self.assertTrue(self.shown(root)["cover"]["waiting"][0]["met"])
        self.write_wait(root, f"Waits on item:{live}. See [status]({address})—item:{pending} must also finish.")
        self.assertNotIn("met", self.shown(root)["cover"]["waiting"][0])

    def test_only_real_markdown_labels_extend_url_masking_past_bare_stops(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("Wait alongside some brackets")
        live = self.file("Already deployed", root)
        pending = self.file("Still pending", root)
        self.actual_release(live)

        for label in ("[]", r"\[status]", r"[`status`\]", "`[status`]", "[[inner](https://example.test)]",
                      "[[inner](?topic=Landing)]", "[[inner](</tmp/file.md>)]"):
            with self.subTest(label=label):
                words = f"Waits on item:{live}. See {label}(https://example.test/status…item:{pending}) too."
                self.write_wait(root, words)
                self.assertNotIn("met", self.shown(root)["cover"]["waiting"][0])

        words = f"See [[inner](?cards=notes&card=guide)](https://example.test/status?key='item:{live}') to resolve."
        self.write_wait(root, words)
        self.assertNotIn("met", self.shown(root)["cover"]["waiting"][0])

        for label in ("[status]", "[nested [label]]", "[https://docs.example.test]", "[[inner](?unrecognized=yes)]"):
            with self.subTest(label=label):
                words = f"See {label}(https://example.test/status?key='item:{pending}')—item:{live} is the wait. Ignore the `check this` example."
                self.write_wait(root, words)
                self.assertTrue(self.shown(root)["cover"]["waiting"][0]["met"])

    def test_unreadable_destinations_and_duplicate_readable_numbers_are_not_met(self):
        source = self.post("Read the public wait")
        destination = "private-met-439"
        self.committed(self.command("workspace.create",
                                   {"id": destination, "title": "Private destination", "team": ["agent-a"]}))
        self.committed(self.command("pipeline.configure", {"enabled": True, "ships_in_releases": True},
                                   {"workspace_id": destination}, {"pipeline_revision": 0}))
        number = self.committed(self.command("pipeline.item_add",
                                            {"title": "Private linked item", "sources": [{"message_id": source}]},
                                            {"workspace_id": destination}))["number"]
        self.write_wait(source, f"Waits on item:{number}.")
        absent = self.shown(source, "agent-b")["cover"]
        self.actual_release(number)
        admitted = self.shown(source, "agent-a")["cover"]
        self.assertTrue(admitted["waiting"][0]["met"])
        self.assertEqual(self.shown(source, "agent-b")["cover"], absent)
        self.assertNotIn("items", absent)
        self.assertNotIn("met", absent["waiting"][0])

        self.assertEqual(self.file("Ambiguous number in a second workspace", source), number)
        duplicate = self.shown(source, "agent-a")["cover"]
        self.assertEqual(len(duplicate["items"]), 2)
        self.assertNotIn("met", duplicate["waiting"][0])

    def test_unreadable_source_cannot_mark_a_visible_wait_met(self):
        source = self.post("A visible wait")
        hidden = self.post("Private item source", whisper=True, addressees=["agent-a"], reply_to=source)
        number = self.file("Private-source work", hidden)
        piece = self.start(number)
        self.write_wait(source, f"Waits on item:{number}.")
        before = self.position(source)
        self.committed(self.command("pipeline.piece_finish", {}, {"piece_id": piece}))
        self.assertTrue(self.shown(source, "agent-a")["cover"]["waiting"][0]["met"])
        self.assertEqual(self.position(source), before)
