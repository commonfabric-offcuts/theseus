"""Request-scoped Wiki controls for the private HTTP fixture."""

from __future__ import annotations

import sys


def wiki_control(request, *, command, store, actor, path, on_team, published, sources, sqlite3):
    if "--wiki-new-wiki-fixture" in sys.argv and request["method"] == "wiki_new_researcher":
        on_team("wiki-new-team")
        agent = "fixture-notebook-agent"
        command("knowledge.research_agent", "wiki-new-researcher", {"agent_id": agent},
                {"workspace_id": "w1"})
        answer = store().view(actor, "knowledge_wiki_setup", {"topic_id": "t1"})
    elif "--wiki-archivist-fixture" in sys.argv and request["method"] == "wiki_archivist_setup":
        keeper = on_team("wiki-archivist")
        wiki = command("wiki.create", "archivist-wiki", {
            "name": "Rivera household", "purpose": "keeps", "keeper_id": keeper,
        }, {"topic_id": "t1"})["result"]["wiki_id"]
        unstaffed = command("wiki.create", "unstaffed-wiki", {
            "name": "Unstaffed records", "purpose": "keeps",
        }, {"topic_id": "t1"})["result"]["wiki_id"]
        pages = {}
        for name, target in [("Sam Rivera", wiki), ("Jordan Rivera", wiki), ("Alex Rivera", unstaffed)]:
            page = command("knowledge.wiki_page_create", "archivist-page-" + name.split()[0], {
                "name": name, "kind": "Person", "allow_duplicate": False,
                "instructions": "", "attachments": [], "photo_ref": None,
            }, {"wiki_id": target})["result"]["page_id"]
            pages[name] = page
        passport = command("knowledge.add", "archivist-passport", {
            "subject": "Sam", "words": "Passport ending 0123", "sources": [],
        }, {"topic_id": "t1"})["result"]
        command("knowledge.place", "archivist-original-placement", {
            "page_id": pages["Sam Rivera"], "field": "Passport", "section": "About",
        }, {"fact_id": passport["fact_id"]}, {"fact_revision": passport["fact_revision"]})
        answer = {"wiki": wiki, "pages": pages, "keeper": keeper, "passport": passport["fact_id"]}
    elif "--wiki-archivist-fixture" in sys.argv and request["method"] == "wiki_archivist_share_page":
        answer = command("knowledge.page_create", "archivist-shared-page", {
            "name": "Morgan Rivera", "kind": "Person",
        }, {"topic_id": request["topic_id"]})["result"]
        with sqlite3.connect(str(path)) as fixture_db:
            fixture_db.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                               (request["wiki"], answer["page_id"], 8))
    elif "--wiki-archivist-fixture" in sys.argv and request["method"] == "wiki_archivist_refresh":
        answer = command("knowledge.wiki_page_create", request["operation_id"], {
            "name": request["name"], "kind": "Person", "allow_duplicate": False,
            "instructions": "", "attachments": [], "photo_ref": None,
        }, {"wiki_id": request["wiki"]})["result"]
    elif "--wiki-archivist-fixture" in sys.argv and request["method"] == "wiki_archivist_new_wiki":
        answer = command("knowledge.propose", "archivist-offer-unrelated-wiki", {
            "subject": "Shorebirds", "words": "The harbor has a shorebird survey.",
            "why": "Belongs in a separate Wiki",
            "source": {"kind": "message", "ref": request["message_id"]},
            "new_wiki": {"name": "Shorebirds"},
        }, {"wiki_id": request["wiki"], "topic_id": "t1"}, sender=request["keeper"])
    elif "--wiki-archivist-fixture" in sys.argv and request["method"] == "wiki_archivist_offer":
        source_ref = {"kind": "message", "ref": request["message_id"]}
        wiki = {"wiki_id": request["wiki"], "topic_id": "t1"}
        place = {"page_id": request["page_id"], "section": "Travel"}
        proposals = [
            {"kind": "move", "move": {"fact_id": request["passport"]},
             "placement": dict(place, field="Passport")},
            {"kind": "question", "subject": "Global Entry", "words": "What is Sam’s Global Entry number?",
             "placement": dict(place, field="Global Entry")},
            {"kind": "question", "subject": "Frequent flyer", "words": "What is Sam’s frequent-flyer number?",
             "placement": dict(place, field="Frequent flyer")},
        ]
        answer = [command("knowledge.propose", "archivist-offer-" + str(index), {
            **proposal, "source": source_ref, "why": "Requested by the reader",
        }, wiki, sender=request["keeper"])["result"] for index, proposal in enumerate(proposals)]
    elif "--wiki-archivist-fixture" in sys.argv and request["method"] == "wiki_archivist_more_offers":
        wiki = {"wiki_id": request["wiki"], "topic_id": "t1"}
        source = {"kind": "message", "ref": request["message_id"]}
        for number in range(13):
            result = command("knowledge.propose", f"archivist-more-offers-{number}", {
                "kind": "question", "subject": f"Travel detail {number + 1}",
                "words": f"What is travel detail {number + 1}?", "source": source,
                "why": "Requested by the reader",
                "placement": {"page_id": request["page_id"], "section": "Travel", "field": "Detail"},
            }, wiki, sender=request["keeper"])
            assert result["status"] == "committed", result
        answer = {"count": 13}
    elif '--wiki-keeper-fixture' in sys.argv and request['method'] == 'wiki_keeper_setup':
        keepers = ['fixture-keeper-a', 'fixture-keeper-b']
        for keeper in keepers:
            revision = store().view(actor, 'workspace', {'workspace_id': 'w1'})['workspace']['version']
            command('workspace.member_set', 'wiki-keeper-' + keeper, {'actor_id': keeper, 'present': True},
                    {'workspace_id': 'w1'}, {'workspace_revision': revision})
        keeps = command('wiki.create', 'wiki-keeper-keeps', {
            'name': 'Family records', 'purpose': 'keeps', 'keeps': 'Care and service dates',
        }, {'topic_id': 't1'})['result']['wiki_id']
        learns = command('wiki.create', 'wiki-keeper-learns', {
            'name': 'Coastal research', 'purpose': 'learns', 'keeper_id': keepers[1],
        }, {'topic_id': 't1'})['result']['wiki_id']
        command('knowledge.wiki_questions', 'wiki-keeper-starting-questions', {
            'questions': ['Which birds return to the coast in June?'],
        }, {'wiki_id': learns})
        owner = 'fixture-other-person'
        reader_topic = command('workspace.create', 'wiki-keeper-reader-outcome', {
            'id': 'keeper-reader-outcome', 'title': 'Shared reference', 'team': [actor, *keepers],
        }, sender=owner)['result']['conversation_id']
        command('wiki.create', 'wiki-keeper-reader', {
            'name': 'Shared records', 'purpose': 'keeps', 'keeper_id': keepers[0],
        }, {'topic_id': reader_topic}, sender=owner)
        answer = {'keeps': keeps, 'learns': learns, 'reader_topic': reader_topic}
        if request.get('fallback'):
            command('knowledge.research_agent', 'wiki-fallback-keeper',
                    {'agent_id': keepers[1]}, {'workspace_id': 'w1'})
            fallback = command('wiki.create', 'wiki-keeper-fallback', {
                'name': 'Fallback research', 'purpose': 'learns',
            }, {'topic_id': 't1'})['result']['wiki_id']
            answer['fallback'] = fallback
    elif '--wiki-keeper-fixture' in sys.argv and request['method'] == 'wiki_keeper_touch_topic':
        revision = store().view(actor, 'topic', {'topic_id': 't1'})['topic']['version']
        keeper = request.get('keeper', 'fixture-keeper-a')
        answer = command('participation.set', 'wiki-keeper-participation-' + keeper,
                         {'actor_id': keeper, 'present': True},
                         {'topic_id': 't1'}, {'topic_revision': revision})
    elif '--wiki-keeper-fixture' in sys.argv and request['method'] == 'wiki_keeper_long_name':
        wiki_id = request['wiki_id']
        keeper_id, name = 'fixture-keeper-a', 'Archivist' + 'Reference' * 11
        revision = store().view(actor, 'knowledge_wiki', {'wiki_id': wiki_id})['topic_revision']
        command('wiki.update', 'wiki-keeper-long-name', {'keeper_id': keeper_id},
                {'wiki_id': wiki_id}, {'topic_revision': revision})
        with sqlite3.connect(str(path)) as fixture_db:
            fixture_db.execute('UPDATE actors SET name=? WHERE id=?', (name, keeper_id))
        answer = {'name': name}
    elif '--wiki-keeper-fixture' in sys.argv and request['method'] == 'wiki_keeper_change':
        wiki_id = request['wiki_id']
        revision = store().view(actor, 'knowledge_wiki', {'wiki_id': wiki_id})['topic_revision']
        operation = request.get('operation_id', 'wiki-keeper-other-editor')
        answer = command('wiki.update', operation, {'keeper_id': request['keeper_id']},
                         {'wiki_id': wiki_id}, {'topic_revision': revision})
    elif "--wiki-suggestions-fixture" in sys.argv and request["method"] == "wiki_suggestions_setup":
        from unittest.mock import patch
        agent = on_team("wiki-suggestions")
        managed_topic = {"topic_id": "t1"}
        other = "fixture-other-person"
        shared_topic = {"topic_id": command("workspace.create", "wiki-suggestions-shared", {
            "id": "wiki-suggestions-shared", "title": "Shared records", "team": [actor, agent],
        }, sender=other)["result"]["conversation_id"]}
        result = {}
        for key, name, topic, owner, keeper, names in [
            ("managed", "Household records", managed_topic, actor, None,
             ["Orchard", "Trail maps", "Garden", "Birds", "Watersheds", "Shorebirds"]),
            ("shared", "Shared survey", shared_topic, other, agent, ["Travel archive"]),
        ]:
            wiki = command("wiki.create", f"wiki-suggestions-{key}-create", {
                "name": name, "purpose": "keeps", "keeper_id": keeper,
            }, topic, sender=owner)["result"]["wiki_id"]
            source = command("message.post", f"wiki-suggestions-{key}-source", {
                "body": "A week of field observations.",
                "divergence_reason": "A sourced fact for the fixture.",
            }, topic, sender=owner)["result"]["message_id"]
            facts = []
            for index, suggestion in enumerate(names):
                with patch("aim_next.wiki_proposals._now_ms", return_value=1000 + index):
                    facts.append(command("knowledge.propose", f"wiki-suggestions-{key}-{index}", {
                        "subject": suggestion, "words": f"The first survey noted {suggestion}.",
                        "why": "Outside Keeps", "source": {"kind": "message", "ref": source},
                        "new_wiki": {"name": suggestion},
                    }, {"wiki_id": wiki, **topic}, sender=agent)["result"])
            result[key] = {"wiki": wiki, "source": source, "facts": facts, **topic}
        answer = result
    elif "--wiki-suggestions-fixture" in sys.argv and request["method"] == "wiki_suggestions_park":
        wiki = request["wiki"]
        shown = store().view(actor, "knowledge_wiki_suggestions", {"wiki_id": wiki})
        group = next(item for item in shown["items"] if item["name"] == request["name"])
        answer = command("knowledge.dismiss_wiki_suggestion", "fixture-park-" + group["id"],
                         {"open_facts": group["open_facts"]},
                         {"wiki_id": wiki, "suggestion_id": group["id"]})["result"]
    elif "--wiki-suggestions-fixture" in sys.argv and request["method"] == "wiki_suggestions_late":
        answer = command("knowledge.propose", "wiki-suggestions-late", {
            "subject": "Shorebirds", "words": "The next survey counted five shorebirds.",
            "why": "Outside Keeps", "source": {"kind": "message", "ref": request["source"]},
            "new_wiki": {"name": "Shorebirds"},
        }, {"wiki_id": request["wiki"], "topic_id": "t1"}, sender="fixture-notebook-agent")["result"]
    elif "--wiki-questions-fixture" in sys.argv and request["method"] == "wiki_answered_setup":
        topic = {"topic_id": "t1"}

        def recorded(kind, suffix, args, target, expected=None):
            receipt = command(kind, "answered-1141-" + suffix, args, target, expected or {})
            assert receipt["status"] == "committed", receipt
            return receipt["result"]

        wiki = recorded("wiki.create", "wiki", {
            "name": "Pier Survey", "purpose": "learns",
        }, topic)["wiki_id"]
        starting = recorded("knowledge.wiki_questions", "questions", {"questions": [
            "Which gate is open?", "Who checked the pier?", "What is still unknown?",
        ]}, {"wiki_id": wiki})
        single, multiple, pending = (fact["fact_id"] for fact in starting["facts"])
        question_page = recorded("knowledge.page_create", "question-page", {
            "name": "Pier Questions", "kind": "Record",
        }, topic)["page_id"]
        with sqlite3.connect(str(path)) as fixture_db:
            # Exercise the ordinary Wiki page renderer even when a
            # Learns Wiki has a dedicated research Home renderer.
            fixture_db.execute(
                "INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,1)",
                (wiki, question_page),
            )
            fixture_db.execute(
                "UPDATE knowledge_facts SET about=? WHERE id IN (?,?,?)",
                (question_page, single, multiple, pending),
            )

            fixture_db.execute(
                "INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES (?,'w1',?,?,1)",
                ("answered-survey", "Survey observations", actor),
            )
        survey = {"topic_id": "answered-survey"}

        def write_answer(key, words, question, source_topic=topic):
            fact = recorded("knowledge.add", key, {"subject": key, "words": words, "sources": []}, source_topic)
            return recorded("knowledge.link", key + "-link", {
                "rel": "answers", "target_kind": "fact", "target_id": question,
            }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})

        east = write_answer("east", (
            "The east gate is open. Follow the waterfront footpath from the ferry landing, "
            "and turn toward the pier at the first public noticeboard. The wider path "
            "continues past the storehouse and stays clear of the loading area. The gate "
            "opens toward the shore, so leave room for people arriving from the other "
            "direction. A harbor keeper checks the route on each morning round and "
            "updates the noticeboard when the tide or dock work interrupts access. "
            "The next check is on Thursday after the first ferry arrives."
        ), single)
        old = write_answer("older", "The keeper checked on Monday.", multiple, survey)
        other_page = recorded("knowledge.page_create", "other-page", {
            "name": "Observations", "kind": "Record",
        }, survey)["page_id"]
        placed = recorded("knowledge.place", "blank-value", {
            "page_id": other_page, "field": "Survey", "section": "About", "value": " ",
        }, {"fact_id": old["fact_id"]}, {"fact_revision": old["fact_revision"]})
        newest = write_answer("newest", "The survey team checked on Tuesday.", multiple)
        recorded("knowledge.mark_wrong", "contest", {}, {"fact_id": newest["fact_id"]},
                 {"fact_revision": newest["fact_revision"]})
        recorded("message.post", "discussion", {
            "body": "Yesterday’s survey is in the log.", "subjects": [{"kind": "fact", "ref": single}],
            "divergence_reason": "An isolated Wiki question discussion.",
        }, topic)
        recorded("message.post", "pending-discussion", {
            "body": "The estimate is still open.",
            "subjects": [{"kind": "fact", "ref": pending}],
        }, topic)
        answer = {"wiki": wiki, "page": question_page, "single": single, "multiple": multiple,
                  "pending": pending, "east": east["fact_id"], "old": old["fact_id"],
                  "newest": newest["fact_id"], "old_revision": placed["fact_revision"],
                  "east_revision": east["fact_revision"]}
    elif "--wiki-questions-fixture" in sys.argv and request["method"] == "wiki_answered_first_link":
        fact = command("knowledge.add", "answered-1141-late-answer", {
            "subject": "Harbor survey", "words": "The estimate is 20 meters.", "sources": [],
        }, {"topic_id": "t1"})["result"]
        answer = command("knowledge.link", "answered-1141-late-link", {
            "rel": "answers", "target_kind": "fact", "target_id": request["question"],
        }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
    elif "--wiki-questions-fixture" in sys.argv and request["method"] == "wiki_answered_dispute":
        fact_id = request["fact_id"]
        answer = command("knowledge.mark_wrong", "answered-1141-contest-" + fact_id, {},
                         {"fact_id": fact_id}, {"fact_revision": request["revision"]})
    elif "--wiki-questions-fixture" in sys.argv and request["method"] == "wiki_questions_setup":
        agent = on_team("wiki-questions")
        topic = {"topic_id": "t1"}

        def recorded(kind, key, args, target, expected=None, sender=None):
            receipt = command(kind, "wiki-questions-" + key, args, target, expected or {}, sender=sender)
            assert receipt["status"] == "committed", receipt
            return receipt["result"]

        wiki = recorded("wiki.create", "create", {
            "name": "Harbor Answers", "purpose": "keeps", "keeper_id": agent,
        }, topic)["wiki_id"]
        empty = recorded("wiki.create", "no-keeper", {
            "name": "Unkept Harbor", "purpose": "keeps",
        }, topic)["wiki_id"]
        recorded("knowledge.research_agent", "default-researcher", {"agent_id": agent},
                 {"workspace_id": "w1"})
        research = recorded("wiki.create", "research", {
            "name": "Research Harbor", "purpose": "learns",
        }, topic)["wiki_id"]
        other_topic = {"topic_id": "wiki-questions-shared-source"}
        with sqlite3.connect(str(path)) as fixture_db:
            fixture_db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                               "VALUES (?,'w1','Other harbor notes',?,1)",
                               (other_topic["topic_id"], actor))
        other = recorded("wiki.create", "other", {
            "name": "Other Harbor", "purpose": "keeps", "keeper_id": agent,
        }, other_topic)["wiki_id"]
        page_id = recorded("knowledge.page_create", "page", {
            "kind": "Place", "name": "West Pier",
        }, topic)["page_id"]
        with sqlite3.connect(str(path)) as fixture_db:
            fixture_db.executemany("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                                   [(wiki, page_id, 0), (empty, page_id, 0),
                                    (research, page_id, 1), (other, page_id, 0)])
        source = recorded("message.post", "dossier", {
            "body": "West Pier source notes", "divergence_reason": "A separate fixture source.",
        }, topic)["message_id"]

        def placed(key, field, words, *, section="Details", cardinality="many"):
            fact = recorded("knowledge.add", key, {
                "subject": field, "words": words, "sources": [],
            }, topic)
            return recorded("knowledge.place", key + "-place", {
                "page_id": page_id, "field": field, "section": section, "cardinality": cardinality,
            }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})

        def propose(key, field, words, **extra):
            return recorded("knowledge.propose", key, {
                "subject": field, "words": words, "why": "Fits the Harbor notebook",
                "source": {"kind": "message", "ref": source},
                "placement": {"page_id": page_id, "field": field, "section": "Details"},
                **extra,
            }, {"wiki_id": wiki, **topic}, sender=agent)["fact_id"]

        old = placed("former-berth", "Berth", "Former berth", cardinality="one")
        recorded("knowledge.retire", "retire-old", {}, {"fact_id": old["fact_id"]},
                 {"fact_revision": old["fact_revision"]})
        questions = {
            "inline": propose("tide-question", "Tide", "When is high\n tide?", kind="question"),
            "existing": propose("berth-question", "Berth", "Which berth does the ferry use?", kind="question"),
            "proposal": propose("wind-question", "Wind", "Which way is the wind blowing?", kind="question"),
        }
        recorded("knowledge.record_proposed", "record-questions", {
            "facts": [{"fact_id": fact_id, "fact_revision": 1} for fact_id in questions.values()],
        }, {"wiki_id": wiki})
        other_source = recorded("message.post", "other-source", {"body": "Other harbor notes"}, other_topic)
        foreign = recorded("knowledge.propose", "other-question", {
            "subject": "Gates", "words": "Which gate opens at dawn?", "kind": "question",
            "why": "Fits the other harbor notebook",
            "source": {"kind": "message", "ref": other_source["message_id"]},
            "placement": {"page_id": page_id, "field": "Gates", "section": "Details"},
        }, {"wiki_id": other, **other_topic}, sender=agent)["fact_id"]
        recorded("knowledge.record_proposed", "record-other", {
            "facts": [{"fact_id": foreign, "fact_revision": 1}],
        }, {"wiki_id": other})
        questions["foreign"] = foreign
        existing = placed("ferry-berth", "Berth", "Berth 4", section="Other", cardinality="one")
        placed("another-field", "Operator", "Harbor Authority", section="Other")
        proposal = propose("wind-answer", "Wind", "The wind is out of the west.",
                           answers={"fact_id": questions["proposal"]})
        info = store().view(actor, "knowledge_wiki_contents", {"wiki_id": wiki})
        answer = {"wiki": wiki, "page": page_id, "source": source, "keeper": agent,
                  "keeper_name": info["wiki"].get("keeper_name"),
                  "questions": questions, "existing": existing["fact_id"], "proposal": proposal}
    elif "--wiki-completion-fixture" in sys.argv and request["method"] == "wiki_completion_setup":
        from fixtures.wiki_completion_1604 import setup
        answer = setup(store(), command, on_team("completion"), actor, request["proposed"],
                       request["before"], request.get("handoff"))
    elif "--wiki-done-fixture" in sys.argv and request["method"] == "wiki_done_setup":
        from fixtures.wiki_done_1597 import setup
        answer = setup(command, on_team("wiki-done"), request["before"])
    elif "--wiki-proposed-fixture" in sys.argv and request["method"] == "wiki_record_setup":
        from fixtures.wiki_record_choice_1490 import setup
        answer = setup(command, on_team, actor)
    elif "--wiki-proposed-fixture" in sys.argv and request["method"] == "wiki_proposed_setup":
        from fixtures.wiki_proposed import setup
        answer = setup(command, on_team, request["notebook"])
    elif "--wiki-reading-fixture" in sys.argv and request["method"] == "wiki_reading_suggestions":
        for index, name in enumerate(("Railways", "Coast", "Birds", "Weather", "Forests", "Travel archive")):
            command("knowledge.propose", f"wiki-reading-suggestion-{index}", {
                "subject": name, "words": f"The survey includes {name}.", "why": "Outside Keeps",
                "source": {"kind": "message", "ref": request["source"]}, "new_wiki": {"name": name},
            }, {"wiki_id": request["wiki"], "topic_id": "t1"}, sender=request["keeper"])
        answer = store().view(request["keeper"], "knowledge_wiki_suggestions", {"wiki_id": request["wiki"]})
    elif "--wiki-reading-fixture" in sys.argv and request["method"] == "wiki_nightly_ask":
        wiki, keeper = request["wiki"], request["keeper"]
        mode = store().view(keeper, "knowledge_reading_mode", {"topic_id": "t1", "keeper_id": keeper})
        if mode.get("mode") == "nightly":
            count = store().view(keeper, "knowledge_wiki_suggestions", {"wiki_id": wiki})["count"]
            body = request["body"]
            if count:
                noun = "wiki" if count == 1 else "wikis"
                body += f"\n\n{count} possible new {noun}"
            question = {"actor_id": actor, "text": "Review tonight’s Wiki facts?", "default": "Review", "reason": None,
                        "options": ["Review", "Record all", "Skip tonight"]}
            answer = command("message.post", request["operation_id"], {
                "body": body, "intent": "ask", "addressees": [actor],
                "divergence_reason": "A nightly review is a new subject in this fixture.",
                "subjects": [{"kind": "wiki", "ref": wiki}],
                "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [question]},
            }, {"topic_id": "t1"}, sender=keeper)["result"]["message_id"]
        else:
            answer = None
    elif (request["method"] == "wiki_proposed_refresh"
          and any(flag in sys.argv for flag in ("--wiki-proposed-fixture", "--wiki-frame-fixture"))):
        topic = store().view(actor, "topic", {"topic_id": "t1"})["topic"]
        run = request["run"]
        answer = command("wiki.update", f"wiki-proposed-refresh-{run}",
                         {"keeps": f"Travel records {run}"}, {"wiki_id": request["wiki"]},
                         {"topic_revision": topic["version"]})
    elif "--wiki-proposed-fixture" in sys.argv and request["method"] == "wiki_proposed_add_place":
        name = request.get("name", "Harbor landing")
        answer = command("knowledge.wiki_page_create", f"wiki-proposed-add-place-{name}", {
            "name": name, "kind": "Place", "allow_duplicate": False,
            "instructions": "", "attachments": [], "photo_ref": None,
        }, {"wiki_id": request["wiki"]})
    elif "--wiki-proposed-fixture" in sys.argv and request["method"] == "wiki_proposed_competition":
        from fixtures.wiki_batches_1584 import competition
        answer = competition(command, request)
    elif "--wiki-proposed-fixture" in sys.argv and request["method"] == "wiki_proposed_crowd":
        agent = request["keeper"]
        start, count = request.get("start", 0), request.get("count", 13)
        for number in range(start, start + count):
            result = command("knowledge.propose", f"wiki-proposed-crowd-{number}", {
                "subject": "Sam Rivera", "words": f"Recorded trip {number + 1} in Sam’s travel log.",
                "why": "Fits Keeps", "source": {"kind": "message", "ref": request["source"]},
                "placement": {"page_id": request["page"], "field": "Observation", "section": "Travel"},
            }, {"wiki_id": request["wiki"], "topic_id": "t1"}, sender=agent)
            if result["status"] != "committed":
                raise ValueError(result)
        answer = {"count": count}
    elif "--wiki-checklist-fixture" in sys.argv and request["method"] == "wiki_checklist_setup":
        from fixtures.wiki_checklist_1014 import setup
        answer = setup(command, path, on_team("wiki-checklist"))
    elif "--wiki-checklist-fixture" in sys.argv and request["method"] == "wiki_checklist_agent_done":
        operation = f"checklist-agent-done-{request['fact']}-{request['revision']}"
        answer = command("knowledge.task_done_set", operation, {"done": request.get("done", True)},
                         {"fact_id": request["fact"]}, {"fact_revision": request["revision"]},
                         sender="fixture-notebook-agent")
    elif "--wiki-checklist-fixture" in sys.argv and request["method"] == "wiki_checklist_correct":
        words = "Confirm the final permit"
        answer = command("knowledge.supersede", "checklist-correct-task", {
            "subject": words, "words": words, "sources": [{"kind": "message", "ref": request["source"]}],
        }, {"fact_id": request["fact"]}, {"fact_revision": request["revision"]})
    elif "--wiki-checklist-fixture" in sys.argv and request["method"] == "wiki_checklist_open_only":
        answer = command("knowledge.page_view_set", "checklist-open-only", {
            "section": "Tasks", "kind": "checklist", "order": "due", "filter": {"done": False},
        }, {"page_id": request["page"]}, {"view_revision": 1})
    elif "--wiki-checklist-fixture" in sys.argv and request["method"] == "wiki_checklist_timeline":
        answer = command("knowledge.page_view_set", "checklist-timeline", {
            "section": "Tasks", "kind": "timeline", "order": "date",
        }, {"page_id": request["page"]}, {"view_revision": request.get("revision", 1)})
    elif "--wiki-first-tab-fixture" in sys.argv and request["method"] == "wiki_first_tab_setup":
        from fixtures.wiki_first_tab_1109 import setup
        mode = request.get("mode", "standard")
        file_source = None
        if mode in {"standard", "extended", "sparse", "interaction"}:
            files = published("wiki-first-tab-published", [
                {"name": "East Harbor permit.pdf", "pdf": "%PDF-1.4\n%%EOF\n"},
            ], actor)
            command("message.post", "first-tab-permit", {
                "body": "The approved repair permit", "attachments": files,
            }, {"topic_id": "t1"})
            file_source = {"kind": "file", "ref": files[0]["id"]}
        answer = setup(command, on_team("wiki-first-tab"), mode=mode, file_source=file_source)
    elif "--wiki-first-tab-fixture" in sys.argv and request["method"] == "wiki_first_tab_add":
        from fixtures.wiki_timeline_1012 import add_fact
        answer = add_fact(command, request["page"], request.get("key", "first-tab-refresh"),
                          request.get("words", "Tide gauge calibrated"), request["day"])
    elif "--wiki-first-tab-fixture" in sys.argv and request["method"] == "wiki_first_tab_add_view":
        from fixtures.wiki_timeline_1012 import DAY, add_fact
        for index in range(6):
            add_fact(command, request["page"], f"first-tab-crew-{index}", f"Crew entry {index}",
                     request["day"] + index * DAY, section="Crew log")
        answer = command("knowledge.page_view_set", "first-tab-crew-view", {
            "section": "Crew log", "kind": "timeline", "order": "date",
        }, {"page_id": request["page"]}, {"view_revision": 0})
    elif "--wiki-timeline-fixture" in sys.argv and request["method"] == "wiki_timeline_setup":
        from fixtures.wiki_timeline_1012 import setup
        answer = setup(command, path, request["day"], on_team("wiki-timeline"), actor,
                       plain_facts=request.get("plain_facts", False),
                       long_rows=request.get("long_rows", False))
    elif "--wiki-timeline-fixture" in sys.argv and request["method"] == "wiki_timeline_question":
        from fixtures.wiki_timeline_1012 import add_question
        answer = add_question(command, request["wiki"], request["page"], request["keeper"])
    elif "--wiki-chart-fixture" in sys.argv and request["method"] == "wiki_chart_setup":
        from fixtures.wiki_chart_1110 import setup, setup_paging
        keeper = on_team("wiki-chart")
        answer = setup(command, path, keeper)
        if request.get("paging"):
            answer.update(setup_paging(command, path, keeper, answer["page"], answer["wiki"]))
    elif "--wiki-chart-fixture" in sys.argv and request["method"] == "wiki_chart_add":
        from fixtures.wiki_chart_1110 import add_point
        answer = add_point(command, request["page"], "bill-new", "Power bill", "Monthly bill",
                           "Next power bill", "2026-10-31", "$82")
    elif "--wiki-chart-fixture" in sys.argv and request["method"] == "wiki_chart_sensor_add":
        from fixtures.wiki_chart_1110 import add_point
        answer = add_point(command, request["page"], "sensor-next", "Sensor log", "Reading",
                           "Sensor reading 501", "2026-05-16", "$702")
    elif "--wiki-table-fixture" in sys.argv and request["method"] == "wiki_table_setup":
        from fixtures.wiki_table_1013 import setup
        answer = setup(command, on_team("wiki-table"))
    elif "--wiki-table-fixture" in sys.argv and request["method"] == "wiki_records_table_setup":
        from fixtures.wiki_table_1013 import record_setup
        answer = record_setup(command, on_team("wiki-table"))
    elif "--wiki-table-fixture" in sys.argv and request["method"] == "wiki_record_update":
        answer = command("knowledge.supersede", "record-table-update", {
            "subject": "Final inspection letter", "words": "That the permit is signed",
            "sources": [{"kind": "message", "ref": request["source"]}],
        }, {"fact_id": request["fact_id"]}, {"fact_revision": 2})
    elif "--wiki-table-fixture" in sys.argv and request["method"] == "wiki_record_touch_setup":
        from fixtures.wiki_table_1013 import record_touch_setup
        # Exercise a Wiki whose Status field accepts more than one current value.
        with sqlite3.connect(str(path)) as fixture_db:
            fixture_db.execute(
                "UPDATE knowledge_fields SET cardinality='many' WHERE topic_id='t1' AND name_key='status'"
            )
        answer = record_touch_setup(command, request["page"], request["section"], request["source"])
    elif "--wiki-table-fixture" in sys.argv and request["method"] == "wiki_records_without_status":
        answer = command("knowledge.page_view_set", "record-table-without-status", {
            "section": request["section"], "kind": "table", "rows": "records", "order": "name",
            "columns": ["It settles", "From"],
        }, {"page_id": request["page"]}, {"view_revision": 2})
    elif "--wiki-table-fixture" in sys.argv and request["method"] == "wiki_table_offer":
        from fixtures.wiki_table_1013 import offer
        answer = offer(command, request["wiki"], request["table"], request["agent"],
                       request["topic"], request["dossier"], request["name"])
    elif "--wiki-table-fixture" in sys.argv and request["method"] == "wiki_table_rename":
        answer = command("knowledge.page_rename", "table-rename-" + request.get("step", "vendor"),
                         {"name": request["name"]},
                         {"page_id": request["page_id"]})
    elif "--wiki-timeline-fixture" in sys.argv and request["method"] == "wiki_timeline_add":
        from fixtures.wiki_timeline_1012 import add_fact
        answer = add_fact(command, request["page"], request.get("key", "permit"),
                          request.get("words", "Permit signed"), request["day"],
                          section=request.get("section", "Milestones"))
    elif "--wiki-timeline-fixture" in sys.argv and request["method"] == "wiki_row_task_add":
        answer = command("knowledge.task_add", "wiki-row-task-" + request["section"], {
            "section": request["section"], "subject": request["words"], "words": request["words"],
            "sources": [], "date_ms": request["day"],
        }, {"page_id": request["page"]})
    elif "--wiki-timeline-fixture" in sys.argv and request["method"] == "wiki_timeline_rename":
        answer = command("knowledge.page_rename", "timeline-rename-" + request["step"],
                         {"name": request["name"]}, {"page_id": request["page"]})
    elif "--wiki-timeline-fixture" in sys.argv and request["method"] == "wiki_timeline_keeper_name":
        with sqlite3.connect(str(path)) as fixture_db:
            fixture_db.execute("UPDATE actors SET name=? WHERE id=?", (request["name"], request["keeper"]))
        answer = {"name": request["name"]}
    elif "--wiki-timeline-fixture" in sys.argv and request["method"] == "wiki_timeline_remove_keeper":
        topic = store().view(actor, "topic", {"topic_id": "t1"})["topic"]
        answer = command("wiki.update", "timeline-clear-keeper", {"keeper_id": None},
                         {"wiki_id": request["wiki"]}, {"topic_revision": topic["version"]})
    elif "--wiki-links-fixture" in sys.argv and request["method"] == "wiki_fact_links_setup":
        from fixtures.wiki_fact_links_1496 import setup
        answer = setup(command, on_team("wiki-fact-links"))
    elif "--wiki-panels-fixture" in sys.argv and request["method"] == "wiki_panels_setup":
        from unittest.mock import patch
        topic = {"topic_id": "t1"}
        keeper = on_team("wiki-panels")

        def committed(kind, key, args, target, expected=None, sender=None):
            result = command(kind, "wiki-panels-" + key, args, target, expected or {}, sender=sender)
            assert result["status"] == "committed", result
            return result["result"]

        wiki = committed("wiki.create", "wiki", {
            "name": "Harbor records", "purpose": "keeps", "keeper_id": keeper,
        }, topic)["wiki_id"]
        page, other = (committed("knowledge.page_create", key, {"name": name, "kind": "Place"}, topic)["page_id"]
                       for key, name in (("harbor", "Main Harbor"), ("pier", "Outer Pier")))
        with sqlite3.connect(str(path)) as fixture_db:
            fixture_db.executemany("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                                   [(wiki, page, 0), (wiki, other, 1)])
        message = committed("message.post", "sources", {
            "body": "Harbor service and safety notes.", "divergence_reason": "A separate source for the fixture.",
        }, topic)["message_id"]
        source = {"kind": "message", "ref": message}

        def placed(key, at, target, section, field, words, value, pin=False, sources=(),
                   names=(), unchecked=None):
            with patch("aim_next.knowledge._now_ms", return_value=at):
                args = {"subject": field, "words": words, "sources": list(sources), "names": list(names)}
                if unchecked is not None:
                    args["unchecked"] = unchecked
                fact = committed("knowledge.add", key, args, topic)
            fact_target = {"fact_id": fact["fact_id"]}
            with patch("aim_next.knowledge_pages._now_ms", return_value=at):
                row = committed("knowledge.place", "place-" + key, {
                    "page_id": target, "section": section, "field": field, "value": value,
                }, fact_target, {"fact_revision": fact["fact_revision"]})
            if pin:
                row = committed("knowledge.pin", "pin-" + key, {"pinned": True}, fact_target,
                                {"fact_revision": row["fact_revision"]})
            return fact_target | {"fact_revision": row["fact_revision"]}

        placed("ferry", 10, page, "About", "Ferries", "Harbor ferries cross every hour.", "Every hour",
               pin=True, sources=[source])
        placed("fuel", 11, page, "About", "Fuel", "Spare fuel is stored inland.", "Inland", sources=[source])
        placed("clinic", 12, page, "Safety", "Clinic", "The clinic is open on weekdays.", "Weekdays", pin=True)
        figure_data = {}
        if request.get("figures"):
            figures = [
                ("multiline", 41, "About", "Multiline", "Line\nTwo", "Survey report", True),
                ("long", 40, "About", "Long reading", "123456789012345", "Survey report", True),
                ("cost", 39, "About", "Cost", "$18,400", "Installer’s invoice", False),
                ("saved", 38, "About", "Saved so far", "≈ $530", "Against last year’s bills", True),
                ("switched", 37, "About", "Switched on", " April 24, 2026 ", "Installer’s report", True),
                ("estimate", 36, "About", "Paid back", "2036", "Forecast workbook", False),
                ("disputed", 35, "Safety", "Old reading", "18 dB", "Previous survey", False),
            ]
            for key, at, section, label, value, citation, checked in figures:
                fact = placed(key, at, page, section, label, f"{label} is {value}.", value,
                              pin=True, sources=[dict(source, label=citation)],
                              unchecked="Estimate, not checked" if key == "estimate" else "")
                target = {"fact_id": fact["fact_id"]}
                revision = {"fact_revision": fact["fact_revision"]}
                if checked:
                    committed("knowledge.confirm", key + "-check", {}, target, revision)
                elif key == "disputed":
                    committed("knowledge.mark_wrong", key + "-wrong", {}, target, revision)
            placed("empty", 34, page, "About", "Blank value", "These words fill the blank value.", "", pin=True)
            figure_data["note_pin"] = placed("note-pin", 33, page, "Notes", "Noise limit",
                                            "The noise limit is 27 dB.", "27 dB", pin=True)
            figure_data["name_pin"] = placed("name-pin", 32, page, "Contacts", "Coordinator",
                                            "Mira Lane is the coordinator.", "Mira Lane",
                                            pin=True, names=["Mira Lane"])
            placed("place-pin", 31, page, "Contacts", "Meeting point",
                   "Meet at Outer after the inspection.", "Outer", pin=True, names=["Outer"])
        if request.get("integrations"):
            placed("radio", 14, page, "Operations", "Radio", "The radio uses channel four.", "Channel four", pin=True)
            placed("desk", 15, page, "Operations", "Desk", "The desk is upstairs.", "Upstairs")
            placed("visitor", 16, page, "Operations", "Visitor", "Lena Grove arrives tomorrow.",
                   "Lena Grove", names=["Lena Grove"])
        if request.get("marks"):
            named = placed("named", 17, page, "About", "Route",
                           "Outer  Pier guides boats into harbor.", "Outer Pier", names=["Outer Pier"],
                           unchecked="Chart, not checked")
            placed("estimate", 18, page, "About", "Deck", "The deck will last about ten more years",
                   "Ten more years", unchecked="Estimate, not checked")
            disputed = placed("disputed", 18, page, "Reports", "Signal",
                              "The first signal already sounded.", "Already sounded")
            committed("knowledge.mark_wrong", "dispute", {}, {"fact_id": disputed["fact_id"]},
                      {"fact_revision": disputed["fact_revision"]})
            earlier = placed("closed", 19, page, "About", "Steps",
                             "The outer steps are closed all winter.", "Closed")
            committed("knowledge.mark_wrong", "dispute-closed", {}, {"fact_id": earlier["fact_id"]},
                      {"fact_revision": earlier["fact_revision"]})
            for index in range(28):
                args = {"subject": "Harbor route", "words": "Harbor proposal %d." % index,
                        "why": "From the harbor report", "source": source,
                        "placement": {"page_id": page, "section": "Offers", "field": "Route"}}
                if index == 0:
                    args["words"] = ("Harbor workers will finish repainting the warning signs "
                                     "between Outer Pier and the harbor entrance before the next survey.")
                if index == 1:
                    args.update(words="The café reopens in April.",
                                placement={"page_id": page, "section": "About", "field": "Café"})
                with patch("aim_next.wiki_proposals._now_ms", return_value=20 + index):
                    proposed = committed("knowledge.propose", "inline-%d" % index, args,
                                         {"wiki_id": wiki, **topic}, sender=keeper)
                if index == 0:
                    inline = {"id": proposed["fact_id"], "words": args["words"]}
                if index == 2:
                    stale_inline = proposed["fact_id"]
        linked = [placed("lantern", 13, other, "About", "Light", "The pier lantern flashes twice.", "Two flashes",
                         pin=True)]
        for index in range(20):
            field = "Survey marker %02d" % index
            placed("marker-%d" % index, 30 + index, other, "About", field,
                   field + " is in place.", "In place")
        for index in range(12):
            fact = committed("knowledge.add", "linked-%d" % index, {
                "subject": "Harbor references", "words": "Harbor reference %02d." % index, "sources": [],
            }, topic)
            linked.append({"fact_id": fact["fact_id"], "fact_revision": fact["fact_revision"]})
        committed("knowledge.page_link", "link", {"linked": True, "facts": linked}, {"page_id": page})
        proposal = committed("knowledge.propose", "question", {
            "subject": "Storms", "words": "Who issues the storm warnings?", "why": "Open question",
            "source": source, "kind": "question",
            "placement": {"page_id": page, "section": "Safety", "field": "Storms"},
        }, {"wiki_id": wiki, "topic_id": "t1"}, sender=keeper)
        committed("knowledge.record_proposed", "record", {
            "facts": [{"fact_id": proposal["fact_id"], "fact_revision": 1}],
        }, {"wiki_id": wiki})
        item = "wiki-panels-mention"
        committed("memory.create", "mention", {
            "title": "Notebook harbor survey", "body": f"See [Main Harbor](?wiki_page={page}).",
            "attachments": [], "references": [],
        }, {"item_id": item, "owner_scope": {"kind": "workspace", "id": "w1"}}, {"item_revision": 0})
        log = "wiki-panels-log"
        log_topic = {"topic_id": log}
        log_draft = {"draft_id": "wiki-panels-log-draft"}
        committed("draft.save", "log-save", {
            "source_ref": {"kind": "new_topic", "id": log, "workspace_id": "w1"},
            "generation": "wiki-panels-log-generation", "topic_id": log, "body": "Harbor log.",
            "opening": {"workspace_id": "w1", "title": "Harbor log", "participants": []},
        }, log_draft, {"draft_revision": 0})
        submission = "wiki-panels-log-submission"
        committed("submission.prepare", "log-prepare", {
            **log_draft, "submission_id": submission, "send_operation_id": "wiki-panels-log-send",
        }, log_topic, {"draft_revision": 1})
        committed("topic.create_and_send", "log-send", {"submission_id": submission}, log_topic)
        log_note = "wiki-panels-log-note"
        committed("memory.create", "log-mention", {
            "title": "Harbor log excerpt", "body": f"Compare [Main Harbor](?wiki_page={page}).",
            "attachments": [], "references": [],
        }, {"item_id": log_note, "owner_scope": {"kind": "topic", "id": log}}, {"item_revision": 0})
        answer = {"page": page, "other": other, "message": message, "note": item, "log": log, "log_note": log_note,
                  "keeper_name": store().view(actor, "knowledge_wiki_contents", {"wiki_id": wiki})["wiki"]["keeper"]["name"],
                  **figure_data}
        if request.get("marks"):
            answer.update(named=named, inline=inline, stale_inline=stale_inline, wiki=wiki)
    elif "--wiki-panels-fixture" in sys.argv and request["method"] == "wiki_panels_unpin":
        fact = request["fact"]
        answer = command("knowledge.pin", "wiki-panels-unpin", {"pinned": False},
                         {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
    elif "--wiki-panels-fixture" in sys.argv and request["method"] == "wiki_panels_dispute":
        fact = request["fact"]
        answer = command("knowledge.mark_wrong", "wiki-panels-dispute", {},
                         {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
    elif "--wiki-panels-fixture" in sys.argv and request["method"] == "wiki_panels_confirm":
        target = request["fact"]
        answer = command("knowledge.confirm", "wiki-panels-mark-confirm", {},
                         {"fact_id": target["fact_id"]}, {"fact_revision": target["fact_revision"]})
    elif "--wiki-panels-fixture" in sys.argv and request["method"] == "wiki_panels_dismiss_inline":
        answer = command("knowledge.dismiss_proposed", "wiki-panels-dismiss-inline", {"reason": "dismissed"},
                         {"wiki_id": request["wiki"], "fact_id": request["fact"]}, {"fact_revision": 1})
    elif request["method"] == "wiki_panels_neighbor" and (
            "--wiki-panels-fixture" in sys.argv or "--wiki-frame-fixture" in sys.argv):
        key, place, words = (request[field] for field in ("key", "place", "words"))
        added = command("knowledge.add", key + "-add", {
            "subject": "Neighbor", "words": words, "sources": [],
        }, {"topic_id": "t1"})
        assert added["status"] == "committed", added
        fact = added["result"]
        target = {"fact_id": fact["fact_id"]}
        if place == "footer":
            answer = command("knowledge.page_link", key + "-link", {
                "linked": True, "facts": [target | {"fact_revision": fact["fact_revision"]}],
            }, {"page_id": request["page"]})
        else:
            answer = command("knowledge.place", key + "-place", {
                "page_id": request["page"], "field": "Neighbor",
                "section": request.get("section", "Operations"),
            }, target, {"fact_revision": fact["fact_revision"]})
            assert answer["status"] == "committed", answer
            if place == "pinned":
                answer = command("knowledge.pin", key + "-pin", {
                    "pinned": True,
                }, target, {"fact_revision": answer["result"]["fact_revision"]})
    elif "--wiki-panels-fixture" in sys.argv and request["method"] == "wiki_panels_reply":
        answer = command("message.post", request["key"], {
            "body": "The new response leaves the discussion control in place.",
            "subjects": [{"kind": "fact", "ref": request["fact"]}],
        }, {"topic_id": "t1"})
    elif "--wiki-panels-fixture" in sys.argv and request["method"] == "wiki_panels_unrelated_fact":
        key = request["operation_id"]
        result = command("knowledge.add", key + "-add", {
            "subject": "Other page news", "words": "A new marker was placed on the pier.", "sources": [],
        }, {"topic_id": "t1"})
        assert result["status"] == "committed", result
        fact = result["result"]
        answer = command("knowledge.place", key + "-place", {
            "page_id": request["other"], "field": "News", "section": "Other",
        }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
    elif "--wiki-comment-deadline-fixture" in sys.argv and request["method"] == "wiki_comment_deadline_setup":
        from fixtures.research_home_sections_1153 import add_section_fact, setup
        answer = setup(command, store, path, actor, sources[0]["id"])
        home, wiki = answer["home"], answer["wiki"]
        if request.get("notice_only", False):
            withdrawn = command("message.withdraw", "1155-withdraw-digest", {},
                                {"message_id": answer["digest"]}, sender=answer["keeper"])
            assert withdrawn["status"] == "committed", withdrawn
        contents = store().view(actor, "knowledge_wiki_contents", {"wiki_id": wiki})
        concept = next(row["id"] for row in contents["items"] if row["name"] == "Tidal flow")
        answer["concept"] = concept
        notices = request.get("for_you", False)
        answer["dated"] = add_section_fact(command, home, "1151-dated", "Dates",
            "Send views about the channel to the survey desk.", at=None if notices else 21, field="You can",
            date_ms=request["future"])
        answer["undated"] = add_section_fact(command, home, "1151-undated", "Findings",
            "The survey desk welcomes early notes.", at=11, field="You can")
        for number in range(22):
            add_section_fact(command, home, "1151-finding-%d" % number, "Findings",
                             "Field observation %d." % number, at=12 + number)
        answer["ordinary"] = add_section_fact(command, concept, "1151-page", "Dates",
            "Send notes about the tide to the survey desk.", at=None if notices else 25, field="You can",
            date_ms=request["future"])
        command("knowledge.page_view_set", "1151-page-timeline", {
            "section": "Dates", "kind": "timeline",
        }, {"page_id": concept}, {"view_revision": 0})
    elif "--wiki-comment-deadline-fixture" in sys.argv and request["method"] == "wiki_comment_deadline_add":
        from fixtures.research_home_sections_1153 import add_section_fact
        answer = add_section_fact(command, request["page"], "1151-tide-note", "Dates",
            "A later tide measurement is ready.", date_ms=request["date"])
    elif "--wiki-comment-deadline-fixture" in sys.argv and request["method"] == "wiki_comment_deadline_change":
        fact = request["fact"]
        answer = command("knowledge.place", request["operation"], {
            "page_id": request["page"], "section": "Dates", "field": "You can",
            "date_ms": request["date"],
        }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
    elif "--wiki-research-sections-fixture" in sys.argv and request["method"] == "wiki_research_sections_setup":
        from fixtures.research_home_sections_1153 import list_sample, setup
        answer = setup(command, store, path, actor, sources[0]["id"], records=request.get("records", False))
        if request.get("list_sample"):
            answer = list_sample(command, answer)
    elif "--wiki-research-sections-fixture" in sys.argv and request["method"] == "wiki_research_sections_add":
        from fixtures.research_home_sections_1153 import add_section_fact
        answer = add_section_fact(
            command, request["page"], request.get("key", "agent"),
            request.get("section", "Water levels"),
            request.get("words", "The marker reads 34 cm at ebb."), sender=request["keeper"],
            at=request.get("at"),
        )
    elif "--wiki-research-sections-fixture" in sys.argv and request["method"] == "wiki_research_section_question":
        question = command(
            "knowledge.wiki_questions", "1165-section-question",
            {"questions": [request["words"]]}, {"wiki_id": request["wiki"]},
        )["result"]["facts"][0]
        answer = command("knowledge.place", "1165-place-section-question", {
            "page_id": request["page"], "field": "Question",
            "section": request.get("section", "Findings"),
        }, {"fact_id": question["fact_id"]}, {"fact_revision": question["fact_revision"]})["result"]
    elif "--wiki-research-sections-fixture" in sys.argv and request["method"] == "wiki_research_sections_note":
        from fixtures.research_home_sections_1153 import save_note
        answer = save_note(command, request["page"])
    elif "--wiki-research-sections-fixture" in sys.argv and request["method"] == "wiki_research_sections_update_site":
        site = request["site"]
        answer = command("knowledge.supersede", "1107-sites-status", {
            "subject": "North Pier", "words": "Ready for survey", "sources": [],
        }, {"fact_id": site["fact_id"]}, {"fact_revision": site["fact_revision"]})
    elif "--wiki-picture-fixture" in sys.argv and request["method"] == "wiki_picture_setup":
        from wiki_research_home_1028 import research_home_fixture
        answer = research_home_fixture(command, store, path, actor, sources[0]["id"])
        on_team("1150-reader")
        target = {"wiki_id": answer["wiki"]}
        frame = store().view(actor, "knowledge_wiki_contents", target)
        concept = next(page for page in frame["items"] if page["name"] == "Tidal flow")
        answer["concept"] = concept["id"]
        command("wiki.update", "1150-approve", {"approve_first": True}, target,
                {"topic_revision": frame["topic_revision"]})
    elif "--wiki-picture-fixture" in sys.argv and request["method"] == "wiki_picture_offer":
        variant, wiki, home, concept, keeper = (
            request[key] for key in ("variant", "wiki", "home", "concept", "keeper"))
        page = concept if variant == "page" else home
        args = {"wiki_id": wiki, "page_id": page}
        revision = store().view(actor, "knowledge_wiki_sections", args).get("picture_revision", 0)
        op = "1150-offer-" + variant
        size = [484, 16] if variant == "shallow" else [484, 280]
        attached = published(op, [{"name": "Tidal chart.png", "png": size}], keeper)
        message = command("message.post", op + "-source", {
            "body": "A synthetic chart of the unnamed test estuary.",
            "divergence_reason": "Separate fixture source for the offered chart",
            "attachments": attached,
        }, {"topic_id": "t1"}, sender=keeper)["result"]["message_id"]
        picture = {
            "message_id": message, "media_id": attached[0]["id"], "noun": "plan" if variant == "newer" else "map",
            "alt": request["alt"],
            "legend": [{"colour": "#447768", "words": "W" * 128 if variant == "shallow" else "Open"},
                       {"colour": "#663344", "words": "Closed"}],
            "source": {"name": "Estuary survey", "date_ms": 1704067200000,
                       "url": "https://example.org/estuary"},
            "pins": [
                {"number": 1, "x": 48, "y": 40, "main": True,
                 "target": {"section": "Research findings", "row": "Finding 1"}},
                {"number": 2, "x": 51, "y": 40,
                 "target": {"section": "Research findings", "row": "Finding 2"}},
                {"number": 3, "x": 76, "y": 76, "target": {"page_id": concept}},
                {"number": 9, "x": 0, "y": 100, "target": {
                    "section": "Open questions", "row": "Did the inlet change?"}},
            ] if variant != "page" else [],
        }
        answer = command("knowledge.page_picture_set", op, picture, args,
                         {"picture_revision": revision}, sender=keeper)
        assert answer["result"]["offered"] is True, answer
        answer["carrier"] = message
    elif "--wiki-picture-fixture" in sys.argv and request["method"] == "wiki_picture_refresh":
        operation = request["operation"]
        label = "Research observation " + operation
        fact = command("knowledge.add", operation + "-add", {
            "subject": label, "words": label + ".", "sources": [],
        }, {"topic_id": "t1"})["result"]
        answer = command("knowledge.place", operation + "-place", {
            "page_id": request["home"], "section": "Research findings", "field": label,
        }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
    else:
        raise ValueError("Unknown private fixture control")
    return answer
