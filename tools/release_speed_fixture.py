from __future__ import annotations

"""Serve a disposable production-shaped speed fixture with one checkout's Core and web."""

import argparse
from contextlib import closing, ExitStack
from datetime import datetime, timezone
from hashlib import sha256
from importlib.util import find_spec
from io import BytesIO
import json
from pathlib import Path
from random import Random
import sqlite3
import sys
from tempfile import TemporaryDirectory
import threading
import time
from unittest.mock import patch
from uuid import UUID

HARNESS = Path(__file__).resolve().parents[1]
STARS = (890, 2752)
MEDIUM_TOPIC = "t-00000000000000000000000000000280"
DAY_MS = 86_400_000
# ID, display name, topics, command volume, percentage of message posts, hosted turns.
AGENTS = (
    ("scale-triage", "Field Triage", 4, 50_000, 13, 6_000),
    ("scale-builder", "Field Builder", 3, 25_000, 30, 3_000),
    ("scale-researcher", "Field Researcher", 4, 850, 43, 1100),
    ("scale-reviewer", "Field Reviewer", 3, 640, 51, 920),
    ("scale-surveyor", "Field Surveyor", 2, 490, 55, 788),
    ("scale-scribe", "Field Scribe", 3, 350, 63, 642),
    ("scale-coordinator", "Field Coordinator", 2, 240, 68, 500),
    ("scale-observer", "Field Observer", 1, 100, 74, 0),
)


def activity_plan(quick):
    activity = {}
    for index, (actor, _, _, volume, percent, turns) in enumerate(AGENTS):
        commands = volume
        if quick:
            commands = 100 if percent in (13, 74) else min(volume, 40 + (7 - index) * 9)
        activity[actor] = {"commands": commands, "posts": commands * percent // 100,
                           "hosted_turns": turns // 100 if quick else turns}
    return activity


def hosted_history(seed, topics, activity):
    # A real runner is unnecessary for replay. Only runner-owned records are
    # inserted directly, using the same receipt tables Team reads.
    from aim_next import route_pins, store as core

    now = time.time_ns() // 1_000_000
    with closing(core._connect(seed.path, write=True)[0]) as db:
        for index, (actor, entry) in enumerate(activity.items()):
            count = entry["hosted_turns"]
            if not count:
                continue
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


def agent_activity(path, plan):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        commands = {actor: (total, posts) for actor, total, posts in db.execute(
            "SELECT actor_id,count(*),sum(kind='message.post') FROM operations "
            "WHERE actor_id LIKE 'scale-%' GROUP BY actor_id")}
        hosted = dict(db.execute("SELECT recipient_id,count(*) FROM hosted_turns GROUP BY recipient_id"))
    activity = {}
    for actor in plan:
        total, posts = commands[actor]
        turns = hosted.get(actor, 0)
        recorded = {"commands": total, "posts": posts, "hosted_turns": turns}
        if recorded != plan[actor]:
            raise ValueError(f"Activity for {actor} is {recorded}, expected {plan[actor]}")
        activity[actor] = recorded
    return activity


ARCHIVE_TOPIC = "t-00000000000000000000000000000734"
ARCHIVED_DOSSIERS = 443
ARCHIVE_SOURCES = 700
ARCHIVE_TOPIC_SOURCES = 240
ARCHIVE_REPEATS = 3


def archive_fixture(root):
    """Seed real archive acts and exercise the same writes as the rollback."""
    from aim_next import reply_passages, source_item_covers
    from aim_next.database_contention import WriteHold
    from fixtures.scale_1250 import Seed

    target = {"topic_id": ARCHIVE_TOPIC}
    reason = "The fixture is correcting this whole note."

    class Archives(Seed):
        def populate(self):
            workspace = {"workspace_id": "w"}
            self.command("workspace.create", {"id": "w", "title": "Large archive", "team": ["reader", "worker"]})
            self.first = self.topic(ARCHIVE_TOPIC)
            self.topic("archive-source-history")
            self.command("pipeline.configure", {"enabled": True, "ships_in_releases": True}, workspace,
                         {"pipeline_revision": 0})
            self.command("participation.set", {"actor_id": "worker", "present": True}, target,
                         {"topic_revision": self.view("topic", target)["topic"]["version"]})
            self.archives = [self.post(ARCHIVE_TOPIC, f"Archived dossier {index}") for index in range(ARCHIVED_DOSSIERS)]
            self.returns = [self.post(ARCHIVE_TOPIC, f"Shipped dossier {index}") for index in range(ARCHIVE_REPEATS)]
            self.edits = [self.post(ARCHIVE_TOPIC, "Words to correct", dossier, ["reader"],
                                   actor="worker", reply_without_quote=reason)
                          for dossier in self.archives[:ARCHIVE_REPEATS]]
            self.open = [self.post(ARCHIVE_TOPIC, f"Open dossier {index}") for index in range(ARCHIVE_REPEATS)]
            related = [self.post(ARCHIVE_TOPIC, f"Item source {index}", root)
                       for index, root in enumerate(self.archives[:ARCHIVE_TOPIC_SOURCES - ARCHIVE_REPEATS])]
            self.shipped = [self.source(self.post(ARCHIVE_TOPIC, "Shipped item source", root)) for root in self.returns]
            for member in related:
                self.source(member)
            self.through = self.ledger[-1]["seq"]
            self.command("topic.read_through", {"seq": self.through}, target, actor="reader")
            for dossier in self.archives + self.returns:
                self.archive(dossier)
            for index in range(ARCHIVE_SOURCES):
                self.source(self.post("archive-source-history", f"Unrelated item source {index}"))

        def source(self, message):
            return self.command("pipeline.item_add",
                                {"title": "Synthetic source", "section": "now", "size": "small",
                                 "sources": [{"message_id": message}]}, {"workspace_id": "w"})["number"]

        def archive(self, message, revision=0, *, returned=False):
            fields = {"through": self.through, "clear_new": True}
            if returned and hasattr(self.store, "start_archive_returns"):
                fields["rearchive"] = True
            return self.command("stack.aside", fields, {"message_id": message},
                                {"aside_revision": revision}, actor="reader")

    seed = Archives(root, count=ARCHIVED_DOSSIERS)
    # The three shipped roots are separate from the 443 quiet archives.
    # Set the release strictly after their archive boundary.
    if hasattr(seed.store, "start_archive_returns"):
        seed.store.start_archive_returns()
    time.sleep(0.01)
    release = {"release": 1, "items": seed.shipped, "commit": "1" * 40, "source": "deploy",
               "deployed_at": datetime.now(timezone.utc).isoformat()}
    if not seed.store.record_release(release)["recorded"]:
        raise ValueError("The archive write fixture did not record its verified release")
    active = None
    holds, scans, sources = [], [], []
    begin, publish = WriteHold.begin, WriteHold.publish

    def begin_hold(hold, db):
        nonlocal active
        begin(hold, db)
        active = hold

    def publish_hold(hold, path, category):
        if path == seed.path and category == "command":
            holds.append(hold.hold_ms)
        publish(hold, path, category)

    def measure(action, call):
        holds.clear()
        scans.clear()
        sources.clear()
        result = call()
        if len(holds) != 1 or holds[0] is None:
            raise ValueError(f"{action} did not record one completed command hold")
        return {"hold_ms": holds[0], "return_scans": len(scans), "source_reads": len(sources)}, result

    read_sources = source_item_covers._source_rows

    def count_sources(*args, **kwargs):
        if active is not None and active.hold_ms is None:
            sources.append(1)
        return read_sources(*args, **kwargs)

    with ExitStack() as patches:
        patches.enter_context(patch.object(WriteHold, "begin", begin_hold))
        patches.enter_context(patch.object(WriteHold, "publish", publish_hold))
        patches.enter_context(patch.object(source_item_covers, "_source_rows", count_sources))
        # The rollback code has no archive-return projection. On a checkout
        # with one, count actual calls while its measured writer is holding SQLite.
        if find_spec("aim_next.dossier_archive") is not None:
            from aim_next import archive_projection, dossier_archive, dossier_feed
            original = dossier_archive.archive_signals

            def archive_signals(*args, **kwargs):
                if active is not None and active.hold_ms is None:
                    scans.append(1)
                return original(*args, **kwargs)

            for module in (dossier_archive, archive_projection, dossier_feed):
                if getattr(module, "archive_signals", None) is original:
                    patches.enter_context(patch.object(module, "archive_signals", archive_signals))

        readings = []
        for index in range(ARCHIVE_REPEATS):
            count = seed.view("topic_dossier_counts", target)["counts"]["archived"]
            if count < ARCHIVED_DOSSIERS:
                raise ValueError(f"The write fixture has only {count} archived dossiers")
            post, _ = measure("post", lambda: seed.post(ARCHIVE_TOPIC, f"Measured post {index}", actor="reader"))
            thumb, thumbed = measure("thumb", lambda: seed.command(
                "message.thumb", {"thumbed": True}, {"message_id": seed.archives[20 + index]},
                {"thumb_revision": 0}, actor="reader"))
            aside, archived = measure("archive", lambda: seed.archive(seed.open[index]))
            shipped = seed.returns[index]
            position = seed.view("stack_positions", {**target, "message_ids": [shipped]})["items"][0]["stack_position"]
            returned = not position["below"]
            rearchive, renewed = measure("re-archive", lambda: seed.archive(shipped, 1, returned=returned))
            if renewed["changed"] != returned:
                raise ValueError("The re-archive did not agree with the shipped dossier’s position")
            edit, edited = measure("edit", lambda: seed.command(
                "message.edit", {"body": reply_passages.prefix({"reason": reason, "reason_format": 2}) + "Corrected words"},
                {"message_id": seed.edits[index]}, {"message_revision": 1}, actor="worker"))
            if not thumbed.get("changed") or not archived.get("changed") or not edited.get("unread_again"):
                raise ValueError("A measured thumb, archive or acknowledged reply edit did not exercise the intended effect")
            readings.append(dict(post=post, thumb=thumb, archive=aside, rearchive=rearchive, edit=edit))
    return seed.store, seed.instance, seed.binding, {"archive_topic": ARCHIVE_TOPIC,
            "archived_dossiers": ARCHIVED_DOSSIERS, "archive_sources": ARCHIVE_SOURCES,
            "archive_topic_sources": ARCHIVE_TOPIC_SOURCES, "writes": readings}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("fixture", type=Path, nargs="?", help="Explicit directory for a fixture another tool will use")
    parser.add_argument("--quick", action="store_true", help="Exercise the fixture without recording a release reading")
    parser.add_argument("--seed-only", action="store_true")
    parser.add_argument("--archive-writes", action="store_true")
    parser.add_argument("--routine", action="store_true", help="Seed the routine landing board")
    parser.add_argument("--copy-from", type=Path, help="Copy a pristine seed into a new fixture directory")
    args = parser.parse_args()
    if args.archive_writes and (args.routine or args.seed_only or args.copy_from):
        parser.error("--archive-writes serves a separate disposable fixture")
    if args.copy_from is not None and not (args.seed_only and args.routine):
        parser.error("--copy-from requires --seed-only and --routine")
    checkout = args.checkout.resolve(strict=True)
    sys.path[:0] = [str(checkout), str(HARNESS / "tests")]
    if args.fixture is not None:
        return run_fixture(checkout, args.fixture.resolve(), args)
    if args.seed_only:
        parser.error("--seed-only requires a fixture directory for the caller to use")
    from aim_next import host_work
    with host_work.test_environment() as (env, _), \
            TemporaryDirectory(prefix="release-speed-fixture-", dir=env["TMPDIR"]) as scratch:
        return run_fixture(checkout, Path(scratch) / "fixture", args)


def run_fixture(checkout, root, args):
    from aim_next import store as core
    from fixtures.scale_1250 import Seed, copy_seed, open_seed
    from fixtures.scale_history import History, Shape, notes

    if args.archive_writes:
        store, instance, binding, fixture = archive_fixture(root)
        return serve(checkout, root, store, instance, binding, fixture)

    shape = (Shape(messages=318, notebooks=50, topics=12, target_messages=93) if args.quick
             else Shape(messages=29998, target_messages=6233))
    stars, pages = (25, 30) if args.quick else STARS

    class SpeedHistory(History):
        target_topic = "t-00000000000000000000000000000281"
        target_last = True

        def star_roots(self):
            return [row["id"] for row in self.ledger if row["reply_to"] is None and row["id"] != self.resident]

        def populate(self):
            super().populate()
            self.history(MEDIUM_TOPIC, 81 if args.quick else 1457)
            self.medium = self.post(MEDIUM_TOPIC, "Speed fixture comparison destination")
            self.resident = self.post(self.target_topic, "Speed fixture resident dossier")
            self.link = self.post(self.target_topic, f"[Open the comparison topic](?topic={MEDIUM_TOPIC})")
            roots = self.star_roots()
            # Spread the stars over the whole outline, including the busy topic's latest root.
            for n in range(stars - 1):
                self.command("message.star", {"starred": True},
                             {"message_id": roots[n * len(roots) // (stars - 1)]}, {"star_revision": 0}, actor="reader")
            self.command("message.star", {"starred": True}, {"message_id": self.resident},
                         {"star_revision": 0}, actor="reader")
            for n in range(pages):
                self.command("memory.star", {"starred": True}, {"item_id": "scale-page-%d" % n},
                             {"star_revision": 0}, actor="reader")
            self.dossiers = sum(row["reply_to"] is None for row in self.ledger)

        def summary(self):
            return {"resident": self.resident, "link": self.link, "medium": self.medium,
                    "medium_topic": MEDIUM_TOPIC, "target_topic": self.target_topic,
                    "dossiers": self.dossiers, "messages": len(self.ledger), "notebooks": shape.notebooks,
                    "topics": len({row["topic_id"] for row in self.ledger}), "stars": stars,
                    "notebook_stars": pages,
                    "large_messages": sum(row["topic_id"] == self.target_topic for row in self.ledger),
                    "medium_messages": sum(row["topic_id"] == MEDIUM_TOPIC for row in self.ledger)}

        def save(self):
            Seed.save(self, speed=self.summary(), quick=args.quick)

    class AgentSpeedHistory(SpeedHistory):
        # Pipeline pieces keep only the first 24 hex characters of a UUID.
        uuid_shift = 32
        actors = History.actors + tuple({"id": actor, "kind": "agent", "name": name} for actor, name, *_ in AGENTS)
        team = ("reader", *(actor for actor, *_ in AGENTS))
        plan = activity_plan(args.quick)

        def target_history(self):
            earlier = self.ledger[:]
            self.history_roots = [row["id"] for row in earlier if row["reply_to"] is None]
            self.notebook_additions = 0
            self.aside_dossiers = self.set_aside_dossiers()
            self.agent_topics = self.agents(earlier)
            self.probe_start = len(self.ledger)
            # Place both probe topics on the first rail page, ordered by opening.
            return super().target_history()

        def star_roots(self):
            return self.history_roots + [row["id"] for row in self.ledger[self.probe_start:]
                                         if row["reply_to"] is None and row["id"] != self.resident]

        def populate(self):
            super().populate()
            hosted_history(self, self.agent_topics, self.plan)

        def summary(self):
            summary = super().summary()
            summary["notebooks"] += self.notebook_additions
            summary["stars"] += sum(row["starred"] for row in self.aside_dossiers["cases"])
            return {**summary, "agent_activity": agent_activity(self.path, self.plan),
                    "set_aside_dossiers": self.aside_dossiers}

        def set_aside_dossiers(self):
            topic = "scale-dossier-returns"
            self.topic(topic)
            cases = []
            for starred in (False, True):
                for trigger in ("agent discussion", "cover change", "names reader", "answers reader", "unaddressed"):
                    root = self.post(topic, f"Field follow-up for a set-aside dossier: {trigger}.",
                                     actor="scale-reviewer", divergence_reason="This is a separate field handoff.")
                    reader_note = self.post(topic, "Please report the next result here.", root, actor="reader")
                    through = self.ledger[-1]["seq"]
                    target = {"message_id": root}
                    if starred:
                        self.command("message.star", {"starred": True}, target, {"star_revision": 0}, actor="reader")
                    self.command("stack.aside", {"through": through, "clear_new": True},
                                 target, {"aside_revision": 0}, actor="reader")
                    self.post(topic, "The agents compared their logs.", root, ["scale-coordinator"],
                              actor="scale-reviewer", reply_without_quote="This follows the whole field handoff.")
                    if trigger == "cover change":
                        revision = self.view("dossier_cover", target)["cover_revision"]
                        self.command("stack.cover", {"stands": "## Now\nAgent review is in progress."},
                                     target, {"cover_revision": revision}, actor="scale-reviewer")
                    elif trigger not in ("agent discussion", "cover change"):
                        recipient = {"names reader": ["reader"], "answers reader": ["scale-coordinator"],
                                     "unaddressed": []}[trigger]
                        self.post(topic, "The field result is ready to use.",
                                  reader_note if trigger == "answers reader" else root, recipient,
                                  actor="scale-researcher", reply_without_quote="This reports the result of that request.")
                        self.post(topic, "The agents filed the working copy.", root, ["scale-coordinator"],
                                  actor="scale-reviewer", reply_without_quote="This follows the whole field handoff.")
                    cases.append({"root_id": root, "starred": starred, "trigger": trigger, "through": through})
            return {"topic_id": topic, "cases": cases}

        def agents(self, earlier):
            topics = {}
            randomizer = Random(self.shape.random_seed + 1)
            for index, (actor, name, breadth, *_) in enumerate(AGENTS):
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
                if actor in ("scale-builder", "scale-researcher", "scale-scribe"):
                    self.field_outputs(topic, root, actor, name, index + 2, randomizer)
                    latest_seq[topic] = self.ledger[-1]["seq"]
                work = self.freeze_field_work(topic, root, actor) if actor == "scale-builder" else None
                # Opening, output, and Build commands are already in Core's ledger.
                with closing(core._connect(self.path)[0]) as db:
                    recorded, already_posted = db.execute(
                        "SELECT count(*),coalesce(sum(kind='message.post'),0) FROM operations WHERE actor_id=?",
                        (actor,)).fetchone()
                commands = self.plan[actor]["commands"] - recorded
                posts = self.plan[actor]["posts"] - already_posted
                if not 0 < posts < commands:
                    raise ValueError(f"{actor} has no room for the planned fixture activity")
                non_posts = commands - posts
                thumbs = min(non_posts * 3 // 4, len(earlier))
                posted = read = thumbed = 0
                for n in range(commands):
                    if (n + 1) * posts // commands > posted:
                        destination = work_topics[posted // 4 % breadth]
                        body = notes(randomizer, (1, 2, 4)[posted % 3])
                        if posted % 4 == 0:
                            parents[destination] = self.post(
                                destination, body, actor=actor,
                                divergence_reason="This note starts a separate field observation.")
                        else:
                            self.post(destination, body, parents[destination], actor=actor,
                                      reply_without_quote="This update follows the whole field note.")
                        latest_seq[destination] = self.ledger[-1]["seq"]
                        posted += 1
                    elif (read + 1) * thumbs // non_posts > thumbed:
                        row = earlier[thumbed * len(earlier) // thumbs]
                        self.command("message.thumb", {"thumbed": True}, {"message_id": row["id"]},
                                     {"thumb_revision": 0}, actor=actor)
                        read += 1
                        thumbed += 1
                    else:
                        row = brief if read == 0 and index % 2 else earlier[read * len(earlier) // non_posts]
                        self.command("topic.read_through", {"seq": row["seq"]},
                                     {"topic_id": row["topic_id"]}, actor=actor)
                        read += 1
                if work is not None:
                    self.ship_field_work(topic, *work)
                topics[actor] = tuple(latest_seq.items())
            return topics

        def field_outputs(self, topic, root, actor, name, pages, randomizer):
            if actor != "scale-builder":
                target = {"topic_id": topic}
                revision = self.view("topic", target)["topic"]["version"]
                self.command("participation.set", {"actor_id": actor, "present": True}, target,
                             {"topic_revision": revision})
            attachment = self.attach_field_log(actor) if actor != "scale-scribe" else []
            result = self.post(topic, f"{name} recorded the signed field summary.", root, actor=actor,
                               reply_without_quote="The summary records the whole field note.", attachments=attachment)
            target = {"message_id": root}
            revision = self.view("dossier_cover", target)["cover_revision"]
            self.command("stack.cover", {"nature": "Tracking", "stands": "## Now\nField summary recorded",
                                         "payload": {"text": "Field summary", "message_id": result}},
                         target, {"cover_revision": revision}, actor=actor)
            for page in range(pages):
                self.command("memory.create", {"title": f"{name} notes {page + 1}", "body": notes(randomizer, 4),
                                               "attachments": attachment, "references": []},
                             {"item_id": f"{actor}-page-{page}", "owner_scope": {"kind": "topic", "id": topic}},
                             {"item_revision": 0}, actor=actor)
            self.notebook_additions += pages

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

        def freeze_field_work(self, topic, root, actor):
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
            return piece, numbers, head

        def ship_field_work(self, topic, piece, numbers, head):
            release = self.command("pipeline.combine", {"piece_ids": [piece], "topic_id": topic, "commit_sha": head},
                                   {"workspace_id": "w"})
            live = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
            receipt = self.store.record_release({"release": release["release_number"], "commit": head,
                                                 "deployed_at": live, "items": numbers, "source": "deploy"})
            if not receipt["recorded"]:
                raise AssertionError(receipt)

    if args.copy_from is not None:
        copy_seed(args.copy_from, root, keep_ledger=True)
    elif not root.exists():
        history = SpeedHistory if args.routine else AgentSpeedHistory
        history(root, shape)
    store, ledger = open_seed(root)
    fixture = ledger["speed"]
    if args.routine:
        appropriate_history = "agent_activity" not in fixture and "set_aside_dossiers" not in fixture
    else:
        appropriate_history = fixture.get("agent_activity") == AgentSpeedHistory.plan and fixture.get("set_aside_dossiers")
    if not appropriate_history or ledger.get("quick") != args.quick or (not args.quick and
            (fixture["messages"] < 30000 or fixture["dossiers"] < 7085 or fixture["notebooks"] < 14800)):
        raise ValueError("The speed fixture does not match the requested history")
    if args.seed_only:
        print(json.dumps(fixture), flush=True)
        return

    return serve(checkout, root, store, ledger["instance_id"], ledger["binding"], fixture)


def serve(checkout, root, store, instance, binding, fixture):
    from aim_next import Store
    from aim_next.server import create_server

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
