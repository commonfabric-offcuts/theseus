from __future__ import annotations

import sqlite3


DAY = 86_400_000


def add_fact(command, page, key, words, date, sources=(), *, topic_id='t1', section='Milestones'):
    fact = command("knowledge.add", "timeline-add-" + key, {
        "subject": words, "words": words, "sources": list(sources),
    }, {"topic_id": topic_id})["result"]
    return command("knowledge.place", "timeline-place-" + key, {
        "page_id": page, "field": "Milestone", "section": section, "date_ms": date,
    }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})["result"]


def setup(command, path, day, keeper, actor, *, plain_facts=False, long_rows=False):
    wiki = command("wiki.create", "timeline-wiki", {
        "name": "Harbor Plan", "purpose": "keeps", "keeper_id": keeper,
    }, {"topic_id": "t1"})["result"]["wiki_id"]
    page = command("knowledge.page_create", "timeline-page", {
        "name": "Pier renovation", "kind": "Project",
    }, {"topic_id": "t1"})["result"]["page_id"]
    with sqlite3.connect(str(path)) as db:
        db.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,0)", (wiki, page))
    add_fact(command, page, "survey", "Site survey", day - DAY,
             [{"kind": "url", "ref": "https://example.com/survey", "label": "Survey plans"}])
    add_fact(command, page, "prepare", "Prepare the pier", day + 2 * DAY)
    opening_sources = [{"kind": "url", "ref": "https://example.com/opening", "label": "Opening notes"}] if long_rows else []
    opening = add_fact(command, page, "open", "Open the pier", day + 7 * DAY, opening_sources)
    if long_rows:
        command("knowledge.mark_wrong", "timeline-dispute-opening", {},
                {"fact_id": opening["fact_id"]}, {"fact_revision": opening["fact_revision"]})
    for number in range(20):
        words = "Follow-up %02d" % number
        if long_rows:
            words += " " + "Review the complete harbor inspection before reopening the quay. " * 2
        add_fact(command, page, "followup-%d" % number, words, day + (number + 10) * DAY)
    command("knowledge.task_add", "timeline-task", {
        "subject": "Collect keys", "words": "Collect keys", "sources": [],
        "section": "Milestones", "date_ms": day + DAY,
    }, {"page_id": page})
    add_fact(command, page, "undated", "Undated item", None)
    if plain_facts:
        for number in range(24):
            add_fact(command, page, "plain-%d" % number, "Inspection %02d" % number, None,
                     section="Inspections")
    command("knowledge.page_view_set", "timeline-setting", {
        "section": "Milestones", "kind": "timeline", "order": "date",
    }, {"page_id": page}, {"view_revision": 0})
    command("knowledge.page_notes_open", "timeline-notebook", {}, {"page_id": page})
    for number in range(21):
        add_fact(command, page, "notes-%d" % number, "Notebook milestone %02d" % number,
                 day + number * DAY, section="Notes")
    command("knowledge.page_view_set", "timeline-notes-setting", {
        "section": "Notes", "kind": "timeline", "order": "date",
    }, {"page_id": page}, {"view_revision": 0})
    origin = "timeline-shared-origin"
    with sqlite3.connect(str(path)) as db:
        db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES (?,'w1',?,?,1)",
                   (origin, "Harbor survey", actor))
    shared = command("knowledge.page_create", "timeline-shared-page", {
        "name": "Shared quay", "kind": "Project",
    }, {"topic_id": origin})["result"]["page_id"]
    with sqlite3.connect(str(path)) as db:
        db.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,1)", (wiki, shared))
    add_fact(command, shared, "shared-survey", "Survey the quay", day + DAY, topic_id=origin)
    command("knowledge.page_view_set", "timeline-shared-setting", {
        "section": "Milestones", "kind": "timeline", "order": "date",
    }, {"page_id": shared}, {"view_revision": 0})
    return {"page": page, "wiki": wiki, "keeper": keeper}


def add_question(command, wiki, page, keeper):
    topic = {"topic_id": "t1"}
    source = command("message.post", "timeline-question-source", {
        "body": "The bridge opening is still unconfirmed.", "divergence_reason": "Timeline question fixture",
    }, topic)["result"]["message_id"]
    proposal = command("knowledge.propose", "timeline-question", {
        "subject": "Bridge opening", "words": "When does the bridge open?", "kind": "question",
        "why": "The opening date is unknown", "source": {"kind": "message", "ref": source},
        "placement": {"page_id": page, "field": "Milestone", "section": "Milestones"},
    }, dict(topic, wiki_id=wiki), sender=keeper)["result"]
    selection = {key: proposal[key] for key in ("fact_id", "fact_revision")}
    return command("knowledge.record_proposed", "timeline-record-question", {"facts": [selection]},
                   {"wiki_id": wiki})["result"]["facts"][0]
