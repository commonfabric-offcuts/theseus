from __future__ import annotations

import json
from unittest.mock import patch

from reader_fixture import ReaderCase


class TeamAgentDayCase(ReaderCase):
    def view(self, reader="owner", **options):
        args = {"workspace_id": "w1", "topic_id": "t1", "actor_id": "agent-a", **options}
        return self.store.view(reader, "workspace_team_agent_dossiers", args)

    def post(self, body, actor="agent-a", topic="t1", **args):
        if args.get("reply_to"):
            args.setdefault("reply_without_quote", "The fixture concerns the entire dossier.")
        return self.committed(self.command("message.post", {"body": body, **args},
                                           target={"topic_id": topic}, actor=actor))["message_id"]

    def cover(self, root, **args):
        current = self.store.view("agent-a", "dossier_cover", {"message_id": root})
        return self.committed(self.command("stack.cover", args, target={"message_id": root},
                                           expected={"cover_revision": current["cover_revision"]}, actor="agent-a"))

    def test_another_authors_legacy_ask_still_classifies_the_selected_agents_preview(self):
        root = self.post("Shared project", actor="owner")
        preview = self.post("Preview for the owner", reply_to=root)
        self.cover(root, nature="Build", payload={"text": "Preview", "kind": "preview", "message_id": preview})
        with patch.object(self.store, "_check_ask_wait", return_value=None):
            self.post("Which color?", actor="agent-b", reply_to=root, intent="ask", addressees=["owner"])
        waits = self.view(wait_cards=True)["waiting"]
        self.assertEqual(waits["wait_counts"], {"questions": 1, "to_accept": 0})
        self.assertEqual([item["root_id"] for item in waits["items"]], [root])
        self.assertEqual(waits["items"][0]["wait"]["message_id"], preview)

    def test_selected_agent_reads_only_their_cover_candidates(self):
        selected = self.post("Selected draft")
        self.cover(selected, waiting=[{"text": "Read selected draft", "default": "Keep open"}])
        unrelated = self.post("Other draft", actor="agent-b")
        revision = self.store.view("agent-b", "dossier_cover", {"message_id": unrelated})["cover_revision"]
        self.committed(self.command("stack.cover", {
            "waiting": [{"text": "Read other draft", "default": "Keep open"}],
        }, {"message_id": unrelated}, {"cover_revision": revision}, actor="agent-b"))
        with patch.object(self.store, "_waiting_cover_sources", wraps=self.store._waiting_cover_sources) as evaluate:
            response = self.view()
        self.assertEqual(response["waiting"]["count"], 1)
        self.assertTrue(evaluate.call_args_list)
        self.assertEqual({call.args[2]["message_id"] for call in evaluate.call_args_list}, {selected})

    def test_waits_match_the_pill_and_live_cover_without_disclosing_a_whisper(self):
        root = self.opening["id"]
        wait = {"root_id": root, "cover_revision": 0, "questions": [
            {"actor_id": "owner", "text": "Which option?", "options": ["Keep", "Change"], "default": "Keep", "reason": None}
        ]}
        ask = self.post("Which option?", reply_to=root, intent="ask", addressees=["owner"], ask_wait=wait)
        work = self.post("Open project")
        self.cover(work, stands="The current work")
        whisper = self.post("Private prompt", actor="owner", addressees=["agent-a"], whisper=True)
        secret = self.post("Hidden subject", reply_to=whisper, addressees=["owner"], whisper=True)
        answer = self.view()
        self.assertNotIn("error", answer, answer)
        self.assertEqual(answer["waiting"]["count"], 1)
        self.assertEqual(answer["waiting"]["items"][0]["root_id"], root)
        shown = answer["waiting"]["items"][0]["acts"]["cover"]["waiting"][0]
        self.assertEqual(shown["ask_id"], ask)
        self.assertEqual(answer["waiting"]["items"][0]["reply_to"], ask)
        pill = self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})
        self.assertEqual(pill["counts"]["waiting_by_author"]["agent-a"], {"count": 1, "first": root, "first_message_id": ask, "first_is_question": True,
                          "wait_counts": {"questions": 1, "to_accept": 0}})
        self.assertEqual([row["root_id"] for row in answer["working"]["items"]], [work])
        self.assertEqual(answer["working"]["items"][0]["acts"]["cover"]["stands"], "The current work")
        self.assertNotIn(secret, json.dumps(answer))
        self.committed(self.command("message.withdraw", target={"message_id": ask}, actor="agent-a"))
        self.assertEqual(self.view()["waiting"]["count"], 0)

    def test_wait_cards_scope_each_question_and_count_distinct_dossiers(self):
        root = self.opening["id"]
        second_root = self.post("A separate dossier", actor="owner")
        self.cover(root, nature="Tracking", stands="Whole cover text is omitted")

        def ask(parent, question, body, author="agent-a", recipients=("owner",)):
            cover = self.store.view(author, "dossier_cover", {"message_id": parent})
            return self.post(body, actor=author, reply_to=parent, intent="ask", addressees=list(recipients),
                             ask_wait={"root_id": parent, "cover_revision": cover["cover_revision"], "questions": [
                                 {"actor_id": "owner", "text": question, "options": ["Keep", "Change"],
                                  "default": "Keep", "reason": None}
                             ]})

        context = "| Option | Result |\n| --- | --- |\n| Keep | Ready |"
        first = ask(second_root, "Keep the new ordering?", context)
        other = ask(root, "Other agent's question", "Other agent's private choice of words", "agent-b")
        next_ask = ask(root, "Keep the title?", "The title is in the header.")
        last = ask(root, "Keep the timing?", "The timing includes setup.", recipients=("owner", "agent-b"))
        counts = lambda: self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})["counts"]["waiting_by_author"]
        self.assertEqual(counts()["agent-a"], {"count": 2, "first": root, "first_message_id": first, "first_is_question": True,
                           "first_dossier_source_id": next_ask, "wait_counts": {"questions": 2, "to_accept": 0}})

        waiting = self.view(wait_cards=True)["waiting"]
        self.assertEqual(waiting["count"], 2)
        self.assertEqual([item["wait"]["ask_id"] for item in waiting["items"]], [first, next_ask, last])
        self.assertTrue(all("acts" not in item for item in waiting["items"]))
        self.assertNotIn(other, json.dumps(waiting))
        first_card = waiting["items"][0]["wait"]
        self.assertEqual(first_card["text"], "Keep the new ordering?")
        self.assertEqual(first_card["ask_context"]["body"], context)
        self.assertTrue(first_card["can_choose"])

        self.committed(self.command("message.choose", {"ordinal": 0}, target={"message_id": next_ask},
                                    expected={"message_revision": 1}))
        self.assertEqual(counts()["agent-a"]["count"], 2)
        self.assertEqual([item["wait"]["ask_id"] for item in self.view(wait_cards=True)["waiting"]["items"]], [first, last])
        self.committed(self.command("message.choose", {"ordinal": 0}, target={"message_id": first},
                                    expected={"message_revision": 1}))
        self.assertEqual(counts()["agent-a"]["first_message_id"], last)
        self.assertEqual(counts()["agent-a"]["count"], 1)

    def test_wait_cards_keep_private_dossier_waits_between_the_two_readers(self):
        root = self.post("Private planning", actor="owner", addressees=["agent-a"], whisper=True)
        private = self.post("Please check the private plan.", reply_to=root, addressees=["owner"], whisper=True)
        self.cover(root, nature="Tracking", waiting=[
            {"text": "Read this", "default": "Leave open", "message_id": private}
        ])
        badge = self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})["counts"]["waiting_by_author"]
        self.assertEqual(badge["agent-a"]["first_message_id"], private)
        current = self.view(wait_cards=True)["waiting"]
        self.assertEqual(current["count"], 1)
        self.assertEqual([item["wait"]["message_id"] for item in current["items"]], [private])
        self.assertEqual(self.view()["waiting"]["items"], [])
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": workspace["version"]}))
        other = self.view("other-reader", wait_cards=True)
        self.assertNotIn("error", other)
        self.assertNotIn(private, json.dumps(other))
        self.assertEqual(other["waiting"]["items"], [])

    def test_working_is_paged_and_only_contains_the_selected_authors_roots(self):
        other = self.post("Another author's work", actor="owner")
        roots = [self.post("Dossier %d" % i) for i in range(8)]
        self.post("This is a reply", reply_to=other)
        initial = self.view()
        self.assertNotIn("error", initial, initial)
        first = initial["working"]
        self.assertEqual(first["count"], 8)
        next_page = self.view(section="working", cursor=first["next_cursor"])["working"]
        self.assertEqual([row["root_id"] for page in (first, next_page) for row in page["items"]], roots[::-1])
        self.assertIsNone(next_page["next_cursor"])
        self.assertNotIn(other, json.dumps(initial))

    def test_with_you_pages_own_addressed_open_roots_across_topics(self):
        def addressed(body, topic="t1", **args):
            return self.post(body, actor="owner", topic=topic, addressees=["agent-a"], **args)

        self.open_topic("other-topic")
        self.open_topic("archived-topic")
        roots = [addressed("My project %d" % n, topic="other-topic" if n % 2 else "t1")
                 for n in range(4)]
        private = addressed("My private opening", whisper=True)
        self.post("Another writer's project", actor="agent-b", addressees=["agent-a"], intent="tell")
        self.post("My project for someone else", actor="owner", addressees=["agent-b"])
        addressed("My addressed reply", reply_to=roots[0])
        addressed("Archived topic project", topic="archived-topic")
        self.committed(self.command("topic.update", {"archived": True}, {"topic_id": "archived-topic"},
                                    {"topic_revision": self.sql("SELECT version FROM topics WHERE id='archived-topic'")[0][0]}))
        closed = addressed("Closed project")
        through = self.sql("SELECT seq FROM messages WHERE id=?", (closed,))[0][0]
        self.committed(self.command("stack.aside", {"through": through}, {"message_id": closed}, {"aside_revision": 0}))
        trashed = addressed("Trashed project")
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": trashed}, {"trash_revision": 0}))
        joined = addressed("Joined project")
        self.committed(self.command("stack.join", {"into": roots[0]}, {"message_id": joined}, {"join_revision": 0}))

        first = self.view()["with_you"]
        more = self.view(section="with_you", cursor=first["next_cursor"])
        self.assertEqual(set(more), {"instance_id", "workspace_id", "topic_id", "actor_id", "with_you"})
        second = more["with_you"]
        self.assertEqual(first["count"], 5)
        self.assertEqual(second["count"], 5)
        self.assertEqual([row["root_id"] for row in first["items"]], [private, roots[3], roots[2]])
        self.assertEqual([row["root_id"] for row in second["items"]], [roots[1], roots[0]])
        self.assertEqual(first["items"][0]["opening"], {"body": "My private opening", "truncated": False})
        self.assertGreaterEqual(first["through_seq"], first["items"][0]["seq"])
        self.assertIsNone(second["next_cursor"])
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": workspace["version"]}))
        self.assertEqual(self.view("other-reader")["with_you"],
                         {"count": 0, "items": [], "next_cursor": None, "through_seq": first["through_seq"]})

    def test_with_you_labels_a_retracted_opening_in_the_compact_card(self):
        root = self.post("A retracted opening.", actor="owner", addressees=["agent-a"])
        self.committed(self.command("message.retract", target={"message_id": root}, actor="owner"))
        item, = self.view()["with_you"]["items"]
        self.assertEqual(item["root_id"], root)
        self.assertEqual(item["title"], "Message retracted")
        self.assertEqual(item["opening"], {"body": "Message retracted.", "truncated": False})

    def test_window_reads_the_joined_branch_and_only_authorized_act_versions(self):
        root = self.post("The open dossier", actor="owner")
        moved = self.post("An older branch", actor="owner")
        reply = self.post("An older reply in the branch", reply_to=moved)
        sibling = self.post("A message already in the dossier", reply_to=root)
        joined = self.committed(self.command("stack.join", {"into": root}, {"message_id": moved}, {"join_revision": 0}))
        folded = self.committed(self.command("message.fold", {"folded": False}, {"message_id": moved},
                                             {"fold_revision": 1}, actor="owner"))
        versions = [joined["acts_version"], folded["acts_version"]]
        answer = self.store.view("agent-a", "message_acts", {"topic_id": "t1", "versions": versions})
        self.assertNotIn("error", answer, answer)
        self.assertEqual([(row["message_id"], row["kind"]) for row in answer["items"]], [(moved, "join")])
        args = {"topic_id": "t1", "dossier_id": root, "dossier_branch": moved, "window_snapshot": True}
        branch = self.store.view("owner", "topic_messages", args)
        self.assertNotIn("error", branch, branch)
        self.assertEqual([item["id"] for item in branch["items"]], [moved, reply])
        self.assertGreater(branch["newest_seq"], branch["items"][-1]["seq"])
        outside = self.store.view("owner", "topic_messages", dict(args, dossier_id=sibling))
        self.assertEqual(outside["error"]["code"], "INVALID_ARGUMENT")

    def test_dossier_read_marks_belong_to_the_reader_and_the_visible_page(self):
        self.open_topic("reply-topic")
        root = self.post("My opening", actor="owner", topic="reply-topic", addressees=["agent-a"])
        reply = self.post("A public reply", topic="reply-topic", reply_to=root)
        private = self.post("A separate whisper", actor="owner", topic="reply-topic", addressees=["agent-b"], whisper=True)
        self.committed(self.command("message.mark", {"marked": True}, target={"message_id": reply},
                                    expected={"mark_revision": 0}))
        args = {"topic_id": "reply-topic", "dossier_id": root, "limit": 3}
        ordinary = self.store.view("owner", "topic_messages", args)["items"]
        self.assertTrue(all("mark_revision" not in item for item in ordinary))
        marked = self.store.view("owner", "topic_messages", dict(args, read_marks=True))["items"]
        self.assertEqual({item["id"]: item["mark_revision"] for item in marked}, {root: 0, reply: 1})
        self.assertNotIn(private, json.dumps(marked))
        self.committed(self.command("message.mark", {"marked": False}, target={"message_id": reply},
                                    expected={"mark_revision": 1}))
        cleared = self.store.view("owner", "topic_messages", dict(args, read_marks=True))["items"]
        self.assertEqual({item["id"]: item["mark_revision"] for item in cleared}, {root: 0, reply: 2})

    def test_dossier_title_keeps_long_opening_prose_and_prefers_a_saved_name(self):
        title = ("Release notes and comparison evidence " * 8)[:299] + "."
        root = self.post(title + "\nKeep the supporting details here.")
        self.assertEqual(self.view()["working"]["items"][0]["title"], title)
        self.committed(self.command("stack.name", {"name": "Next release comparison"},
                                    target={"message_id": root}, expected={"name_revision": 0}, actor="agent-a"))
        self.assertEqual(self.view()["working"]["items"][0]["title"], "Next release comparison")

    def test_large_cover_keeps_the_dossier_link_and_leaves_other_covers_readable(self):
        earlier = self.post("A normal dossier")
        large = self.post("A long cover")
        self.cover(large, stands="s" * 24000, sections={"why": "w" * 24000})
        items = self.view()["working"]["items"]
        self.assertEqual([item["root_id"] for item in items], [large, earlier])
        self.assertTrue(items[0]["open_full_cover"])
        self.assertEqual(items[0]["acts"], {})
        self.assertIn("cover", self.store.view("owner", "dossier_cover", {"message_id": large}))

    def open_topic(self, topic, participants=()):
        opening = {"workspace_id": "w1", "title": topic, "participants": list(participants)}
        source = {"kind": "new_topic", "id": topic + "-opening", "workspace_id": "w1"}
        self.committed(self.save_draft(topic + "-draft", source, topic, "A topic for the fixture", opening=opening))
        self.committed(self.prepare(topic + "-draft", topic, submission=topic + "-send", send_op=topic + "-publish"))
        return self.committed(self.command("topic.create_and_send", {"submission_id": topic + "-send"},
                                           target={"topic_id": topic}, op=topic + "-publish"))["message_id"]

    def set_member(self, topic, actor="agent-a", present=True, **args):
        return self.committed(self.command("participation.set", {"actor_id": actor, "present": present, **args},
                                           target={"topic_id": topic}))

    def test_other_topics_fills_each_cap_and_moves_a_topic_after_its_first_public_post(self):
        written = ["written-%d" % number for number in range(7)]
        for topic in written:
            root = self.open_topic(topic)
            self.post("It is ready", topic=topic, reply_to=root)
        roots = {topic: self.open_topic(topic) for topic in
                 ("alpha", "bravo", "charlie", "delta", "echo", "archived", "departed")}
        ordered = ["echo", "bravo", "delta", "alpha", "charlie"]
        for topic in ordered:
            self.set_member(topic)
        self.set_member("archived")
        version = self.store.view("owner", "topic", {"topic_id": "archived"})["topic"]["version"]
        self.committed(self.command("topic.update", {"archived": True}, {"topic_id": "archived"},
                                    {"topic_revision": version}))
        self.set_member("departed")
        self.set_member("departed", present=False)
        self.set_member("echo", responsibility="Revised assignment")
        whisper = self.post("Private question", actor="owner", topic="charlie", addressees=["agent-a"], whisper=True)
        self.post("Private response", topic="charlie", reply_to=whisper, addressees=["owner"], whisper=True)

        answer = self.view()
        self.assertNotIn("error", answer, answer)
        self.assertEqual([row["topic_id"] for row in answer["other_topics"]],
                         written[:0:-1] + ordered[:0:-1])
        self.assertEqual([row.get("joined", False) for row in answer["other_topics"]],
                         [False] * 6 + [True] * 4)
        self.assertEqual(answer["other_topics_more"], 4, "one written and three joined topics exceed their caps")
        self.assertEqual(answer["other_topics_more_by_group"], {"written": 1, "joined": 3})
        more_written = self.view(section="written_topics", cursor={"offset": 0, "snapshot": None})
        self.assertEqual(more_written["other_topics"], [{"topic_id": written[0], "title": written[0]}])
        self.assertIsNone(more_written["next_cursor"])
        more_joined = self.view(section="joined_topics", cursor={"offset": 0, "snapshot": None})
        self.assertEqual([row["title"] for row in more_joined["other_topics"]], ["echo", "Topic", "Conversation"])
        self.assertIsNone(more_joined["next_cursor"])
        self.assertEqual(answer["recent_topic"]["topic_id"], written[-1])

        self.post("The first public response", topic="charlie", reply_to=roots["charlie"])
        updated = self.view()
        self.assertEqual(updated["other_topics"][0], {"topic_id": "charlie", "title": "charlie"})
        self.assertEqual([row["topic_id"] for row in updated["other_topics"][6:]], ordered[-2::-1])
        self.assertEqual(updated["other_topics_more"], 4)
        self.assertEqual(updated["recent_topic"]["topic_id"], "charlie")

        self.set_member("echo", present=False)
        self.set_member("echo")
        self.assertEqual(self.view()["other_topics"][6]["topic_id"], "echo")

    def test_an_addition_from_an_older_version_supersedes_a_previous_epoch(self):
        self.open_topic("older")
        self.open_topic("newer")
        self.set_member("older")
        self.set_member("newer")
        self.set_member("older", present=False)

        write_change = self.store._change

        def previous_writer(db, scope, scope_id, kind, record_id, version):
            if kind != "participation_added":
                write_change(db, scope, scope_id, kind, record_id, version)

        with patch.object(self.store, "_change", previous_writer):
            self.set_member("older")
        self.assertEqual([row["topic_id"] for row in self.view()["other_topics"][:2]], ["older", "newer"])

    def test_joined_topics_use_the_opening_history_and_the_actual_readers_access(self):
        from aim_next.team import JOINED_AGENT_TOPICS

        self.open_topic("at-opening", participants=["agent-a"])
        self.open_topic("reader-can-open")
        self.set_member("reader-can-open")
        self.set_member("reader-can-open", actor="other-reader")
        self.set_member("at-opening", responsibility="A note added later")
        self.assertEqual(self.view()["other_topics"][:3], [
            {"topic_id": "reader-can-open", "title": "reader-can-open", "joined": True},
            {"topic_id": "at-opening", "title": "at-opening", "joined": True},
            {"topic_id": "t1", "title": "Topic", "joined": True},
        ])
        params = {"actor": "other-reader", "workspace": "w1", "member": "agent-a", "excluded": "[]", "count": 4}
        self.assertEqual([row[0] for row in self.sql(JOINED_AGENT_TOPICS, params)], ["reader-can-open"])
        self.rejected(self.view("other-reader"), "FORBIDDEN")

    def test_joined_topic_expansion_pages_keep_the_same_order_and_scope(self):
        topics = [f"joined-{index}" for index in range(22)]
        roots = {topic: self.open_topic(topic, participants=["agent-a"]) for topic in topics}
        initial = self.view()
        self.assertEqual(initial["other_topics_more_by_group"], {"written": 0, "joined": 20})
        first = self.view(section="joined_topics", cursor={"offset": 0, "snapshot": None})
        second = self.view(section="joined_topics", cursor=first["next_cursor"])
        self.assertEqual(first["snapshot"], second["snapshot"])
        rows = initial["other_topics"] + first["other_topics"] + second["other_topics"]
        self.assertEqual([row["title"] for row in rows], topics[::-1] + ["Topic", "Conversation"])
        self.assertTrue(all(row["joined"] for row in rows))
        self.assertIsNone(second["next_cursor"])
        self.rejected(self.view(section="joined_topics", cursor={"offset": -1, "snapshot": None}), "INVALID_ARGUMENT")
        self.open_topic("unrelated-topic")
        self.post("The owner writes in the topic", actor="owner", topic=topics[-1], reply_to=roots[topics[-1]])
        current = self.view(section="joined_topics", cursor={"offset": 0, "snapshot": first["snapshot"]})
        self.assertTrue(current["unchanged"])
        version = self.store.view("owner", "topic", {"topic_id": topics[-1]})["topic"]["version"]
        self.committed(self.command("topic.update", {"archived": True}, {"topic_id": topics[-1]},
                                    {"topic_revision": version}))
        changed = self.view(section="joined_topics", cursor=first["next_cursor"])
        self.assertTrue(changed["changed"])
        self.assertEqual(changed["other_topics"], [])

    def test_reader_and_selected_agent_are_scoped(self):
        for answer in (self.view("outsider"), self.view(actor_id="outsider"), self.view(workspace_id="elsewhere")):
            self.assertEqual(answer.get("error", {}).get("code"), "FORBIDDEN", answer)
        self.assertEqual(self.view(section="working", cursor=-1)["error"]["code"], "INVALID_ARGUMENT")
