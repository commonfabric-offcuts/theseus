from __future__ import annotations

import sqlite3
from urllib.parse import urlencode


def setup(command, actor, keeper):
    topic = {"topic_id": "t1"}
    wiki_name = ("Rivera household records, cars, pets and every repair since we moved "
                 "to Alder Lane in 2019, including the archived quotes")
    main = command("wiki.create", "knowledge-home-main", {
        "name": wiki_name, "purpose": "keeps", "keeper_id": keeper,
    }, topic)["result"]["wiki_id"]
    for key, name, purpose in (("soil", "Building soil", "learns"), ("recipes", "Family recipes", "keeps")):
        command("wiki.create", "knowledge-home-" + key, {
            "name": name, "purpose": purpose, "keeper_id": keeper,
        }, topic)
    page = command("knowledge.wiki_page_create", "knowledge-home-page", {
        "name": "Harbor insurance", "kind": "Place", "allow_duplicate": False,
        "instructions": "", "attachments": [], "photo_ref": None,
    }, {"wiki_id": main})["result"]["page_id"]
    long_sources = [
        "Harbor Mutual home insurance renewal and inspection correspondence, appendix pages 17 through 22",
        "Rivera household property inventory and supporting photographs for the Harbor renewal policy",
    ]
    fact_words = "The Harbor Mutual home policy renews on March 1, 2027."
    fact = command("knowledge.add", "knowledge-home-fact", {
        "subject": "Harbor insurance", "words": fact_words,
        "sources": [
            {"kind": "url", "ref": f"https://example.com/harbor/source-{n}", "label": label}
            for n, label in enumerate(long_sources, 1)
        ],
    }, topic)["result"]
    command("knowledge.place", "knowledge-home-place", {
        "page_id": page, "field": "Renewal", "section": "About",
    }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]})
    command("knowledge.add", "knowledge-home-unfiled", {
        "subject": "Harbor survey", "words": "A Harbor survey remains to be filed.", "sources": [],
    }, topic)
    route = "/?topic=t1#" + urlencode({"act": "wiki-fact", "choice": fact["fact_id"]})
    command("message.post", "knowledge-home-link", {"body": f"[Open the Harbor policy fact]({route})"}, topic)

    blank_topic = command("workspace.create", "knowledge-home-blank", {
        "id": "knowledge-home-blank", "title": "Unfiled records", "team": [],
    })["result"]["conversation_id"]
    linked_words = "The paper copy is in the drawer."
    linked = command("knowledge.add", "knowledge-home-blank-fact", {
        "subject": "Unfiled record", "words": linked_words, "sources": [],
    }, {"topic_id": blank_topic})["result"]
    command("knowledge.link", "knowledge-home-linked-fact", {
        "rel": "linked_into", "target_kind": "workspace", "target_id": "w1",
    }, {"fact_id": linked["fact_id"]}, {"fact_revision": linked["fact_revision"]})
    owner = "fixture-other-person"
    shared_topic = command("workspace.create", "knowledge-home-reader", {
        "id": "knowledge-home-reader", "title": "Shared reference", "team": [actor, keeper],
    }, sender=owner)["result"]["conversation_id"]
    command("wiki.create", "knowledge-home-reader-wiki", {
        "name": "Shared records", "purpose": "keeps", "keeper_id": keeper,
    }, {"topic_id": shared_topic}, sender=owner)
    return {"wiki": main, "wiki_name": wiki_name, "page": page, "fact": fact["fact_id"], "fact_words": fact_words,
            "sources": long_sources, "route": route, "blank_topic": blank_topic, "shared_topic": shared_topic,
            "linked_words": linked_words}


if __name__ == "__main__":
    import ui_http

    original_control = ui_http.item_757_control

    def control(store, command, actor, request):
        if request.get("action") == "knowledge_paged_files_topic":
            identity = request.get("fixture_name", "knowledge-paged-files")
            return command("workspace.create", identity, {
                "id": identity, "title": "Older files", "team": [],
            })["result"]
        if request.get("action") == "knowledge_paged_files_gap":
            topic, count = request["topic"], request.get("count", 2050)
            with sqlite3.connect(store().path) as db:
                db.executemany(
                    "INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id)"
                    " VALUES (?,?,?,'Additional writing','[]','[]','[]',?)",
                    [(f"file-gap-{topic}-{number}", topic, actor, f"file-gap-op-{topic}-{number}")
                     for number in range(count)],
                )
            return {"count": count}
        if request.get("action") == "knowledge_resource_pages":
            topic = request["topic"]
            for number in range(request["count"]):
                key = f"knowledge-resource-{topic}-{number}"
                command("memory.create", key, {
                    "title": f"Resource page {number + 1:02d}", "body": "Words for the Knowledge shelf.",
                    "attachments": [], "references": [],
                }, {"item_id": key, "owner_scope": {"kind": "topic", "id": topic}}, {"item_revision": 0})
            return {"count": request["count"]}
        if request.get("action") != "knowledge_home_setup":
            return original_control(store, command, actor, request)
        keeper = "fixture-notebook-agent"
        workspace = {"workspace_id": "w1"}
        revision = store().view(actor, "workspace", workspace)["workspace"]["version"]
        command("workspace.member_set", "knowledge-home-member", {"actor_id": keeper, "present": True},
                workspace, {"workspace_revision": revision})
        return setup(command, actor, keeper)

    ui_http.item_757_control = control
    ui_http.main()
