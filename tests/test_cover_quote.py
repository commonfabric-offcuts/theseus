from __future__ import annotations

from test_dossier_covers import CoverCase


class CoverQuoteCase(CoverCase):
    def quote(self, root, part, body, excerpt, revision=1):
        start = body.index(excerpt)
        return {"source": {"kind": "cover", "id": root, "revision": revision, "part": part},
                "start": start, "end": start + len(excerpt), "excerpt": excerpt, "section": "Decision"}

    def send_quote(self, root, quote, actor="owner"):
        return self.command("message.post", {"body": "> " + quote["excerpt"] + "\n\nReply.",
                                             "reply_to": root, "quotes": [quote]},
                            target={"topic_id": "t1"}, actor=actor)

    def test_quote_keeps_unicode_offsets_from_the_selected_historical_revision(self):
        root = self.post("Dossier with cover.")
        body = "## Decision\n\n👋 Keep **these** exact words."
        self.committed(self.cover(root, {"stands": body}))
        quote = self.quote(root, "stands", body, "Keep **these** exact words.")
        self.committed(self.cover(root, {"stands": "New standing."}, revision=1))
        result = self.committed(self.send_quote(root, quote))
        source = self.source({"kind": "message", "id": result["message_id"]}, actor="owner")
        self.assertEqual(source["quotes"], [quote])
        self.assertEqual(source["reply_to"], root)
        shown = self.store.view("owner", "topic_messages", {"topic_id": "t1", "message_ids": [result["message_id"]]})
        self.assertEqual(shown["items"][0]["reply_cover_section"], "Decision")

    def test_quote_rejects_wrong_root_revision_coordinates_excerpt_or_generated_field(self):
        root = self.post("One dossier.")
        another = self.post("Another dossier.")
        body = "The cover's precise words."
        self.committed(self.cover(root, {"stands": body}))
        quote = self.quote(root, "stands", body, "precise")
        cases = [
            (another, quote),
            (root, dict(quote, source=dict(quote["source"], revision=2))),
            (root, dict(quote, source=dict(quote["source"], part="owner"))),
            (root, dict(quote, start=quote["start"] - 1)),
            (root, dict(quote, excerpt="different")),
            (root, dict(quote, section="Wrong\nlabel")),
        ]
        for target, value in cases:
            with self.subTest(target=target, value=value):
                receipt = self.send_quote(target, value)
                self.assertEqual(receipt["error"]["code"], "INVALID_QUOTE")

    def test_quote_uses_the_authored_wait_default_and_payload_fields(self):
        root = self.post("A dossier.")
        payload = self.post("A result.", reply_to=root)
        cover = {"waiting": [{"text": "Which choice?", "default": "Wait until morning"}],
                 "payload": {"text": "The actual result", "message_id": payload}}
        self.committed(self.cover(root, cover))
        for part, body, excerpt in [
            ("wait.0", "Which choice?", "Which"),
            ("default.0", "Wait until morning", "until morning"),
            ("payload", "The actual result", "actual result"),
        ]:
            with self.subTest(part=part):
                quote = self.quote(root, part, body, excerpt)
                result = self.committed(self.send_quote(root, quote))
                read = self.source({"kind": "message", "id": result["message_id"]}, actor="owner")
                self.assertEqual(read["quotes"], [quote])

    def test_wait_quote_keeps_its_stored_position_after_an_earlier_wait_closes(self):
        root = self.post("Dossier with two choices.")
        ask = self.post("Earlier question", actor="agent-a", reply_to=root, intent="ask", addressees=["agent-b"])
        body = "Which later choice?"
        cover = {"waiting": [{"text": "Earlier choice?", "default": "First option", "message_id": ask},
                             {"text": body, "default": "Second option"}]}
        self.committed(self.cover(root, cover))
        self.committed(self.command("message.withdraw", target={"message_id": ask}, actor="agent-a"))
        shown = self.shown(root)
        self.assertEqual(shown["revision"], 1)
        self.assertEqual(shown["waiting"], [cover["waiting"][1]])
        self.assertEqual(shown["quote_wait_indices"], [1])
        quote = self.quote(root, "wait.1", body, "later choice")
        result = self.committed(self.send_quote(root, quote))
        source = self.source({"kind": "message", "id": result["message_id"]}, actor="owner")
        self.assertEqual(source["quotes"], [quote])

    def test_topic_badge_counts_only_current_waits_from_readable_authors(self):
        root = self.post("A dossier with two choices.")
        def ask(author, text):
            cover = self.store.view(author, "dossier_cover", {"message_id": root})
            wait = {"root_id": root, "cover_revision": cover["cover_revision"],
                    "questions": [{"actor_id": "owner", "text": text, "options": [], "default": None,
                                   "reason": "This fixture asks an open question."}]}
            return self.post(text, actor=author, reply_to=root, intent="ask", addressees=["owner"], ask_wait=wait)

        ask_a = ask("agent-a", "First question")
        ask_b = ask("agent-b", "Second question")
        args = {"topic_id": "t1"}
        expected = {author: {"count": 1, "first": root, "first_message_id": message, "first_is_question": True,
                             "wait_counts": {"questions": 1, "to_accept": 0}}
                    for author, message in (("agent-a", ask_a), ("agent-b", ask_b))}
        self.assertEqual(self.store.view("owner", "topic_opening", args)["feed"]["counts"]["waiting_by_author"], expected)
        self.assertEqual(self.store.view("owner", "topic_unread", {**args, "agent_attention": True})
                         ["agent_attention"]["waiting_by_author"], expected)
        self.assertEqual(self.store.view("agent-a", "topic_dossier_counts", args)["counts"]["waiting_by_author"], {})
        self.committed(self.command("message.withdraw", target={"message_id": ask_a}, actor="agent-a"))
        self.assertEqual(self.store.view("owner", "topic_dossier_counts", args)["counts"]["waiting_by_author"],
                         {"agent-b": expected["agent-b"]})
        self.assertEqual(self.store.view("owner", "topic_unread", {**args, "agent_attention": True})
                         ["agent_attention"]["waiting_by_author"], {"agent-b": expected["agent-b"]})

    def test_structured_quote_keeps_the_exact_field_and_revision(self):
        root, reply, _ = self.dossier()
        criterion = "Finish **the report**."
        self.committed(self.command("stack.birth", {"reply_id": reply, "nature": "Build", "done_when": criterion},
                                    target={"message_id": root}, expected={"name_revision": 0, "cover_revision": 0},
                                    actor="agent-a"))
        keys = ("why", "what", "how", "when", "who", "where", "settled", "log")
        text = "👋 Introduction.\n\nUse **the report**."
        self.committed(self.cover(root, {"sections": dict.fromkeys(keys, text)}, revision=1))
        self.committed(self.cover(root, {"sections": {"what": "The plan changed."}}, revision=2))
        for part, body in [("done_when", criterion)] + [("section." + key, text) for key in keys]:
            with self.subTest(part=part):
                quote = self.quote(root, part, body, "**the report**", revision=2)
                sent = self.committed(self.send_quote(root, quote))
                self.assertEqual(self.source({"kind": "message", "id": sent["message_id"]}, actor="owner")["quotes"], [quote])
        stale = self.quote(root, "section.what", text, "**the report**", revision=3)
        self.assertEqual(self.send_quote(root, stale)["error"]["code"], "INVALID_QUOTE")

    def test_unreadable_dossier_cannot_supply_a_structured_quote(self):
        root = self.post("A private dossier.", whisper=True, addressees=["agent-a"])
        text = "Private cover words."
        self.committed(self.cover(root, {"sections": {"what": text}}))
        quote = self.quote(root, "section.what", text, "Private")
        refusal = self.send_quote(root, quote, actor="agent-b")
        self.assertEqual(refusal["status"], "rejected")
