"""A completion dossier and its Wiki live in different synthetic topics."""


def setup(command, agent, before):
    home = {"topic_id": "harbor"}
    command("draft.save", "harbor-draft", {
        "source_ref": {"kind": "new_topic", "id": "harbor", "workspace_id": "w1"},
        "topic_id": "harbor", "generation": "opening", "body": "Ferries run every day.",
        "opening": {"workspace_id": "w1", "title": "Harbor", "participants": [agent]},
    }, {"draft_id": "harbor"}, {"draft_revision": 0})
    command("submission.prepare", "harbor-prepare", {
        "draft_id": "harbor", "submission_id": "opening", "send_operation_id": "harbor-send",
    }, home, {"draft_revision": 1})
    source = command("topic.create_and_send", "harbor-send", {"submission_id": "opening"}, home)["result"]["message_id"]
    wiki = command("wiki.create", "harbor-wiki", {"name": "Harbor routes", "purpose": "keeps"}, home)["result"]["wiki_id"]
    target = {"wiki_id": wiki}

    def report(key, body):
        args = {"body": body, "divergence_reason": "Separate route report.", "wiki_done": wiki}
        result = command("message.post", key, args, {"topic_id": "t1"}, sender=agent, refusable=before)
        if before:
            assert result["error"]["code"] == "INVALID_ARGUMENT", result
            del args["wiki_done"]
            result = command("message.post", key + "-plain", args, {"topic_id": "t1"}, sender=agent)
        return result["result"]["message_id"]

    def build(name, routes):
        page = {"name": name, "sections": [{"name": "Ferries", "facts": [
            {"subject": route, "words": route + " runs daily."} for route in routes]}]}
        command("wiki.build", "build-" + name, {"source": source, "pages": [page]}, target, sender=agent)

    build("North", ["Bay"])
    first = report("first", "I recorded the first route.")
    build("South", ["Canal", "River"])
    command("knowledge.propose", "harbor-offer", {
        "subject": "Pier", "words": "A new stop opens next year.", "why": "Future route",
        "source": {"kind": "message", "ref": source},
    }, dict(home, **target), sender=agent)
    second = report("second", "Both routes are ready. One stop still needs review.")
    return dict(first=first, second=second, wiki=wiki)
