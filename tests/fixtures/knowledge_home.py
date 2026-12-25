from __future__ import annotations

import hashlib
import io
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


def topic_with_files(store, command, actor, topic, files):
    """Put files on the very first message so the paging window ends exactly there."""
    attached = []
    authority = {key: store.binding[key] for key in ("authority_id", "authority_epoch")}
    for index, item in enumerate(files):
        data = item["text"].encode()
        media_id = f"{topic}-media-{index}"
        target = {"media_id": media_id}
        publish = f"{topic}-publish-{index}"
        command("media.begin", f"{topic}-begin-{index}", {
            "name": item["name"], "content_type": "text/plain", "size_bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "publish_operation_id": publish,
        }, target, {"media_revision": 0})
        receipt = store.publish_media(actor, {
            "v": 1, "instance_id": store.instance_id, "kind": "media.publish", "operation_id": publish,
            "target": target, "args": {}, "expected": {"media_revision": 1, "authority": authority},
        }, io.BytesIO(data))
        assert receipt["status"] == "committed", receipt
        attached.append({"id": media_id})
    draft = {"draft_id": topic + "-draft"}
    command("draft.save", topic + "-save", {
        "source_ref": {"kind": "new_topic", "id": topic, "workspace_id": "w1"},
        "topic_id": topic, "generation": topic + "-generation", "body": "Boundary files",
        "opening": {"workspace_id": "w1", "title": topic, "participants": []}, "attachments": attached,
    }, draft, {"draft_revision": 0})
    submission = {"submission_id": topic + "-submission"}
    command("submission.prepare", topic + "-prepare", {
        **draft, **submission, "send_operation_id": topic + "-send",
    }, {"topic_id": topic}, {"draft_revision": 1})
    return command("topic.create_and_send", topic + "-send", submission, {"topic_id": topic})


if __name__ == "__main__":
    import ui_http
    import sqlite3  # Core selects the binding first.

    original_control = ui_http.item_757_control

    def control(store, command, actor, request):
        action = request.get("action")
        if action == "knowledge_shelf_setup":
            for index, name in enumerate(request["names"]):
                command("wiki.create", f"shelf-{request['topic']}-{index}",
                        {"name": name, "purpose": "keeps"}, {"topic_id": request["topic"]})
            return {"count": len(request["names"])}
        if action == "knowledge_topic_with_files":
            return topic_with_files(store(), command, actor, request["topic"], request["attachments"])
        if action == "knowledge_paged_files_gap":
            topic, count = request["topic"], request.get("count", 2050)
            with sqlite3.connect(store().path) as db:
                db.executemany(
                    "INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id)"
                    " VALUES (?,?,?,'Additional writing','[]','[]','[]',?)",
                    [(f"file-gap-{topic}-{number}", topic, actor, f"file-gap-op-{topic}-{number}")
                     for number in range(count)],
                )
            return {"count": count}
        if action == "knowledge_resource_pages":
            topic = request["topic"]
            for number in range(request["count"]):
                key = f"knowledge-resource-{topic}-{number}"
                command("memory.create", key, {
                    "title": f"Resource page {number + 1:02d}", "body": "Words for the Knowledge shelf.",
                    "attachments": [], "references": [],
                }, {"item_id": key, "owner_scope": {"kind": "topic", "id": topic}}, {"item_revision": 0})
            return {"count": request["count"]}
        if action == 'outcome_knowledge_remove_test_page':
            entries = store().view(actor, 'outcome_knowledge_pages', {'workspace_id': 'w1', 'limit': 30})
            item, = [row for row in entries['items'] if row['title'] == request['title']]
            return command('memory.delete', 'outcome-knowledge-remove-test-page', {'deleted': True},
                           {'item_id': item['id']}, {'item_revision': item['revision']})['result']
        if action == 'outcome_knowledge_empty':
            name = 'outcome-knowledge-' + request['name']
            return command('workspace.create', name, {'id': name, 'title': 'Empty Knowledge', 'team': []})['result']
        if action not in ('knowledge_home_setup', 'outcome_knowledge_setup'):
            return original_control(store, command, actor, request)
        keeper = "fixture-notebook-agent"
        workspace = {"workspace_id": "w1"}
        revision = store().view(actor, "workspace", workspace)["workspace"]["version"]
        command("workspace.member_set", "knowledge-home-member", {"actor_id": keeper, "present": True},
                workspace, {"workspace_revision": revision})
        seeded = setup(command, actor, keeper)
        if action == 'knowledge_home_setup':
            return seeded
        conversation = store().view(actor, 'conversation', workspace)['conversation']['topic_id']
        command('wiki.create', 'outcome-knowledge-wiki', {'name': 'Outcome records', 'purpose': 'keeps'},
                {'topic_id': conversation})
        for number in range(1, 26):
            key = 'outcome-knowledge-page-' + str(number)
            title = f'Harbor Notebook {number}' if number < 10 else f'Appendix {number}'
            command('memory.create', key, {'title': title, 'body': 'Notebook reference.',
                    'attachments': [], 'references': []},
                    {'item_id': key, 'owner_scope': {'kind': 'workspace', 'id': 'w1'}}, {'item_revision': 0})
        root = command('message.post', 'outcome-knowledge-topic', {'body': 'Tagged Harbor work.'},
                       {'topic_id': 't1'})['result']['message_id']
        command('stack.tag', 'outcome-knowledge-tag', {'name': 'Follow-ups', 'applied': True},
                {'message_id': root}, {'tag_revision': 0})
        words = 'Newest outcome Knowledge fact.'
        command('knowledge.add', 'outcome-knowledge-fact', {'subject': 'Another subject', 'words': words, 'sources': []},
                {'topic_id': conversation})
        return dict(seeded, conversation=conversation, newest=words)

    ui_http.item_757_control = control
    ui_http.main()
