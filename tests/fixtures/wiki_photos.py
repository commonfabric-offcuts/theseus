"""Fixture for the Wiki photo banner and cited images."""

from __future__ import annotations


def photos_fixture(request, *, command, actor, published, wiki_document_fact):
    action = request["action"]
    if action in ("remove_hero", "restore_hero"):
        revision = request["revision"]
        return command("memory.revise", f"photos-hero-{revision}", {
            "title": "West Pier", "body": "Notes from the pier.",
            "attachments": [] if action == "remove_hero" else [{"id": "photos-files-media-0"}], "references": [],
        }, {"item_id": request["note"]}, {"item_revision": revision})
    if action == "retire_citation":
        return command("knowledge.retire", "photos-retire-" + request["fact"], {},
                       {"fact_id": request["fact"]}, {"fact_revision": request["revision"]})
    if action == "drop_first_carrier":
        return command("memory.delete", "photos-drop-first-carrier", {"deleted": True},
                       {"item_id": "photos-carrier-first"}, {"item_revision": 1})

    topic = {"topic_id": "t1"}
    wiki = command("wiki.create", "photos-wiki", {
        "name": "Photo Field Guide", "purpose": "keeps",
    }, topic)["result"]["wiki_id"]
    photos = published("photos-files", [
        {"name": "Pier banner.png", "png": [760, 235]},
        {"name": "Mira portrait.png", "png": [144, 144]},
        {"name": "At low tide.png", "png": [160, 120]},
        {"name": "New dock.png", "png": [160, 120]},
        {"name": "Survey transcript.txt", "text": "Wind rising"},
        {"name": "Ferry arriving.png", "png": [160, 120]},
        {"name": "Rails at the west pier.png", "png": [160, 120]},
        {"name": "Recovery photo.png", "png": [160, 120]},
    ], actor)

    def page(key, name, kind, photo=None):
        return command("knowledge.wiki_page_create", key, {
            "name": name, "kind": kind, "allow_duplicate": False, "instructions": "Notes from the pier.",
            "attachments": [photo] if photo else [], "photo_ref": photo["id"] if photo else None,
        }, {"wiki_id": wiki})["result"]

    place = page("photos-place", "West Pier", "Place", photos[0])
    person = page("photos-person", "Mira Wang", "Person", photos[1])
    archive = page("photos-archive", "Photo archive", "Thing", photos[0])
    page("photos-pet", "Dune", "Pet", photos[1])
    page("photos-thing", "Brass compass", "Thing", photos[0])
    page("photos-project", "Repair the dock", "Project", photos[0])
    recovery = page("photos-recovery", "Wharf archive", "Place")
    carriers = ["photos-carrier-first", "photos-carrier-second"]
    for carrier in carriers:
        command("memory.create", carrier, {
            "title": carrier, "body": "Image evidence.", "attachments": [photos[7]], "references": [],
        }, {"item_id": carrier, "owner_scope": {"kind": "workspace", "id": "w1"}}, {"item_revision": 0})
    wiki_document_fact("photos-recovery-fact", recovery["page_id"], "A picture from the wharf archive",
                       [{"kind": "page", "ref": carrier} for carrier in carriers])
    fact = wiki_document_fact("photos-cited", place["page_id"], "The tide exposed the new pier footings", [
        {"kind": "file", "ref": photos[2]["id"], "label": "Low tide at the west pier"},
        {"kind": "file", "ref": photos[3]["id"]},
        {"kind": "file", "ref": photos[4]["id"]},
        {"kind": "file", "ref": photos[5]["id"],
         "label": "The survey team spotted the ferry from the far end of the rocky shore just before the morning tide."},
        {"kind": "file", "ref": photos[6]["id"]},
    ])["result"]
    archive_fact = command("knowledge.add", "photos-archive-fact", {
        "subject": "Early survey", "words": "Early survey before low tide.",
        "sources": [{"kind": "file", "ref": photos[2]["id"]}],
    }, topic)["result"]
    command("knowledge.place", "photos-archive-place", {
        "page_id": archive["page_id"], "field": "Early survey", "section": "Photos",
    }, {"fact_id": archive_fact["fact_id"]}, {"fact_revision": archive_fact["fact_revision"]})
    return {"note": place["notes_page_id"], "place": place["page_id"], "person": person["page_id"],
            "archive": archive["page_id"], "fact": fact["fact_id"], "revision": fact["fact_revision"]}
