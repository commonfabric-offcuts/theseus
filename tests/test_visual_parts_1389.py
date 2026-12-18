from __future__ import annotations

from aim_next.visual_parts import parts_written
import test_dossier_covers
import test_topic_images


PARTS = ("payload-picture", "hero", "timeline", "chart", "status-table", "checks", "now-next")
TIMELINE = "| Time | Event |\n| --- | --- |\n| 09:00 | Checked |\n| Next | Publish |"
STATUS = "| Work | State |\n| --- | --- |\n| Reader | Ready |"
CHART = "## Cycle time {bars goal=300}\n\n| Page | Time |\n| --- | --- |\n| Reader | 217 ms |"
STEPS = "| Slot | Work |\n| --- | --- |\n| Now | Check |\n| Next | Publish |"


class VisualPartCase(test_dossier_covers.CoverCase):
    ready_picture = test_topic_images.TopicImagesCase.ready

    def usage(self, reader, writer=None):
        args = {"workspace_id": "w1"}
        if writer is not None:
            args["actor_id"] = writer
        return self.store.view(reader, "visual_parts", args)["usage"]["counts"]

    def test_registry_is_complete_in_order_and_independent_of_outcome_data(self):
        before = self.store.view("owner", "visual_parts", {})
        self.assertEqual(self.store.view("outsider", "visual_parts", {}), before)
        self.assertNotIn("usage", before)
        self.assertEqual(tuple(part["id"] for part in before["parts"]), PARTS)
        for part in before["parts"]:
            self.assertEqual(set(part), {"id", "title", "data_shape", "presentation", "when_to_use", "example"})
            self.assertTrue(all(isinstance(value, str) and value.strip() for value in part.values()))
            self.assertEqual(len(part["example"].splitlines()), 1, part)
            self.assertTrue(part["example"].startswith("aim-next cover ROOT "))
        self.assertEqual(tuple(self.usage("owner")), PARTS)
        for reader, args, code in (
            ("owner", {"actor_id": "agent-a"}, "INVALID_ARGUMENT"),
            ("outsider", {"workspace_id": "w1"}, "FORBIDDEN"),
            ("agent-b", {"workspace_id": "w1", "actor_id": "agent-a"}, "FORBIDDEN"),
        ):
            with self.subTest(reader=reader):
                self.assertEqual(self.store.view(reader, "visual_parts", args)["error"]["code"], code)

    def test_only_authored_parts_count_for_the_correct_writer_once_per_revision(self):
        root = self.post("Review the release")
        args = {"nature": "Tracking", "sections": {"why": "- [x] Sample\n- [ ] Confirm",
                "what": STATUS + "\n\n" + CHART, "when": TIMELINE, "how": STEPS, "log": STEPS}}
        envelope = self.envelope("stack.cover", {"message_id": root}, args, {"cover_revision": 0})
        self.committed(self.store.command("agent-a", envelope))
        self.committed(self.store.command("agent-a", envelope))
        first = dict.fromkeys(PARTS, 1)
        first.update({"payload-picture": 0, "hero": 0})
        self.assertEqual(self.usage("owner", "agent-a"), first)
        self.assertEqual(self.usage("agent-b"), dict.fromkeys(PARTS, 0))

        self.committed(self.cover(root, {"note": "Just a note"}, revision=1))
        self.committed(self.cover(root, {"sections": {"why": None}}, revision=2))
        self.rejected(self.cover(root, {"sections": {"how": STEPS}}, revision=2), "REVISION_CONFLICT")
        self.committed(self.cover(root, {"sections": {"how": STEPS}}, revision=3, actor="agent-b"))
        self.assertEqual(self.usage("agent-a"), first)
        self.assertEqual(self.usage("owner", "agent-b"), dict.fromkeys(PARTS, 0) | {"now-next": 1})

    def test_picture_usage_requires_a_projected_picture_and_ignores_automatic_acceptance(self):
        self.ready_picture("map-photo", "one.png", actor="agent-a")
        root, plain, _ = self.dossier()
        self.committed(self.cover(root, {"payload": self.payload(plain)}))
        self.assertEqual(self.usage("agent-a")["payload-picture"], 0)
        image = self.post("The map is ready.", actor="agent-a", reply_to=root, attachments=[{"id": "map-photo"}])
        self.committed(self.cover(root, {"payload": self.payload(image)}, revision=1))
        self.committed(self.thumb(image))
        self.assertEqual(self.usage("agent-a")["payload-picture"], 1)
        self.assertEqual(self.usage("owner")["payload-picture"], 0)

    def test_cli_counts_the_hero_and_deduplicates_a_second_upload_until_the_hero_is_hidden(self):
        self.ready_picture("hero-picture", "one.png")
        self.ready_picture("payload-picture", "one.png")
        root = self.post("Show the map")
        hero = self.post("Cover picture", reply_to=root, attachments=[{"id": "hero-picture"}])
        payload = self.post("Delivered map", reply_to=root, attachments=[{"id": "payload-picture"}])
        code, _, error = self.run_cli("cover", root, "--nature", "Build", "--hero-from", hero,
                                      "--payload", "Completed map", "--from", payload)
        self.assertEqual(code, 0, error)
        cover = self.shown(root)
        self.assertNotEqual(cover["hero"]["image"]["id"], cover["payload"]["image"]["id"])
        self.assertEqual(cover["hero"]["image"]["sha256"], cover["payload"]["image"]["sha256"])
        self.assertEqual(self.usage("agent-a"), dict.fromkeys(PARTS, 0) | {"hero": 1})

        self.committed(self.command("message.edit_open", {"holder": "desk"}, target={"message_id": hero}))
        receipt = self.committed(self.cover(root, {"payload": self.payload(payload, text="Revised map")}, revision=1))
        self.assertNotIn("hero", receipt["cover"])
        self.assertEqual(receipt["cover"]["payload"]["image"]["id"], "payload-picture")
        self.assertEqual(self.usage("agent-a"), dict.fromkeys(PARTS, 0) | {"hero": 1, "payload-picture": 1})

    def test_a_rough_first_cover_counts_the_parts_it_writes(self):
        root = self.post("Start the verification")
        reply = self.post("I will check it.", actor="agent-a", reply_to=root)
        self.committed(self.command("stack.birth", {"reply_id": reply, "nature": "Build", "stands": "- [ ] Check"},
                                    target={"message_id": root}, expected={"name_revision": 0, "cover_revision": 0},
                                    actor="agent-a"))
        self.assertEqual(self.usage("agent-a")["checks"], 1)

    def test_whisper_and_quoted_or_fenced_examples_do_not_add_usage(self):
        whisper = self.post("Private fixture", whisper=True, addressees=["agent-a"])
        self.committed(self.cover(whisper, {"sections": {"when": TIMELINE, "how": STEPS}}))
        quoted = "\n".join("> " + line for line in STATUS.splitlines())
        public = self.post("Public fixture")
        self.committed(self.cover(public, {"sections": {"what": quoted, "when": "```\n" + TIMELINE + "\n```"}}))
        self.assertEqual(self.usage("owner", "agent-a"), dict.fromkeys(PARTS, 0))

    def test_step_edits_attribute_only_the_strip_to_the_writer(self):
        root = self.post("Check the release")
        how = "## Verify\n\n- [ ] Check\n\n## Progress\n\n" + STEPS
        self.committed(self.cover(root, {"sections": {"how": how}}))
        for invalid in (None, {}, {"other": "Write"}, {"next": 5}, {"now": " "}):
            self.rejected(self.cover(root, {"steps": invalid}, revision=1, actor="agent-b"), "INVALID_ARGUMENT")
        code, output, error = self.run_cli("cover", root, "--now", "Compare", actor="agent-b")
        self.assertEqual(code, 0, error)
        self.assertNotIn("untouched sections: How", output)
        self.committed(self.command("cover_trial.set", {"enabled": True},
                                    target={"workspace_id": "w1", "actor_id": "agent-b"}))
        self.post("Review started.", actor="agent-b", reply_to=root, cover_check={
            "root_id": root, "cover_revision": 2, "update": {"now": "Review"},
        })
        current = self.store.view("owner", "dossier_cover", {"message_id": root})
        self.assertEqual(current["cover_revision"], 3)
        sections = {row["key"]: row["text"] for row in current["cover"]["sections"]}
        self.assertEqual(sections["how"], how.replace("| Now | Check |", "| Now | Review |"))
        self.assertEqual(self.usage("owner", "agent-b"), dict.fromkeys(PARTS, 0) | {"now-next": 2})
        self.assertEqual(self.usage("agent-a"), dict.fromkeys(PARTS, 0) | {"checks": 1, "now-next": 1})
        self.committed(self.cover(root, {"sections": {"how": how}, "steps": {"now": "Verify"}},
                                  revision=3, actor="agent-b"))
        self.assertEqual(self.usage("agent-b"), dict.fromkeys(PARTS, 0) | {"checks": 1, "now-next": 3})

    def test_step_edits_only_count_the_edited_table_if_it_renders_as_a_strip(self):
        chart = "## Values {bars}\n\n| Slot | Value |\n| --- | --- |\n| Now | 1 |"
        ragged = "## Other\n\n| Slot | Work | Evidence |\n| --- | --- | --- |\n| Next | Review |"
        for how in (chart, chart + "\n\n" + ragged, "```text\nUnclosed code"):
            with self.subTest(how=how):
                root = self.post("Edit a cover")
                self.committed(self.cover(root, {"sections": {"how": how}}))
                self.committed(self.cover(root, {"steps": {"now": "12"}}, revision=1, actor="agent-b"))
                self.assertEqual(self.usage("agent-b"), dict.fromkeys(PARTS, 0))
        root = self.post("Replace the table and write a step")
        self.committed(self.cover(root, {"sections": {"how": chart.replace("1 |", "Work |")},
                                        "steps": {"now": "12"}}, actor="agent-b"))
        self.assertEqual(self.usage("agent-b"), dict.fromkeys(PARTS, 0) | {"chart": 1})

    def test_hero_counts_once_when_the_payload_names_the_same_image(self):
        hero = {"id": "picture", "sha256": "same"}
        image = {"id": "picture", "sha256": "same"}
        self.assertEqual(parts_written({}, payload_image=image, hero_image=hero, hero_written=True), {"hero"})
        self.assertEqual(parts_written({}, payload_image=image, hero_image=hero), set())
        self.assertEqual(parts_written({}, payload_image={"id": "second", "sha256": "same"}, hero_image=hero), set())
        self.assertEqual(parts_written({}, payload_image=image, hero_written=True), {"payload-picture"})
        self.assertEqual(parts_written({}, payload_image={"id": "second"}, hero_image=hero, hero_written=True),
                         {"hero", "payload-picture"})

    def test_charts_keep_the_table_when_values_do_not_share_a_numeric_scale(self):
        self.assertEqual(parts_written({"what": CHART + "\n| Feed | 283 ms |"}), {"chart"})
        self.assertEqual(parts_written({"what": CHART + "\n| Feed | 2 s |"}), set())
        self.assertEqual(parts_written({"what": CHART.replace("| Time |", "| Time (s) |")}), set())
        self.assertEqual(parts_written({"what": CHART.replace("217 ms", "217oops")}), set())
        self.assertEqual(parts_written({"what": CHART.replace("goal=300}", "goal=300} {folded}")}), set())
        self.assertEqual(parts_written({"what": CHART.replace("goal=300}", "goal=300} ###")}), {"chart"})
        self.assertEqual(parts_written({"when": TIMELINE.replace("Time", "when")}), {"timeline"})

    def test_visible_cells_survive_ragged_rows_and_step_tracks_take_precedence(self):
        status = "| Work | State | Evidence |\n| --- | --- | --- |\n| Reader | Ready |"
        self.assertEqual(parts_written({"what": status}), {"status-table"})
        timeline = "| When | Event | Evidence |\n| --- | --- | --- |\n| 09:00 | Check |"
        self.assertEqual(parts_written({"when": timeline}), {"timeline"})
        track = "| When | Step | State |\n| --- | --- | --- |\n| 09:00 | Check | now |"
        self.assertEqual(parts_written({"when": track, "what": track}), set())
        steps = "| Slot | Task | Details |\n| --- | --- | --- |\n| Now | | Check |"
        self.assertEqual(parts_written({"how": steps}), {"now-next"})

    def test_timeline_usage_counts_an_event_after_a_blank_column(self):
        root = self.post("Publish the build")
        timeline = "| Time | Owner | Event |\n| --- | --- | --- |\n| 09:00 | | Build finished |\n| Next | | Publish |"
        self.committed(self.cover(root, {"sections": {"when": timeline}}, actor="agent-b"))
        self.assertEqual(self.usage("agent-b"), dict.fromkeys(PARTS, 0) | {"timeline": 1})
        untimed = "| When | Event |\n| --- | --- |\n| | Build finished |"
        self.committed(self.cover(root, {"sections": {"when": untimed}}, revision=1, actor="agent-b"))
        self.assertEqual(self.usage("agent-b")["timeline"], 2)
        self.assertEqual(self.usage("agent-a")["timeline"], 0)

    def test_complete_html_fences_mask_visual_usage_only_in_literal_stands(self):
        root = self.post("Show the map and checks")
        shapes = "## Checks\n\n- [x] Ready\n\n## Progress\n\n" + STEPS + "\n\n## Map\n\n"
        html = "```html\n<p>Map</p>\n```"
        self.committed(self.cover(root, {"stands": shapes + html}))
        self.assertEqual(self.usage("agent-a"), dict.fromkeys(PARTS, 0))
        self.assertEqual(parts_written({"stands": html + "\n\n" + shapes}), set())

        self.committed(self.cover(root, {"sections": {"how": shapes + html}}, revision=1))
        used = dict.fromkeys(PARTS, 0) | {"checks": 1, "now-next": 1}
        self.assertEqual(self.usage("agent-a"), used)

        for code in ("~~~~text\n" + html + "\n~~~~", html.removesuffix("\n```"),
                     "```theseus-chart\n{}\n```\n\n" + html):
            with self.subTest(code=code):
                self.assertEqual(parts_written({"stands": shapes + code}), {"checks", "now-next"})
