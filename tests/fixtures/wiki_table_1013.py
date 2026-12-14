def setup(command, agent):
    topic = {"topic_id": "t1"}
    wiki = command("wiki.create", "table-wiki", {
        "name": "Pier project", "purpose": "keeps",
    }, topic)["result"]["wiki_id"]
    target = {"wiki_id": wiki}

    def make_page(name, kind, key):
        return command("knowledge.wiki_page_create", "table-page-" + key, {
            "name": name, "kind": kind, "allow_duplicate": False,
            "instructions": "", "attachments": [], "photo_ref": None,
        }, target)["result"]["page_id"]

    def place(page, section, field, words, key):
        result = command("knowledge.add", "table-fact-" + key, {
            "subject": field, "words": words, "sources": [],
        }, topic)["result"]
        command("knowledge.place", "table-place-" + key, {
            "page_id": page, "field": field, "section": section,
        }, {"fact_id": result["fact_id"]}, {"fact_revision": result["fact_revision"]})

    page = make_page("Supplier comparison", "Project", "comparison")
    vendor = make_page("Cedar Tools", "Vendor", "cedar")
    place(vendor, "Quote", "Status", "Shortlisted", "status")
    place(vendor, "Quote", "Status", "Awaiting quote", "status-wait")
    place(vendor, "Quote", "Status", "Over budget", "status-over")
    place(vendor, "Quote", "Price", "$680", "price")
    for section, columns in (("Quotes", ["Status", "Price"]), ("Alternatives", ["Price"])):
        place(page, section, "Context", "Suppliers for the pier", section.lower())
        command("knowledge.page_view_set", "table-view-" + section.lower(), {
            "section": section, "kind": "table", "columns": columns, "filter": {"page_kind": "Vendor"},
        }, {"page_id": page}, {"view_revision": 0})
    workspace = {"workspace_id": "w1"}
    command("knowledge.research_agent", "table-researcher", {"agent_id": agent}, workspace)
    alternatives = {"page_id": page, "section": "Alternatives"}
    other = command("knowledge.research", "table-alternative-research", {
        "query": "Find an alternate supplier", "table": {"wiki_id": wiki, **alternatives},
    }, workspace)["result"]
    source_topic = other["topic"]["id"]
    notebook = {"item_id": "brook-quote-notebook"}
    note = {"title": "Brook Supply quote", "body": "Brook originally quoted $740.",
            "attachments": [], "references": []}
    command("memory.create", "brook-create-quote", note,
            dict(notebook, owner_scope={"kind": "topic", "id": source_topic}),
            {"item_revision": 0}, sender=agent)
    offer(command, wiki, alternatives, agent, source_topic, other["message_id"], "Brook Supply",
          notebook=notebook["item_id"])
    command("memory.revise", "brook-update-quote", dict(note, body="Brook now quotes $880."),
            notebook, {"item_revision": 1}, sender=agent)
    return {"wiki": wiki, "page": page, "vendor": vendor, "agent": agent, "topic": "t1", "workspace": "w1",
            "notebook": {"id": notebook["item_id"], "topic": source_topic}}


def offer(command, wiki, table, agent, topic, dossier, name, *, notebook=None):
    key = "table-answer-" + table["section"].lower() + "-" + name.lower().replace(" ", "-")
    if notebook:
        source = {"kind": "page", "ref": notebook, "revision": 1, "line_start": 1, "line_end": 1}
    else:
        message = command("message.post", key, {
            "body": name + " quoted $740 for the requested work.",
            "reply_to": dossier,
            "reply_without_quote": "The reply provides the supplier's quote.",
        }, {"topic_id": topic}, sender=agent)["result"]["message_id"]
        source = {"kind": "message", "ref": message}
    facts = [
        command("knowledge.propose", key + "-" + field.lower(), {
            "subject": name, "words": words, "why": "Fits the project",
            "source": source,
            "placement": {"new_page": {"name": name, "kind": "Vendor"}, "section": "Quote", "field": field},
            "offered_for": table,
        }, {"wiki_id": wiki, "topic_id": topic}, sender=agent)["result"]
        for field, words in (("Price", "$740"), ("Status", "Quote requested"))
    ]
    return {"source": source["ref"], "facts": facts}


def record_setup(command, agent):
    topic = {"topic_id": "t1"}
    wiki = command("wiki.create", "records-table-wiki", {
        "name": "Pier project", "purpose": "keeps",
    }, topic)["result"]["wiki_id"]
    page = command("knowledge.wiki_page_create", "records-table-page", {
        "name": "Supplier comparison", "kind": "Project", "allow_duplicate": False,
        "instructions": "", "attachments": [], "photo_ref": None,
    }, {"wiki_id": wiki})["result"]["page_id"]
    section = "What we still need"
    table = {"page_id": page, "section": section}
    source = command("message.post", "record-table-source", {
        "body": "The city will send the inspection letter. The installer has the warranty.",
        "divergence_reason": "Source for the records table fixture.",
    }, topic)["result"]["message_id"]
    command("knowledge.page_view_set", "record-table-view", {
        "section": section, "kind": "table", "rows": "records", "order": "name",
        "columns": ["From", "It settles", "Status"],
    }, {"page_id": page}, {"view_revision": 0})

    def place(key, subject, field, words, cardinality="many"):
        result = command("knowledge.add", "records-fact-" + key, {
            "subject": subject, "words": words, "sources": [{"kind": "message", "ref": source}],
        }, topic)["result"]
        placed = command("knowledge.place", "records-place-" + key, {
            "page_id": page, "section": section, "field": field, "cardinality": cardinality, "value": words,
        }, {"fact_id": result["fact_id"]}, {"fact_revision": result["fact_revision"]})
        if placed["status"] != "committed":
            raise ValueError(placed)
        return result["fact_id"]

    place("city", "Final inspection letter", "From", "City")
    settles = place("approved", "Final inspection letter", "It settles", "That the work is approved")
    place("missing", "Final inspection letter", "Status", "Not here yet", "one")
    place("installer", "Panel warranty", "From", "Installer")
    place("asked", "Panel warranty", "Status", "Asked Jun 15", "one")
    place("prose", " SUPPLIER comparison ", "Context", "The project is waiting for two records.")
    for key, subject, words in (
        ("replace", " FINAL Inspection letter ", "Shortlisted"),
        ("new", "Payback estimate", "Needs the rest"),
    ):
        offered = command("knowledge.propose", "record-table-offer-" + key, {
            "subject": subject, "words": words, "why": "Updates the project records",
            "source": {"kind": "message", "ref": source},
            "placement": dict(table, field="Status"), "offered_for": table,
        }, dict(topic, wiki_id=wiki), sender=agent)
        if offered["status"] != "committed":
            raise ValueError(offered)
    return {"page": page, "wiki": wiki, "section": section, "settles": settles, "source": source}


def record_touch_setup(command, page, section, source):
    reordered = command("knowledge.page_view_set", "record-table-status-first", {
        "section": section, "kind": "table", "rows": "records", "order": "name",
        "columns": ["Status", "From", "It settles"],
    }, {"page_id": page}, {"view_revision": 1})
    if reordered["status"] != "committed":
        raise ValueError(reordered)
    for key, words in (("no", "No"), ("yes", "Yes")):
        added = command("knowledge.add", "record-touch-" + key, {
            "subject": "Site plan", "words": words, "sources": [{"kind": "message", "ref": source}],
        }, {"topic_id": "t1"})["result"]
        placed = command("knowledge.place", "record-touch-place-" + key, {
            "page_id": page, "section": section, "field": "Status", "cardinality": "many", "value": words,
        }, {"fact_id": added["fact_id"]}, {"fact_revision": added["fact_revision"]})
        if placed["status"] != "committed":
            raise ValueError(placed)
    return {"ready": True}
