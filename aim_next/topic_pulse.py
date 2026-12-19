from __future__ import annotations

"""The latest shared topic summary, separate from messages, waits and activity."""

import json
from itertools import islice
from shlex import quote

from . import delivery, pulse_cadence
from .agent_tldr import headline_has_sentence_break
from .contract import LIMITS, Refusal, _identifier, _json, _revision
from .cover_echo import cover_next_step, cover_step_words
from .dossier_feed import OPEN_LIST_SIZE, VisibleWaitDossiers, dossier_openings, lone_notice_roots, page_roots
from .health import HEALTH_ACTOR
from .message_edit import held_refusal, is_held, withheld
from .outside_agents import record_for as outside_record
from .source_item_covers import project, sources_by_root, wait_reference
from .stacks import StackRoots, VISIBLE_STACK_PARENT, current_acts
from .topic_pins import _reply_counts
from .whispers import VISIBLE


PULSE_UP = [
    "CREATE TABLE topic_pulses (topic_id TEXT NOT NULL REFERENCES topics(id), "
    "revision INTEGER NOT NULL CHECK(revision>0), headline TEXT NOT NULL, moves TEXT NOT NULL, "
    "writer_id TEXT NOT NULL REFERENCES actors(id), written_ms INTEGER NOT NULL, operation_id TEXT NOT NULL, "
    "PRIMARY KEY(topic_id,revision), UNIQUE(writer_id,operation_id)) WITHOUT ROWID",
    "CREATE TRIGGER immutable_topic_pulse_update BEFORE UPDATE ON topic_pulses "
    "BEGIN SELECT RAISE(ABORT,'immutable topic pulse'); END",
    "CREATE TRIGGER immutable_topic_pulse_delete BEFORE DELETE ON topic_pulses "
    "BEGIN SELECT RAISE(ABORT,'immutable topic pulse'); END",
    # SQLite REPLACE need not fire a delete trigger. Guard both unique keys.
    "CREATE TRIGGER immutable_topic_pulse_replace BEFORE INSERT ON topic_pulses "
    "WHEN EXISTS (SELECT 1 FROM topic_pulses WHERE topic_id=NEW.topic_id AND revision=NEW.revision) "
    "OR EXISTS (SELECT 1 FROM topic_pulses WHERE writer_id=NEW.writer_id AND operation_id=NEW.operation_id) "
    "BEGIN SELECT RAISE(ABORT,'immutable topic pulse'); END",
]
PULSE_DOWN = ["DROP TABLE topic_pulses"]
PULSE_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM topic_pulses)"


LATEST = ("SELECT revision,headline,moves,writer_id,written_ms FROM topic_pulses "
          "WHERE topic_id=? ORDER BY revision DESC LIMIT 1")


HOUR_MS = 3_600_000
# Apply visibility before LIMIT so another pair's whispers cannot displace
# activity or change the cap flag. Return the first old row even if private
# so a reader with no recent public traffic can still stop at the cutoff.
ACTIVITY = (
    "SELECT m.sent_ms, p.id IS NULL AS birth FROM messages m INDEXED BY topic_messages "
    "LEFT JOIN messages p ON " + VISIBLE_STACK_PARENT +
    " WHERE m.topic_id=:topic AND (m.sent_ms IS NULL OR m.sent_ms<:start OR "
    "(m.sent_ms<=:now AND " + VISIBLE + " AND (m.private_to IS NULL OR m.private_to=:actor))) "
    "ORDER BY m.seq DESC LIMIT :probe")


def _activity(db, actor, topic_id, now):
    start = now - 24 * HOUR_MS
    limit = LIMITS["pulse_activity_messages"]
    buckets, births, capped = [0] * 24, [], False
    rows = db.execute(ACTIVITY, {"actor": actor, "topic": topic_id, "start": start,
                                 "now": now, "probe": limit + 1})
    for index, row in enumerate(rows):
        sent = row["sent_ms"]
        if sent is None or sent < start:
            break
        if index == limit:
            capped = True
            break
        # Equal elapsed hours across civil-time changes, including now in the last one.
        buckets[min((sent - start) // HOUR_MS, 23)] += 1
        if row["birth"]:
            births.append(sent)
    return {"start_ms": start, "end_ms": now, "buckets": buckets,
            "dossier_births_ms": sorted(births), "capped": capped}


# Follow visible activity independently of manual feed placement.
# Looking up the effective parent here lets repeated replies share one
# ancestry walk. The first appearance of each root is its latest activity.
COURSE_ACTIVITY = (
    "SELECT m.id,p.id AS parent FROM messages m INDEXED BY topic_messages "
    "LEFT JOIN messages p ON " + VISIBLE_STACK_PARENT +
    " WHERE m.topic_id=:topic AND " + VISIBLE + " ORDER BY m.seq DESC")


def _course_roots(db, actor, topic_id, roots):
    placement = VisibleWaitDossiers(db, actor, roots)
    selected, seen = [], set()
    for row in db.execute(COURSE_ACTIVITY, {"topic": topic_id, "actor": actor}):
        parent = row["parent"]
        if parent in seen:
            continue
        root = roots.root(parent) if parent else row["id"]
        if root in seen:
            continue
        seen.add(root)
        if withheld(root) or not placement.includes_root(topic_id, root):
            continue
        selected.append(root)
        if len(selected) == LIMITS["pulse_course_roots"]:
            break
    return selected


def _course(db, actor, topic, roots):
    ids = _course_roots(db, actor, topic["id"], roots)
    acts = current_acts(db, actor, ids, source_items=False, section_times=False, context={"roots": roots})
    covers = {root: act["cover"] for root, act in acts.items() if act.get("cover")}
    # Only a referenced item can meet a wait without a cover revision.
    # Skip unrelated source histories, tags and per-dossier read clocks.
    linked = {root for root, cover in covers.items()
              if any(wait_reference(wait["text"]) for wait in cover["waiting"])}
    if linked:
        for root, relations in sources_by_root(db, actor, topic["id"], linked, roots).items():
            covers[root] = project(db, actor, root, covers[root], relations=relations)

    mine, others, steps = [], [], []
    missing = 0
    for root in ids:
        source, words, waits_on = cover_next_step(covers.get(root))
        if not words:
            missing += 1
            continue
        line = {"root_id": root, "next": words, "source": source, "waits_on": waits_on}
        if source != "wait":
            steps.append(line)
        elif waits_on == actor:
            mine.append(line)
        else:
            others.append(line)
    lines = (mine + others + steps)[:LIMITS["pulse_course_lines"]]
    _, titles = dossier_openings(db, actor, topic, [line["root_id"] for line in lines], acts)
    for line in lines:
        line["title"] = titles[line["root_id"]]["title"]
    return lines, missing


TILE_LIMIT = 9


def _tile_roots(db, actor, topic, ordered, waits):
    # A lone notice keeps its position. A second one, even on another
    # Dossiers page, moves both into the group omitted by the map.
    first = ordered[:TILE_LIMIT]
    notices = lone_notice_roots(db, actor, topic, first, waits)
    if not notices:
        return first
    for start in range(TILE_LIMIT, len(ordered), OPEN_LIST_SIZE):
        if len(notices) > 1 and start - len(notices) >= TILE_LIMIT:
            break
        notices.update(lone_notice_roots(db, actor, topic, ordered[start:start + OPEN_LIST_SIZE], waits))
    if len(notices) == 1:
        return first
    return list(islice((root for root in ordered if root not in notices), TILE_LIMIT))


def _latest(db, topic_id):
    return db.execute(LATEST, (topic_id,)).fetchone()


def _refresh(db, topic_id, revision):
    row = db.execute("SELECT value FROM metadata WHERE key=?", ("pulse_request:" + topic_id,)).fetchone()
    mark = json.loads(row[0]) if row else None
    pending = mark is not None and mark["observed_revision"] == revision
    return {"pending": pending, "requested_ms": mark["requested_ms"] if pending else None}


def _line(value, name, limit):
    if (not isinstance(value, str) or len(value) > limit or not value.strip()
            or value.splitlines() != [value] or "\x00" in value):
        raise Refusal("INVALID_ARGUMENT", f"Use one nonempty line of up to {limit} characters for the {name}")


def _words(args):
    if set(args) - {"headline", "moves"}:
        raise Refusal("INVALID_ARGUMENT", "A Pulse takes only a headline and moves")
    headline, moves = args.get("headline"), args.get("moves", [])
    _line(headline, "headline", LIMITS["pulse_headline_chars"])
    if headline_has_sentence_break(headline):
        raise Refusal("INVALID_ARGUMENT", "Use one sentence for the Pulse headline")
    if not isinstance(moves, list) or len(moves) > LIMITS["pulse_moves"]:
        raise Refusal("INVALID_ARGUMENT", "Give a list of up to three Pulse moves")
    for move in moves:
        if not isinstance(move, dict) or set(move) != {"root_id", "words"}:
            raise Refusal("INVALID_ARGUMENT", "Each move needs a dossier root and words")
        _identifier(move["root_id"], "root_id")
        _line(move["words"], "move", LIMITS["pulse_move_chars"])
    return headline, moves


class TopicPulse:
    def _pulse_recipient(self, db, topic, current):
        for recipient in (current["writer_id"] if current else None, topic["coordinator_id"]):
            if not recipient or outside_record(db, recipient):
                continue
            try:
                if self._actor(db, recipient)["kind"] != "agent":
                    continue
                self._topic(db, recipient, topic["id"])
            except Refusal as error:
                if error.code not in ("INVALID_ACTOR", "FORBIDDEN"):
                    raise
                continue
            return recipient
        raise Refusal("PULSE_NO_RECIPIENT", "No writer or coordinator can update this Wheelhouse right now.")

    def _command_topic_pulse_cadence(self, db, actor, envelope):
        args = envelope["args"]
        if (set(envelope["target"]) != {"topic_id"} or set(args) != {"cadence"} or
                args["cadence"] not in ("hand", "after_activity", "morning")):
            raise Refusal("INVALID_ARGUMENT", "Choose a Wheelhouse schedule for one topic.")
        topic_id = envelope["target"]["topic_id"]
        topic = self._topic(db, actor, topic_id, manage=True)
        self._refuse_if_closed(db, actor, topic["workspace_id"])
        if topic["archived"] or topic["replaced_by"] is not None:
            raise Refusal("PULSE_TOPIC_UNAVAILABLE", "Choose an open topic for the Wheelhouse schedule.")
        result = pulse_cadence.configure(db, topic_id, args["cadence"], envelope["expected"],
                                        _latest(db, topic_id), delivery._now_ms())
        if not result["changed"]:
            return result, []
        self._change(db, "topic", topic_id, "topic_pulse_cadence", topic_id, result["revision"])
        return result, [{"kind": "topic_pulse_cadence", "id": topic_id, "version": result["revision"]}]

    def _command_topic_pulse_refresh(self, db, actor, envelope):
        if set(envelope["target"]) != {"topic_id"} or envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Choose one topic for the Wheelhouse update")
        topic = self._topic(db, actor, envelope["target"]["topic_id"])
        return self._request_pulse_refresh(db, actor, topic, envelope["expected"])

    def _request_pulse_refresh(self, db, requester, topic, expected=None):
        """The reader and the Theseus heartbeat share one request per stored revision."""
        self._refuse_if_closed(db, requester, topic["workspace_id"])
        if topic["archived"] or topic["replaced_by"] is not None:
            raise Refusal("PULSE_TOPIC_UNAVAILABLE", "Choose an open topic for the Wheelhouse update")
        topic_id = topic["id"]
        current = _latest(db, topic_id)
        revision = current["revision"] if current else 0
        if expected and "pulse_revision" in expected:
            _revision(expected, "pulse_revision", revision)
        refresh = _refresh(db, topic_id, revision)
        result = {"topic_id": topic_id, "revision": revision, "refresh": refresh, "requested": False}
        if refresh["pending"]:
            return result, []

        recipient = self._pulse_recipient(db, topic, current)
        if not self._health_author(db):
            raise Refusal("PULSE_NOTICE_UNAVAILABLE", "Theseus couldn’t send the Wheelhouse update request.")
        name = "Theseus" if requester == HEALTH_ACTOR else self._actor(db, requester)["name"]
        body = (f"{name} asked for a Wheelhouse update. Read the topic and write the new summary with "
                f"`aim-next pulse {quote(topic_id)} --expected {revision} --headline \"Your summary\"`. "
                "Include the current moves. Only changed words or moves clear the waiting dots.")
        notice, _ = self._publish(db, HEALTH_ACTOR, f"pulse-refresh:{topic_id}:{revision}", topic_id,
                                  {"body": body, "attachments": [], "quotes": [],
                                   "addressees": [recipient], "whisper": True},
                                  topic=topic, record_only=True, private_agent_notice=True)
        now = delivery._now_ms()
        mark = {"observed_revision": revision, "message_id": notice["message_id"],
                "requester_id": requester, "requested_ms": now}
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                   ("pulse_request:" + topic_id, _json(mark)))
        # The topic learns only that the dots changed. The private message and
        # its delivery remain in the recipient's scope.
        self._change(db, "topic", topic_id, "topic_pulse_refresh", topic_id, revision + 1)
        return dict(result, requested=True, refresh={"pending": True, "requested_ms": now}), [
            {"kind": "topic_pulse_refresh", "id": topic_id, "version": revision + 1}]

    def _pulse_tiles(self, db, actor, topic):
        # Reuse the reader's open order, without the closed stars retained
        # in the rail. Only the selected roots need member counts and times.
        ordered = []
        page_roots(db, actor, topic, binding=self.binding, collect_open=ordered)
        if len(ordered) > 1:
            waits = self._dossier_wait_kinds(db, actor, topic["id"])
            ordered = _tile_roots(db, actor, topic["id"], ordered, waits)
        ids = [root for root in ordered if not withheld(root)]
        counts = _reply_counts(db, actor, [{"id": root} for root in ids], {})
        acts = current_acts(db, actor, ids, source_items=False, section_times=False)
        return [{"root_id": root, "replies": counts[root]["replies"], "last_ms": counts[root]["last_ms"],
                 "now": cover_step_words(acts.get(root, {}).get("cover") or {}).get("now")}
                for root in ids]

    def _pulse_root(self, db, actor, topic, roots, root):
        message, _ = self._acted_message(db, actor, {"message_id": root}, topic=topic)
        if message["private_to"] is not None:
            raise Refusal("FORBIDDEN", "No permission for this message")
        if roots.root(root) != root:
            raise Refusal("INVALID_ARGUMENT", "Each move must point to a dossier opening in this topic")

    def _command_topic_pulse(self, db, actor, envelope):
        if self._actor_kind(db, actor) != "agent" or "for_actor" in envelope:
            raise Refusal("FORBIDDEN", "Only an agent writing as itself can write a Pulse")
        target = envelope["target"]
        if set(target) != {"topic_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name one topic for the Pulse")
        topic = self._topic(db, actor, target["topic_id"])
        self._refuse_if_closed(db, actor, topic["workspace_id"])
        if topic["archived"] or topic["replaced_by"] is not None:
            raise Refusal("PULSE_TOPIC_UNAVAILABLE", "Choose an open topic for the Pulse")
        topic_id = topic["id"]
        current = _latest(db, topic_id)
        revision = current["revision"] if current else 0
        _revision(envelope["expected"], "pulse_revision", revision)
        headline, moves = _words(envelope["args"])
        roots = StackRoots(db, actor)
        now = delivery._now_ms()
        for move in moves:
            root = move["root_id"]
            self._pulse_root(db, actor, topic, roots, root)
            if is_held(db, root, now):
                raise held_refusal(root)
        encoded = _json(moves)
        if current and (headline, encoded) == (current["headline"], current["moves"]):
            return {"topic_id": topic_id, "revision": revision, "changed": False,
                    "writer_id": current["writer_id"], "written_ms": current["written_ms"]}, []
        revision += 1
        db.execute("INSERT INTO topic_pulses(topic_id,revision,headline,moves,writer_id,written_ms,operation_id) "
                   "VALUES (?,?,?,?,?,?,?)", (topic_id, revision, headline, encoded, actor, now, envelope["operation_id"]))
        pulse_cadence.written(db, topic_id, now)
        self._change(db, "topic", topic_id, "topic_pulse", topic_id, revision)
        return {"topic_id": topic_id, "revision": revision, "changed": True, "writer_id": actor, "written_ms": now}, [
            {"kind": "topic_pulse", "id": topic_id, "version": revision}]

    def _view_topic_pulse(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        row = _latest(db, topic["id"])
        pulse = None
        roots = StackRoots(db, actor)
        if row:
            pulse = dict(row)
            pulse["moves"] = []
            for move in json.loads(row["moves"]):
                # A join, unsend or transfer can invalidate an old reference.
                try:
                    self._pulse_root(db, actor, topic, roots, move["root_id"])
                except Refusal as error:
                    if error.code not in ("FORBIDDEN", "INVALID_ARGUMENT", "STACK_CHANGED"):
                        raise
                    continue
                pulse["moves"].append(move)
        _, asks = self._waits_by_topic(db, [topic["id"]], reader=actor)[topic["id"]]
        course, missing = _course(db, actor, topic, roots)
        revision = row["revision"] if row else 0
        return {"instance_id": self.instance_id, "topic_id": topic["id"], "pulse": pulse,
                "refresh": _refresh(db, topic["id"], revision),
                "heartbeat": pulse_cadence.project(self, db, topic, actor, row),
                "course": course, "course_missing": missing,
                "tiles": self._pulse_tiles(db, actor, topic),
                "activity": _activity(db, actor, topic["id"], delivery._now_ms()),
                "asks": [ask for ask in asks if ask["actor_id"] == actor],
                "relevant_versions": {"topic_pulse": revision}}
