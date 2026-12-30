"""Serve synthetic shared work and private writing from the checkout under test."""
from __future__ import annotations

from datetime import datetime, timedelta
import json
from unittest.mock import patch
from pathlib import Path
import sys
from threading import Thread

ROOT = Path.cwd()
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]

from aim_next import owner_signal
from aim_next.profile import write_profile
from aim_next.serve import server_for_profile
from test_people_1624 import PeopleCase


def main():
    case = PeopleCase()
    case.setUp()
    try:
        case.sql("UPDATE actors SET name='Maya Chen' WHERE id='other-reader'")
        case.sql("UPDATE actors SET name='Jordan Ruiz' WHERE id='third'")
        case.sql("UPDATE topics SET title='Signage' WHERE id='t1'")
        case.sql("UPDATE workspaces SET title='School garden' WHERE id='w1'")
        for actor in ("other-reader", "third"):
            case.participation(actor, True)
        case.committed(case.command("color.set", {"color": "rose"}, {"actor_id": "third"}, {"color_revision": 0}))
        dm = case.dm()

        def post(topic, body, intent="tell", actor="other-reader"):
            to = ["owner" if actor != "owner" else "other-reader"]
            return case.committed(case.command("message.post", {
                "body": body, "intent": intent, "addressees": to,
            }, {"topic_id": topic}, actor=actor))["message_id"]

        bubbles = "--bubbles" in sys.argv
        if bubbles:
            # Synthetic Signal destination, no transport or runner. Assert the
            # actual queued mention for every browser send below.
            settings = patch.object(owner_signal, "configured_senders", side_effect=lambda path, instance, ids=None:
                             {"other-reader": True} if ids is None or "other-reader" in ids else {})
            settings.start()
            case.addCleanup(settings.stop)
            yesterday = datetime.now().replace(hour=14, minute=58, second=0, microsecond=0) - timedelta(days=1)
            today = yesterday + timedelta(days=1)

            def at(when, body, actor="owner", parent=None):
                args = {"body": body, "intent": "tell",
                        "addressees": ["other-reader" if actor == "owner" else "owner"]}
                if parent:
                    args["reply_to"] = parent
                with patch("aim_next.conversation._now_ms", return_value=int(when.timestamp() * 1000)):
                    return case.committed(case.command("message.post", args, {"topic_id": dm}, actor=actor))["message_id"]

            if "--preview" not in sys.argv:
                parent = at(yesterday - timedelta(days=2), "An early message about the garden")
                count = 336 if "--history" in sys.argv else 36
                for n in range(count):
                    at(yesterday - timedelta(hours=8, minutes=count - n), f"Earlier message {n}")
                if "--history" in sys.argv:
                    withdrawal = post(dm, "Should we plant the extras?", "ask", "owner")
                    at(yesterday - timedelta(hours=5), "Start of excerpt " + "many words " * 104 + "End of complete message")
                at(yesterday - timedelta(hours=4), "Long message " + "g" * 300)
                at(yesterday - timedelta(hours=3), "https://example.org/" + "a" * 300)
                at(yesterday - timedelta(hours=2), "A reply across pages", parent=parent)
            if "--emoji" in sys.argv:
                early = yesterday - timedelta(minutes=10)
                parent = at(early, "Bulbs?", "other-reader")
                at(early, "👍🏽", parent=parent)
                for text in ("👨‍👩‍👧", "🇺🇸", "1️⃣", "©", "™", "↔", "1", "♥", "ok 👍", "😂😂😂😂"):
                    at(early, text, "other-reader")
                thumb = at(early, "I'll bring gloves.")
                case.committed(case.command("message.thumb", {"thumbed": True}, {"message_id": thumb},
                                            {"thumb_revision": 0}, actor="other-reader"))
                several = at(early, "🌱", "other-reader")
                case.committed(case.command("message.thumb", {"thumbed": True}, {"message_id": several},
                                            {"thumb_revision": 0}))
                case.committed(case.command("message.react", {"emoji": "🌻", "reacted": True},
                                            {"message_id": several}, {"emoji_revision": 0}))
            at(yesterday, "Can we move the bulb planting to 10 AM on Saturday?", "other-reader")
            at(yesterday + timedelta(minutes=2), "Yes, 10 works. I’ll bring the trowels and the kneeling pads.")
            at(yesterday + timedelta(minutes=4), "Perfect. The school gate opens late on Saturdays.", "other-reader")
            at(yesterday + timedelta(minutes=5), "Good to know, thanks.")
            at(today, "Are we still on for Saturday?")
            at(today + timedelta(minutes=2), "Yes! I'll bring coffee for everyone.", "other-reader")
            at(today + timedelta(minutes=3), "Also, the bulbs arrived. 120 tulips and 60 daffodils.", "other-reader")
            at(today + timedelta(minutes=4), "Great. Send me a photo when you can?")
            at(today + timedelta(minutes=5), "Let’s sort the **garden** budget here. See `Pier 7` and https://example.org")
            last_bubble = today + timedelta(minutes=6)
            at(last_bubble, "I'll add the receipts tonight. Seed order was $84.", "other-reader")
            if "--threads" in sys.argv:
                start = today + timedelta(hours=2)
                gate = at(start, "Which gate should we use?", "other-reader")
                at(start + timedelta(minutes=1), "I’ll check with the school.", parent=gate)
                tools = at(start + timedelta(minutes=2), "Do we have enough trowels?")
                at(start + timedelta(minutes=3), "I have three.", "other-reader")
                at(start + timedelta(minutes=4), "And two pairs of gloves.", "other-reader")
                at(start + timedelta(minutes=5), "Let’s meet at the south gate.", parent=gate)
                at(start + timedelta(minutes=6), "Bring two more if you can.", "other-reader", parent=tools)
                case.committed(case.command("message.thumb", {"thumbed": True}, {"message_id": gate},
                                            {"thumb_revision": 0}))
                case.committed(case.command("message.react", {"emoji": "❤️", "reacted": True},
                                            {"message_id": tools}, {"emoji_revision": 0}, actor="other-reader"))
            if "--emoji" in sys.argv:
                at(today + timedelta(minutes=7), "🌷🌼🌷", "other-reader")
                at(today + timedelta(minutes=8), "That's a lot of bulbs 😅🌱", "other-reader")
                laugh = at(today + timedelta(minutes=9), "😂")
                at(today + timedelta(minutes=10), "See you Saturday ☕️")
                ok = at(today + timedelta(minutes=11), "👍", "other-reader")
                case.committed(case.command("message.react", {"emoji": "❤️", "reacted": True},
                                            {"message_id": laugh}, {"emoji_revision": 0}, actor="other-reader"))
                case.committed(case.command("message.react", {"emoji": "🙌", "reacted": True},
                                            {"message_id": ok}, {"emoji_revision": 0}))
        if "--status" in sys.argv:
            mine = post(dm, "I booked the hall for Friday.", actor="owner")
            post(dm, "I checked the seating too.", actor="owner")
            theirs = post(dm, "The permit covers the courtyard.")
            post(dm, "The gate closes at six.")
            their_ask = post(dm, "Will the chairs fit inside?", "ask")
            marked = post(dm, "Please keep the aisle clear.")
            mine_ask = post(dm, "Can you unlock the front door?", "ask", "owner")
            # Both participants have seen the words. Keep a single deliberate
            # mark that reading the bottom of the page cannot clear by sight.
            for actor in ("owner", "other-reader"):
                case.view(actor, "topic_messages", topic_id=dm)
                case.committed(case.command("topic.read_through", {"seq": 10**9}, {"topic_id": dm}, actor=actor))
            case.committed(case.command("message.mark", {"marked": True}, {"message_id": marked}, {"mark_revision": 0}))
        if "--manual-wait" in sys.argv:
            incoming = outgoing = shared = jordan = activity = None
            tell = post("t1", "The date is on the noticeboard.", actor="agent-a")
            revision = case.view("agent-a", "dossier_cover", message_id=tell)["cover_revision"]
            case.committed(case.command("stack.cover", {
                "nature": "Question", "waiting": [{"text": "Read the date", "default": "Keep Friday", "message_id": tell}],
            }, {"message_id": tell}, {"cover_revision": revision}, actor="agent-a"))
            window = case.view("owner", "for_you", window=True)
            case.assertEqual(window["count"], 1)
            case.assertEqual(window["items"][0]["wait"]["kind"], "message")
        else:
            tell = None if bubbles else post(dm, "The school gate opens late on Saturdays.")
            incoming = None if bubbles else post(dm, "Can we move the bulb planting to 10 AM?", "ask")
            outgoing = post("t1", "Could you check the sign layout?", "ask", "owner")
            activity = post("t1", "The sign shop needs the artwork by Thursday.")
            shared_body = "Can we use blue for the signs at 10 AM?"
            if "--ask-code" in sys.argv:
                shared_body = 'Use `blue` for the signs?\n\n~~~sh\npaint --blue\n  check "café"\n~~~'
            shared = post("t1", shared_body, "ask")
            jordan = post("t1", "Can I order the green paint?", "ask", "third")
        if "--rail" in sys.argv or "--manual-wait" in sys.argv:
            for topic, title in (("t2", "Paint gate"), ("t3", "Shopping list")):
                source = {"kind": "new_topic", "id": "open-" + topic, "workspace_id": "w1"}
                case.committed(case.save_draft("draft-" + topic, source, topic, "Garden supplies",
                               opening={"workspace_id": "w1", "title": title, "participants": ["agent-a"]}))
                case.committed(case.prepare("draft-" + topic, topic, submission="send-" + topic, send_op="create-" + topic))
                case.committed(case.command("topic.create_and_send", {"submission_id": "send-" + topic},
                               target={"topic_id": topic}, op="create-" + topic))
        if "--rail" in sys.argv:
            case.committed(case.command("folder.create", {"name": "Filing"}, {"workspace_id": "w1"}))
            case.committed(case.command("message.star", {"starred": True}, {"message_id": activity}, {"star_revision": 0}))
            case.committed(case.memory(item="garden-note", actor="owner", title="Garden note"))
            case.committed(case.command("memory.star", {"starred": True}, {"item_id": "garden-note"}, {"star_revision": 0}))
            post("t1", "https://example.org/garden")
        profile = case.path.parent / "person-pages.json"
        write_profile(profile, case.path, case.store.instance_id, "owner", binding=case.binding)
        server = server_for_profile(profile, 0, ROOT / "web")
        listener = Thread(target=server.serve_forever)
        listener.start()
        try:
            for line in sys.stdin:
                request = json.loads(line)
                if request["method"] == "ready":
                    answer = dict(origin=server.origin, dm=dm, jordan=jordan, shared=shared, incoming=incoming, outgoing=outgoing,
                                  tell=tell, activity=activity, instance=case.store.instance_id)
                elif request["method"] == "incoming_dm":
                    answer = post(dm, request["body"])
                elif request["method"] in ("edit", "edit_again"):
                    first = request["method"] == "edit"
                    hour = 11 if first else 12
                    answer = case.committed(case.command("message.edit", {
                        "body": f"Can we use blue for the signs at {hour} AM?",
                    }, {"message_id": shared}, {"message_revision": 1 if first else 2}, actor="other-reader"))
                elif request["method"] == "bubble_send_clock":
                    # Give the confirmed message the same send time as the pending bubble.
                    answer = int(last_bubble.timestamp() * 1000) + request["gap_minutes"] * 60_000
                    clock = patch("aim_next.conversation._now_ms", return_value=answer)
                    clock.start()
                    case.addCleanup(clock.stop)
                elif request["method"] == "reach":
                    # The only shared outcome leaves the active rail. Both private topics remain.
                    case.sql("INSERT INTO outcome_reached VALUES ('w1','Garden ready','[]','owner',1)")
                    answer = case.view("owner", "workspaces")
                elif request["method"] == "clear_mark":
                    answer = case.committed(case.command("message.mark", {"marked": False}, {"message_id": marked},
                                                        {"mark_revision": 1}))
                elif request["method"] == "retract_laugh":
                    answer = case.committed(case.command("message.retract", target={"message_id": laugh}))
                elif request["method"] == "change_status":
                    answer = []
                    for kind, message, actor in (("retract", mine, "owner"), ("retract", theirs, "other-reader"),
                                                 ("withdraw", their_ask, "other-reader"), ("withdraw", mine_ask, "owner")):
                        answer.append(case.committed(case.command("message." + kind, target={"message_id": message},
                                                                  actor=actor)))
                elif request["method"] == "withdraw":
                    answer = case.committed(case.command("message.withdraw", target={"message_id": withdrawal}))
                elif request["method"] in ("mention", "ask"):
                    key = owner_signal.NOTICE + request["method"] + ":" + request["message"] + ":other-reader"
                    result = case.sql("SELECT value FROM metadata WHERE key=?", (key,))
                    answer = json.loads(result[0][0]) if result else None
                elif request["method"] == "reply_state":
                    source = case.source({"kind": "message", "id": request["message"]})
                    ask = source["reply_to"]
                    original = case.source({"kind": "message", "id": ask})
                    waiting = case.view("owner", "person", person_id="other-reader", part="waiting_on_me")
                    feed = case.view("owner", "for_you", window=True)
                    answer = dict(ask=ask, intent=source["intent"], waiting=original["question"]["waiting_on"],
                                  person=any(item["message_id"] == ask for item in waiting["items"]),
                                  feed=any(item["wait"].get("ask_id") == ask for item in feed["items"]))
                elif request["method"] == "elsewhere":
                    answer = case.committed(case.command("message.post", {
                        "body": request["body"], "intent": "tell", "addressees": ["third"],
                    }, {"topic_id": "t1"}, actor="other-reader"))
                elif request["method"] == "arrival":
                    answer = post(dm if request.get("private") else "t1", request["body"], request["intent"])
                elif request["method"] == "edit_arrival":
                    answer = case.committed(case.command("message.edit", {"body": request["body"]},
                        {"message_id": request["message"]}, {"message_revision": 1}, actor="other-reader"))
                elif request["method"] == "read_and_star":
                    seq = case.sql("SELECT seq FROM messages WHERE id=?", (tell,))[0][0]
                    case.committed(case.command("topic.read_through", {"seq": seq}, {"topic_id": "t1"}))
                    case.committed(case.command("message.star", {"starred": True}, {"message_id": tell},
                                                {"star_revision": 0}, actor="agent-a"))
                    answer = case.view("owner", "for_you", window=True)["count"]
                elif request["method"] == "people":
                    answer = case.people()
                else:
                    raise ValueError(request)
                print(json.dumps({"id": request["id"], "answer": answer}), flush=True)
        finally:
            server.shutdown()
            server.server_close()
            listener.join()
    finally:
        case.doCleanups()


if __name__ == "__main__":
    main()
