"""Isolated direct and ask-first Wikis for the Record choice browser check."""


def setup(command, on_team, actor):
    agent = on_team("record-keeper")
    topic = {"topic_id": "t1"}
    answer = {}
    for key, name, protected in (("direct", "Train times", False),
                                 ("protected", "Travel Accounts", True)):
        wiki = command("wiki.create", "create-" + key, {
            "name": name, "purpose": "keeps", "keeper_id": agent, "approve_first": protected,
        }, topic)["result"]["wiki_id"]
        offers = {"wiki": wiki}
        for label, page, text in [
            ("owner", "Station", "The ticket office opens at nine."),
            ("first", "Ferries", "The last ferry departs at six."),
            ("second", "Ferries", "Boarding begins at five."),
        ]:
            if not protected and label != "owner":
                continue
            op = key + "-" + label
            body = text if protected else text + " Please add it to the wiki."
            source = command("message.post", op + "-source", {
                "body": body, "divergence_reason": "Travel timetable source",
            }, topic, sender=actor if label == "owner" else agent)["result"]["message_id"]
            offer = command("knowledge.propose", op + "-offer", {
                "subject": page, "words": text, "why": "Published timetable",
                "placement": {"new_page": {"name": page, "kind": "Place"},
                              "field": "Time", "section": "Hours"},
                "source": {"kind": "message", "ref": source},
            }, dict(topic, wiki_id=wiki), sender=agent)["result"]
            offers[label] = dict(offer, source=source, text=text)
        answer[key] = offers
    return answer
