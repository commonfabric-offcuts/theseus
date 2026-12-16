from datetime import date, timedelta
import sqlite3
import sys


def timestamp(iso):
    return (date.fromisoformat(iso) - date(1970, 1, 1)).days * 86_400_000


def add_point(command, page, key, section, field, subject, iso, value, *, offset_ms=0):
    fact = command("knowledge.add", f"chart-add-{key}", {
        "subject": subject, "words": subject,
        "sources": [{"kind": "url", "ref": f"https://example.com/bills/{key}", "label": f"Bill for {iso}"}],
    }, {"topic_id": "t1"})["result"]
    return command("knowledge.place", f"chart-place-{key}", {
        "page_id": page, "section": section, "field": field, "date_ms": timestamp(iso) + offset_ms, "value": value,
    }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})["result"]


def setup(command, path, keeper):
    wiki = command("wiki.create", "chart-wiki", {
        "name": "Solar pilot", "purpose": "keeps", "keeper_id": keeper,
    }, {"topic_id": "t1"})["result"]["wiki_id"]
    page = command("knowledge.page_create", "chart-page", {
        "name": "Rooftop solar", "kind": "Project",
    }, {"topic_id": "t1"})["result"]["page_id"]
    with sqlite3.connect(str(path)) as db:
        db.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,0)", (wiki, page))
    if "--wiki-chart-gaps" in sys.argv:
        setup_gaps(command, page)
        return {"wiki": wiki, "page": page}
    source = command("message.post", "chart-source", {
        "body": "An estimate interpolated from two power bills.", "divergence_reason": "Chart fixture",
    }, {"topic_id": "t1"})["result"]["message_id"]
    bills = ["$212", "$204", "$188", "$176", "$121", "$78", "$64", "$69", "$83"]
    ends = ["31", "28", "31", "30", "31", "30", "31", "31", "30"]
    offer = None
    for month, (value, day) in enumerate(zip(bills, ends), 1):
        iso = f"2026-{month:02d}-{day}"
        if month != 5:
            add_point(command, page, f"monthly-{month}", "Power bill", "Monthly bill", f"Power bill {iso}", iso, value)
        else:
            offer = command("knowledge.propose", "chart-worked-out", {
                "subject": "May bill estimate", "words": "An estimate using the adjacent bills.",
                "why": "May's bill is missing", "source": {"kind": "message", "ref": source},
                "placement": {"page_id": page, "field": "Monthly bill", "section": "Power bill", "value": value},
                "date_ms": timestamp(iso),
            }, {"wiki_id": wiki, "topic_id": "t1"}, sender=keeper)["result"]
    examples = [
        ("Bill change", "Change from baseline", "%",
         [("2026-02-03", "+4%"), ("2026-03-12", "-12%"), ("2026-09-28", "-31%")]),
        ("Large bills", "Monthly bill", "$",
         [("2026-01-01", "$1,284,500"), ("2026-03-18", "$826,100"), ("2026-06-30", "$1,103,657")]),
        ("Two bills", "Monthly bill", "$", [("2026-01-01", "$10"), ("2026-02-01", "$8")]),
        ("Mixed bills", "Monthly bill", "$", [("2026-04-30", "$20"), ("2026-05-31", "€30")]),
        ("Daily bills", "Daily bill", "$",
         [("2026-11-28", "$10"), ("2026-12-19", "$12"), ("2026-12-31", "$13"), ("2027-01-24", "$11")]),
        ("Plain readings", "Count", "", [("2026-04-30", "20"), ("2026-05-31", "about 30")]),
        ("Yearly bills", "Annual bill", "$",
         [("2022-12-31", "$10"), ("2024-12-31", "$12"), ("2026-12-31", "$14")]),
    ]
    for number, (section, field, unit, points) in enumerate(examples):
        for i, (iso, amount) in enumerate(points):
            subject = "Bill for May" if section == "Mixed bills" and i == 1 else f"{section} {iso}"
            add_point(command, page, f"{number}-{i}", section, field, subject, iso, amount)
        command("knowledge.page_view_set", f"chart-setting-{number}", {
            "section": section, "kind": "chart", "expected_unit": unit, "filter": {"field": field},
        }, {"page_id": page}, {"view_revision": 0})
    command("knowledge.page_view_set", "chart-setting-bill", {
        "section": "Power bill", "kind": "chart", "expected_unit": "$", "filter": {"field": "Monthly bill"},
    }, {"page_id": page}, {"view_revision": 0})
    return {"wiki": wiki, "page": page, "offer": offer}


def setup_gaps(command, page):
    examples = [
        ("One month missing", ("2026-03-01", "2026-04-01", "2026-06-30", "2026-07-31")),
        ("Several months missing", ("2026-02-01", "2026-03-01", "2026-08-01", "2026-09-01")),
        ("Two stretches missing", ("2026-01-01", "2026-01-02", "2026-01-04", "2026-01-10", "2026-01-18")),
        ("Daily records missing", ("2026-05-01", "2026-05-02", "2026-05-09", "2026-05-10")),
        ("Across New Year", ("2025-09-15", "2025-10-15", "2026-03-15", "2026-04-15")),
        ("Within the usual range", ("2026-03-01", "2026-03-03", "2026-03-08", "2026-03-10")),
        ("Only three recorded dates", ("2026-01-01", "2026-01-01", "2026-01-02", "2026-01-10")),
        ("Isolated day in a dense chart", (
            *(f"2026-01-{day:02d}" for day in range(1, 25)), "2026-02-05",
            *(f"2026-03-{day:02d}" for day in range(1, 25)),
        )),
    ]
    for number, (section, days) in enumerate(examples):
        for index, iso in enumerate(days):
            subject = f"{section} reading {index + 1}"
            hour = 2 if section == "Only three recorded dates" and index == 1 else 0
            add_point(command, page, f"gap-{number}-{index}", section, "Reading", subject, iso, f"${10 + index}",
                      offset_ms=hour * 3_600_000)
        command("knowledge.page_view_set", f"chart-setting-gap-{number}", {
            "section": section, "kind": "chart", "expected_unit": "$", "filter": {"field": "Reading"},
        }, {"page_id": page}, {"view_revision": 0})


def seed_series(command, path, page, key, section, points):
    first_date, first_value = points[0]
    first = add_point(command, page, key, section, "Reading", section, first_date, first_value)
    with sqlite3.connect(str(path)) as db:
        db.row_factory = sqlite3.Row
        template = dict(db.execute("SELECT * FROM knowledge_facts WHERE id=?", (first["fact_id"],)).fetchone())
        cols = ", ".join(template)
        values = ", ".join(f":{column}" for column in template)
        db.executemany(f"INSERT INTO knowledge_facts ({cols}) VALUES ({values})", [
            dict(template, id=f"k-fixture-{key}-{i}", date_ms=timestamp(iso), value=value,
                 subject=f"{section} reading {i + 1}", words=f"{section} reading {i + 1}")
            for i, (iso, value) in enumerate(points[1:], 1)
        ])
    command("knowledge.page_view_set", f"chart-setting-{key}", {
        "section": section, "kind": "chart", "expected_unit": "$", "filter": {"field": "Reading"},
    }, {"page_id": page}, {"view_revision": 0})


def setup_paging(command, path, keeper, page, wiki):
    points = [(f"{2025 + index // 12}-{index % 12 + 1:02d}-28", f"${200 - 2 * index}") for index in range(24)]
    seed_series(command, path, page, "two-years", "Two years", points)
    monthly = [(f"{2015 + i // 12}-{i % 12 + 1:02d}-28", f"${130 - i // 3 + i % 5}") for i in range(140)]
    seed_series(command, path, page, "thirty", "Thirty months", monthly[:30])
    estimate_date, estimate = monthly.pop(70)
    seed_series(command, path, page, "long-run", "Long run", monthly)
    source = command("message.post", "chart-long-run-source", {
        "body": "An estimate based on the adjacent readings.", "divergence_reason": "Long chart fixture",
    }, {"topic_id": "t1"})["result"]["message_id"]
    command("knowledge.propose", "chart-long-run-estimate", {
        "subject": "Estimated reading", "words": "Estimate from the adjacent readings.",
        "why": "One monthly reading is missing", "source": {"kind": "message", "ref": source},
        "placement": {"page_id": page, "field": "Reading", "section": "Long run", "value": estimate},
        "date_ms": timestamp(estimate_date),
    }, {"wiki_id": wiki, "topic_id": "t1"}, sender=keeper)

    large = [((date(2025, 1, 1) + timedelta(days=index)).isoformat(), f"${202 + index}") for index in range(500)]
    seed_series(command, path, page, "sensor", "Sensor log", large)
    research = command("wiki.create", "chart-research", {
        "name": "Solar research", "purpose": "learns", "keeper_id": keeper, "cadence": "weekly",
    }, {"topic_id": "t1"})["result"]["wiki_id"]
    home = command("knowledge.wiki_questions", "chart-research-question", {
        "questions": ["How is the solar pilot performing?"],
    }, {"wiki_id": research})["result"]["home_page_id"]
    seed_series(command, path, home, "research-two-years", "Two years", points)
    return {"research": research, "home": home}
