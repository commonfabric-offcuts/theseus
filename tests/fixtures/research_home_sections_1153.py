from __future__ import annotations

from unittest.mock import patch

from fixtures.wiki_research_home_1028 import research_home_fixture


def add_section_fact(command, home, key, section, words, *, sender=None, at=None, **options):
    fact = command("knowledge.add", "1153-add-" + key, {
        "subject": words, "words": words, "sources": [],
    }, {"topic_id": "t1"}, sender=sender)["result"]
    args = {"page_id": home, "section": section, "field": "Finding", **options}
    target = {"fact_id": fact["fact_id"]}
    expected = {"fact_revision": fact["fact_revision"]}
    if at is None:
        return command("knowledge.place", "1153-place-" + key, args, target, expected, sender=sender)["result"]
    with patch("aim_next.knowledge_pages._now_ms", return_value=at):
        return command("knowledge.place", "1153-place-" + key, args, target, expected, sender=sender)["result"]


def setup(command, store, path, person, source, full_views):
    state = research_home_fixture(command, store, path, person, source)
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
    add_section_fact(command, home, "sites", "Sites", "The outer flats are sandy.", at=30)
    add_section_fact(command, home, "tasks", "Next survey", "Bring the depth gauge.", at=40)
    add_section_fact(command, home, "method", "Methods", "Use the same transect.", at=50)
    add_section_fact(command, home, "source", "Sources", "Compare the two public surveys.", at=60)
    settings = [("Dates", "timeline")]
    if full_views:
        settings.extend([("Sites", "table"), ("Next survey", "checklist")])
        command("knowledge.task_add", "1153-task", {
            "section": "Next survey", "subject": "Check the pier marker",
            "words": "Check the pier marker", "sources": [],
        }, page)
    for section, kind in settings:
        command("knowledge.page_view_set", "1153-view-" + kind, {
            "section": section, "kind": kind,
        }, page, {"view_revision": 0})
    return state


def save_note(command, home):
    note = command("knowledge.page_notes_open", "1153-note", {}, {"page_id": home})["result"]["item_id"]
    return command("memory.revise", "1153-note-save", {
        "title": "Tidal ecology", "body": "Survey season starts in autumn.", "attachments": [], "references": [],
    }, {"item_id": note}, {"item_revision": 1})
