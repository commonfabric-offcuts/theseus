"""Real Wiki offers spanning the 25-proposal record boundary."""


def competition(command, request):
    case = request["case"]
    wiki = {"wiki_id": request["wiki"]}
    topic = {"topic_id": "t1"}
    keeper = request["keeper"]

    def record(kind, key, args, target, *expected, **kwargs):
        return command(kind, f"batch-{case}-{key}", args, target, *expected, **kwargs)["result"]

    name = {"address": "Chris", "move": "Dana", "large": "Jamie"}[case]
    page = record("knowledge.wiki_page_create", "page", {
        "name": name, "kind": "Person", "allow_duplicate": False,
        "instructions": "", "attachments": [], "photo_ref": None,
    }, wiki)["page_id"]
    original = record("knowledge.add", "original", {
        "subject": name, "words": f"{name} lives in Bend.", "sources": [],
    }, topic)
    record("knowledge.place", "place", {
        "page_id": page, "field": "Address", "section": "About", "cardinality": "one",
    }, {"fact_id": original["fact_id"]}, {"fact_revision": original["fact_revision"]})
    record("wiki.ran", "run", {}, wiki, sender=keeper)

    def propose(index, field, **args):
        return record("knowledge.propose", index, {
            "source": {"kind": "message", "ref": request["source"]}, "why": "Fits Keeps",
            "placement": {"page_id": page, "field": field, "section": "About"}, **args,
        }, {**wiki, **topic}, sender=keeper)["fact_id"]

    if case == "address":
        pair = [propose(0, "Address", subject=name, words="Chris lives in Portland."),
                propose(1, "address", subject=name, words="Chris lives in Salem.")]
    else:
        pair = [propose(i, f"Location {i + 1}", kind="move", move={"fact_id": original["fact_id"]})
                for i in range(26 if case == "large" else 2)]
    # Proposed shows newest first. The 25th and 26th offers compete.
    if case != "large":
        for i in range(24):
            propose(i + 2, f"Trip {i + 1}", subject=name, words=f"{name} took trip {i + 1}.")
    return {"competing": pair}
