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
    offer(command, wiki, alternatives, agent, other["topic"]["id"], other["message_id"], "Brook Supply")
    return {"wiki": wiki, "page": page, "vendor": vendor, "agent": agent, "topic": "t1", "workspace": "w1"}


def offer(command, wiki, table, agent, topic, dossier, name):
    key = "table-answer-" + table["section"].lower() + "-" + name.lower().replace(" ", "-")
    source = command("message.post", key, {
        "body": name + " quoted $740 for the requested work.",
        "reply_to": dossier,
        "reply_without_quote": "The reply provides the supplier's quote.",
    }, {"topic_id": topic}, sender=agent)["result"]["message_id"]
    facts = [
        command("knowledge.propose", key + "-" + field.lower(), {
            "subject": name, "words": words, "why": "Fits the project",
            "source": {"kind": "message", "ref": source},
            "placement": {"new_page": {"name": name, "kind": "Vendor"}, "section": "Quote", "field": field},
            "offered_for": table,
        }, {"wiki_id": wiki, "topic_id": topic}, sender=agent)["result"]
        for field, words in (("Price", "$740"), ("Status", "Quote requested"))
    ]
    return {"source": source, "facts": facts}
