"""Authored Theseus links through the bound CLI and Core writes."""
import json
from pathlib import Path
from unittest import mock

import test_agent_verbs


class InternalLinkCase(test_agent_verbs.AgentVerbCase):
    def post(self, body, *options, actor="agent-a"):
        return self.run_cli("post", "t1", "--divergence-reason", "Separate link test case", *options, body, actor=actor)

    def new_topic(self, workspace, ident, title):
        key = "opening-" + ident
        self.committed(self.command("opening.save", {
            "workspace_id": workspace, "topic_id": ident, "title": title,
            "participants": [], "body": "Destination words", "attachments": [],
        }, target={"opening_id": key}, expected={"opening_revision": 0}))
        return self.committed(self.command("opening.publish", {}, target={"opening_id": key},
                                           expected={"opening_revision": 1}))

    def test_clew_address_bar_and_copied_links_keep_the_authored_text(self):
        origin = "https://ours.example"
        self.store.register_link_origins([origin])
        root = self.opening["id"]
        topic = "?topic=t1"
        message = f"{topic}&message={root}"
        # The outcome name opens its summary. Topic and message menus copy
        # the same addresses as navigation. A popup drops its fragment on load.
        window = message + "#thread-window=50d0b6c6-d32c-44cc-9cd0-cd6542999fec"
        for path in ("/clew", "/clew/"):
            base = origin + path
            for route in ("", "?outcome=w1", topic, message, window):
                with self.subTest(path=path, route=route):
                    link = base + route
                    words = f"See {link} and [Open here]({link})."
                    code, _, err = self.post(words, "--tells", "agent-b")
                    self.assertEqual(code, 0, err)
                    self.assertEqual(self.latest()[3], words)
            # Both pages publish human messages through the same Core path.
            words = f"{base}{topic}\n\n[Go to reply]({base}{message})"
            sent = self.committed(self.command("message.post", {"body": words}, {"topic_id": "t1"}))["message_id"]
            ref = {"kind": "message", "id": sent}
            self.assertEqual(self.source(ref)["body"], words)
            self.committed(self.command("message.edit", {"body": "Updated " + words},
                                        {"message_id": sent}, {"message_revision": 1}))
            self.assertEqual(self.source(ref)["body"], "Updated " + words)
            code, _, err = self.run_cli("cover", root, "--nature", "Fix", "--payload", "Read",
                                        "--from", root, "--link", base + message)
            self.assertEqual(code, 0, err)
            cover = self.store.view("agent-a", "dossier_cover", {"message_id": root})["cover"]
            self.assertEqual(cover["payload"]["link"], base + message)

    def test_clew_links_keep_recipient_checks_on_send_and_edit(self):
        self.store.register_link_origins(["https://ours.example"])
        hidden = self.limited_destination(["agent-a"])
        code, _, err = self.post("Initial words", "--tells", "agent-b")
        self.assertEqual(code, 0, err)
        sent = self.latest()[0]
        for path in ("/", "/clew", "/clew/"):
            for route in ("?topic=t-shared-link", f"?topic=t-shared-link&message={hidden}",
                          "?workspace=w-shared-link" if path == "/" else "?outcome=w-shared-link"):
                with self.subTest(path=path, route=route):
                    link = "https://ours.example" + path + route
                    before = self.public_state()
                    for code, _, err in (self.post(link, "--tells", "agent-b"),
                                         self.run_cli("edit", sent, "--expected", "1", f"[Open]({link})")):
                        self.assertEqual(code, 2, err)
                        self.assertIn("LINK_UNOPENABLE", err)
                        self.assertIn("Recipient agent-b cannot open", err)
                    self.assertEqual(self.public_state(), before)
                    self.assertEqual(self.source({"kind": "message", "id": sent})["body"], "Initial words")

    def test_clew_paths_are_exact_and_outcome_is_clew_only(self):
        self.store.register_link_origins(["https://ours.example"])
        for address in ("/clew/x?topic=t1", "/clew//?topic=t1", "/clew-extra?topic=t1", "/Clew?topic=t1",
                        "/clew/?topic=t1&topic=t1", "/clew?topic=missing", "/clew/?topic=t1&message=m-missing",
                        "/clew/?outcome=missing", "/clew/?outcome=w1&topic=t1", "/clew/?outcome=w1&outcome=w1",
                        "/?outcome=w1", "/clew/?topic=t1#act=unknown"):
            with self.subTest(address=address):
                code, _, err = self.post("https://ours.example" + address)
                self.assertEqual(code, 2, err)
                self.assertIn("LINK_UNOPENABLE", err)
        external = "https://elsewhere.example/clew/?topic=missing"
        code, _, err = self.post(external)
        self.assertEqual(code, 0, err)
        self.assertEqual(self.latest()[3], external)

    def test_prints_and_posts_message_and_topic_links(self):
        message = self.opening["id"]
        expected = f"[Message in Topic](?topic=t1&message={message})"
        before = self.records()
        self.assertEqual(self.run_cli("link", message), (0, expected + "\n", ""))
        self.assertEqual(self.records(), before)
        code, _, err = self.post(expected)
        self.assertEqual(code, 0, err)
        self.assertEqual(self.latest()[3], expected)
        found = self.source({"kind": "message", "id": message})
        self.assertEqual(found["topic_id"], "t1")
        self.new_topic("w1", "t-topic-link", "Named [topic]")
        self.assertEqual(self.run_cli("link", "t-topic-link"),
                         (0, "[Named \\[topic\\]](?topic=t-topic-link)\n", ""))

    def test_fact_link_opens_its_own_topic_and_checks_recipient_access(self):
        self.limited_destination(["agent-a"])
        fact = self.committed(self.command("knowledge.add", {
            "subject": "Harbor finding", "words": "The pier reopened.", "sources": [],
        }, {"topic_id": "t-shared-link"}))["fact_id"]
        link = f"?topic=t-shared-link#act=wiki-fact&choice={fact}"
        self.assertEqual(self.run_cli("link", fact), (0, f"[Harbor finding]({link})\n", ""))
        code, _, error = self.post(f"[Read finding]({link})")
        self.assertEqual(code, 0, error)
        self.assertEqual(self.latest()[3], f"[Read finding]({link})")
        code, _, error = self.post(f"[Read finding]({link.replace('t-shared-link', 't1')})")
        self.assertEqual(code, 2, error)
        self.assertIn("That fact is not in the named topic", error)
        code, _, error = self.post(f"[Read finding]({link})", "--tells", "agent-b")
        self.assertEqual(code, 2, error)
        self.assertIn("Recipient agent-b cannot open", error)

    def test_resolves_page_payload_and_normalizes_its_slash_link(self):
        self.committed(self.memory(item="n-draft-plan", title="A [plan]"))
        self.assertEqual(self.run_cli("note", "link", "n-draft-plan"),
                         (0, "[A \\[plan\\]](?topic=t1&page=n-draft-plan)\n", ""))
        code, _, err = self.post("[Open](/?topic=t1&page=n-draft-plan)")
        self.assertEqual(code, 0, err)
        self.assertEqual(self.latest()[3], "[Open](?topic=t1&page=n-draft-plan)")
        root = self.opening["id"]
        for target in ("n-draft-plan", "/?topic=t1&page=n-draft-plan"):
            code, _, err = self.run_cli("cover", root, "--nature", "Build", "--payload", "Plan", "--from", root, "--link", target)
            self.assertEqual(code, 0, err)
            cover = self.store.view("agent-a", "dossier_cover", {"message_id": root})["cover"]
            self.assertEqual(cover["payload"]["link"], "?topic=t1&page=n-draft-plan")
        self.assertEqual(self.source(self.memory_ref("n-draft-plan"))["title"], "A [plan]")

    def test_wiki_page_link_checks_the_wiki_topic_and_each_recipient(self):
        self.limited_destination(["agent-a"])
        topic = {"topic_id": "t-shared-link"}
        wiki_ids = [self.committed(self.command("wiki.create", {
            "name": title, "purpose": "learns",
        }, topic))["wiki_id"] for title in ("Research notes", "Unrelated Wiki")]
        wiki, other = wiki_ids
        page = self.committed(self.command("knowledge.wiki_questions", {
            "questions": ["Does the inlet flood?"],
        }, {"wiki_id": wiki}))["home_page_id"]
        route = f"?topic=t-shared-link&wiki={wiki}"
        for key in ("page", "wiki_page"):
            with self.subTest(key=key):
                words = f"[Open findings]({route}&{key}={page})"
                code, _, err = self.post(words)
                self.assertEqual(code, 0, err)
                self.assertEqual(self.latest()[3], words)
                for link in (words.replace("topic=t-shared-link", "topic=t1"), words.replace(wiki, other)):
                    code, _, err = self.post(link)
                    self.assertEqual(code, 2, err)
                    self.assertIn("LINK_UNOPENABLE", err)
                code, _, err = self.post(words, "--tells", "agent-b")
                self.assertEqual(code, 2, err)
                self.assertIn("Recipient agent-b cannot open", err)
        code, _, err = self.post(f"[Ambiguous]({route}&page={page}&wiki_page={page})")
        self.assertEqual(code, 2, err)
        self.assertIn("LINK_UNOPENABLE", err)

    def test_refuses_a_page_that_one_recipient_cannot_open_on_send_and_edit(self):
        self.committed(self.command("workspace.create", {
            "id": "w-private", "title": "Private", "purpose": "Fixture", "team": ["agent-a"],
        }))
        self.new_topic("w-private", "t-private", "Private topic")
        self.committed(self.memory(item="n-private", actor="owner",
                                   scope={"kind": "topic", "id": "t-private"}))
        words = "[Private plan](?topic=t-private&page=n-private)"
        before = self.public_state()
        self.store.register_link_origins(["https://ours.example"])
        bare = "See (https://ours.example/?topic=t-private&page=n-private)."
        for link in (words, bare):
            with self.subTest(link=link):
                code, _, err = self.post(link, "--tells", "agent-b")
                self.assertEqual(code, 2, err)
                self.assertIn("LINK_UNOPENABLE", err)
                self.assertIn("Recipient agent-b", err)
                self.assertEqual(self.public_state(), before)

        code, _, err = self.post("Public update", "--tells", "agent-b")
        self.assertEqual(code, 0, err)
        sent = self.latest()[0]
        for link in (words, bare):
            with self.subTest(link=link):
                code, _, err = self.run_cli("edit", sent, "--expected", "1", link)
                self.assertEqual(code, 2, err)
                self.assertIn("Recipient agent-b", err)
                self.assertEqual(self.source({"kind": "message", "id": sent})["body"], "Public update")
        result = self.run_cli("edit", sent, "--expected", "1", "[Open](/?topic=t1)")
        self.assertEqual(result[0], 0, result[2])
        self.assertEqual(self.source({"kind": "message", "id": sent})["body"], "[Open](?topic=t1)")

    def limited_destination(self, team):
        self.committed(self.command("workspace.create", {
            "id": "w-shared-link", "title": "Shared link destination", "team": team,
        }))
        destination = self.new_topic("w-shared-link", "t-shared-link", "Shared link topic")
        self.committed(self.memory(item="n-shared-link", actor="owner",
                                   scope={"kind": "topic", "id": "t-shared-link"}))
        return destination["message_id"]

    def test_person_can_share_and_edit_links_with_an_unreadable_bystander(self):
        destination = self.limited_destination(["agent-a"])
        self.participation("agent-b", True)
        links = ("[Topic](/?topic=t-shared-link) "
                 f"[Message](/?topic=t-shared-link&message={destination}) "
                 "[Page](/?topic=t-shared-link&page=n-shared-link)")
        normalized = links.replace("(/?", "(?")
        first = self.committed(self.command("message.post", {"body": links}, {"topic_id": "t1"}))["message_id"]
        second = self.send(links, addressees=["agent-a"])["id"]
        third = self.send(links, addressees=["agent-b"])["id"]
        for mid in (first, second, third):
            with self.subTest(mid=mid):
                self.assertEqual(self.source({"kind": "message", "id": mid}, actor="agent-b")["body"], normalized)
                target = {"message_id": mid}
                self.rejected(self.command("message.edit", {"body": "[Missing](?topic=missing)"},
                                           target, {"message_revision": 1}), "LINK_UNOPENABLE")
                self.committed(self.command("message.edit", {"body": "Updated " + links},
                                            target, {"message_revision": 1}))
                self.assertEqual(self.source({"kind": "message", "id": mid}, actor="agent-b")["body"],
                                 "Updated " + normalized)
        self.rejected(self.command("message.post", {"body": "[Missing](?topic=missing)"},
                                   {"topic_id": "t1"}), "LINK_UNOPENABLE")
        self.rejected(self.store.view("agent-b", "topic", {"topic_id": "t-shared-link"}), "FORBIDDEN")
        self.rejected(self.store.view("agent-b", "source", {"source_ref": {"kind": "message", "id": destination}}),
                      "FORBIDDEN")
        self.rejected(self.store.view("agent-b", "source", {"source_ref": self.memory_ref("n-shared-link")}),
                      "FORBIDDEN")

    def test_agent_can_reply_and_edit_for_an_addressee_who_can_open_the_destination(self):
        self.limited_destination(["agent-a", "agent-b"])
        self.participation("outsider", True)
        opening = self.opening["id"]
        quote = self.source({"kind": "message", "id": opening})["body"]
        words = "[Notes](/?topic=t-shared-link&page=n-shared-link)"
        for intent in ("--tells", "--asks"):
            with self.subTest(intent=intent):
                target = [intent, "agent-b"]
                if intent == "--asks":
                    target.append("--no-go-ahead")
                code, _, err = self.run_cli("reply", opening, "--quote", quote, *target, words)
                self.assertEqual(code, 0, err)
                sent, _, _, body, *_ = self.latest()
                self.assertIn("[Notes](?topic=t-shared-link&page=n-shared-link)", body)
                prefix, _ = body.split("\n\n", 1)
                updated = prefix + "\n\n" + "Updated " + words
                code, _, err = self.run_cli("edit", sent, "--expected", "1", updated)
                self.assertEqual(code, 0, err)
                self.assertEqual(self.source({"kind": "message", "id": sent}, actor="outsider")["body"],
                                 updated.replace("(/?", "(?"))
        self.rejected(self.store.view("outsider", "topic", {"topic_id": "t-shared-link"}), "FORBIDDEN")

    def test_unaddressed_agent_post_and_edit_still_check_active_subscribers(self):
        self.limited_destination(["agent-a"])
        self.participation("agent-b", True)
        words = "[Notes](?topic=t-shared-link&page=n-shared-link)"
        code, _, err = self.post(words)
        self.assertEqual(code, 2, err)
        self.assertIn("Recipient agent-b cannot open the destination", err)

        code, _, err = self.post("Public words")
        self.assertEqual(code, 0, err)
        sent = self.latest()[0]
        code, _, err = self.run_cli("edit", sent, "--expected", "1", words)
        self.assertEqual(code, 2, err)
        self.assertIn("Recipient agent-b cannot open the destination", err)
        self.participation("agent-b", False)
        self.participation("agent-b", True)
        code, _, err = self.run_cli("edit", sent, "--expected", "1", words)
        self.assertEqual(code, 0, err)

    def test_validates_internal_routes_and_keeps_external_and_literal_words(self):
        name = "[Named](?topic=topic)"
        other = ("[Outside](https://example.invalid/?topic=missing) [File](</tmp/file.md:2>) "
                 "[A plain path](/Volumes/a.log) [Root spelling](/)")
        outside = "(https://example.invalid/?topic=missing)."
        inside = "https://ours.example/?topic=missing"
        literal = f"`[Code](?topic=missing) {inside}`\n\n```md\n{inside}\n```"
        words = " ".join((name, other, outside, literal))
        self.store.register_link_origins(["https://ours.example"])
        with mock.patch("socket.create_connection", side_effect=AssertionError("No URL fetching")):
            code, _, err = self.post(words)
            self.assertEqual(code, 0, err)
            self.assertEqual(self.latest()[3], words)
        for target in ("?page=n-only", "?topic=missing", "?topic=t1&topic=t1", "?topic=t1#act=unknown",
                       "https://ours.example/old-path", "https://ours.example/?topic=missing"):
            with self.subTest(target=target):
                code, _, err = self.post(f"[Open]({target})")
                self.assertEqual(code, 2, err)
                self.assertIn("LINK_UNOPENABLE", err)
        code, _, err = self.post("[Working](https://ours.example/?topic=t1)")
        self.assertEqual(code, 0, err)

    def test_image_routes_require_a_verified_inline_image_on_send_and_edit(self):
        pdf = Path(self.temp.name) / "report.pdf"
        pdf.write_bytes(b"%PDF-1.7\nTest report\n%%EOF\n")
        png = Path(__file__).parent / "fixtures" / "media" / "one.png"
        code, _, err = self.post("A screenshot and a report.", "--attach", str(pdf), "--attach", str(png))
        self.assertEqual(code, 0, err)
        message = self.latest()[0]
        attachments = {item["name"]: item for item in self.source({"kind": "message", "id": message})["attachments"]}
        self.assertFalse(attachments["report.pdf"]["inline"])
        self.assertTrue(attachments["one.png"]["inline"])
        pdf_id, png_id = attachments["report.pdf"]["id"], attachments["one.png"]["id"]
        invalid = f"[Report image](?image={pdf_id}&message={message})"
        valid = f"[Screenshot](?image={png_id}&message={message})"

        before = self.public_state()
        code, _, err = self.post(invalid)
        self.assertEqual(code, 2, err)
        self.assertIn("LINK_UNOPENABLE", err)
        self.assertEqual(self.public_state(), before)
        code, _, err = self.post(valid)
        self.assertEqual(code, 0, err)
        sent = self.latest()[0]
        self.assertEqual(self.latest()[3], valid)
        code, _, err = self.run_cli("edit", sent, "--expected", "1", invalid)
        self.assertEqual(code, 2, err)
        self.assertIn("LINK_UNOPENABLE", err)
        self.assertEqual(self.source({"kind": "message", "id": sent})["body"], valid)

        root = self.opening["id"]
        cover = ("cover", root, "--nature", "Fix", "--payload", "Screenshot", "--from", root, "--link")
        invalid_target = f"?image={pdf_id}&message={message}"
        code, _, err = self.run_cli(*cover, invalid_target)
        self.assertEqual(code, 2, err)
        self.assertIn("LINK_UNOPENABLE", err)
        valid_target = f"?image={png_id}&message={message}"
        code, _, err = self.run_cli(*cover, valid_target)
        self.assertEqual(code, 0, err)
        saved = self.store.view("agent-a", "dossier_cover", {"message_id": root})["cover"]
        self.assertEqual(saved["payload"]["link"], valid_target)

    def test_prepared_send_checks_links_and_keeps_literal_agent_quotes(self):
        sent = self.send("[Open](/?topic=t1)")
        self.assertEqual(self.source({"kind": "message", "id": sent["id"]})["body"], "[Open](?topic=t1)")
        # Old words can still be quoted exactly after their destination goes away.
        self.new_topic("w1", "t-legacy-target", "Old title")
        quoted = "[Old words](?topic=Old%20title)"
        old = self.send(quoted)["id"]
        topic = self.store.view("owner", "topic", {"topic_id": "t-legacy-target"})["topic"]
        self.committed(self.command("topic.update", {"title": "New title"},
                                    target={"topic_id": "t-legacy-target"},
                                    expected={"topic_revision": topic["version"]}))
        code, _, err = self.run_cli("reply", old, "--quote", quoted, "New words")
        self.assertEqual(code, 0, err)
        reply = self.latest()[0]
        prefix = "> " + quoted + "\n\n"
        self.assertEqual(self.latest()[3], prefix + "New words")
        code, _, err = self.run_cli("edit", reply, "--expected", "1", prefix + "[Open](/?topic=t1)")
        self.assertEqual(code, 0, err)
        self.assertEqual(self.source({"kind": "message", "id": reply})["body"], prefix + "[Open](?topic=t1)")

    def test_bare_destination_boundaries_match_the_browser_fixture(self):
        from aim_next.query_links import _written_targets

        cases = json.loads((Path(__file__).parent / "fixtures/internal_links_660_bare.json").read_text())
        for words, expected in cases:
            with self.subTest(words=words):
                self.assertEqual([words[start:end] for start, end, _ in _written_targets(words)], expected)
