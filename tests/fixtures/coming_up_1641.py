from __future__ import annotations

"""Only generated actors and a disposable Store. Advance the fixture clock once."""

from contextlib import ExitStack
import json
from pathlib import Path
import sys
from threading import Thread
import time

sys.path[:0] = [str(Path.cwd()), str(Path.cwd() / "tests")]
from aim_next.profile import write_profile
from aim_next.serve import server_for_profile
from test_action_schedules_1637 import ScheduleCase, MINUTE, HOUR


def seed(case):
    case.sql("UPDATE actors SET name='neon' WHERE id='agent-a'")
    case.sql("UPDATE workspaces SET title='Harbor crews' WHERE id='w1'")
    case.sql("UPDATE topics SET title='Harbor forecast' WHERE id='t1'")
    now = int(time.time() * 1000)
    ids = {}

    def plan(name, text, due, confirm=False, warning=None):
        root = case.post(text)
        ids[name] = root
        definition = dict(id="check", text=text, owner="agent-a")
        if warning:
            definition["risky"] = warning
        case.committed(case.cover(root, {"actions": [definition]}))
        with case.clock(now - 10 * MINUTE):
            case.committed(case.command("action.schedule", dict(action_id="check", schedule=dict(
                kind="once", once_at=due, tz="UTC", confirm_first=confirm)), {"message_id": root}, {"cover_revision": 1}))

    plan("done", "Check the tide", now - 6 * MINUTE)
    plan("failed", "Read the buoy", now - 5 * MINUTE)
    plan("confirm", "Check the lamp timers", now - 4 * MINUTE, True)
    plan("decline", "Post the watch list", now - 3 * MINUTE, True)
    case.tick(now - 2 * MINUTE)
    for outcome in ("done", "failed"):
        case.root = ids[outcome]
        case.target = {"message_id": case.root}
        run = case.notices()[0][0]
        text = "The tide peaks at noon." if outcome == "done" else "The buoy is offline."
        reply = case.post(text, actor="agent-a", reply_to=run)
        case.committed(case.command("action.result", dict(action_id="check", run_message_id=run,
            reply_message_id=reply, outcome=outcome), case.target, actor="agent-a"))
        ids[outcome + "_reply"] = reply

    question = "Should the crews get the swell table too?"
    ids["wake"] = case.post(question, actor="agent-a", intent="ask", addressees=["owner"],
        ask_wait=dict(root_id=None, cover_revision=0, questions=[
            dict(actor_id="owner", text=question, options=["Yes", "No"], default="Yes", reason=None)]))
    case.committed(case.command("ask.snooze", {"until_ms": now + 17 * MINUTE}, {"message_id": ids["wake"]}))
    plan("run", "Update the forecast", now + HOUR)
    plan("skip", "Check the wind", now + 2 * HOUR)
    plan("pause", "Check the moorings", now + 3 * HOUR)
    plan("risk", "Send the forecast", now + 4 * HOUR, True, "This emails the crews.")
    for purpose, name in [("keeps", "Harbor routes wiki"), ("learns", "Compost suppliers research")]:
        ids[purpose] = case.committed(case.command("wiki.create", dict(name=name, purpose=purpose,
            keeper_id="agent-a", cadence="daily", schedule=dict(at="07:15", timezone="America/Los_Angeles",
            aim="start")), {"topic_id": "t1"}))["wiki_id"]
    return ids


def main(prepare=seed):
    case = ScheduleCase("runTest")
    case.setUp()
    with ExitStack() as stack:
        stack.callback(case.doCleanups)
        ids = prepare(case)
        profile = case.path.parent / "preview.json"
        write_profile(profile, case.path, case.store.instance_id, "owner", binding=case.binding)
        server = stack.enter_context(server_for_profile(profile, 0, Path.cwd() / "web"))
        listener = Thread(target=server.serve_forever)
        listener.start()
        stack.callback(listener.join)
        stack.callback(server.shutdown)
        for line in sys.stdin:
            request = json.loads(line)
            page = case.store.view("owner", "for_you", {"window": True, "releases": True})
            upcoming = case.store.view("owner", "coming_up", {"scope": "reader", "limit": 50})
            result = dict(origin=server.origin, ids=ids, upcoming=upcoming, waiting=page["count"],
                          notices=page.get("action_notices", []))
            print(json.dumps({"id": request["id"], "answer": result}), flush=True)


if __name__ == "__main__":
    main()
