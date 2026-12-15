from __future__ import annotations

from unittest.mock import patch

from fixtures.wiki_research_home_1028 import research_home_fixture


def add_section_fact(command, home, key, section, words, *, subject=None, sender=None, at=None, **options):
    fact = command("knowledge.add", "1153-add-" + key, {
        "subject": subject or words, "words": words, "sources": [],
    }, {"topic_id": "t1"}, sender=sender)["result"]
    args = {"page_id": home, "section": section, "field": "Finding", **options}
    target = {"fact_id": fact["fact_id"]}
    expected = {"fact_revision": fact["fact_revision"]}
    if at is None:
        return command("knowledge.place", "1153-place-" + key, args, target, expected, sender=sender)["result"]
    with patch("aim_next.knowledge_pages._now_ms", return_value=at):
        return command("knowledge.place", "1153-place-" + key, args, target, expected, sender=sender)["result"]


def setup(command, store, path, person, source, *, records=False):
    state = research_home_fixture(command, store, path, person, source, include_home_access=False)
    empty = command("wiki.create", "1153-empty-home", {
        "name": "Marsh Sound", "purpose": "learns",
    }, {"topic_id": "t1"})["result"]["wiki_id"]
    command("knowledge.wiki_questions", "1153-empty-question", {
        "questions": ["Which shore should we survey?"],
    }, {"wiki_id": empty})
    home = state["home"] = store().view(person, "knowledge_research", {"wiki_id": state["wiki"]})["home_page_id"]
    page = {"page_id": home}
    add_section_fact(command, home, "finding", "Findings", "The shoal shelters young fish.", at=10)
    add_section_fact(command, home, "date", "Dates", "Survey the tidal channel.", at=20, date_ms=1805155200000)
    add_section_fact(command, home, "sites", "Sites", "The outer flats are sandy.", at=30,
                     subject="Home" if records else None)
    if records:
        add_section_fact(command, home, "pier", "Sites", "Sheltered", subject="North Pier", at=31)
        add_section_fact(command, home, "pier-from", "Sites", "City", subject="North Pier", field="From", at=32)
        state["site_status"] = add_section_fact(command, home, "pier-status", "Sites", "Waiting for sample",
                                                subject="North Pier", field="Status", at=33)
    add_section_fact(command, home, "tasks", "Next survey", "Bring the depth gauge.", at=40)
    add_section_fact(command, home, "method", "Methods", "Use the same transect.", at=50)
    add_section_fact(command, home, "source", "Sources", "Compare the two public surveys.", at=60)
    settings = [("Dates", "timeline"), ("Sites", "table"), ("Next survey", "checklist")]
    command("knowledge.task_add", "1153-task", {
        "section": "Next survey", "subject": "Check the pier marker",
        "words": "Check the pier marker", "sources": [],
    }, page)
    for section, kind in settings:
        options = {"rows": "records", "columns": ["From", "Finding", "Status"]} if records and kind == "table" else {}
        command("knowledge.page_view_set", "1153-view-" + kind, {
            "section": section, "kind": kind, **options,
        }, page, {"view_revision": 0})
    return state


def save_note(command, home):
    note = command("knowledge.page_notes_open", "1153-note", {}, {"page_id": home})["result"]["item_id"]
    return command("memory.revise", "1153-note-save", {
        "title": "Tidal ecology", "body": "Survey season starts in autumn.", "attachments": [], "references": [],
    }, {"item_id": note}, {"item_revision": 1})


def list_sample(command, state):
    home = state["home"]
    for key, subject, words in (
        ("breakwater", "The north breakwater and its long approach at low tide", "Being built"),
        ("platform", "Observation platform", "Proposed"),
        ("dock", "Survey dock", "Closed"),
        ("marsh", "Marsh trail", "Open"),
        ("yard", "Equipment yard", "Planned"),
    ):
        add_section_fact(command, home, key, "Sites", words, subject=subject, field="Status")
    add_section_fact(command, home, "from", "Sites", "Field notes", subject="Marsh trail", field="From")
    add_section_fact(command, home, "finding-open", "Sites", "Dry at ebb", subject="Marsh trail")
    for key, words in (("older", "The depth chart still says 60 cm."), ("newer", "The old sign says the trail is closed.")):
        value = add_section_fact(command, home, key, "Sites", words, subject="Marsh trail")
        command("knowledge.mark_wrong", "1149-dispute-" + key, {}, {"fact_id": value["fact_id"]},
                {"fact_revision": value["fact_revision"]})
    destination = command("knowledge.wiki_page_create", "1149-row-destination", {
        "name": "Marsh trail", "kind": "Place", "allow_duplicate": False, "instructions": "",
        "attachments": [], "photo_ref": None,
    }, {"wiki_id": state["wiki"]})["result"]["page_id"]
    command("knowledge.page_view_set", "1149-methods-table", {
        "section": "Methods", "kind": "table", "columns": ["Finding"],
    }, {"page_id": home}, {"view_revision": 0})
    return dict(state, row_page=destination)
