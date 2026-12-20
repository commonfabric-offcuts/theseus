"""Seed real Wiki records for the fact-link browser check through fixture commands."""


def setup(command, agent):
    topic = {"topic_id": "t1"}

    def add(kind, key, target, args, expected=None, sender=None):
        answer = command(kind, "wiki-fact-links-" + key, args, target, expected or {}, sender=sender)
        assert answer["status"] == "committed", answer
        return answer["result"]

    wiki = add("wiki.create", "wiki", topic, {
        "name": "Café visits", "purpose": "keeps", "keeper_id": agent,
    })["wiki_id"]

    def page(key, name):
        return add("knowledge.wiki_page_create", key, {"wiki_id": wiki}, {
            "name": name, "kind": "Place", "allow_duplicate": False, "instructions": "",
            "attachments": [], "photo_ref": None,
        })["page_id"]

    cafe = page("cafe", "Nabi Cat Café")
    places = page("places", "Places")
    visit = ("[Book a lounge visit](https://www.nabicatcafe.com/rsvp) or "
             f"[Nabi visit details on Places](?topic=t1&wiki={wiki}&page={places})")
    words = "See Places first. " + visit + "."
    value = "Visit options: " + visit
    source = add("message.post", "source", topic, {"body": "Lounge reservations open on Friday."})["message_id"]

    def fact(key, field, body, *, pin=False, **placement):
        record = add("knowledge.add", key, topic, {
            "subject": "Nabi Cat Café", "words": body, "names": ["Places", "Nabi", "rsvp"],
            "sources": [{"kind": "message", "ref": source, "label": "Café notes"}],
        })
        placed = add("knowledge.place", key + "-place", {"fact_id": record["fact_id"]}, {
            "page_id": cafe, "field": field, "section": "About", **placement,
        }, {"fact_revision": record["fact_revision"]})
        if pin:
            add("knowledge.pin", key + "-pin", {"fact_id": record["fact_id"]}, {"pinned": True},
                {"fact_revision": placed["fact_revision"]})
        return record["fact_id"]

    main = fact("reserve", "Reservations", words, value=value)
    fact("hours", "Hours", "Opening hours at https://example.org/hours.")
    fact("unsafe", "Unverified", "Do not follow [bad](javascript:alert(1)) or [data](data:text/plain,hello).", section="Checks")
    fee = "Visit\r\nFriday\r\nPay $5 [here](https://example.org/pay)."
    fact("fee", "Fee", fee, value=fee, section="Checks")
    fact("contact", "Contact", "See Places. [Contact](mailto:places@example.org)", section="Checks")
    fact("pinned", "Visit guide", words, value=visit, section="Checks", pin=True)
    question = add("knowledge.propose", "question", {**topic, "wiki_id": wiki}, {
        "subject": "Nabi Cat Café", "words": "Which option? " + visit, "kind": "question",
        "why": "Choose a visit", "source": {"kind": "message", "ref": source},
        "placement": {"page_id": cafe, "field": "Choice", "section": "Checks"},
    }, sender=agent)
    add("knowledge.record_proposed", "record", {"wiki_id": wiki}, {
        "facts": [{key: question[key] for key in ("fact_id", "fact_revision")}],
    })
    fact("date", "Appointment", words, section="Visits", date_ms=1798934400000, value=value)
    add("knowledge.page_view_set", "timeline", {"page_id": cafe}, {
        "section": "Visits", "kind": "timeline", "order": "date",
    }, {"view_revision": 0})
    add("knowledge.propose", "proposal", {**topic, "wiki_id": wiki}, {
        "subject": "Nabi Cat Café", "words": words, "why": "Reservation details",
        "source": {"kind": "message", "ref": source},
        "placement": {"page_id": cafe, "field": "Lounge", "section": "Options"},
    }, sender=agent)
    return {"wiki": wiki, "page": cafe, "places": places, "main": main}
