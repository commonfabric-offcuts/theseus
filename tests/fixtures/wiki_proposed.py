from __future__ import annotations

from unittest.mock import patch


def setup(command, on_team, notebook):
    agent = on_team("wiki-proposed")
    topic = {"topic_id": "t1"}
    wiki = command("wiki.create", "wiki-proposed-create", {
        "name": "Rivera household", "purpose": "keeps", "keeper_id": agent, "approve_first": True,
    }, topic)["result"]["wiki_id"]
    source = command("message.post", "wiki-proposed-dossier", {
        "body": "Mice in cars", "divergence_reason": "A dated proposal source for the fixture.",
    }, topic)["result"]["message_id"]
    placement = {"new_page": {"name": "Sam Rivera", "kind": "Person"},
                 "field": "Observation", "section": "Travel"}
    facts = {}
    for index, (key, words) in enumerate([
        ("earlier", "The earlier trip took a train."),
        ("record", "Sam drove to the coast."),
        ("aside", "Sam stopped at the old bridge."),
    ]):
        if index == 1:
            with patch("aim_next.wiki_records._now_ms", return_value=2000):
                command("wiki.ran", "wiki-proposed-run", {}, {"wiki_id": wiki}, sender=agent)
        reference = ({"kind": "page", "ref": notebook, "revision": 1,
                      "line_start": 2, "line_end": 2} if key == "earlier" else
                     {"kind": "message", "ref": source})
        with patch("aim_next.wiki_proposals._now_ms", return_value=(index + 1) * 1000 + index):
            facts[key] = command("knowledge.propose", "wiki-proposed-" + key, {
                "subject": "Sam Rivera", "words": words, "why": "Fits Keeps",
                "source": reference, "placement": placement,
            }, {"wiki_id": wiki, **topic}, sender=agent)["result"]["fact_id"]
    command("knowledge.dismiss_proposed", "wiki-proposed-aside", {"reason": "Outside Keeps"},
            {"wiki_id": wiki, "fact_id": facts["aside"]}, {"fact_revision": 1})
    return {"wiki": wiki, "source": source, "facts": facts, "keeper": agent}
