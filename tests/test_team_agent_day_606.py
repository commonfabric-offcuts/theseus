from __future__ import annotations

import json

from reader_fixture import ReaderCase


class TeamAgentDayCase(ReaderCase):
    def view(self, reader="owner", **options):
        args = {"workspace_id": "w1", "topic_id": "t1", "actor_id": "agent-a", **options}
        return self.store.view(reader, "workspace_team_agent_dossiers", args)

    def post(self, body, actor="agent-a", **args):
        if args.get("reply_to"):
            args.setdefault("reply_without_quote", "The fixture concerns the entire dossier.")
        return self.committed(self.command("message.post", {"body": body, **args},
                                           target={"topic_id": "t1"}, actor=actor))["message_id"]

    def cover(self, root, **args):
        current = self.store.view("agent-a", "dossier_cover", {"message_id": root})
        return self.committed(self.command("stack.cover", args, target={"message_id": root},
                                           expected={"cover_revision": current["cover_revision"]}, actor="agent-a"))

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
        self.assertEqual(pill["counts"]["waiting_by_author"]["agent-a"], {"count": 1, "first": root})
        self.assertEqual([row["root_id"] for row in answer["working"]["items"]], [work])
        self.assertEqual(answer["working"]["items"][0]["acts"]["cover"]["stands"], "The current work")
        self.assertNotIn(secret, json.dumps(answer))
        self.committed(self.command("message.withdraw", target={"message_id": ask}, actor="agent-a"))
        self.assertEqual(self.view()["waiting"]["count"], 0)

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

    def test_reader_and_selected_agent_are_scoped(self):
        for answer in (self.view("outsider"), self.view(actor_id="outsider"), self.view(workspace_id="elsewhere")):
            self.assertEqual(answer.get("error", {}).get("code"), "FORBIDDEN", answer)
        self.assertEqual(self.view(section="working", cursor=-1)["error"]["code"], "INVALID_ARGUMENT")
