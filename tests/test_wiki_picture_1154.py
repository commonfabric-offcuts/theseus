from __future__ import annotations

from contextlib import closing
import json
from pathlib import Path
from unittest.mock import patch

from aim_next.profile import write_profile
from aim_next.store import _connect
import test_agent_verbs
import test_topic_images
import test_wiki_views_1004


class WikiPictureCase(test_agent_verbs.AgentVerbCase):
    ready = test_topic_images.TopicImagesCase.ready
    make_page = test_wiki_views_1004.WikiViewsCase.make_page
    fact = test_wiki_views_1004.WikiViewsCase.fact

    def setUp(self):
        super().setUp()
        self.wiki = self.make_wiki("Field survey")
        self.page = self.make_page("Estuary")
        self.include(self.page)
        self.media = "survey-picture"
        self.message = self.carrier(self.media)

    def make_wiki(self, name, topic="t1", purpose="keeps"):
        return self.committed(self.command("wiki.create", {"name": name, "purpose": purpose},
                                           {"topic_id": topic}))["wiki_id"]

    def include(self, page, wiki=None, position=1):
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                 (wiki or self.wiki, page, position))

    def carrier(self, media, *, filename="one.png", mime="image/png", data=None, actor="agent-a", topic="t1", **args):
        self.ready(media, filename, actor=actor, content_type=mime, data=data)
        return self.committed(self.command("message.post", {
            "body": "Survey attachment", "attachments": [{"id": media}], **args,
        }, {"topic_id": topic}, actor=actor))["message_id"]

    def write(self, action, revision=0, *, actor="agent-a", page=None, wiki=None, **args):
        target = {"page_id": page or self.page, "wiki_id": wiki or self.wiki}
        if action == "set":
            args = {"message_id": self.message, "media_id": self.media, "alt": "Estuary at low tide",
                    "pins": [], **args}
        return self.command("knowledge.page_picture_" + action, args, target,
                            {"picture_revision": revision}, actor=actor)

    def page_view(self, *, wiki=None, page=None, actor="owner", view="knowledge_page", **args):
        result = self.store.view(actor, view, {"wiki_id": wiki or self.wiki, "page_id": page or self.page, **args})
        self.assertNotIn("error", result, result)
        return result

    def retract_carrier(self, message):
        self.sql("INSERT INTO message_removals VALUES (?,'retracted','agent-a',1000,'retract-picture')", (message,))

    def approve_first(self, wiki=None):
        self.sql("UPDATE knowledge_wikis SET approve_first=1 WHERE id=?", (wiki or self.wiki,))

    @staticmethod
    def make_pin(number, *, target=None, **args):
        return {"number": number, "x": 0, "y": 100, "target": target or {"section": "Survey", "row": "North jetty"},
                **args}

    def test_exact_readable_attachment_is_shared_by_page_and_frame_reads(self):
        one = self.committed(self.write("set"))
        self.assertFalse(one["offered"])
        for view in ("knowledge_page", "knowledge_wiki_sections"):
            answer = self.page_view(view=view)
            self.assertEqual(answer["picture_revision"], 1)
            picture = answer["picture"]
            self.assertEqual((picture["alt"], picture["noun"], picture["by"]),
                             ("Estuary at low tide", "picture", "agent-a"))
            with self.store.open_media("owner", {"media_id": picture["media_id"], "source_ref": picture["source_ref"]}) as resource:
                self.assertEqual(resource.descriptor["content_type"], "image/png")
        self.assertEqual(self.sql("SELECT section,kind FROM knowledge_page_views WHERE page_id=?", (self.page,)),
                         [("", "picture")])
        self.rejected(self.write("remove", 1, actor="agent-b"), "FORBIDDEN")
        self.rejected(self.write("set", 0, noun="map"), "REVISION_CONFLICT")
        self.assertFalse(self.committed(self.write("set", 1))["changed"])
        for revision, (noun, filename, mime) in enumerate((
            ("map", "one.jpg", "image/jpeg"), ("plan", "one.webp", "image/webp"),
            ("diagram", "one.gif", "image/gif"), ("picture", "one.png", "image/png"),
        ), 1):
            media = "picture-noun-" + noun
            message = self.carrier(media, filename=filename, mime=mime)
            self.committed(self.write("set", revision, noun=noun, message_id=message, media_id=media))
            self.assertEqual(self.page_view()["picture"]["noun"], noun)
        self.committed(self.write("remove", 5))
        self.assertIsNone(self.page_view()["picture"])
        self.committed(self.write("set", 6))
        self.committed(self.write("remove", 7, actor="owner"))
        self.assertIsNone(self.page_view()["picture"])

    def test_rejects_unattached_other_author_wrong_topic_private_and_svg(self):
        self.ready("unattached", "one.png", actor="agent-a")
        self.rejected(self.write("set", media_id="unattached"), "INVALID_ARGUMENT")
        self.rejected(self.write("set", message_id=self.opening["id"]), "INVALID_ARGUMENT")
        self.rejected(self.write("set", actor="agent-b"), "INVALID_ARGUMENT")
        self.rejected(self.write("set", actor="owner"), "FORBIDDEN")
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w1','Other topic','owner',1)")
        foreign = self.carrier("foreign", topic="t2")
        self.rejected(self.write("set", message_id=foreign, media_id="foreign"), "INVALID_ARGUMENT")
        root = self.committed(self.command("message.post", {
            "body": "Private survey request", "addressees": ["agent-a"], "whisper": True,
        }, {"topic_id": "t1"}))["message_id"]
        private = self.carrier("whisper", addressees=["owner"], whisper=True, reply_to=root,
                               reply_without_quote="The whole request concerns the photo")
        self.rejected(self.write("set", message_id=private, media_id="whisper"), "INVALID_ARGUMENT")
        svg = self.carrier("svg", filename="shape.svg", mime="image/svg+xml",
                           data=b'<svg xmlns="http://www.w3.org/2000/svg"/>')
        self.rejected(self.write("set", message_id=svg, media_id="svg"), "INVALID_ARGUMENT")
        self.assertNotIn("picture", self.page_view())

    def test_removing_either_attachment_or_message_clears_the_picture(self):
        self.committed(self.write("set"))
        # The current removal commands limit their writers and file types.
        # These fixture records exercise how a reader handles removed sources.
        self.sql("INSERT INTO attachment_removals VALUES (?,'owner',1000,'remove-picture-file')", (self.media,))
        self.assertIsNone(self.page_view()["picture"])
        self.rejected(self.write("set", 1), "INVALID_ARGUMENT")
        media = "new-picture"
        message = self.carrier(media)
        self.committed(self.write("set", 1, message_id=message, media_id=media))
        self.retract_carrier(message)
        self.assertIsNone(self.page_view()["picture"])

    def test_pins_use_current_row_names_and_bound_positions(self):
        row = self.fact(self.page, "North jetty", "Survey", "Location")
        self.fact(self.page, "South jetty", "Survey", "Location", cardinality="many")
        pins = [self.make_pin(number) for number in range(9, 0, -1)]
        legend = [{"colour": colour, "words": "Surveyed"} for colour in ("#00AA11", "#992244", "#552200", "#AACCFF")]
        source = {"name": "Survey", "date_ms": 12345, "url": "https://example.test/survey"}
        for invalid in (
            {"alt": " "}, {"alt": "á" * 301}, {"noun": "sketch"},
            {"pins": [self.make_pin(1), self.make_pin(1)]}, {"pins": pins + [self.make_pin(10)]},
            {"pins": [self.make_pin(True)]}, {"pins": [self.make_pin(2, x=-1)]}, {"pins": [self.make_pin(2, y=101)]},
            {"pins": [self.make_pin(1, main=True), self.make_pin(2, main=True)]},
            {"pins": [self.make_pin(1, target={"fact_id": row})]},
            {"legend": legend + legend}, {"legend": [{"colour": "#abc", "words": "Short"}]},
            {"source": dict(source, url="file:///survey")}, {"source": dict(source, date_ms=None)},
        ):
            with self.subTest(invalid=invalid):
                self.rejected(self.write("set", **invalid), "INVALID_ARGUMENT")
        self.rejected(self.write("set", pins=[self.make_pin(1, target={"section": "Survey", "row": "Nowhere"})]), "PAGE_STATE")
        pins[-1]["main"] = True
        self.committed(self.write("set", pins=pins, legend=legend, source=source))
        picture = self.page_view()["picture"]
        self.assertEqual([pin["number"] for pin in picture["pins"]], list(range(1, 10)))
        self.assertTrue(picture["pins"][0]["main"])
        self.assertEqual(picture["source"], source)
        self.assertEqual(picture["legend"][0]["colour"], "#00aa11")
        self.committed(self.command("knowledge.supersede", {"subject": "East jetty", "words": "Renamed", "sources": []},
                                    {"fact_id": row}, {"fact_revision": 2}))
        self.assertEqual(self.page_view()["picture"]["pins"], [])

    def test_approval_and_single_step_undo_on_research_home(self):
        wiki = self.make_wiki("Estuary research", purpose="learns")
        home = self.committed(self.command("knowledge.wiki_questions", {"questions": ["How high is the tide?"]},
                                           {"wiki_id": wiki}))["home_page_id"]
        self.approve_first(wiki)
        def change(action, revision, actor="owner", **args):
            return self.write(action, revision, actor=actor, page=home, wiki=wiki, **args)
        def read(actor="owner"):
            return self.store.view(actor, "knowledge_research", {"wiki_id": wiki})
        with patch("aim_next.wiki_pictures._now_ms", return_value=1000):
            self.assertTrue(self.committed(change("set", 0, actor="agent-a"))["offered"])
        offered = read()["picture_offer"]
        self.assertEqual((offered["at_ms"], offered["by"], offered["state"]), (1000, "agent-a", "waiting"))
        self.assertEqual(read("agent-b")["picture_offer"], {"state": "waiting"})
        self.rejected(read("outsider"), "FORBIDDEN")
        self.rejected(change("decide", 1, actor="agent-b", decision="keep"), "FORBIDDEN")
        self.committed(change("decide", 1, decision="keep"))
        self.assertEqual(read()["picture"]["message_id"], self.message)
        self.assertNotIn("picture_offer", read())
        self.assertTrue(read()["can_undo_picture"])
        self.rejected(change("undo", 1), "REVISION_CONFLICT")
        self.committed(change("undo", 2))
        self.assertIsNone(read()["picture"])
        self.assertEqual(read()["picture_offer"], offered)
        self.rejected(change("undo", 3), "REVISION_CONFLICT")
        self.committed(change("decide", 3, decision="drop"))
        self.assertNotIn("picture_offer", read())
        self.committed(change("undo", 4))
        self.assertEqual(read()["picture_offer"], offered)
        self.committed(change("decide", 5, decision="keep"))
        self.committed(change("set", 6, actor="agent-a", noun="plan"))
        self.rejected(change("undo", 6), "REVISION_CONFLICT")
        self.assertEqual(read()["picture"]["noun"], "picture")
        self.assertEqual(read()["picture_offer"]["noun"], "plan")
        self.committed(change("decide", 7, decision="drop"))
        self.retract_carrier(self.message)
        self.assertNotIn("can_undo_picture", read())
        self.rejected(change("undo", 8), "REVISION_CONFLICT")

    def test_shared_page_projects_picture_but_scopes_offer_and_page_pin(self):
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Private survey", "purpose": "Survey",
                                                        "team": ["agent-a"]}))
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w2','Survey','owner',1)")
        private = self.make_wiki("Private Wiki", topic="t2")
        self.include(self.page, private)
        self.sql("INSERT INTO workspace_members(workspace_id,actor_id) VALUES ('w1','other-reader')")
        self.approve_first(private)
        target = self.make_page("See this spot")
        self.include(target, position=2)
        self.fact(self.page, "North jetty", "Survey", "Location")
        pins = [self.make_pin(1, target={"page_id": target}), self.make_pin(2)]
        self.committed(self.write("set", pins=pins))
        self.assertNotIn("picture_offer", self.page_view())
        self.assertEqual([pin["number"] for pin in self.page_view(wiki=private)["picture_offer"]["pins"]], [2])
        self.rejected(self.write("decide", 1, actor="owner", decision="keep"), "FORBIDDEN")
        self.committed(self.write("decide", 1, actor="owner", wiki=private, decision="keep"))
        self.assertEqual([pin["number"] for pin in self.page_view()["picture"]["pins"]], [1, 2])
        self.assertEqual([pin["number"] for pin in self.page_view(wiki=private)["picture"]["pins"]], [2])
        self.approve_first()
        hidden_media = "private-survey"
        hidden = self.carrier(hidden_media, topic="t2")
        self.committed(self.write("set", 2, wiki=private, message_id=hidden, media_id=hidden_media))
        refused = self.write("set", 3)
        self.rejected(refused, "PICTURE_OFFER_PENDING")
        self.assertIn("Private Wiki", refused["error"]["message"])
        outsider_file = self.carrier("b-survey", actor="agent-b")
        refused = self.write("set", 2, actor="agent-b", message_id=outsider_file, media_id="b-survey")
        self.rejected(refused, "PICTURE_OFFER_PENDING")
        self.assertNotIn("Private Wiki", refused["error"]["message"])
        self.committed(self.write("remove", 2, actor="owner"))
        self.assertNotIn("picture_offer", self.page_view())
        self.assertEqual(self.page_view(wiki=private)["picture_offer"]["message_id"], hidden)
        self.committed(self.write("decide", 4, actor="owner", wiki=private, decision="keep"))
        self.assertIsNone(self.page_view(actor="other-reader").get("picture"))
        self.assertEqual(self.page_view()["picture"]["message_id"], hidden)

        # A tombstoned carrier stops blocking a new offer from another Wiki.
        self.committed(self.write("set", 5))
        self.retract_carrier(self.message)
        self.assertNotIn("picture_offer", self.page_view())
        current = self.page_view(wiki=private)["picture_revision"]
        self.assertEqual(current, 5)
        self.committed(self.write("set", current, wiki=private, message_id=hidden, media_id=hidden_media, noun="map"))
        self.assertEqual(self.page_view(wiki=private)["picture_offer"]["noun"], "map")

    def test_new_page_undo_keeps_a_page_that_gained_a_picture(self):
        page = self.committed(self.command("knowledge.wiki_page_create", {
            "name": "South inlet", "kind": "Project", "allow_duplicate": False, "instructions": "",
            "attachments": [], "photo_ref": None,
        }, {"wiki_id": self.wiki}, op="new-picture-page"))["page_id"]
        self.committed(self.write("set", page=page))
        self.rejected(self.command("knowledge.wiki_page_create_undo", target={
            "wiki_id": self.wiki, "operation_id": "new-picture-page",
        }), "REVISION_CONFLICT")
        self.assertEqual(self.page_view(page=page)["picture"]["message_id"], self.message)

    def test_cli_sets_shows_and_removes_picture_on_bound_profiles(self):
        owner = Path(self.temp.name).resolve() / "owner.json"
        write_profile(owner, str(self.path.resolve()), "test-instance", "owner", binding=self.binding)
        self.profiles["owner"] = owner
        code, output, error = self.run_cli("--json", "page", "picture", self.page, "--message", self.message,
                                           "--file", self.media, "--alt", "A survey diagram", "--noun", "diagram",
                                           "--pins", "[]")
        self.assertEqual(code, 0, (output, error))
        self.assertEqual(self.committed(json.loads(output.splitlines()[-1]))["picture_revision"], 1)
        code, output, error = self.run_cli("page", "show", self.page)
        self.assertEqual(code, 0, (output, error))
        self.assertIn("Diagram · A survey diagram", output)
        self.approve_first()
        offer = ("--json", "page", "picture", self.page, "--message", self.message,
                 "--file", self.media, "--alt", "A proposed map", "--operation", "offer-map")
        code, output, error = self.run_cli(*offer)
        self.assertEqual(code, 2, (output, error))
        self.assertEqual(json.loads(output)["error"]["code"], "INVALID_ARGUMENT")
        exact = self.run_cli(*offer, "--expected", "1")
        self.assertEqual(exact[0], 0, exact)
        replay = self.run_cli(*offer, "--expected", "1")
        self.assertEqual(replay[0], 0, replay)
        self.assertEqual(json.loads(exact[1]), json.loads(replay[1]))
        self.assertEqual(self.page_view()["picture_offer"]["alt"], "A proposed map")
        code, output, error = self.run_cli("page", "picture", self.page, "--remove", actor="owner")
        self.assertEqual(code, 0, (output, error))
        self.assertIn("picture revision 3", output)
        self.assertIsNone(self.page_view()["picture"])
        self.assertNotIn("picture_offer", self.page_view())

    def test_original_agent_can_remove_accepted_picture_and_keep_another_agents_offer(self):
        self.committed(self.write("set"))
        self.approve_first()
        proposed = self.carrier("agent-b-picture", actor="agent-b")
        self.committed(self.write("set", 1, actor="agent-b", message_id=proposed, media_id="agent-b-picture"))
        self.assertEqual(self.page_view(actor="agent-a")["picture_revision"], 2)
        code, output, error = self.run_cli("page", "picture", self.page, "--remove")
        self.assertEqual(code, 0, (output, error))
        self.assertIsNone(self.page_view()["picture"])
        self.assertEqual(self.page_view()["picture_offer"]["message_id"], proposed)

    def test_picture_probes_use_existing_keys_without_base_table_scans(self):
        from aim_next import wiki_pictures
        from aim_next.research_wikis import HOME_PAGE_WITH_PICTURE

        args = {"wiki": self.wiki, "target": self.page, "page": self.page, "workspace": "w1",
                "section": "About", "row": "north jetty", "topic": "t1", "message": self.message,
                "media": self.media, "actor": "owner", "author": "agent-a", "hold_since": 0}
        probes = {
            "PICTURE_STATE": (self.page,), "PICTURE_APPROVAL_WIKI": (self.page,),
            "PICTURE_CARRIER": args, "PICTURE_FILE": args, "PICTURE_PAGE_PIN": args, "PICTURE_ROW_PIN": args, "PICTURE_ABOUT_PIN": args,
        }
        db, _ = _connect(self.path)
        with closing(db):
            for name, params in probes.items():
                with self.subTest(probe=name):
                    plan = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + getattr(wiki_pictures, name), params)]
                    self.assertTrue(any(row.startswith("SEARCH ") for row in plan), plan)
                    self.assertFalse(any(row.startswith("SCAN ") and row != "SCAN CONSTANT ROW" for row in plan), plan)
            home_plan = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + HOME_PAGE_WITH_PICTURE, (self.wiki, "w1"))]
            self.assertTrue(any("SEARCH picture" in row and "(page_id=? AND section=?)" in row for row in home_plan),
                            home_plan)
