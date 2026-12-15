from __future__ import annotations

import sqlite3


def research_home_fixture(command, store, path, person, source, *, include_home_access=True, concept_details=False,
                          opening_contested=False):
    keeper = "fixture-estuary-keeper"
    store().register_actor(keeper, "agent", "Kiran")
    workspace = {"workspace_id": "w1"}
    version = store().view(person, "workspace", workspace)["workspace"]["version"]
    command("workspace.member_set", "1028-keeper-member", {"actor_id": keeper, "present": True},
            workspace, {"workspace_revision": version})
    command("knowledge.research_agent", "1028-default-researcher", {"agent_id": keeper}, workspace)
    topic = {"topic_id": "t1"}
    wiki = command("wiki.create", "1028-create", {
        "name": "Tidal ecology", "purpose": "learns", "keeper_id": keeper, "cadence": "weekly",
    }, topic)["result"]["wiki_id"]
    command("wiki.create", "1028-keeps", {"name": "Harbor inventory", "purpose": "keeps"}, topic)
    target = {"wiki_id": wiki}
    questions = command("knowledge.wiki_questions", "1028-questions", {
        "questions": ["Why did the eelgrass return?", "Did the inlet change?"],
    }, target)["result"]["facts"]
    contested_index = 0 if opening_contested else 1
    for index, (question, words) in enumerate(zip(questions, (
        "Early surveys point to restored tidal flow.", "The measurements need another survey.",
    ))):
        answer = command("knowledge.add", f"1028-answer-{index}", {
            "subject": "Survey findings", "words": words,
            "sources": [{"kind": "url", "ref": f"https://example.org/survey/{n}", "label": f"Survey {n}"}
                        for n in range(1, 5)],
        }, topic)["result"]
        command("knowledge.link", f"1028-link-{index}", {
            "rel": "answers", "target_kind": "fact", "target_id": question["fact_id"],
        }, {"fact_id": answer["fact_id"]}, {"fact_revision": answer["fact_revision"]})
        if index == contested_index:
            command("knowledge.mark_wrong", "1028-contested", {}, {"fact_id": answer["fact_id"]},
                    {"fact_revision": answer["fact_revision"] + 1})
    pages = []
    for kind, name in (("concept", "Tidal flow"), ("source", "The early estuary survey")):
        pages.append(command("knowledge.page_create", f"1028-{kind}", {"kind": kind, "name": name},
                             topic)["result"]["page_id"])
    with sqlite3.connect(str(path)) as db:
        db.executemany("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                       [(wiki, page, n) for n, page in enumerate(pages, 1)])
    for field, words in (("year", "2024"), ("summary", "Maps the first eelgrass beds.")):
        fact = command("knowledge.add", f"1028-reading-{field}", {
            "subject": field, "words": words, "sources": [],
        }, topic)["result"]
        command("knowledge.place", f"1028-reading-place-{field}", {
            "page_id": pages[1], "field": field, "section": "Reading", "value": words,
        }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
    frontier = {}
    for index, words in enumerate((
        "How did salinity change?", "Was the old marker moved?", "Where should we sample next?",
        "Which channels flood first?",
    )):
        frontier[words] = command("knowledge.propose", f"1028-frontier-{index}", {
            "kind": "question", "subject": words, "words": words, "why": "Compare the next survey",
            "source": {"kind": "message", "ref": source},
        }, {"wiki_id": wiki, "topic_id": "t1"}, sender=keeper)["result"]["fact_id"]
    home = store().view(person, "knowledge_research", {"wiki_id": wiki})["home_page_id"]
    if include_home_access:
        for number in range(1, 8):
            label = f"Finding {number}"
            fact = command("knowledge.add", f"home-{number}", {
                "subject": label, "words": f"Home finding number {number}.", "sources": [],
            }, topic)["result"]
            placed = command("knowledge.place", f"home-place-{number}", {
                "page_id": home, "field": label, "section": "Research findings",
            }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
            assert placed["status"] == "committed", placed
        note = command("knowledge.page_notes_open", "home-notebook", {}, {"page_id": home})["result"]["item_id"]
        saved = command("memory.revise", "home-notebook-revise", {
            "title": "Tidal ecology", "body": "Survey the estuary again in autumn.",
            "attachments": [], "references": [],
        }, {"item_id": note}, {"item_revision": 1})
        assert saved["status"] == "committed", saved
    command("wiki.ran", "1028-ran", {}, target, sender=keeper)
    contested = questions[contested_index]["fact_id"]
    options = ["Looks good", "Review contested"]
    subjects = [{"kind": "wiki", "ref": wiki}]
    summary = "The estuary surveys are ready. Anything to correct?"
    concept = {}
    if concept_details:
        options.append("Pause research")
        subjects.append({"kind": "fact", "ref": contested})
        summary = "2 facts recorded, 0 new questions, 1 contested claim. Anything to correct?"
        concept = seed_concept(command, topic, wiki, pages, keeper, person, questions[0]["fact_id"])
    digest = command("message.post", "1028-digest", {
        "body": summary, "intent": "ask",
        "addressees": [person], "subjects": subjects,
        "divergence_reason": "Fixture digest for the Research Home",
        "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [{
            "actor_id": person, "text": "Anything to correct?", "options": options,
            "default": "Looks good", "reason": None,
        }]},
    }, topic, sender=keeper)["result"]["message_id"]
    return {"wiki": wiki, "home": home, "keeper": keeper, "frontier": frontier, "digest": digest,
            "contested": contested, **concept}


def seed_concept(command, topic, wiki, pages, keeper, person, question):
    page = pages[0]
    intro = None
    for key, section, words in (("intro", "About", "Tidal flow is the movement of water with the tides."),
                                ("checked", "Evidence", "The spring tide reached the restored beds."),
                                ("disputed", "Evidence", "The western inlet always floods at noon."),
                                ("strong", "Evidence", "Tides bring the seeds that regrow the beds."),
                                ("plain", "Evidence", "The flats drain within two hours.")):
        fact = command("knowledge.add", "1029-" + key, {
            "subject": "Tidal flow", "words": words,
            **({"unchecked": "This estimate needs another survey."} if key == "plain" else {}),
            "sources": [{"kind": "url", "ref": "https://example.org/tides", "label": "Tide survey"}],
        }, topic)["result"]
        placed = command("knowledge.place", "1029-place-" + key, {
            "page_id": page, "section": section, "field": "Strength" if key == "strong" else section,
            **({"value": "Strong"} if key == "strong" else {}),
        }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})["result"]
        if key == "intro":
            intro = placed
        elif key in ("strong", "plain"):
            continue
        elif key == "checked":
            command("knowledge.confirm", "1029-confirm", {}, {"fact_id": fact["fact_id"]},
                    {"fact_revision": placed["fact_revision"]})
        else:
            command("knowledge.mark_wrong", "1029-mark-disputed", {}, {"fact_id": fact["fact_id"]},
                    {"fact_revision": placed["fact_revision"]})
    dossier = command("knowledge.research", "1029-find-out", {"question_id": question},
                      {"workspace_id": "w1"})["result"]
    reply = command("message.post", "1029-update", {
        "body": (f"Updated 2 pages: [Tidal flow](?topic=t1&wiki={wiki}&wiki_page={page}), "
                 f"[The early estuary survey](?topic=t1&wiki={wiki}&wiki_page={pages[1]}) ↗"),
        "intent": "tell", "addressees": [person], "reply_to": dossier["message_id"],
        "reply_without_quote": "The update concerns the whole research question.",
    }, {"topic_id": dossier["topic"]["id"]}, sender=keeper)["result"]
    return {"concept": page, "intro": intro, "find_out_topic": dossier["topic"]["id"], "update": reply["message_id"]}
