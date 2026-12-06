from __future__ import annotations

"""Serve a disposable production-shaped speed fixture with one checkout's Core and web."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from random import Random
import sqlite3
import sys
import threading
import time
from uuid import UUID

HARNESS = Path(__file__).resolve().parents[1]
STARS = (890, 2752)
MEDIUM_TOPIC = "t-00000000000000000000000000000280"
DAY_MS = 86_400_000
# ID, display name, topics, command volume, percentage of message posts, hosted turns.
AGENTS = (
    ("scale-triage", "Field Triage", 4, 1600, 13, 1700),
    ("scale-builder", "Field Builder", 3, 1100, 30, 1350),
    ("scale-researcher", "Field Researcher", 4, 850, 43, 1100),
    ("scale-reviewer", "Field Reviewer", 3, 640, 51, 920),
    ("scale-surveyor", "Field Surveyor", 2, 490, 55, 788),
    ("scale-scribe", "Field Scribe", 3, 350, 63, 642),
    ("scale-coordinator", "Field Coordinator", 2, 240, 68, 500),
    ("scale-observer", "Field Observer", 1, 100, 74, 0),
)


def hosted_history(seed, topics, quick):
    # A real runner is unnecessary for replay. Only runner-owned records are
    # inserted directly, using the same receipt tables Team reads.
    from aim_next import route_pins, store as core

    now = time.time_ns() // 1_000_000
    with closing(core._connect(seed.path, write=True)[0]) as db:
        for index, (actor, *_, turns) in enumerate(AGENTS):
            if not turns:
                continue
            count = turns // 100 if quick else turns
            thread = str(UUID(int=10_000_000 + index))
            destination = {"kind": route_pins.HOSTED_KIND, "protocol_version": 1,
                           "codex_home": str(seed.root), "thread_id": thread}
            key, _, payload = route_pins._request(seed.store, actor, destination)
            db.execute("INSERT INTO metadata VALUES (?,?)", (key, payload))
            actor_topics = topics[actor]
            attempts, receipts, sources = [], [], []
            for turn in range(count):
                attempt = f"{actor}-wake-{turn}"
                handed = now - ((count - turn - 1) * 13 * DAY_MS // count) - 120_000 * (index + 1)
                active = actor == "scale-triage" and turn == count - 1
                turn_topics = actor_topics if active else (actor_topics[turn % len(actor_topics)],)
                seq = max(seq for _, seq in turn_topics)
                finished = None if active else handed + 15_000 + (turn % 19) * 1000
                status = None if active else "completed"
                attempts.append((attempt, attempt, "fixture-runner", actor, turn + 1, seq,
                                 handed - 1000, handed + 300_000))
                receipts.append((attempt, actor, thread, f"{actor}-turn-{turn}", "start",
                                 attempt, seq, handed, status, finished))
                sources.extend((attempt, topic) for topic, _ in turn_topics)
            db.executemany(
                "INSERT INTO wake_attempts(id,claim_token,runner_token,recipient_id,wake_generation,"
                "captured_seq,started_ms,lease_until_ms) VALUES (?,?,?,?,?,?,?,?)", attempts)
            db.executemany(
                "INSERT INTO hosted_turns(attempt_id,recipient_id,thread_id,turn_id,mode,client_id,"
                "announced_seq,handed_ms,final_status,finished_ms) VALUES (?,?,?,?,?,?,?,?,?,?)", receipts)
            db.executemany("INSERT INTO hosted_turn_topics VALUES (?,?)", sources)


def agent_activity(path, quick):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        commands = {actor: (total, posts) for actor, total, posts in db.execute(
            "SELECT actor_id,count(*),sum(kind='message.post') FROM operations "
            "WHERE actor_id LIKE 'scale-%' GROUP BY actor_id")}
        hosted = dict(db.execute("SELECT recipient_id,count(*) FROM hosted_turns GROUP BY recipient_id"))
    activity = {}
    for actor, *_, expected_turns in AGENTS:
        total, posts = commands[actor]
        turns = hosted.get(actor, 0)
        if turns != (expected_turns // 100 if quick else expected_turns) or not 0 < posts < total:
            raise ValueError(f"The speed fixture has incomplete activity for {actor}")
        activity[actor] = {"commands": total, "posts": posts, "hosted_turns": turns}
    shares = [row["posts"] / row["commands"] for row in activity.values()]
    if min(shares) != .13 or max(shares) != .74:
        raise ValueError("The speed fixture post shares must span 13% to 74%")
    if len({row["commands"] for row in activity.values()}) < 5:
        raise ValueError("The speed fixture has insufficient variation in command volume")
    return activity


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("fixture", type=Path)
    parser.add_argument("--quick", action="store_true", help="Exercise the fixture without recording a release reading")
    parser.add_argument("--seed-only", action="store_true")
    args = parser.parse_args()
    checkout = args.checkout.resolve(strict=True)
    root = args.fixture.resolve()
    sys.path[:0] = [str(checkout), str(HARNESS / "tests")]
    from aim_next import Store
    from aim_next.server import create_server
    from fixtures.scale_1250 import Seed, open_seed
    from fixtures.scale_history import History, Shape, notes

    shape = (Shape(messages=318, notebooks=50, topics=12, target_messages=93) if args.quick
             else Shape(messages=29998, target_messages=6233))
    stars, pages = (25, 30) if args.quick else STARS

    class SpeedHistory(History):
        target_topic = "t-00000000000000000000000000000281"
        target_last = True
        actors = History.actors + tuple({"id": actor, "kind": "agent", "name": name} for actor, name, *_ in AGENTS)
        team = ("reader", *(actor for actor, *_ in AGENTS))

        def populate(self):
            super().populate()
            roots = [row["id"] for row in self.ledger if row["reply_to"] is None]
            self.notebook_additions = 0
            agent_topics = self.agents()
            probe_start = len(self.ledger)
            # Give the switch destination a position on the rail's first topic page.
            self.history(MEDIUM_TOPIC, 81 if args.quick else 1457)
            self.medium = self.post(MEDIUM_TOPIC, "Speed fixture comparison destination")
            self.resident = self.post(self.target_topic, "Speed fixture resident dossier")
            self.link = self.post(self.target_topic, f"[Open the comparison topic](?topic={MEDIUM_TOPIC})")
            roots.extend(row["id"] for row in self.ledger[probe_start:]
                         if row["reply_to"] is None and row["id"] != self.resident)
            # Spread the stars over the whole outline, including the busy topic's latest root.
            for n in range(stars - 1):
                self.command("message.star", {"starred": True},
                             {"message_id": roots[n * len(roots) // (stars - 1)]}, {"star_revision": 0}, actor="reader")
            self.command("message.star", {"starred": True}, {"message_id": self.resident},
                         {"star_revision": 0}, actor="reader")
            for n in range(pages):
                self.command("memory.star", {"starred": True}, {"item_id": "scale-page-%d" % n},
                             {"star_revision": 0}, actor="reader")
            hosted_history(self, agent_topics, args.quick)
            self.dossiers = sum(r["reply_to"] is None for r in self.ledger)

        def agents(self):
            earlier = self.ledger[:]
            topics = {}
            randomizer = Random(self.shape.random_seed + 1)
            for index, (actor, name, breadth, volume, percent, _) in enumerate(AGENTS):
                topic = f"{actor}-work"
                root = self.topic(topic, actor=actor if actor == "scale-builder" else "owner")
                parents = {topic: root}
                for section in range(1, breadth):
                    related = f"{topic}-{section + 1}"
                    parents[related] = self.topic(related)
                work_topics = tuple(parents)
                self.post(topic, f"{name}, the field brief is available for review.", addressees=[actor])
                brief = self.ledger[-1]
                latest_seq = {work: brief["seq"] for work in work_topics}
                commands = volume if not args.quick else min(volume, 40 + (7 - index) * 9)
                if percent in (13, 74):
                    commands = 100 if args.quick else volume
                posts = commands * percent // 100
                posted = read = 0
                for n in range(commands):
                    if (n + 1) * posts // commands > posted:
                        work = work_topics[posted // 4 % breadth]
                        body = notes(randomizer, (1, 2, 4)[posted % 3])
                        if posted % 4 == 0:
                            parents[work] = self.post(work, body, actor=actor,
                                                      divergence_reason="This note starts a separate field observation.")
                        else:
                            self.post(work, body, parents[work], actor=actor,
                                      reply_without_quote="This update follows the whole field note.")
                        latest_seq[work] = self.ledger[-1]["seq"]
                        posted += 1
                    else:
                        row = earlier[read * len(earlier) // (commands - posts)]
                        if read % 4 == 0:
                            if read == 0 and index % 2:
                                row = brief
                            self.command("topic.read_through", {"seq": row["seq"]},
                                         {"topic_id": row["topic_id"]}, actor=actor)
                        else:
                            self.command("message.thumb", {"thumbed": True}, {"message_id": row["id"]},
                                         {"thumb_revision": 0}, actor=actor)
                        read += 1
                if actor in ("scale-builder", "scale-researcher", "scale-scribe"):
                    if actor != "scale-builder":
                        target = {"topic_id": topic}
                        revision = self.view("topic", target)["topic"]["version"]
                        self.command("participation.set", {"actor_id": actor, "present": True}, target,
                                     {"topic_revision": revision})
                    attachment = self.attach_field_log(actor) if actor != "scale-scribe" else []
                    parent = parents[topic]
                    result = self.post(topic, f"{name} recorded the signed field summary.", parent, actor=actor,
                                       reply_without_quote="The summary records the whole field note.",
                                       attachments=attachment)
                    latest_seq[topic] = self.ledger[-1]["seq"]
                    target = {"message_id": parent}
                    revision = self.view("dossier_cover", target)["cover_revision"]
                    self.command("stack.cover", {"nature": "Tracking", "stands": "## Now\nField summary recorded",
                                                 "payload": {"text": "Field summary", "message_id": result}},
                                 target, {"cover_revision": revision}, actor=actor)
                    for page in range(index + 2):
                        self.command("memory.create", {"title": f"{name} notes {page + 1}",
                                                       "body": notes(randomizer, 4),
                                                       "attachments": attachment, "references": []},
                                     {"item_id": f"{actor}-page-{page}", "owner_scope": {"kind": "topic", "id": topic}},
                                     {"item_revision": 0}, actor=actor)
                        self.notebook_additions += 1
                if actor == "scale-builder":
                    self.ship_field_work(topic, root, actor)
                topics[actor] = tuple(latest_seq.items())
            return topics

        def attach_field_log(self, actor):
            media = f"{actor}-field-log"
            upload = f"publish-{media}"
            data = f"Synthetic field log from {actor}\n".encode()
            target = {"media_id": media}
            self.command("media.begin", {"name": "field-log.txt", "content_type": "text/plain", "size_bytes": len(data),
                                         "sha256": sha256(data).hexdigest(), "publish_operation_id": upload},
                         target, {"media_revision": 0}, actor=actor)
            receipt = self.store.publish_media(actor, {
                "v": 1, "instance_id": self.instance, "operation_id": upload, "kind": "media.publish",
                "target": target, "args": {},
                "expected": {"media_revision": 1,
                             "authority": {key: self.binding[key] for key in ("authority_id", "authority_epoch")}},
            }, BytesIO(data))
            if receipt.get("status") != "committed" or receipt["result"]["state"] != "ready":
                raise AssertionError(receipt)
            return [{"id": media}]

        def ship_field_work(self, topic, root, actor):
            workspace = {"workspace_id": "w"}
            configured = self.command("pipeline.configure", {"enabled": True, "ships_in_releases": True},
                                      workspace, {"pipeline_revision": 0})
            self.command("pipeline.stages_set", {"stages": [
                {"stage_id": "build", "name": "Build"},
                {"stage_id": "checks", "name": "Release checks", "scope": "release"},
            ]}, workspace, {"pipeline_revision": configured["pipeline_revision"]})
            numbers = [self.command("pipeline.item_add", {"title": title, "section": "now", "size": "small",
                                                         "sources": [{"message_id": root}]}, workspace)["number"]
                       for title in ("Compare signed worksheets", "Publish the route log")]
            piece = self.command("pipeline.piece_start", {"numbers": numbers, "topic_id": topic, "stage_id": "build"},
                                 workspace, actor=actor)["piece_id"]
            target = {"piece_id": piece}
            revision = self.view("pipeline_freeze", target)["piece_revision"]
            head = "b" * 40
            self.command("pipeline.freeze", {"base_commit": "a" * 40, "head_commit": head,
                                             "files": ["docs/field-worksheet.md"]}, target,
                         {"piece_revision": revision}, actor=actor)
            release = self.command("pipeline.combine", {"piece_ids": [piece], "topic_id": topic, "commit_sha": head},
                                   workspace)
            live = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
            receipt = self.store.record_release({"release": release["release_number"], "commit": head,
                                                 "deployed_at": live, "items": numbers, "source": "deploy"})
            if not receipt["recorded"]:
                raise AssertionError(receipt)

        def save(self):
            # The extra destination and probes are explicit extensions of the history recipe.
            Seed.save(self, speed={"resident": self.resident, "link": self.link, "medium": self.medium, "medium_topic": MEDIUM_TOPIC, "target_topic": self.target_topic,
                                   "dossiers": self.dossiers,
                                   "messages": len(self.ledger), "notebooks": shape.notebooks + self.notebook_additions,
                                   "topics": len({row["topic_id"] for row in self.ledger}),
                                   "stars": stars, "notebook_stars": pages,
                                   "agent_activity": agent_activity(self.path, args.quick),
                                   "large_messages": sum(row["topic_id"] == self.target_topic for row in self.ledger),
                                   "medium_messages": sum(row["topic_id"] == MEDIUM_TOPIC for row in self.ledger)},
                      quick=args.quick)

    if not root.exists():
        SpeedHistory(root, shape)
    store, ledger = open_seed(root)
    fixture = ledger["speed"]
    if "agent_activity" not in fixture or ledger.get("quick") != args.quick or (not args.quick and
            (fixture["messages"] < 30000 or fixture["dossiers"] < 7085 or fixture["notebooks"] < 14800)):
        raise ValueError("The speed fixture does not match the requested history")
    if args.seed_only:
        print(json.dumps(fixture), flush=True)
        return

    instance, binding = ledger["instance_id"], ledger["binding"]
    factory = lambda: Store(store.path, instance, expected_binding=binding, tools=root / "empty-tools")
    server = create_server(factory, instance, "reader", checkout / "web", token="isolated-release-speed")
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        print(json.dumps({"origin": server.origin, "actor": "reader", "instance": instance, **fixture}), flush=True)
        sys.stdin.buffer.read()
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
        if thread.is_alive():
            raise RuntimeError("The speed fixture server did not close")


if __name__ == "__main__":
    main()
