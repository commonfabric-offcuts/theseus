from __future__ import annotations

"""The outcome Wheelhouse and its append-only summaries."""

import json

from . import delivery, pipeline_slices, pulse_cadence
from .contract import LIMITS, READABLE, Refusal
from .message_edit import mark, revision, withheld, words
from .stacks import StackRoots
from .standing_conversation import excerpt
from .topic_pulse import HOUR_MS, _activity, _course, _latest, _refresh
from .unfollow import Routes


OUTCOME_PULSE_UP = [
    "CREATE TABLE outcome_pulses (workspace_id TEXT NOT NULL REFERENCES workspaces(id), "
    "revision INTEGER NOT NULL CHECK(revision>0), headline TEXT NOT NULL, moves TEXT NOT NULL, "
    "writer_id TEXT NOT NULL REFERENCES actors(id), written_ms INTEGER NOT NULL, operation_id TEXT NOT NULL, "
    "PRIMARY KEY(workspace_id,revision), UNIQUE(writer_id,operation_id)) WITHOUT ROWID",
    "CREATE TRIGGER immutable_outcome_pulse_update BEFORE UPDATE ON outcome_pulses "
    "BEGIN SELECT RAISE(ABORT,'immutable outcome pulse'); END",
    "CREATE TRIGGER immutable_outcome_pulse_delete BEFORE DELETE ON outcome_pulses "
    "BEGIN SELECT RAISE(ABORT,'immutable outcome pulse'); END",
    # Guard both unique keys because REPLACE can bypass the delete trigger.
    "CREATE TRIGGER immutable_outcome_pulse_replace BEFORE INSERT ON outcome_pulses "
    "WHEN EXISTS (SELECT 1 FROM outcome_pulses WHERE workspace_id=NEW.workspace_id AND revision=NEW.revision) "
    "OR EXISTS (SELECT 1 FROM outcome_pulses WHERE writer_id=NEW.writer_id AND operation_id=NEW.operation_id) "
    "BEGIN SELECT RAISE(ABORT,'immutable outcome pulse'); END",
]
OUTCOME_PULSE_DOWN = ["DROP TABLE outcome_pulses"]
OUTCOME_PULSE_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM outcome_pulses)"


# One tail seek per readable topic, including topics whose newest activity
# is private and therefore absent from the shared topic summary. A tail is
# only a candidate. The activity query applies visibility before counting.
RECENT_TOPICS = (
    "SELECT t.id FROM topics t INDEXED BY workspace_topics JOIN workspaces w ON w.id=t.workspace_id "
    "WHERE t.workspace_id=:workspace AND " + READABLE +
    " AND (SELECT m.sent_ms FROM messages m INDEXED BY topic_messages WHERE m.topic_id=t.id "
    "ORDER BY m.seq DESC LIMIT 1)>=:start")


# The open topic list has a stable order independent of private activity.
# A topic's own visible messages decide which of its dossiers leads.
COURSE_TOPICS = (
    "SELECT t.id,t.workspace_id,substr(t.title,1,:chars) AS title "
    "FROM topics t INDEXED BY workspace_topic_order CROSS JOIN workspaces w ON w.id=t.workspace_id "
    "WHERE t.workspace_id=:workspace AND t.archived=0 AND (t.state='done')=0 AND t.kind='topic' "
    "AND t.replaced_by IS NULL AND " + READABLE +
    " ORDER BY t.list_position DESC,t.id DESC LIMIT :limit")


# Match Pipeline._shipped before applying the limit. The order index can
# contain years of shipped items. Seek their completion by item number
# without loading sources, descriptions, forecasts or release history.
COURSE_ITEMS = (
    "SELECT i.number,i.title,i.section FROM pipeline_items i INDEXED BY pipeline_order "
    "WHERE i.workspace_id=:workspace AND i.section=:section AND i.finished_note='' "
    "AND (:ships=0 OR NOT EXISTS (SELECT 1 FROM source_cover_releases r WHERE r.item=i.number)) "
    "AND i.number NOT IN (SELECT value FROM json_each(:tracked)) "
    "AND NOT EXISTS (SELECT 1 FROM pipeline_piece_members m CROSS JOIN pipeline_stage_entries e "
    "ON e.piece_id=m.piece_id WHERE m.workspace_id=i.workspace_id AND m.number=i.number AND e.left_outcome='done') "
    "ORDER BY i.candidate_group,i.position,i.number LIMIT :limit")


def _completed_trackers(db, workspace_id):
    # A tracking parent can finish without its own shipment. Only the
    # explicit slice graph participates, including any enclosing bundles.
    rules = pipeline_slices.read(db, workspace_id)
    if not any(rule["mode"] == "tracking" for rule in rules.values()):
        return []
    numbers = set(rules)
    for rule in rules.values():
        numbers.update(rule["children"])
    rows = db.execute("SELECT j.value,(SELECT max(release) FROM source_cover_releases WHERE item=j.value) "
                      "FROM json_each(?) j", (json.dumps(sorted(numbers)),))
    shipped = {number: {"release": release} for number, release in rows if release is not None}
    settled = pipeline_slices.resolve(rules, shipped)
    return [number for number, result in settled.items() if result.get("tracking_done")]


def _pipeline_course(db, pipeline):
    workspace_id = pipeline["workspace_id"]
    ships = pipeline["ships_in_releases"]
    tracked = _completed_trackers(db, workspace_id) if ships else []
    lines = []
    for section in ("now", "next"):
        remaining = LIMITS["pulse_course_lines"] - len(lines)
        if not remaining:
            break
        rows = db.execute(COURSE_ITEMS, {"workspace": workspace_id, "section": section, "limit": remaining,
                                         "ships": ships, "tracked": json.dumps(tracked)})
        lines.extend(dict(row) for row in rows)
    return lines


def _topic_course(db, actor, workspace_id, roots):
    topics = db.execute(COURSE_TOPICS, {"workspace": workspace_id, "actor": actor,
                                        "chars": LIMITS["topic_list_title_chars"],
                                        "limit": LIMITS["pulse_course_topics"]})
    lines, missing = [], 0
    for topic in topics:
        first, gaps = _course(db, actor, topic, roots, first_only=True)
        missing += gaps
        if first:
            lines.append(dict(first[0], topic_id=topic["id"], topic_title=topic["title"]))
            if len(lines) == LIMITS["pulse_course_lines"]:
                break
    return lines, missing


class OutcomePulse:
    def _pulse_workspace(self, db, actor, target):
        if set(target) != {"workspace_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name one outcome for the Pulse")
        workspace = self._workspace(db, actor, target["workspace_id"])
        self._refuse_if_closed(db, actor, workspace["id"])
        return workspace["id"]

    def _command_outcome_pulse(self, db, actor, envelope):
        if self._actor_kind(db, actor) != "agent" or "for_actor" in envelope:
            raise Refusal("FORBIDDEN", "Only an agent writing as itself can write a Pulse")
        workspace_id = self._pulse_workspace(db, actor, envelope["target"])
        return self._write_pulse(db, actor, envelope, workspace_id)

    def _command_outcome_pulse_refresh(self, db, actor, envelope):
        if envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Choose one outcome for the Wheelhouse update")
        workspace_id = self._pulse_workspace(db, actor, envelope["target"])
        topic = self._conversation_of(db, workspace_id)
        if not topic:
            raise Refusal("PULSE_NOTICE_UNAVAILABLE", "This outcome has no Conversation for update requests.")
        return self._request_pulse_refresh(db, actor, topic, envelope["expected"], outcome=True)

    def _command_outcome_pulse_cadence(self, db, actor, envelope):
        args = envelope["args"]
        if set(args) != {"cadence"} or args["cadence"] not in ("hand", "after_activity", "morning"):
            raise Refusal("INVALID_ARGUMENT", "Choose a Wheelhouse schedule for one outcome.")
        workspace_id = self._pulse_workspace(db, actor, envelope["target"])
        self._workspace(db, actor, workspace_id, organise=True)
        current = _latest(db, workspace_id, outcome=True)
        result = pulse_cadence.configure(db, workspace_id, args["cadence"], envelope["expected"],
                                        current, delivery._now_ms(), outcome=True)
        if not result["changed"]:
            return result, []
        self._change(db, "workspace", workspace_id, "outcome_pulse_cadence", workspace_id, result["revision"])
        return result, [{"kind": "outcome_pulse_cadence", "id": workspace_id, "version": result["revision"]}]

    def _outcome_pulse_asks(self, db, actor, workspace_id):
        # Use the current Ask indices, skipping unrelated payload and cover history.
        dossiers = self._waiting_dossiers(db, actor, workspace_id=workspace_id, asks_only=True)
        asks = []
        for dossier, (source, wait, _), confirmation in self._for_you_sources(
                db, actor, Routes(db, actor), dossiers, workspace_id):
            message_id = wait["ask_id"]
            preview = db.execute("SELECT CASE WHEN m.private_to IS NULL THEN " + words("m", chars=1024, plain=True)
                                 + " ELSE '' END AS body," + revision("m") + " AS revision FROM messages m WHERE m.id=?",
                                 (message_id,)).fetchone()
            ask = {"topic_id": dossier["topic_id"], "root_id": dossier["message_id"], "message_id": message_id,
                   "actor_id": actor, "by": source["author_id"], "since_ms": source["sent_ms"],
                   "excerpt": mark(message_id, preview["revision"], excerpt(preview["body"])),
                   "withheld": withheld(message_id)}
            # For you orders questions by the triggering sequence, which
            # remains available on older messages with no timestamp.
            asks.append((confirmation[1] if confirmation else source["seq"], ask))
        return [ask for _, ask in sorted(asks, key=lambda pair: pair[0], reverse=True)]

    def _view_outcome_pulse(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))
        workspace_id = workspace["id"]
        row = _latest(db, workspace_id, outcome=True)
        revision = row["revision"] if row else 0
        topic = self._conversation_of(db, workspace_id)
        now = delivery._now_ms()
        roots = StackRoots(db, actor)
        pipeline = self._pipeline_row(db, workspace_id)
        if pipeline and pipeline["enabled"]:
            kind, course, missing = "pipeline", _pipeline_course(db, pipeline), 0
        else:
            kind = "topics"
            course, missing = _topic_course(db, actor, workspace_id, roots)
        topics = db.execute(RECENT_TOPICS, {"actor": actor, "workspace": workspace_id, "start": now - 24 * HOUR_MS})
        return {"instance_id": self.instance_id, "workspace_id": workspace_id,
                "pulse": self._pulse_summary(db, actor, row, workspace_id, roots),
                "course_kind": kind, "course": course, "course_missing": missing,
                "refresh": _refresh(db, workspace_id, revision, outcome=True),
                "heartbeat": pulse_cadence.project(self, db, topic, actor, row, workspace=workspace),
                "activity": _activity(db, actor, (t["id"] for t in topics), now),
                "asks": self._outcome_pulse_asks(db, actor, workspace_id),
                "relevant_versions": {"outcome_pulse": revision}}
