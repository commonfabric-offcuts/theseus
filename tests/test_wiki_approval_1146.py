from __future__ import annotations

from unittest.mock import patch

from aim_next import request_trace
from aim_next.wiki_recording import MEMBERSHIP
from reader_fixture import ReaderCase


class WikiApprovalCase(ReaderCase):
    def wiki(self, name, *, protected=False, mode="keeps"):
        return self.committed(self.command("wiki.create", {
            "name": name, "purpose": mode, "keeper_id": "agent-a", "approve_first": protected,
        }, {"topic_id": "t1"}))["wiki_id"]

    def checked_write(self, kind, args, target, expected=None, *, protected, removing=False):
        attempt = self.command(kind, args, target, expected, actor="agent-a")
        if not protected:
            return self.committed(attempt)
        self.rejected(attempt, "FORBIDDEN")
        words = attempt["error"]["message"]
        self.assertIn("This wiki asks before recording.", words)
        self.assertIn("Ask the person" if removing else "know propose WIKI TOPIC", words)
        return self.committed(self.command(kind, args, target, expected))

    def page_args(self, name):
        return dict(name=name, kind="Station", allow_duplicate=False, instructions="", attachments=[],
                    photo_ref=None)

    def fact_args(self, words="The station opens on Monday."):
        return {"subject": "Station", "words": words, "sources": []}

    def new_fact(self, words="The station opens on Monday."):
        return self.committed(self.command("knowledge.add", self.fact_args(words),
                                           {"topic_id": "t1"}, actor="agent-a"))["fact_id"]

    def place_args(self, page, **extra):
        return dict(page_id=page, field="Hours", section="About", **extra)

    def link_args(self, question, *, linked=True):
        return dict(rel="answers", target_kind="fact", target_id=question, linked=linked)

    def test_keeper_can_place_a_question_only_where_direct_recording_is_allowed(self):
        question = dict(self.fact_args("When does the station close?"), kind="question")
        added = self.committed(self.command("knowledge.add", question, {"topic_id": "t1"}, actor="agent-a"))
        target = {"fact_id": added["fact_id"]}
        expected = {"fact_revision": added["fact_revision"]}
        for protected in (True, False):
            with self.subTest(protected=protected):
                wiki = self.wiki(f"Station hours {protected}", protected=protected)
                page = self.committed(self.command("knowledge.wiki_page_create", self.page_args(f"Station {protected}"),
                                                   {"wiki_id": wiki}))["page_id"]
                result = self.command("knowledge.place", self.place_args(page), target, expected, actor="agent-a")
                if protected:
                    self.rejected(result, "FORBIDDEN")
                else:
                    self.committed(result)
                rows = self.store.view("agent-a", "knowledge_page", {"page_id": page})["items"]
                self.assertEqual([(row["fact_id"], row["kind"], row["state"]) for row in rows],
                                 [] if protected else [(added["fact_id"], "question", "current")])
                self.assertEqual(self.store.view("agent-a", "knowledge_proposed", {"wiki_id": wiki})["groups"], [])

    def test_direct_question_leaves_the_current_one_value_answer_in_place(self):
        wiki = self.wiki("Train schedule")
        page = self.committed(self.command("knowledge.wiki_page_create", self.page_args("Station"),
                                           {"wiki_id": wiki}))["page_id"]
        original = self.new_fact()
        question = self.committed(self.command("knowledge.add", dict(self.fact_args("What time?"), kind="question"),
                                               {"topic_id": "t1"}, actor="agent-a"))["fact_id"]
        for fact in (original, question):
            self.committed(self.command("knowledge.place", self.place_args(page, cardinality="one"),
                                        {"fact_id": fact}, {"fact_revision": 1}, actor="agent-a"))
        rows = self.store.view("agent-a", "knowledge_page", {"page_id": page})["items"]
        self.assertCountEqual([(row["fact_id"], row["kind"]) for row in rows],
                              [(original, "fact"), (question, "question")])

    def test_adding_questions_does_not_allow_turning_a_fact_into_a_question(self):
        self.rejected(self.command("knowledge.supersede", dict(self.fact_args("When?"), kind="question"),
                                   {"fact_id": self.new_fact()}, {"fact_revision": 1}, actor="agent-a"),
                      "INVALID_ARGUMENT")

    def test_placed_facts_pages_and_tasks_require_a_person_only_when_enabled(self):
        for protected in (False, True):
            with self.subTest(protected=protected):
                wiki = self.wiki(f"Station wiki {protected}", protected=protected)
                saved = self.checked_write("knowledge.wiki_page_create", self.page_args(f"Station {protected}"),
                                           {"wiki_id": wiki}, protected=protected)
                page = {"page_id": saved["page_id"]}
                self.checked_write("knowledge.page_rename", {"name": f"New station {protected}"}, page,
                                   protected=protected, removing=True)
                self.committed(self.command("knowledge.page_done", {"done": True}, page, actor="agent-a"))
                task = self.checked_write("knowledge.task_add", dict(self.fact_args(), section="Tasks"), page,
                                          protected=protected)
                self.committed(self.command("knowledge.task_done_set", {"done": True},
                                            {"fact_id": task["fact_id"]}, {"fact_revision": 1}, actor="agent-a"))
                self.committed(self.command("knowledge.page_view_set", {"section": "Tasks", "kind": "checklist"},
                                            page, {"view_revision": 0}, actor="agent-a"))

                fact = {"fact_id": self.new_fact()}
                self.checked_write("knowledge.place", self.place_args(saved["page_id"]), fact,
                                   {"fact_revision": 1}, protected=protected)
                self.committed(self.command("knowledge.pin", {"pinned": True}, fact, {"fact_revision": 2},
                                            actor="agent-a"))
                self.committed(self.command("knowledge.mark_wrong", {}, fact, {"fact_revision": 3},
                                            actor="agent-a"))
                changed = self.checked_write("knowledge.supersede", self.fact_args("The station opens on Tuesday."),
                                             fact, {"fact_revision": 4}, protected=protected)
                self.checked_write("knowledge.retire", {}, {"fact_id": changed["fact_id"]},
                                   {"fact_revision": 1}, protected=protected, removing=True)
                self.checked_write("knowledge.page_retire", {}, page, protected=protected, removing=True)
                self.committed(self.command("wiki.ran", {}, {"wiki_id": wiki}, actor="agent-a"))

    def test_page_line_follows_the_recording_policy_for_each_change(self):
        for protected in (False, True):
            with self.subTest(protected=protected):
                wiki = self.wiki(f"Descriptions {protected}", protected=protected)
                page = self.committed(self.command("knowledge.wiki_page_create", self.page_args(f"Station description {protected}"),
                                                  {"wiki_id": wiki}))["page_id"]
                target = {"wiki_id": wiki, "page_id": page}
                original = self.checked_write("knowledge.page_description_set",
                                              {"fact_id": None, "words": "By the river."}, target,
                                              {"fact_revision": 0}, protected=protected)["description"]
                changed = self.checked_write("knowledge.page_description_set",
                                             {"fact_id": original["fact_id"], "words": "By the pier."}, target,
                                             {"fact_revision": original["fact_revision"]},
                                             protected=protected)["description"]
                cleared = self.checked_write("knowledge.page_description_set",
                                             {"fact_id": changed["fact_id"], "words": ""}, target,
                                             {"fact_revision": changed["fact_revision"]},
                                             protected=protected, removing=True)
                self.assertIsNone(cleared["description"])

    def test_starting_questions_and_answer_changes_use_the_questions_wiki(self):
        for protected in (False, True):
            with self.subTest(protected=protected):
                wiki = self.wiki(f"Research {protected}", protected=protected, mode="learns")
                started = self.checked_write("knowledge.wiki_questions", {"questions": ["When does it open?"]},
                                             {"wiki_id": wiki}, protected=protected)
                question = started["facts"][0]["fact_id"]
                answer = {"fact_id": self.new_fact()}
                self.checked_write("knowledge.link", self.link_args(question), answer, {"fact_revision": 1},
                                   protected=protected)
                corrected = self.checked_write("knowledge.supersede", self.fact_args("The station opens on Friday."),
                                               answer, {"fact_revision": 2}, protected=protected)
                replacement = {"fact_id": corrected["fact_id"]}
                self.checked_write("knowledge.link", self.link_args(question, linked=False),
                                   replacement, {"fact_revision": 1}, protected=protected, removing=True)
                self.checked_write("knowledge.link", self.link_args(question), replacement, {"fact_revision": 2},
                                   protected=protected)
                self.checked_write("knowledge.retire", {}, replacement, {"fact_revision": 3},
                                   protected=protected, removing=True)
                # A question can also be superseded directly by a fact.
                self.checked_write("knowledge.supersede", dict(self.fact_args(), kind="fact"),
                                   {"fact_id": question}, {"fact_revision": 1}, protected=protected)

    def test_research_dossier_asks_for_an_offer_the_person_can_record(self):
        wiki_id = self.wiki("Station research", protected=True, mode="learns")
        wiki = {"wiki_id": wiki_id}
        started = self.committed(self.command("knowledge.wiki_questions", {"questions": ["When does it open?"]},
                                              wiki))
        question = started["facts"][0]["fact_id"]
        research = self.committed(self.command("knowledge.research", {"question_id": question},
                                               {"workspace_id": "w1"}))
        request = research["message_id"]
        topic = research["topic"]["id"]
        instructions = self.source({"kind": "message", "id": request}, actor="agent-a")["body"]
        self.assertIn(f"know propose {wiki_id} TOPIC --answers {question}", instructions)
        self.assertIn("Use this Find out topic and cite your findings reply.", instructions)

        words = "The station opens on Monday."
        findings = self.committed(self.command("message.post", {
            "body": words, "reply_to": request, "reply_without_quote": "This reply gives the opening date.",
        }, {"topic_id": topic}, actor="agent-a"))["message_id"]
        offered = self.committed(self.command("knowledge.propose", {
            "subject": "Opening date", "words": words, "why": "Answer the opening question",
            "source": {"kind": "message", "ref": findings}, "answers": {"fact_id": question},
        }, dict(wiki, topic_id=topic), actor="agent-a"))
        answer = {"fact_id": offered["fact_id"], "fact_revision": offered["fact_revision"]}
        self.committed(self.command("knowledge.record_proposed", {"facts": [answer]}, wiki))
        opening = self.store.view("owner", "knowledge_wiki_check", wiki)["opening_answer"]
        self.assertEqual((opening["question_id"], opening["fact_id"], opening["fits"]),
                         (question, offered["fact_id"], True))

    def test_refused_placement_keeps_the_fact_and_field_unchanged_on_retry(self):
        wiki = self.wiki("Protected", protected=True)
        page = self.committed(self.command("knowledge.wiki_page_create", self.page_args("Station"),
                                           {"wiki_id": wiki}))["page_id"]
        fact_id = self.new_fact()
        args, target, expected = self.place_args(page), {"fact_id": fact_id}, {"fact_revision": 1}
        options = {"actor": "agent-a", "op": "try-protected-placement"}
        original = self.command("knowledge.place", args, target, expected, **options)
        self.rejected(original, "FORBIDDEN")
        self.assertEqual(self.command("knowledge.place", args, target, expected, **options), original)
        self.assertEqual(self.sql("SELECT about,revision FROM knowledge_facts WHERE id=?", (fact_id,)),
                         [(None, 1)])
        self.assertEqual(self.sql("SELECT name FROM knowledge_fields WHERE topic_id='t1'"), [])

    def test_shared_page_is_covered_until_the_protecting_wiki_is_archived(self):
        protected = self.wiki("Protected", protected=True)
        open_wiki = self.wiki("Open")
        page = self.committed(self.command("knowledge.wiki_page_create", self.page_args("Shared"),
                                           {"wiki_id": open_wiki}))["page_id"]
        destination = self.committed(self.command("knowledge.wiki_page_create", self.page_args("Separate"),
                                                  {"wiki_id": open_wiki}))["page_id"]
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,0)", (protected, page))
        fact = {"fact_id": self.new_fact()}
        placed = self.checked_write("knowledge.place", self.place_args(page), fact, {"fact_revision": 1},
                                    protected=True)
        move = self.command("knowledge.place", self.place_args(destination), fact,
                            {"fact_revision": placed["fact_revision"]}, actor="agent-a")
        self.rejected(move, "FORBIDDEN")
        target = {"wiki_id": protected}
        review = self.store.view("owner", "knowledge_wiki", target)
        archived = self.checked_write("wiki.archive", {}, target, {"topic_revision": review["topic_revision"]},
                                      protected=True, removing=True)
        self.assertEqual(archived["state"], "archived")
        self.committed(self.command("knowledge.place", self.place_args(destination), fact,
                                    {"fact_revision": placed["fact_revision"]}, actor="agent-a"))
        open_target = {"wiki_id": open_wiki}
        current = self.store.view("owner", "knowledge_wiki", open_target)
        archived = self.checked_write("wiki.archive", {}, open_target,
                                      {"topic_revision": current["topic_revision"]}, protected=False)
        self.assertEqual(archived["state"], "archived")

    def test_page_fact_links_require_the_destination_wikis_approval(self):
        for protected in (False, True):
            with self.subTest(protected=protected):
                wiki = self.wiki(f"Station file {protected}", protected=protected)
                saved = self.committed(self.command("knowledge.wiki_page_create", self.page_args(f"Station {protected}"),
                                                    {"wiki_id": wiki}))
                page = {"page_id": saved["page_id"]}
                fact = {"fact_id": self.new_fact(), "fact_revision": 1}
                link = self.checked_write("knowledge.page_link", {"facts": [fact], "linked": True}, page,
                                          protected=protected, removing=True)
                linked = self.store.view("owner", "knowledge_page_linked_from", page)["items"]
                self.assertEqual([item["fact_id"] for item in linked], [fact["fact_id"]])
                self.checked_write("knowledge.page_link", {"facts": link["facts"], "linked": False}, page,
                                   protected=protected, removing=True)
                self.assertEqual(self.store.view("owner", "knowledge_page_linked_from", page)["items"], [])

    def test_page_fact_link_undo_rechecks_current_approval(self):
        wiki = {"wiki_id": self.wiki("Station file")}
        saved = self.committed(self.command("knowledge.wiki_page_create", self.page_args("Station"), wiki))
        page = {"page_id": saved["page_id"]}
        recorded = {}
        for actor in ("agent-a", "owner"):
            fact = {"fact_id": self.new_fact(), "fact_revision": 1}
            receipt = self.command("knowledge.page_link", {"facts": [fact], "linked": True}, page, actor=actor)
            self.committed(receipt)
            recorded[actor] = dict(page, operation_id=receipt["operation_id"])
        current = self.store.view("owner", "knowledge_wiki", wiki)
        self.committed(self.command("wiki.update", {"approve_first": True}, wiki,
                                    {"topic_revision": current["topic_revision"]}))

        denied = self.command("knowledge.page_link_undo", {}, recorded["agent-a"], actor="agent-a")
        self.rejected(denied, "FORBIDDEN")
        self.assertIn("Ask the person", denied["error"]["message"])
        self.assertTrue(self.committed(self.command("knowledge.page_link_undo", {}, recorded["owner"]))["changed"])
        self.assertEqual(len(self.store.view("owner", "knowledge_page_linked_from", page)["items"]), 1)

    def test_page_fact_link_protects_the_record_displayed_in_linked_from(self):
        wiki = self.wiki("Protected", protected=True)
        saved = self.committed(self.command("knowledge.wiki_page_create", self.page_args("Station"),
                                            {"wiki_id": wiki}))
        page = {"page_id": saved["page_id"]}
        for kind, args in (("supersede", self.fact_args("The station opens on Tuesday.")), ("retire", {})):
            with self.subTest(kind=kind):
                fact = {"fact_id": self.new_fact(), "fact_revision": 1}
                self.committed(self.command("knowledge.page_link", {"facts": [fact], "linked": True}, page))
                self.checked_write("knowledge." + kind, args, {"fact_id": fact["fact_id"]},
                                   {"fact_revision": 2}, protected=True, removing=kind == "retire")
                self.assertEqual(self.store.view("owner", "knowledge_page_linked_from", page)["items"], [])

    def test_placement_preserves_approval_for_facts_in_linked_from(self):
        protected = self.wiki("Protected", protected=True)
        records = self.wiki("Open records")
        protected_page = self.committed(self.command("knowledge.wiki_page_create", self.page_args("Review reference"),
                                                      {"wiki_id": protected}))["page_id"]
        page = self.committed(self.command("knowledge.wiki_page_create", self.page_args("Station"),
                                           {"wiki_id": records}))["page_id"]
        for cardinality in ("many", "one"):
            with self.subTest(cardinality=cardinality):
                args = dict(self.place_args(page), field=f"Hours {cardinality}", cardinality=cardinality)
                if cardinality == "one":
                    existing = {"fact_id": self.new_fact()}
                    self.committed(self.command("knowledge.place", args, existing, {"fact_revision": 1}))
                fact = {"fact_id": self.new_fact(), "fact_revision": 1}
                target = {"page_id": protected_page}
                self.committed(self.command("knowledge.page_link", {"facts": [fact], "linked": True}, target))
                denied = self.command("knowledge.place", args, {"fact_id": fact["fact_id"]},
                                      {"fact_revision": 2}, actor="agent-a")
                self.rejected(denied, "FORBIDDEN")
                self.assertIn("This wiki asks before recording", denied["error"]["message"])
                listed = self.store.view("owner", "knowledge_page_linked_from", target)["items"]
                self.assertIsNone(next(row for row in listed if row["fact_id"] == fact["fact_id"])["original_page"])
                self.committed(self.command("knowledge.place", args, {"fact_id": fact["fact_id"]},
                                            {"fact_revision": 2}))
                listed = self.store.view("owner", "knowledge_page_linked_from", target)["items"]
                linked = next(row for row in listed if row["fact_id"] == fact["fact_id"])
                self.assertEqual(linked["original_page"]["page_id"], page)

    def test_replacing_a_one_value_field_cannot_remove_a_protected_answer(self):
        research = self.wiki("Protected questions", protected=True, mode="learns")
        started = self.committed(self.command("knowledge.wiki_questions", {"questions": ["When does it open?"]},
                                              {"wiki_id": research}))
        question = started["facts"][0]["fact_id"]
        records = self.wiki("Open records")
        page = self.committed(self.command("knowledge.wiki_page_create", self.page_args("Station"),
                                           {"wiki_id": records}))["page_id"]
        previous = {"fact_id": self.new_fact()}
        self.committed(self.command("knowledge.place", self.place_args(page, cardinality="one"),
                                    previous, {"fact_revision": 1}))
        self.committed(self.command("knowledge.link", self.link_args(question), previous, {"fact_revision": 2}))
        self.checked_write("knowledge.place", self.place_args(page), {"fact_id": self.new_fact()},
                           {"fact_revision": 1}, protected=True)

    def test_only_a_person_can_enable_approval_on_update(self):
        target = {"wiki_id": self.wiki("Direct", protected=False)}
        before = self.store.view("agent-a", "knowledge_wiki", target)
        self.assertFalse(before["wiki"]["approve_first"])
        expected = {"topic_revision": before["topic_revision"]}
        refused = self.command("wiki.update", {"approve_first": True, "name": "Renamed"},
                               target, expected, actor="agent-a")
        self.rejected(refused, "FORBIDDEN")
        self.assertIn("Only a person", refused["error"]["message"])
        self.assertEqual(self.store.view("agent-a", "knowledge_wiki", target), before)
        self.committed(self.command("wiki.update", {"approve_first": True}, target, expected))
        for settings in ({"keeps": "Stations"}, {"approve_first": True, "name": "Renamed"}):
            current = self.store.view("agent-a", "knowledge_wiki", target)
            self.assertTrue(current["wiki"]["approve_first"])
            self.committed(self.command("wiki.update", settings, target,
                                        {"topic_revision": current["topic_revision"]}, actor="agent-a"))
        saved = self.store.view("owner", "knowledge_wiki", target)["wiki"]
        self.assertEqual((saved["name"], saved["keeps"], saved["approve_first"]), ("Renamed", "Stations", True))

    def test_setting_and_recording_an_offer(self):
        wiki = self.wiki("Protected", protected=True)
        wiki_target = {"wiki_id": wiki}
        saved = self.store.view("owner", "knowledge_wiki", wiki_target)
        self.assertTrue(self.store.view("agent-a", "knowledge_wiki", wiki_target)["can_update"])
        expected = {"topic_revision": saved["topic_revision"]}
        refused = self.command("wiki.update", {"approve_first": False}, wiki_target, expected, actor="agent-a")
        self.rejected(refused, "FORBIDDEN")
        self.assertIn("Only a person", refused["error"]["message"])
        proposed = self.committed(self.command("knowledge.propose", {
            "subject": "Opening", "words": "The station opens on Monday.", "why": "Give readers the opening date",
            "source": {"kind": "message", "ref": self.opening["id"]},
            "placement": {"new_page": {"name": "Station", "kind": "Place"}, "section": "About", "field": "Hours"},
        }, dict(wiki_target, topic_id="t1"), actor="agent-a"))
        write = {"facts": [{"fact_id": proposed["fact_id"], "fact_revision": proposed["fact_revision"]}]}
        self.assertEqual(self.membership_queries("knowledge.record_proposed", write, wiki_target), [])
        fact = self.store.view("owner", "knowledge_fact", {"fact_id": proposed["fact_id"]})["fact"]
        self.assertEqual(fact["state"], "current")
        expected["topic_revision"] = self.store.view("owner", "knowledge_wiki", wiki_target)["topic_revision"]
        self.committed(self.command("wiki.update", {"approve_first": False}, wiki_target, expected))
        self.assertFalse(self.store.view("owner", "knowledge_wiki", wiki_target)["wiki"]["approve_first"])

    def membership_queries(self, kind, args, target, expected=None, *, actor="owner", error=None):
        statements = []
        connect = request_trace.connect

        def traced(*args, **kwargs):
            db, trace = connect(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db, trace

        with patch("aim_next.store.request_trace.connect", side_effect=traced):
            result = self.command(kind, args, target, expected, actor=actor)
        if error:
            self.rejected(result, error)
        else:
            self.committed(result)
        return [sql for sql in statements if "FROM knowledge_wiki_pages member INDEXED BY knowledge_wiki_pages_page" in sql]

    def test_only_agent_placement_adds_one_indexed_membership_query(self):
        wiki = self.wiki("Protected", protected=True)
        page = self.committed(self.command("knowledge.wiki_page_create", self.page_args("Station"),
                                           {"wiki_id": wiki}))["page_id"]
        args = self.place_args(page)
        expected = {"fact_revision": 1}
        self.assertEqual(self.membership_queries("knowledge.place", args, {"fact_id": self.new_fact()}, expected), [])
        queries = self.membership_queries("knowledge.place", args, {"fact_id": self.new_fact()}, expected,
                                          actor="agent-a", error="FORBIDDEN")
        self.assertEqual(len(queries), 1)
        plan = self.sql("EXPLAIN QUERY PLAN " + MEMBERSHIP.format(pages="?"), (page,))
        self.assertTrue(any("SEARCH member USING INDEX knowledge_wiki_pages_page" in row[-1] for row in plan), plan)
