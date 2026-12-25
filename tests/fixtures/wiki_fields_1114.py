from __future__ import annotations

import json
from pathlib import Path
import sys
import threading


def setup(command, path, agent):
    import sqlite3  # Core selects the binding first.
    topic = {"topic_id": "t1"}

    def commit(kind, label, args, target, expected=None, sender=None):
        result = command(kind, "fields-" + label, args, target, expected or {}, sender=sender)
        assert result["status"] == "committed", result
        return result["result"]

    wiki = commit("wiki.create", "wiki", {"name": "Harbor inspection", "purpose": "keeps"}, topic)["wiki_id"]
    page = commit("knowledge.page_create", "page", {"name": "Harbor", "kind": "Place"}, topic)["page_id"]
    empty = commit("knowledge.page_create", "empty", {"name": "Unsurveyed pier", "kind": "Place"}, topic)["page_id"]
    with sqlite3.connect(str(path)) as db:
        db.executemany("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                       [(wiki, page, 0), (wiki, empty, 1)])
    source = commit("message.post", "source", {
        "body": "The field notes are filed in the harbor work log.",
        "divergence_reason": "Give the inspection a fixture source.",
    }, topic)["message_id"]
    target = {"page_id": page}

    def add(key, field, words, label=None, section="Repairs and access", *, cardinality=None, kind="fact", value=None):
        sources = label if isinstance(label, list) else [] if label is None else [
            {"kind": "message", "ref": source, "label": label},
        ]
        args = {"field": field, "section": section, "subject": "Harbor", "words": words, "sources": sources}
        if cardinality is None and kind == "fact":
            return commit("knowledge.field_add", key, args, target)
        fact = commit("knowledge.add", key, {"subject": "Harbor", "words": words, "sources": sources, "kind": kind}, topic)
        placement = {**target, "section": section, "field": field}
        if value is not None:
            placement["value"] = value
        if cardinality:
            placement["cardinality"] = cardinality
        return commit("knowledge.place", key + "-place", placement, {"fact_id": fact["fact_id"]},
                      {"fact_revision": fact["fact_revision"]})

    def verify(fact, kind, key):
        commit(kind, key, {}, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})

    budget = add("budget", "Budget", "$18,400", "Signed quote, p. 2", cardinality="one")
    verify(budget, "knowledge.confirm", "budget-confirm")
    contact = add("contact-1", "Contact", "Pat Lee, site lead", "Harbor work log")
    add("contact-2", "Contact", "Dana Ruiz, city inspector", "City permit")
    add("gates", "East gates open", "When will the east gates open?", cardinality="one", kind="unknown")
    add("inspection", "Last inspection", "Passed, with two notes about the railing", "Inspection letter", cardinality="one")
    long_value = ("The survey team checked bolts and joints. " * 12)[:384] + " — End of report"
    report = add("report", "Report", "Survey results", "Report", cardinality="one", value=long_value)
    verify(report, "knowledge.mark_wrong", "report-disputed")
    add("passport", "Passport records", "The harbor keeps signed records.", [
        {"kind": "message", "ref": source, "label": "Very long signed maintenance and safety records source for the outer passage"},
        {"kind": "url", "ref": "https://example.test/permit", "label": "Permit supplement"},
    ], cardinality="one")
    for i in range(12):
        add(f"crew-{i}", "Contact", f"Crew contact {i:02d}", section="Crew")
    for i in range(100):
        add(f"survey-{i}", "Survey marker", f"Marker {i:02d}", section="Survey")
    question = commit("knowledge.propose", "inspection-question", {
        "kind": "question", "subject": "Harbor", "words": "When is the south gate inspection?",
        "why": "The inspector has not announced a time", "source": {"kind": "message", "ref": source},
        "placement": {"page_id": page, "field": "Gate schedule", "section": "Questions"},
    }, {**topic, "wiki_id": wiki}, sender=agent)
    commit("knowledge.record_proposed", "record-inspection-question", {
        "facts": [{key: question[key] for key in ("fact_id", "fact_revision")}],
    }, {"wiki_id": wiki})
    return {"wiki": wiki, "page": page, "empty": empty, "contact": contact["fact_id"], "source": source}


def main():
    repo = Path(__file__).resolve().parents[2]
    sys.path.insert(0, str(repo))
    from aim_next import Store, initialize
    from aim_next.host_work import owned_scratch_directory
    from aim_next.server import create_server

    instance, actor, agent = "ux-http-fixture", "fixture-person", "fixture-notebook-agent"
    with owned_scratch_directory(prefix="aim-wiki-fields-") as temporary:
        root = Path(temporary)
        path, authority = root / "instance.sqlite3", root / "authority.json"
        binding = initialize(path, instance, [
            {"id": actor, "kind": "human"}, {"id": agent, "kind": "agent"},
        ], authority_path=authority)["binding"]
        expected_authority = {key: binding[key] for key in ("authority_id", "authority_epoch")}

        def store():
            return Store(path, instance, expected_binding=binding)

        def command(kind, operation, args, target=None, expected=None, sender=None):
            receipt = store().command(sender or actor, {
                "v": 1, "instance_id": instance, "kind": kind, "operation_id": operation,
                "target": target or {}, "args": args,
                "expected": dict(expected or {}, authority=expected_authority),
            })
            assert receipt["status"] == "committed", receipt
            return receipt

        command("workspace.create", "fields-workspace", {"id": "w1", "title": "Isolated wiring", "team": [agent]})
        topic = {"topic_id": "t1"}
        command("draft.save", "fields-topic-draft", {
            **topic, "generation": "fields-generation", "body": "Harbor notes.",
            "source_ref": {"kind": "new_topic", "id": "fields-opening", "workspace_id": "w1"},
            "opening": {"workspace_id": "w1", "title": "Read here", "participants": [agent]},
        }, {"draft_id": "fields-draft"}, {"draft_revision": 0})
        command("submission.prepare", "fields-topic-prepare", {
            "draft_id": "fields-draft", "submission_id": "fields-submission", "send_operation_id": "fields-topic",
        }, topic, {"draft_revision": 1})
        command("topic.create_and_send", "fields-topic", {"submission_id": "fields-submission"}, topic)
        seed = setup(command, path, agent)

        with create_server(store, instance, actor, repo / "web", live=(path, (authority,))) as server:
            assert server.live_feed is not None, "The Fields fixture needs the native watch"
            thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05})
            thread.start()
            try:
                for line in sys.stdin:
                    request = json.loads(line)
                    if request["method"] == "source":
                        answer = command("message.post", "excerpt-" + str(request["id"]), {
                            "body": request["body"], "divergence_reason": "Source for the message picker.",
                        }, topic)["result"]
                    elif request["method"] == "fact":
                        answer = store().view(actor, "knowledge_fact", {"fact_id": request["fact_id"]})["fact"]
                    else:
                        assert request["method"] == "ready", request
                        answer = {"origin": server.origin, "seed": seed}
                    print(json.dumps({"id": request["id"], "answer": answer}), flush=True)
            finally:
                server.shutdown()
                thread.join()


if __name__ == "__main__":
    main()
