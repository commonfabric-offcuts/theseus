from __future__ import annotations

from datetime import date, timedelta

from fixtures.wiki_chart_1110 import add_point
from fixtures.wiki_timeline_1012 import DAY, add_fact, add_question


def setup(command, keeper, *, mode="standard", file_source=None):
    minimal = mode == "minimal"
    topic = {"topic_id": "t1"}
    wiki = command("wiki.create", "first-tab-wiki", {
        "name": "Harbor records", "purpose": "keeps", "keeper_id": keeper,
    }, topic)["result"]["wiki_id"]
    page_title = "East Harbor Measures" if minimal else "East Harbor Repairs"
    page = command("knowledge.wiki_page_create", "first-tab-page", {
        "name": page_title, "kind": "Project", "allow_duplicate": False,
        "instructions": "", "attachments": [], "photo_ref": None,
    }, {"wiki_id": wiki})["result"]["page_id"]

    def record(key, section, subject, field, words, *, pinned=False, sources=()):
        fact = command("knowledge.add", "first-tab-fact-" + key, {
            "subject": subject, "words": words, "sources": list(sources),
        }, topic)["result"]
        placed = command("knowledge.place", "first-tab-place-" + key, {
            "page_id": page, "section": section, "field": field, "value": words,
        }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})["result"]
        if pinned:
            command("knowledge.pin", "first-tab-pin-" + key, {"pinned": True},
                    {"fact_id": fact["fact_id"]}, {"fact_revision": placed["fact_revision"]})

    if minimal or mode == "line-only":
        command("knowledge.page_description_set", "first-tab-description", {
            "fact_id": None, "words": "Dates and records for the quay.",
        }, {"wiki_id": wiki, "page_id": page}, {"fact_revision": 0})
        if minimal:
            record("minimal-sentence", "About", "Quay repairs", "Detail", "The east quay is open again.")
    elif mode != "configured":
        record("figure", "Repairs and access", "Repair budget", "Budget", "$18,400", pinned=True)
    prose = (
        "The harbor office has opened the footpath beside the quay. The repairs cover the railings "
        "and the timber steps near the east entrance. The service gate stays closed while the crew "
        "moves equipment. Residents can still reach the ferry from the south ramp.",
        "The concrete panels cured over the weekend. The crew checked the joints and left yellow marks "
        "next to the bays that still need attention. Deliveries use the gravel road until the last "
        "section passes its inspection.",
        "Several residents asked how to reach the fishing platforms without crossing the crew's route. "
        "The office will post the updated access map beside the ticket window and tell the ferry staff "
        "which path to point out.",
        "After the inspection, the office will take down the fences and check the handrails once more. "
        "The ferry will keep its regular schedule while the remaining work is arranged.",
    )
    if mode not in {"minimal", "configured", "line-only"}:
        origin = command("message.post", "first-tab-question-source", {
            "body": "The reopening schedule has no date for the east gates.",
        }, topic)["result"]["message_id"]
        proposal = command("knowledge.propose", "first-tab-prose-question", {
            "subject": "East gates", "words": "When do the east gates open?", "kind": "question",
            "why": "The schedule has no date for the east gates",
            "source": {"kind": "message", "ref": origin},
            "placement": {"page_id": page, "field": "Gate", "section": "Repairs and access"},
        }, dict(topic, wiki_id=wiki), sender=keeper)["result"]
        command("knowledge.record_proposed", "first-tab-keep-question", {
            "facts": [{key: proposal[key] for key in ("fact_id", "fact_revision")}],
        }, {"wiki_id": wiki})
        for index, words in enumerate(prose):
            record(str(index), "Repairs and access", "Harbor note " + str(index + 1),
                   "Report", words.replace(". ", ".\n", 1),
                   sources=[file_source] if index == 0 and file_source else [])

    start = (date(2026, 1, 1) - date(1970, 1, 1)).days * DAY
    if mode == "sparse":
        add_fact(command, page, "chart-sample", "5 m", start, section="Depth chart")
        command("knowledge.page_view_set", "first-tab-chart-unavailable", {
            "section": "Depth chart", "kind": "chart", "filter": {"field": "Milestone"}, "expected_unit": "m",
        }, {"page_id": page}, {"view_revision": 0})
    milestones = ("Permit confirmed", "Piles delivered", "Railings installed", "Steps bolted down",
                  "Crew completed the survey", "Harbor office signed off")
    for index in range(0 if mode == "sparse" else 25):
        words = "Work log %02d" % (index + 1) if index < 19 else milestones[index - 19]
        add_fact(command, page, "first-tab-%d" % index, words, start + 7 * index * DAY,
                 [{"kind": "url", "ref": "https://example.com/harbor", "label": "Harbor work log"}])
    if not minimal:
        add_question(command, wiki, page, keeper)
    command("knowledge.page_view_set", "first-tab-timeline", {
        "section": "Milestones", "kind": "timeline", "order": "date",
    }, {"page_id": page}, {"view_revision": 0})

    if mode == "sparse":
        for key, name in (("short", "Short work log"), ("empty", "Future work")):
            add_fact(command, page, key, "One dated event", start, section=name)
            args = {"section": name, "kind": "timeline", "order": "date"}
            if key == "empty":
                args["filter"] = {"from_ms": start + DAY}
            command("knowledge.page_view_set", "first-tab-" + key + "-view", args,
                    {"page_id": page}, {"view_revision": 0})

    section = "Records we need"
    command("knowledge.page_view_set", "first-tab-table", {
        "section": section, "kind": "table", "rows": "records",
        "columns": ["From", "It settles", "Status"],
    }, {"page_id": page}, {"view_revision": 0})
    entries = (
        ("Inspection letter", "City", "Safe public access", "Not here yet"),
        ("Pier warranty", "Installer", "Repair responsibility", "Asked"),
        ("Lighting log", "Harbor office", "Completed night inspection", "Received"),
        ("Account statement", "Treasurer", "Total spent", "Needs review"),
        ("Railings drawing", "Design team", "Drainage clearance", "Received"),
        ("Equipment receipt", "Warehouse", "Tools held on site", "Not here yet"),
        ("Permit copy", "City", "Permission for later repairs", "Received"),
        ("Ferry access map", "Harbor office", "Passenger route", "Needs review"),
    )
    for index, (name, *values) in enumerate(entries[:1] if mode == "sparse" else entries):
        for column, value in zip(("From", "It settles", "Status"), values):
            record(f"table-{index}-{column}", section, name, column, value)
    if mode == "interaction":
        for key, chart, count in (("recent-depths", "Recent depths", 3), ("depth-history", "Depth history", 101)):
            for index in range(count):
                iso = (date(2026, 1, 1) + timedelta(days=index)).isoformat()
                add_point(command, page, f"{key}-{index}", chart, "Depth", f"Depth on {iso}", iso,
                          f"{4 + index % 5} m")
            command("knowledge.page_view_set", "first-tab-" + key, {
                "section": chart, "kind": "chart", "filter": {"field": "Depth"}, "expected_unit": "m",
            }, {"page_id": page}, {"view_revision": 0})
    if mode == "extended":
        for number in range(25):
            record(f"progress-{number}", "Repairs and access", f"Progress note {number}", "Detail",
                   f"Harbor progress report {number}")
        for section in ("Safety tasks", "Access tasks", "Later tasks"):
            for number in range(8):
                slug = section.lower().replace(" ", "-")
                command("knowledge.task_add", f"first-tab-{slug}-{number}", {
                    "section": section, "subject": f"{section} {number}", "words": f"{section} {number}",
                    "date_ms": start + number * DAY, "sources": [],
                }, {"page_id": page})
            command("knowledge.page_view_set", f"first-tab-{slug}-view", {
                "section": section, "kind": "checklist", "order": "due",
            }, {"page_id": page}, {"view_revision": 0})
    return {"wiki": wiki, "page": page, "title": page_title, "milestones": milestones,
            "refresh_day": start + 167 * DAY}
