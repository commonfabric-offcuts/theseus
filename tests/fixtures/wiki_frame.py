"""Seed the Wiki page-frame scenarios for the native browser fixture."""

import sqlite3


def setup(request, *, command, store, path, actor, published, on_team, wiki_document_fact):
    topic = {"topic_id": "t1"}
    wiki = command("wiki.create", "wiki-frame-create", {
        "name": "Harbor Field Guide", "purpose": "keeps" if request.get("records") else "learns",
        "keeps": "Life by the harbor",
    }, topic)["result"]["wiki_id"]
    name = "Harbor " + "F" * 293
    project_name = "Restore the pier and document the harbor survey"
    command("workspace.create", "wiki-frame-source", {
        "id": "wiki-frame-origin", "title": "Harbor survey", "team": ["fixture-notebook-agent"],
    })
    with sqlite3.connect(str(path)) as fixture_db:
        fixture_db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                           "VALUES ('wiki-origin-topic','wiki-frame-origin','Field notes',?,1)", (actor,))
        fixture_db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                           "VALUES ('wiki-long-subtitle','w1',?,?,1)",
                           ("West Pier source " + "with extensive provenance " * 12, actor))
        fixture_db.executemany("INSERT INTO topic_summaries(topic_id,message_count) VALUES (?,0)",
                               [("wiki-origin-topic",), ("wiki-long-subtitle",)])
    source = {"topic_id": "wiki-origin-topic"}
    survey_file = published("wiki-frame-survey-file", [{"name": "Survey.txt", "text": "A survey observation."}], actor)
    command("message.post", "wiki-origin-opening", {
        "body": "Harbor survey field notes.", "attachments": survey_file,
    }, source)
    file_sources = [{"kind": "file", "ref": survey_file[0]["id"], "label": "Survey.txt"}]
    file_refs = [survey_file[0]["id"]]
    if request.get("discussions"):
        command("message.post", "wiki-origin-discussion", {
            "body": "A discussion about the survey.",
            "subjects": [{"kind": "file", "ref": survey_file[0]["id"]}],
        }, source)
        extra_files = published("wiki-frame-more-files", [
            {"name": "Quiet.txt", "text": "A file awaiting discussion."},
            {"name": "Unfiled.txt", "text": "A file without a carrier."},
        ], actor)
        command("message.post", "wiki-origin-other-file", {
            "body": "One more public file.", "attachments": extra_files[:1],
        }, source)
        for upload, title in zip(extra_files, ("Quiet.txt", "Unfiled.txt")):
            file_sources.append({"kind": "file", "ref": upload["id"], "label": title})
            file_refs.append(upload["id"])
    page_topics = {"Person": source, "Place": {"topic_id": "wiki-long-subtitle"}}
    pages = {}
    for index, (kind, label) in enumerate([
        ("Project", project_name), ("Plant", "Harbor grass"), ("Person", name),
        ("Pet", "Milo"), ("Place", "West Pier"), ("constructor", "Harbor form"),
    ]):
        pages[kind] = command("knowledge.page_create", "wiki-frame-page-%d" % index, {
            "name": label, "kind": kind,
        }, page_topics.get(kind, topic))["result"]["page_id"]
    facts = {}
    for index, (section, field, words, value) in enumerate([
        ("Health", "Vet", "Harbor health facts", "Dr. Marlowe"),
        ("About", "Work", "Coordinates the harbor survey", "Survey lead"),
        ("Notes", "Date", "The harbor notes were filed", "December"),
    ]):
        fact = command("knowledge.add", "wiki-frame-fact-%d" % index, {
            "subject": field, "words": words, "sources": file_sources if section == "Health" else [],
        }, source)["result"]
        facts[section] = fact["fact_id"]
        # Make the fixture's placement order independent of machine speed.
        from unittest.mock import patch
        with patch("aim_next.knowledge_pages._now_ms", return_value=index + 1):
            command("knowledge.place", "wiki-frame-place-%d" % index, {
                "page_id": pages["Person"], "field": field, "section": section, "value": value,
            }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
    with sqlite3.connect(str(path)) as fixture_db:
        fixture_db.executemany(
            "INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
            [(wiki, page, index) for index, page in enumerate(pages.values())])
        fixture_db.execute("UPDATE knowledge_pages SET done_ms=1 WHERE id=?", (pages["Project"],))
    if request.get("discussions"):
        for kind in ("Pet", "Place", "Project"):
            origin = page_topics.get(kind, topic)
            for index in range(2):
                words = "%s observation %d" % (kind, index + 1)
                value = command("knowledge.add", "wiki-frame-extra-%s-%d" % (kind, index), {
                    "subject": words, "words": words, "sources": [],
                }, origin)["result"]
                command("knowledge.place", "wiki-frame-place-extra-%s-%d" % (kind, index), {
                    "page_id": pages[kind], "field": words, "section": "About",
                }, {"fact_id": value["fact_id"]},
                    {"fact_revision": value["fact_revision"]})
    if request.get("paged_discussions"):
        for index in range(51):
            label = f"Grass observation {index + 1}"
            fact = command("knowledge.add", f"wiki-paged-fact-{index}", {
                "subject": label, "words": label, "sources": [],
            }, topic)["result"]
            command("knowledge.place", f"wiki-paged-place-{index}", {
                "page_id": pages["Plant"], "field": label, "section": "About",
            }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
    answer = {"wiki": wiki, "page": pages["Person"], "name": name, "project_name": project_name,
              "owner": actor, "health": facts["Health"], "file_refs": file_refs}
    if request.get("second_wiki"):
        second = command("wiki.create", "wiki-frame-second-wiki", {
            "name": "Harbor Archive", "purpose": "keeps",
        }, topic)["result"]
        answer["second_wiki"] = second["wiki_id"]
    if request.get("records_contents"):
        for count in (8, 9):
            records = command("wiki.create", f"wiki-phone-records-{count}", {
                "name": f"Records with {count} pages", "purpose": "keeps",
            }, topic)["result"]["wiki_id"]
            for index in range(1, count + 1):
                result = command("knowledge.wiki_page_create", f"wiki-phone-records-{count}-{index}", {
                    "name": f"Record {index} in {count}", "kind": "Project", "allow_duplicate": False,
                    "instructions": "", "attachments": [], "photo_ref": None,
                }, {"wiki_id": records})
                assert result["status"] == "committed", result
    if request.get("create_offers"):
        keeper = on_team("wiki-create-offers")
        command("knowledge.research_agent", "wiki-create-researcher", {"agent_id": keeper},
                {"workspace_id": "w1"})
        marked = "Dr. Mira Lane"
        fact = command("knowledge.add", "wiki-create-mention", {
            "subject": "Appointment", "words": "The appointment is with " + marked + ".",
            "sources": [], "names": [marked],
        }, topic)["result"]
        command("knowledge.place", "wiki-create-mention-place", {
            "page_id": pages["Pet"], "field": "Appointment", "section": "About",
        }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
        extra = command("knowledge.add", "wiki-create-other-mention", {
            "subject": "Visit", "words": "Milo saw " + marked + ".", "sources": [],
        }, topic)["result"]
        for family_name in ("North", "West"):
            command("knowledge.wiki_page_create", "wiki-create-taylor-" + family_name, {
                "name": "Taylor " + family_name, "kind": "Person", "allow_duplicate": False,
                "instructions": "", "attachments": [], "photo_ref": None,
            }, {"wiki_id": wiki})
        ambiguous = command("knowledge.add", "wiki-create-ambiguous-name", {
            "subject": "Visits", "words": "Taylor visited on Sunday.",
            "sources": [], "names": ["Taylor"],
        }, topic)["result"]
        command("knowledge.place", "wiki-create-ambiguous-place", {
            "page_id": pages["Pet"], "field": "Visits", "section": "About",
        }, {"fact_id": ambiguous["fact_id"]}, {"fact_revision": ambiguous["fact_revision"]})
        answer.update(marked=marked, original=pages["Pet"], mention=fact["fact_id"], keeper=keeper,
                      unplaced_mention=extra["fact_id"])
    if request.get("project_status"):
        answer.update(project_page=pages["Project"], plant_page=pages["Plant"])
    if request.get("documents"):
        page = pages["Project"]
        files = published("wiki-documents", [
            {"name": "Signed quote.pdf", "pdf": "%PDF-1.4\n%%EOF\n"},
            {"name": "January bill.png", "png": [120, 60]},
            {"name": "February bill.txt", "text": "February bill summary."},
            {"name": "City permit for the shore installation and inspection with every survey record.pdf",
             "pdf": "%PDF-1.4\n%%EOF\n"},
            {"name": "Installation.zip", "text": "archive"},
            {"name": "Meter photo.png", "png": [120, 60]},
            {"name": "Warranty.pdf", "pdf": "%PDF-1.4\n%%EOF\n"},
            {"name": "Live survey.txt", "text": "Live survey observation."},
            {"name": "Z archive.txt", "text": "An archived survey observation."},
        ], actor)
        grouped = command("message.post", "wiki-documents-bills", {
            "body": "Two monthly bills.", "attachments": files[1:3],
        }, source)["result"]["message_id"]
        command("message.post", "wiki-documents-carrier", {
            "body": "Direct document citations.", "attachments": files[:1] + files[3:8],
        }, source)
        command("message.post", "wiki-documents-archive", {
            "body": "An archived document.", "attachments": files[8:],
        }, topic)
        note = command("knowledge.page_notes_open", "wiki-documents-notebook",
                       {}, {"page_id": pages["Place"]})["result"]["item_id"]
        quote = {"kind": "file", "ref": files[0]["id"]}
        bills = {"kind": "message", "ref": grouped, "label": "Power bills"}
        other_citations = [{"kind": "file", "ref": files[index]["id"]} for index in (3, 4, 5, 6, 8)]
        initial = [quote, bills, *other_citations, {"kind": "page", "ref": note, "label": "Field notebook"}]
        wiki_document_fact("wiki-document-recorded", page, "14 panels were signed for", initial)
        wiki_document_fact("wiki-document-signed", page, "Signed quote includes a meter", [quote])
        answer.update(documents_page=page, quote=quote["ref"], live_file=files[7]["id"],
                      archive_file=files[8]["id"], grouped_file=files[2]["id"])
    if request.get("notes"):
        agent = on_team("wiki-notes-tab")
        page = pages["Project"]
        note = command("knowledge.page_notes_open", "wiki-notes-tab-open", {}, {"page_id": page})["result"]["item_id"]
        line = "The pier lantern glows amber."
        command("memory.revise", "wiki-notes-tab-revise", {
            "title": project_name, "body": f"{line}\n\nA second observation.\n\n{line}\n\nThe survey ends here." + request.get("notes_suffix", ""),
            "attachments": [], "references": [],
        }, {"item_id": note}, {"item_revision": 1})
        saved = {"kind": "page", "ref": note, "revision": 2, "line_start": 5, "line_end": 5}
        for subject, extra in [("Lantern", {}), ("Check later", {"task": {"owner_id": agent}})]:
            result = command("knowledge.propose", "wiki-notes-tab-" + subject, {
                "subject": subject, "words": line if not extra else "Check the west pier tomorrow.",
                "why": "From the harbor notes", "source": saved,
                "placement": {"page_id": page, "field": subject, "section": "About"},
                **extra,
            }, {"wiki_id": wiki, "topic_id": "t1"}, sender=agent)
            assert result["status"] == "committed", result
        answer.update(note=note, notes_page=page, line=line)
        if request.get("mentions"):
            person = "p-00000000000000000000000000001023"
            namesake = "p-00000000000000000000000000010231"
            store().register_actor(person, "human", "Notes reader")
            store().register_actor(namesake, "human", agent)
            for member in (person, namesake):
                workspace = store().view(actor, "workspace", {"workspace_id": "w1"})["workspace"]
                joined = command("workspace.member_set", "wiki-notes-mentions-" + member,
                                 {"actor_id": member, "present": True}, {"workspace_id": "w1"},
                                 {"workspace_revision": workspace["version"]})
                assert joined["status"] == "committed", joined
            answer.update(mention_agent=agent, mention_person=person, mention_namesake=namesake)
    return answer
