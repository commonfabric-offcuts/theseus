"""One isolated workspace for the native phone-width check."""

import json
from pathlib import Path
import sys
from threading import Thread
import time

# The runner's checkout owns Core and the served web files, including during
# a run of this fixture against a release before the check was written.
ROOT = Path.cwd()
sys.path[:0] = [str(ROOT), str(ROOT / "tests"), str(ROOT / "tests" / "fixtures")]

from aim_next.profile import write_profile
from aim_next.serve import server_for_profile
from team_page import TeamPreview

SHA = "2c2498ce" + "a" * 32
TOPIC_PREVIEW = "a4428c45" + "b" * 32
LINK_ORIGIN = "https://example.invalid/"
LONG_LINK = LINK_ORIGIN + "r" * (200 - len(LINK_ORIGIN))
NOTEBOOK = "phone-width-notebook"
AGENT_NAME = "WideWriter" + "W" * 30
COMPOSER_TOPIC = "phone-composer-topic"


def seed(case):
    case.prepare_team()
    case.sql("UPDATE topics SET title='Today' WHERE id='t1'")
    case.sql("UPDATE topics SET title=? WHERE id='build-topic'", ("Prepare the next build " + TOPIC_PREVIEW,))
    case.sql("UPDATE actors SET name=? WHERE id='agent-a'", (AGENT_NAME,))
    now = int(time.time() * 1000)
    case.sql("INSERT INTO actors(id,kind,name,enabled) VALUES ('layout-reader','human','Layout reader',1)")
    for actor in ("visitor-person", "layout-reader"):
        case.committed(case.command("participation.set", {"actor_id": actor, "present": True},
                                    {"topic_id": "t1"}))

    columns = [f"Reading {n}" for n in range(1, 9)]
    table = "\n".join("| " + " | ".join(row) + " |" for row in (
        columns, ["---"] * 8, [f"Width{n}" for n in range(1, 9)],
    ))
    width_words = (
        f"Live is `{SHA}`.\n\n[{LONG_LINK}]({LONG_LINK})\n\n{table}\n\n"
        "~~~text\n" + "phrase_to_keep_on_one_code_line_" * 8 + "\n~~~"
    )
    for number in range(20):
        case.post(f"Check phone layout result {number + 1}", ms=now - 100,
                  topic="build-topic", addressees=["agent-a"], intent="tell")
    case.post("Please check the revised layout " + "LongQueueLabel" * 14, ms=now - 50,
              topic="build-topic", addressees=["agent-a"], intent="ask")
    case.post(width_words, ms=now, topic="build-topic", actor="agent-a")
    root = case.post("PhoneDossier" * 25 + "\n\n" + width_words, ms=now + 1, actor="agent-a")
    current = case.store.view("agent-a", "dossier_cover", {"message_id": root})
    revision = case.committed(case.command("stack.cover", {
        "nature": "Fix", "stands": "Please check the phone layout.",
        "sections": {"what": width_words},
    }, {"message_id": root}, {"cover_revision": current["cover_revision"]}, actor="agent-a"))["cover_revision"]
    waits = [
        {"actor_id": actor, "text": question, "options": ["Ready", "Keep checking"], "default": "Keep checking",
         "reason": None}
        for actor, question in (
            ("owner", "Are the header and notification controls inside the phone width?"),
            ("visitor-person", "Can you make out the long revision shown on the cover?"),
            ("layout-reader", "Check the narrow layout with the rail and long link."),
        )
    ]
    case.post("Check the header, cover and rail", ms=now + 2, actor="agent-a", intent="ask",
              reply_to=root, reply_without_quote="The cover has a waiting question for each reviewer.",
              addressees=[wait["actor_id"] for wait in waits],
              ask_wait={"root_id": root, "cover_revision": revision, "questions": waits})

    for number in range(6):
        case.committed(case.command("memory.create", {
            "title": "Phone-width Notebook" if number == 0 else f"Layout output {number}",
            "body": width_words if number == 0 else "A record from the layout check.",
            "attachments": [], "references": [],
        }, {"item_id": NOTEBOOK if number == 0 else f"phone-width-output-{number}",
            "owner_scope": {"kind": "workspace", "id": "w1"}}, {"item_revision": 0}, actor="agent-a"))
    return root


def main():
    case = TeamPreview("runTest")
    case.setUp()
    try:
        root = seed(case)
        profile = case.path.parent / "phone-width-owner.json"
        write_profile(profile, case.path, case.store.instance_id, "owner", binding=case.binding)
        server = server_for_profile(profile, 0, ROOT / "web")
        listener = Thread(target=server.serve_forever)
        listener.start()
        try:
            composer_root = None
            for line in sys.stdin:
                request = json.loads(line)
                if request["method"] == "ready":
                    answer = {"origin": server.origin, "root": root, "notebook": NOTEBOOK}
                elif request["method"] == "prepare_wiki_filing":
                    wiki = case.committed(case.command("wiki.create", {
                        "name": "Layout Wiki", "purpose": "keeps", "keeper_id": "agent-a",
                    }, {"topic_id": "t1"}))["wiki_id"]
                    case.committed(case.command("knowledge.propose", {
                        "subject": "Long dossier filing line", "words": "LongUnbrokenProposedFact" * 12,
                        "why": "Measure a filing sheet on a phone.",
                        "source": {"kind": "message", "ref": root},
                    }, {"wiki_id": wiki, "topic_id": "t1"}, actor="agent-a"))
                    answer = {"ready": True}
                elif request["method"] == "prepare_composer":
                    composer_root = case.topic(COMPOSER_TOPIC, "Writing at the station")["id"]
                    case.post(
                        "The trains are still stopping at this station.\n\n" * 8,
                        ms=int(time.time() * 1000), actor="agent-a", topic=COMPOSER_TOPIC,
                        reply_to=composer_root, reply_without_quote="Continue the keyboard viewport fixture.",
                    )
                    answer = {"topic": COMPOSER_TOPIC}
                elif request["method"] == "reply_above_composer":
                    message = case.post(
                        "The courier is at the next stop.\n\n" + "Use the shorter platform entrance.\n\n" * 7,
                        ms=int(time.time() * 1000), actor="agent-a", topic=COMPOSER_TOPIC,
                        intent="tell", addressees=["owner"], reply_to=composer_root,
                        reply_without_quote="Continue the keyboard viewport fixture.",
                    )
                    answer = {"message": message}
                else:
                    raise ValueError(request["method"])
                print(json.dumps({"id": request["id"], "answer": answer}), flush=True)
        finally:
            server.shutdown()
            server.server_close()
            listener.join()
    finally:
        case.doCleanups()


if __name__ == "__main__":
    main()
