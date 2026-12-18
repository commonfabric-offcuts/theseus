from __future__ import annotations

from datetime import datetime, timedelta, timezone

from unittest.mock import patch

from reader_fixture import ReaderCase
from test_pipeline_steering import PipelineCase


class TeamAgentCardWaitsCase(ReaderCase):
    def post(self, body, actor="agent-a", topic="t1", **args):
        return self.committed(self.command("message.post", {"body": body, **args},
                                           target={"topic_id": topic}, actor=actor))["message_id"]

    def ask(self, text, *, actor="agent-a", recipient="owner", go_ahead=False, topic="t1"):
        options = [] if go_ahead else ["Tonight", "Tomorrow"]
        return self.post(text, actor=actor, topic=topic, intent="ask", addressees=[recipient], go_ahead=go_ahead,
                         ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                             {"actor_id": recipient, "text": text, "options": options,
                              "default": options[0] if options else None,
                              "reason": None if options else "This is a go-ahead."},
                         ]})

    def deliver_preview(self, text):
        root = self.post("A preview for review", actor="owner")
        preview = self.post(text, reply_to=root, reply_without_quote="The preview delivers the requested work.")
        return root, preview

    def team(self, actor="owner", **args):
        reply = self.store.view(actor, "workspace_team", {"workspace_id": "w1", **args})
        self.assertNotIn("error", reply, reply)
        return reply

    def test_outcome_counts_dossiers_and_can_open_the_oldest_wait_from_conversation(self):
        conversation = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]
        first = self.ask("Oldest outcome wait")
        cover = self.store.view("agent-a", "dossier_cover", {"message_id": first})
        self.post("A second ask in the same dossier", reply_to=first, intent="ask", addressees=["owner"],
                  reply_without_quote="The whole dossier is relevant.",
                  ask_wait={"root_id": first, "cover_revision": cover["cover_revision"], "questions": [
                      {"actor_id": "owner", "text": "Check this too?", "options": ["Tonight", "Tomorrow"],
                       "default": "Tonight", "reason": None},
                  ]})
        local = [self.ask(f"Conversation wait {index}", topic=conversation) for index in range(7)]
        waits = self.team(workspace_waits=True)["waiting_on_you"]["agent-a"]
        self.assertEqual(waits["count"], 8)
        self.assertEqual(waits["first"]["root_id"], first)
        self.assertEqual(self.team(topic_id="t1")["waiting_on_you"]["agent-a"]["count"], 1)

        args = {"workspace_id": "w1", "topic_id": conversation, "actor_id": "agent-a"}
        ordinary = self.store.view("owner", "workspace_team_agent_dossiers", args)["waiting"]
        self.assertEqual([row["root_id"] for row in ordinary["items"]], local[:6])
        focused = self.store.view("owner", "workspace_team_agent_dossiers", {**args, "focus_wait": first})["waiting"]
        self.assertEqual(focused["items"][0]["root_id"], first)
        self.assertEqual(focused["count"], 8)

        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("topic.update", {"archived": True}, {"topic_id": "t1"},
                                    {"topic_revision": version}))
        active = self.team(workspace_waits=True)["waiting_on_you"]["agent-a"]
        self.assertEqual(active["count"], 7)
        self.assertEqual(active["first"]["root_id"], local[0])

    def test_topic_grid_reads_one_wait_per_agent_and_advances_after_real_answers(self):
        self.participation("other-reader", True)
        first = self.ask("Which evening?")
        other = self.ask("Check the release?", actor="agent-b")
        second = self.ask("Go ahead with the release?", go_ahead=True)
        self.ask("Question for somebody else", recipient="other-reader")
        _, preview = self.deliver_preview("A preview")
        cover = self.store.view("agent-a", "dossier_cover", {"message_id": preview})
        self.committed(self.command("stack.cover",
                                    {"nature": "Build", "payload": {"text": "Review this preview", "kind": "preview", "message_id": preview},
                                     "waiting": [{"text": "Review this preview", "default": "Wait for feedback", "message_id": preview}]},
                                    target={"message_id": cover["root_id"]},
                                    expected={"cover_revision": cover["cover_revision"]}, actor="agent-a"))
        self.assertNotIn("waiting_on_you", self.team())

        def waits():
            return self.team(topic_id="t1")["waiting_on_you"]

        before = waits()
        self.assertEqual(before["agent-a"]["count"], 3)
        self.assertEqual(before["agent-a"]["first"]["ask_id"], first)
        self.assertEqual(before["agent-a"]["first"]["dossier_title"], "Which evening?")
        self.assertEqual(before["agent-a"]["first"]["options"], ["Tonight", "Tomorrow"])
        self.assertTrue(before["agent-a"]["first"]["can_choose"])
        self.assertEqual(before["agent-b"]["first"]["ask_id"], other)
        self.assertLess(before["agent-a"]["first"]["order"], before["agent-b"]["first"]["order"])

        self.committed(self.command("message.choose", {"ordinal": 0}, target={"message_id": first},
                                    expected={"message_revision": 1}))
        actual = waits()["agent-a"]
        self.assertEqual(actual["count"], 2)
        self.assertEqual(actual["first"]["ask_id"], second)
        self.assertTrue(actual["first"]["go_ahead"])
        self.assertEqual(actual["first"]["actor_id"], "owner")
        self.assertEqual(actual["first"]["answer_revision"], 0)

        self.committed(self.command("message.answer", {"answer": "yes"}, target={"message_id": second},
                                    expected={"answer_revision": 0, "message_revision": 1}))
        actual = waits()["agent-a"]
        self.assertEqual(actual["count"], 1)
        self.assertEqual(actual["first"]["kind"], "preview")
        self.assertEqual(actual["first"]["message_id"], preview)
        self.committed(self.command("message.thumb", {"thumbed": True}, target={"message_id": preview},
                                    expected={"thumb_revision": 0}))
        self.assertNotIn("agent-a", waits())
        self.assertEqual(waits()["agent-b"]["first"]["ask_id"], other)

    def test_a_topic_wait_uses_the_current_dossier_title_from_the_rail(self):
        root = self.ask("Which date works?")
        args = {"topic_id": "t1"}
        def titles():
            wait = self.team(**args)["waiting_on_you"]["agent-a"]["first"]
            rail = next(row for row in self.store.view("owner", "topic_open_dossiers", args)["items"]
                        if row["root_id"] == root)
            return wait["dossier_title"], rail["title"]

        self.assertEqual(titles(), ("Which date works?",) * 2)
        self.committed(self.command("stack.name", {"name": "Cabin dates"}, target={"message_id": root},
                                    expected={"name_revision": 0}))
        self.assertEqual(titles(), ("Cabin dates",) * 2)

    def test_archiving_a_dossier_quiets_the_payload_until_a_new_delivery_or_bring_back(self):
        root = self.post("Check the cabin dates", actor="owner")
        answer = self.post("The second weekend is clear", reply_to=root,
                           reply_without_quote="The root describes the work.")

        def write_payload(source, revision, kind):
            self.committed(self.command("stack.cover", {
                **({"nature": "Build"} if revision == 0 else {}),
                "payload": {"text": "For your acceptance", "kind": kind, "message_id": source},
                "waiting": [{"text": "Check the delivery", "default": "Wait for approval", "message_id": source}],
            }, target={"message_id": root}, expected={"cover_revision": revision}, actor="agent-a"))

        def check(count):
            fields = {"questions": 0, "to_accept": count}
            result = self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})
            self.assertEqual(result["counts"]["wait_counts"], fields)
            waits = self.team(workspace_waits=True).get("waiting_on_you", {})
            self.assertEqual(waits.get("agent-a", {}).get("count", 0), count)

        write_payload(answer, 0, "answer")
        check(1)
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (answer,))[0][0]

        def archive(through, revision):
            self.committed(self.command("stack.aside", {"through": through}, target={"message_id": root},
                                        expected={"aside_revision": revision}))

        archive(seq, 0)
        check(0)
        cover = self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]
        self.assertEqual((cover["payload"]["message_id"], cover["payload"]["done"]), (answer, None))
        archive(None, 1)
        check(1)
        archive(seq, 2)
        check(0)

        preview = self.post("A new preview", reply_to=root, reply_without_quote="New work on the same dates.")
        write_payload(preview, 1, "preview")
        check(1)
        self.committed(self.command("message.thumb", {"thumbed": True}, target={"message_id": preview},
                                    expected={"thumb_revision": 0}))
        check(0)

    def test_trashed_dossier_keeps_its_payload_and_quiets_only_its_readers_wait(self):
        root, preview = self.deliver_preview("A preview for acceptance")
        self.committed(self.command("stack.cover", {
            "nature": "Design",
            "payload": {"text": "Review the preview", "kind": "preview", "message_id": preview},
            "waiting": [{"text": "Review the preview", "default": "Wait", "message_id": preview}],
        }, target={"message_id": root}, expected={"cover_revision": 0}, actor="agent-a"))

        def counts():
            topics = self.store.view("owner", "workspace_topics", {"workspace_id": "w1"})["items"]
            topic = next(row for row in topics if row["id"] == "t1")
            agents = self.team(topic_id="t1").get("waiting_on_you", {})
            return topic["wait_counts"]["to_accept"], topic["cover_waiting"], agents.get("agent-a", {}).get("count", 0)

        def trash(trashed, revision, actor="owner"):
            self.committed(self.command("stack.trash", {"trashed": trashed},
                target={"message_id": root}, expected={"trash_revision": revision}, actor=actor))

        self.assertEqual(counts(), (1, 1, 1))
        trash(True, 0, actor="agent-b")
        self.assertEqual(counts(), (1, 1, 1))
        trash(True, 0)
        self.assertEqual(counts(), (0, 0, 0))
        cover = self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]
        self.assertEqual((cover["payload"]["message_id"], cover["payload"]["done"]), (preview, None))
        trash(False, 1)
        self.assertEqual(counts(), (1, 1, 1))

    def test_payload_only_preview_counts_on_both_surfaces_and_clears_on_accept(self):
        root, preview = self.deliver_preview("A preview without a separate wait")
        cover = self.store.view("agent-a", "dossier_cover", {"message_id": preview})
        self.committed(self.command("stack.cover",
                                    {"nature": "Build", "payload": {"text": "Review the preview", "kind": "preview", "message_id": preview}},
                                    target={"message_id": cover["root_id"]},
                                    expected={"cover_revision": cover["cover_revision"]}, actor="agent-a"))

        def counts():
            return self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})["counts"]["waiting_by_author"]

        before = self.team(topic_id="t1")["waiting_on_you"]["agent-a"]
        self.assertEqual(counts()["agent-a"], {"count": 1, "first": root, "first_message_id": preview, "first_is_question": False, "wait_counts": {"questions": 0, "to_accept": 1}})
        self.assertEqual((before["count"], before["first"]["kind"], before["first"]["message_id"]), (1, "preview", preview))
        day = self.store.view("owner", "workspace_team_agent_dossiers",
                              {"workspace_id": "w1", "topic_id": "t1", "actor_id": "agent-a"})
        self.assertEqual([row["reply_to"] for row in day["waiting"]["items"]], [preview])

        self.committed(self.command("message.thumb", {"thumbed": True}, target={"message_id": preview},
                                    expected={"thumb_revision": 0}))
        self.assertNotIn("agent-a", counts())
        self.assertNotIn("agent-a", self.team(topic_id="t1")["waiting_on_you"])

    def test_grid_and_pills_share_waiting_dossiers_with_plain_messages_and_linked_questions(self):
        first = self.post("First piece of written feedback", intent="tell", addressees=["owner"],
                          divergence_reason="A separate dossier")
        second = self.post("Second piece of written feedback", intent="tell", addressees=["owner"],
                           divergence_reason="A separate dossier")
        for source in (first, second):
            cover = self.store.view("agent-a", "dossier_cover", {"message_id": source})
            self.committed(self.command("stack.cover",
                {"waiting": [{"text": "Read this", "default": "Wait for acknowledgement", "message_id": source}]},
                target={"message_id": cover["root_id"]}, expected={"cover_revision": cover["cover_revision"]},
                actor="agent-a"))
        root = self.post("The wording discussion", actor="owner")
        for author, question in (("agent-b", "Which wording fits?"), ("agent-a", "Which line goes first?")):
            cover = self.store.view(author, "dossier_cover", {"message_id": root})
            self.post(question, actor=author, reply_to=root, intent="ask", addressees=["owner"],
                      reply_without_quote="A question in the wording discussion.",
                      ask_wait={"root_id": root, "cover_revision": cover["cover_revision"], "questions": [
                          {"actor_id": "owner", "text": question, "options": ["First", "Second"],
                           "default": "First", "reason": None},
                      ]})

        def matching_waits():
            args = {"topic_id": "t1"}
            counts = self.store.view("owner", "topic_dossier_counts", args)["counts"]["waiting_by_author"]
            rows = self.team(**args)["waiting_on_you"]
            self.assertEqual(counts, {agent: {"count": row["count"], "first": row["first"]["root_id"],
                                              "wait_counts": row["wait_counts"],
                                              "first_message_id": row["first"]["message_id"],
                                              "first_is_question": bool(row["first"].get("ask_id"))}
                                      for agent, row in rows.items()})
            return rows

        rows = matching_waits()
        self.assertEqual(rows["agent-a"]["count"], 3)
        self.assertEqual(rows["agent-a"]["first"]["message_id"], first)
        self.assertEqual(rows["agent-a"]["first"]["text"], "Read this (default: Wait for acknowledgement)")
        self.assertEqual(rows["agent-a"]["first"]["kind"], "message")
        self.assertEqual(rows["agent-b"]["count"], 1)
        self.assertEqual(rows["agent-b"]["first"]["more_here"], 1)
        self.committed(self.command("message.thumb", {"thumbed": True}, target={"message_id": first},
                                    expected={"thumb_revision": 0}))
        self.assertEqual(matching_waits()["agent-a"]["first"]["message_id"], second)
        self.post("Read and understood", actor="owner", reply_to=second)
        remaining = matching_waits()["agent-a"]
        self.assertEqual((remaining["count"], remaining["first"]["kind"]), (1, "ask"))

    def test_one_dossier_rule_for_questions_and_payloads(self):
        first = self.ask("Which evening?")
        cover = self.store.view("agent-a", "dossier_cover", {"message_id": first})
        second = self.post("What time that evening?", reply_to=first, intent="ask", addressees=["owner"],
                  reply_without_quote="A second question in this dossier.",
                  ask_wait={"root_id": first, "cover_revision": cover["cover_revision"], "questions": [
                      {"actor_id": "owner", "text": "What time?", "options": ["6 PM", "8 PM"],
                       "default": "6 PM", "reason": None},
                  ]})
        # An existing database can have an Ask whose wait predates cover links.
        with patch.object(self.store, "_check_ask_wait", return_value=None):
            legacy = self.post("Older question", intent="ask", addressees=["owner"],
                               divergence_reason="A separate question.")
        previews = [self.deliver_preview(f"Preview {n}") for n in range(3)]
        mixed_preview = self.post("A different agent's preview", actor="agent-b", reply_to=first,
                                  reply_without_quote="A preview for the same decision.")
        mixed_cover = self.store.view("agent-b", "dossier_cover", {"message_id": mixed_preview})
        self.committed(self.command("stack.cover",
            {"payload": {"text": "A second agent's preview", "kind": "preview", "message_id": mixed_preview}},
            target={"message_id": first}, expected={"cover_revision": mixed_cover["cover_revision"]}, actor="agent-b"))
        for root, source in previews:
            cover = self.store.view("agent-a", "dossier_cover", {"message_id": source})
            self.committed(self.command("stack.cover",
                {"nature": "Build", "payload": {"text": "For your approval", "kind": "preview", "message_id": source}},
                target={"message_id": root}, expected={"cover_revision": cover["cover_revision"]},
                actor="agent-a"))

        self.committed(PipelineCase.on(self, ships_in_releases=True))
        shipped = PipelineCase.add(self, "Ship a preview", size="small", sources=[{"message_id": previews[0][1]}])

        def check(questions, accepts):
            split = {"questions": questions, "to_accept": accepts}
            args = {"topic_id": "t1"}
            listing = self.store.view("owner", "topic_open_dossiers", args)["items"]
            self.assertEqual(sum(row["waits"] for row in listing), questions + accepts)
            opening = self.store.view("owner", "topic_opening", args)
            counts = opening["feed"]["counts"]
            self.assertEqual(counts["wait_counts"], split)
            self.assertEqual(counts["waiting_by_author"]["agent-a"]["wait_counts"], split)
            self.assertEqual(counts["waiting_by_author"]["agent-a"]["count"], questions + accepts)
            self.assertEqual(self.team(**args)["waiting_on_you"]["agent-a"]["wait_counts"], split)
            question_only = {"questions": 1, "to_accept": 0}
            self.assertEqual(counts["waiting_by_author"]["agent-b"],
                             {"count": 1, "first": first, "first_message_id": mixed_preview,
                              "first_is_question": False, "wait_counts": question_only})
            card = self.team(**args)["waiting_on_you"]["agent-b"]
            self.assertEqual((card["wait_counts"], card["first"]["message_id"]), (question_only, mixed_preview))
            outcome_waits = self.team(workspace_waits=True)["waiting_on_you"]
            self.assertEqual(outcome_waits["agent-b"]["wait_counts"], question_only)
            preview_day = self.store.view("owner", "workspace_team_agent_dossiers",
                                          {**args, "workspace_id": "w1", "actor_id": "agent-b"})["waiting"]
            self.assertEqual(preview_day["wait_counts"], question_only)
            self.assertEqual(preview_day["items"][0]["reply_to"], mixed_preview)
            day = self.store.view("owner", "workspace_team_agent_dossiers",
                                  {**args, "workspace_id": "w1", "actor_id": "agent-a"})["waiting"]
            self.assertEqual(day["wait_counts"], split)
            self.assertEqual(day["count"], questions + accepts)
            outline = self.store.view("owner", "workspace_counts", {"workspace_ids": ["w1"]})["items"][0]
            self.assertEqual(outline["wait_counts"], split)
            topics = self.store.view("owner", "workspace_topics", {"workspace_id": "w1"})["items"]
            self.assertEqual(next(t for t in topics if t["id"] == "t1")["wait_counts"], split)
            self.assertEqual({key: sum(item.get("wait_counts", {}).get(key, 0) for item in listing)
                              for key in split}, split)
            self.assertEqual(next(row for row in listing if row["root_id"] == first)["wait_counts"],
                             {"questions": 1, "to_accept": 0})
            self.assertIn(legacy, {row["root_id"] for row in day["items"]})

        check(2, 3)
        self.assertTrue(self.store.record_release({
            "release": 9, "commit": "%040x" % 9, "items": [shipped],
            "deployed_at": (datetime.now(timezone.utc) + timedelta(seconds=10)).isoformat(), "source": "deploy",
        })["recorded"])
        check(2, 2)
        listing = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})["items"]
        released = next(row for row in listing if row["root_id"] == previews[0][0])
        self.assertEqual((released["waits"], released["stage"]), (False, "Live · Release 9"))
        for ask in (first, second):
            self.committed(self.command("message.thumb", {"thumbed": True}, target={"message_id": ask},
                                        expected={"thumb_revision": 0}))
        counts = self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})["counts"]
        self.assertEqual(counts["wait_counts"], {"questions": 1, "to_accept": 3})
        self.assertEqual(counts["waiting_by_author"]["agent-b"]["wait_counts"], {"questions": 0, "to_accept": 1})
