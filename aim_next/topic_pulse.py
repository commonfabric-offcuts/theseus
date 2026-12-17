from __future__ import annotations

"""The latest shared topic summary, separate from messages, waits and activity."""

import json

from .agent_tldr import headline_has_sentence_break
from .contract import LIMITS, Refusal, _identifier, _json, _revision
from .delivery import _now_ms
from .message_edit import held_refusal, is_held
from .stacks import StackRoots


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


def _latest(db, topic_id):
    return db.execute(LATEST, (topic_id,)).fetchone()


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
        now = _now_ms()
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
        self._change(db, "topic", topic_id, "topic_pulse", topic_id, revision)
        return {"topic_id": topic_id, "revision": revision, "changed": True, "writer_id": actor, "written_ms": now}, [
            {"kind": "topic_pulse", "id": topic_id, "version": revision}]

    def _view_topic_pulse(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        row = _latest(db, topic["id"])
        pulse = None
        if row:
            pulse = dict(row)
            roots = StackRoots(db, actor)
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
        return {"instance_id": self.instance_id, "topic_id": topic["id"], "pulse": pulse,
                "relevant_versions": {"topic_pulse": row["revision"] if row else 0}}
