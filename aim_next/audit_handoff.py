from __future__ import annotations

"""Time-bound handoff for the release pipeline's exact frozen source."""

import json
import re
from urllib.parse import urlencode

from .agent_roles import ROLE_BITS, audit_holders
from .contract import Refusal, _revision
from .delivery import _now_ms
from .health import HEALTH_ACTOR
from .message_edit import current_words, is_held, words_at
from .ordinary_landing import (
    _audit_verdict, _build_actor, audit_decision, audit_messages, independent_auditors, piece_build_lanes,
)
from .piece_freeze import AUDIT_FREEZE
from .queue_wake import _record, _save
from .releases import release_workspace_id
from .withdrawal import withdrawn


# The CLI’s Audit copy cleanup still imports this name.
_decision = audit_decision


WINDOW = "audit_window.v1:"
WAITS = "audit_handoff_waits.v1:"
HELD = "audit_handoff_held.v1:"
COVER_LINE = "audit_handoff_cover_line.v1:"
REVIEW_DEPARTURE = "audit_review_departure.v1:"
HANDOFF_MS = 10 * 60_000
NOTICE_PREFIX = "Audit handoffs: "
REQUEST_ROUND = re.compile(r"^(?:please\s+)?(?:audit|review)\s+"
                           r"(?:items?\b|(?:the|this)\s+(?:(?:exact|ordinary|guarded)\s+)*freeze\b).*?"
                           r"(?:,\s*round\s+|\bin\s+(?:ordinary\s+)?audit\s+round\s+)([0-9]+)\b", re.I)
ROUND_HEADING = re.compile(r"^(?:#{1,6}\s+)?round\s+([0-9]+)"
                           r"(?:\s*[:·—–-]\s*`?[0-9a-f]{8,40}`?)?\s*$", re.I)


def _open_pieces(db, workspace):
    return db.execute(
        "SELECT p.*,e.stage_id,e.entered_ms,e.round,e.size,e.seq AS entry_seq "
        "FROM pipeline_stage_entries e INDEXED BY open_entries "
        "JOIN pipeline_pieces p ON p.id=e.piece_id "
        "WHERE e.workspace_id=? AND e.left_ms IS NULL ORDER BY e.seq",
        (workspace,),
    ).fetchall()


def _public_messages(db, topic, author, since, intent=None):
    return db.execute(
        "SELECT m.id,m.seq,m.sent_ms,m.intent,m.addressees,m.reply_to FROM messages m INDEXED BY public_actor_writing "
        "WHERE m.topic_id=? AND m.author_id=? AND m.private_to IS NULL AND m.sent_ms>=? "
        "AND (? IS NULL OR m.intent=?) "
        "AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id AND r.kind='unsent') "
        "ORDER BY m.seq DESC LIMIT 64",
        (topic, author, since, intent, intent),
    )


def _own_lines(body):
    return [line for line in (body or "").splitlines() if line.strip() and not line.lstrip().startswith(">")]


def _names_head(lines, head):
    return any(re.search(r"(?<![0-9a-f])" + head + r"(?![0-9a-f])", line, re.I) for line in lines)


def _handoff(db, piece, author, freeze, now):
    since = min(piece["entered_ms"], freeze["at_ms"])
    for row in _public_messages(db, piece["topic_id"], author, since):
        if row["intent"] not in (None, "tell") or is_held(db, row["id"], now):
            continue
        body, revision, _ = current_words(db, row["id"], plain=True)
        if _names_head(_own_lines(body), freeze["head_commit"]):
            return row["id"], revision
    return None


def _was_auditor(db, actor, at):
    role = db.execute("SELECT role_mask FROM agent_role_versions WHERE actor_id=? AND recorded_ms<=? "
                      "ORDER BY version DESC LIMIT 1", (actor, at)).fetchone()
    return bool(role and role[0] & ROLE_BITS["audit"])


def _parent_names_head(db, piece, parent_id, authors, freeze, now):
    if not parent_id or is_held(db, parent_id, now):
        return False
    row = db.execute("SELECT author_id FROM messages m WHERE m.id=? AND m.topic_id=? AND m.private_to IS NULL "
                     "AND m.sent_ms>=? AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id "
                     "AND r.kind='unsent')", (parent_id, piece["topic_id"], min(piece["entered_ms"], freeze["at_ms"]))).fetchone()
    if not row or row["author_id"] not in authors:
        return False
    body, _, _ = current_words(db, parent_id, plain=True)
    return _names_head(_own_lines(body), freeze["head_commit"])


def _requested_rounds(body):
    rounds = set()
    for line in _own_lines(body)[:2]:
        line = line.lstrip()
        match = REQUEST_ROUND.match(line) or ROUND_HEADING.match(line)
        if match:
            rounds.add(match[1])
    return rounds


def _manual_ask(db, piece, authors, auditors, freeze, number, now):
    """Prefer one confirmed request; an unresolved older route needs its owner."""
    head = freeze["head_commit"]
    after_seq = 0
    historical_departure = None
    previous_review = db.execute(
        "SELECT seq,left_ms FROM pipeline_stage_entries WHERE piece_id=? AND stage_id='review' "
        "AND left_ms IS NOT NULL ORDER BY seq DESC LIMIT 1",
        (piece["id"],),
    ).fetchone()
    if previous_review is not None:
        departure = _record(db, REVIEW_DEPARTURE + piece["id"])
        if departure is not None and departure["entry"] == previous_review["seq"]:
            after_seq = departure["last_message_seq"]
        else:
            # Historical departures only have a wall clock. A tie needs the owner to confirm it.
            historical_departure = previous_review["left_ms"]
    current_round = str(number)
    uncertain = False
    for author in authors:
        rows = _public_messages(db, piece["topic_id"], author, freeze["at_ms"], "ask").fetchall()
        uncertain |= len(rows) == 64
        for row in rows:
            if withdrawn(db, row["id"]):
                continue
            addresses = json.loads(row["addressees"])
            currently_addressed = not auditors.isdisjoint(addresses)
            if not currently_addressed and not any(
                _was_auditor(db, actor, row["sent_ms"]) for actor in addresses
            ):
                continue
            body, revision, _ = current_words(db, row["id"], plain=True)
            lines = _own_lines(body)
            # A request can explicitly name the next round before it opens. Read
            # the original Ask so later edits do not silently reassign its round.
            original = words_at(db, row["id"], 1, plain=True)[0] if revision > 1 else body
            rounds = _requested_rounds(original)
            if rounds:
                if current_round not in rounds:
                    continue
                same_round = len(rounds) == 1
            else:
                if row["seq"] <= after_seq or (historical_departure is not None and row["sent_ms"] < historical_departure):
                    continue
                same_round = row["sent_ms"] != historical_departure
            exact = (_names_head(lines, head) or _names_head(lines, head[:8])
                     or _parent_names_head(db, piece, row["reply_to"], authors, freeze, now))
            if exact and same_round and currently_addressed and not is_held(db, row["id"], now):
                return "sent"
            uncertain = True
    return "unconfirmed" if uncertain else None


def _auto_operation(piece, freeze, round_number):
    return f"audit-handoff:{piece['id']}:{freeze['piece_revision']}:{round_number}"


def _auto_ask(db, piece, freeze, round_number, auditors):
    row = db.execute("SELECT topic_id,addressees FROM messages WHERE author_id=? AND operation_id=?",
                     (HEALTH_ACTOR, _auto_operation(piece, freeze, round_number))).fetchone()
    if row is not None:
        return ("sent" if row["topic_id"] == piece["topic_id"] and not auditors.isdisjoint(json.loads(row["addressees"]))
                else "unconfirmed")
    return None


def _verdict(db, piece, auditors, freeze, members, now, previous):
    found = {}
    for row in audit_messages(db, piece["topic_id"], auditors, freeze["at_ms"]):
        body, revision, edited = current_words(db, row["id"], plain=True)
        decision = audit_decision(body)
        if decision is None:
            continue
        status, head, round_number, numbers = decision
        if head != freeze["head_commit"] or round_number != piece["round"] or not numbers <= members:
            continue
        unresolved = numbers - found.keys()
        if not unresolved:
            continue
        if is_held(db, row["id"], now):
            if previous and previous.get("verdict") == row["id"]:
                return previous["action"], previous["since_ms"], row["id"]
            return None
        since = edited or row["sent_ms"]
        # A spelling or explanation edit does not restart this verdict's clock.
        for prior in range(revision - 1, 0, -1):
            earlier = words_at(db, row["id"], prior, plain=True)
            if earlier is None or audit_decision(earlier[0]) != decision:
                break
            since = earlier[1] or row["sent_ms"]
        for number in unresolved:
            found[number] = (status, since, row["id"])
        if members == found.keys():
            break
    holds = [(ms, msg) for status, ms, msg in found.values() if status == "hold"]
    if holds:
        since, message = max(holds)
        return "act on the Audit hold", since, message
    if members == found.keys():
        since, message = max((ms, msg) for _, ms, msg in found.values())
        return "act on the Audit approval", since, message
    return None


def day_cover_line(db, workspace_id, root, stands, limit):
    waits = list((_record(db, WAITS + workspace_id) or {}).values())
    key = COVER_LINE + root
    prior = _record(db, key)
    lines = (stands or "").split("\n")
    before = lines.copy()
    if prior in before:
        before.pop(len(before) - 1 - before[::-1].index(prior))
    existing = "\n".join(before)
    room = limit - len(existing) - bool(existing)
    shown = []
    for wait in waits[:6]:
        items = ", ".join("#" + str(n) for n in wait["items"])
        actor = db.execute("SELECT name FROM actors WHERE id=?", (wait["actor"],)).fetchone()
        name = " ".join((actor[0] if actor else wait["actor"]).split())[:80]
        shown.append(f"{items} waiting on {name} to {wait['action']}")
    projection = None
    while waits:
        parts = shown + ([f"{len(waits) - len(shown)} more"] if len(waits) > len(shown) else [])
        candidate = NOTICE_PREFIX + " · ".join(parts)
        if len(candidate) <= room:
            projection = candidate
            break
        if not shown:
            break
        shown.pop()
    if projection != prior:
        _save(db, key, projection)
    if projection:
        return existing + ("\n" if existing else "") + projection
    return existing if before != lines else stands


class AuditHandoffs:
    def _record_audit_review_departure(self, db, entry):
        if self._pipeline_row(db, entry["workspace_id"])["ships_in_releases"]:
            # The next round may get an Ask during Build. Use the last message before
            # departure, so both sides of this boundary work even in the same millisecond.
            last_message_seq = db.execute("SELECT coalesce(max(seq),0) FROM messages").fetchone()[0]
            _save(db, REVIEW_DEPARTURE + entry["piece_id"], dict(entry=entry["seq"], last_message_seq=last_message_seq))

    def _judged_work(self, db, workspace_id, pieces):
        active = []
        for piece in pieces:
            if piece["kind"] == "piece" and piece["stage_id"] == "wait":
                freeze = self._piece_freeze(db, piece["id"])
                if freeze and freeze["judged"] and self._piece_approval(db, piece["id"], freeze):
                    active.append(f"{piece['id']}:{piece['entry_seq']}:{freeze['head_commit']}")
            elif piece["kind"] == "release" and piece["stage_id"] in ("combine", "checks"):
                fact = db.execute("SELECT payload FROM pipeline_facts WHERE workspace_id=? AND kind='combine' "
                                  "AND json_extract(payload,'$.release')=? ORDER BY seq DESC LIMIT 1",
                                  (workspace_id, piece["id"])).fetchone()
                if fact:
                    for source_id in json.loads(fact["payload"])["pieces"]:
                        freeze = self._piece_freeze(db, source_id)
                        if freeze and freeze["judged"]:
                            active.append(f"{piece['id']}:{source_id}:{freeze['head_commit']}")
        return active

    def _audit_window(self, db, workspace_id, pieces=None):
        recorded = _record(db, WINDOW + workspace_id)
        if recorded is not None and recorded["open"]:
            return recorded
        if pieces is None:
            pieces = _open_pieces(db, workspace_id)
        active = self._judged_work(db, workspace_id, pieces)
        if recorded is None:
            return {"revision": 0, "open": bool(active), "inferred": True}
        if set(active) - set(recorded["paused"]):
            return dict(recorded, open=True, inferred=True)
        return recorded

    def _view_pipeline_audit_window(self, db, actor, args):
        workspace_id = self._workspace(db, actor, args["workspace_id"])["id"]
        return dict(self._audit_window(db, workspace_id), instance_id=self.instance_id, workspace_id=workspace_id)

    def _command_pipeline_audit_window_set(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"workspace_id"} or set(args) != {"open"} or type(args["open"]) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Name the release pipeline and whether its judged window is open")
        workspace = self._steerer(db, actor, target["workspace_id"])
        workspace_id = workspace["id"]
        if not self._pipeline_on(db, workspace_id)["ships_in_releases"]:
            raise Refusal("INVALID_ARGUMENT", "Only the release pipeline has a judged window")
        previous = self._audit_window(db, workspace_id)
        _revision(envelope["expected"], "audit_window_revision", previous["revision"])
        if not previous["inferred"] and args["open"] == previous["open"]:
            return dict(previous, workspace_id=workspace_id), []
        now = _now_ms()
        opened = now if args["open"] else previous.get("opened_ms")
        paused = [] if args["open"] else self._judged_work(db, workspace_id, _open_pieces(db, workspace_id))
        record = dict(revision=previous["revision"] + 1, open=args["open"], inferred=False,
                      opened_ms=opened, closed_ms=None if args["open"] else now, by=actor, at_ms=now, paused=paused)
        _save(db, WINDOW + workspace_id, record)
        self._bump(db, workspace_id, "audit-window")
        return dict(record, workspace_id=workspace_id), []

    def _waiting_ordinary_source(self, db, workspace, piece):
        entry = self._open_entry(db, piece["id"])
        if not entry or entry["stage_id"] != "wait":
            return None
        freeze = self._piece_freeze(db, piece["id"])
        if not freeze or freeze["judged"] or self._held(db, workspace["id"], "piece", piece["id"]):
            return None
        review = db.execute("SELECT seq,stage_id,round,left_outcome,left_ms FROM pipeline_stage_entries "
                            "WHERE piece_id=? AND seq<? ORDER BY seq DESC LIMIT 1",
                            (piece["id"], entry["seq"])).fetchone()
        if (not review or review["stage_id"] != "review" or review["left_outcome"] != "approved"
                or review["left_ms"] < freeze["at_ms"]):
            return None
        # With the same round and freeze a verdict could belong to the prior
        # review. The next round gives the new approval its own identity.
        if db.execute("SELECT 1 FROM pipeline_stage_entries WHERE piece_id=? AND seq<? "
                      "AND stage_id='review' AND round=? AND left_ms>=? LIMIT 1",
                      (piece["id"], review["seq"], review["round"], freeze["at_ms"])).fetchone():
            return None
        members = self._members(db, piece["id"])
        if not members:
            return None
        # A freeze for a group can include a schema slice even if the named
        # prerequisite itself has an ordinary title.
        schema = db.execute("SELECT 1 FROM pipeline_piece_members m JOIN pipeline_items i "
                            "ON i.workspace_id=m.workspace_id AND i.number=m.number "
                            "WHERE m.piece_id=? AND m.left_ms IS NULL AND instr(upper(i.title),'[SCHEMA]') LIMIT 1",
                            (piece["id"],)).fetchone()
        if schema:
            return None
        recipient = _build_actor(db, workspace) or workspace["coordinator_id"] or workspace["owner_id"]
        creator = db.execute("SELECT creator_id FROM topics WHERE id=?", (piece["topic_id"],)).fetchone()[0]
        lanes = piece_build_lanes(self._clock_state(db, piece["id"]))
        auditors = [actor for actor in independent_auditors(audit_holders(db, workspace["id"]), freeze["by"], recipient,
                                                           lane=lanes)
                    if actor != creator]
        verdict = _audit_verdict(db, piece, members, freeze, freeze["head_commit"], auditors, review, visible_at=_now_ms())
        if not verdict or verdict[0] != "ship":
            return None
        return {"piece_id": piece["id"], "freeze_revision": freeze["piece_revision"],
                "head_commit": freeze["head_commit"], "wait_entry": entry["seq"], "audit": verdict[1]}

    def _hold_ordinary_wait(self, db, workspace_id, piece):
        if not self._pipeline_row(db, workspace_id)["ships_in_releases"]:
            return
        freeze = self._piece_freeze(db, piece["id"])
        if (not freeze or not freeze["judged"]) and self._audit_window(db, workspace_id)["open"]:
            raise Refusal("JUDGED_WINDOW_OPEN", "Ordinary Review can finish now. Enter Wait after the judged window closes.")

    def _hold_audit_freeze(self, db, workspace_id, piece_id, freeze_revision):
        if self._pipeline_row(db, workspace_id)["ships_in_releases"] and self._audit_window(db, workspace_id)["open"]:
            held = _record(db, HELD + workspace_id) or {}
            held[piece_id] = freeze_revision
            _save(db, HELD + workspace_id, held)

    def _audit_round(self, db, piece):
        if piece["stage_id"] == "review":
            return piece["round"]
        return db.execute("SELECT coalesce(max(round),0)+1 FROM pipeline_stage_entries "
                          "WHERE piece_id=? AND stage_id='review'", (piece["id"],)).fetchone()[0]

    def _send_frozen_audit(self, db, workspace, piece, freeze, recipient, handoff, members, now, number):
        stage = self._stage(db, workspace["id"], "review")
        entering = piece["stage_id"] == "build"
        if stage["scope"] != "piece" or stage["gate"].get("owner"):
            raise Refusal("STAGE_GATED", "Review must be entered through the stage's gate")
        if entering:
            build = self._stage(db, workspace["id"], "build")
            if build["gate"].get("owner") or not self._gate_open(db, piece, build):
                raise Refusal("STAGE_GATED", "Build must be left through the stage's gate")
        if not self._health_author(db):
            raise Refusal("SYSTEM_AUTHOR_UNAVAILABLE", "The Theseus author is unavailable")
        topic = self._topic(db, recipient, piece["topic_id"])
        if topic["archived"] or topic["state"] in ("done", "dropped"):
            raise Refusal("TOPIC_CLOSED", "The piece's topic is closed")
        link = "?" + urlencode({"topic": topic["id"], "message": handoff[0]})
        item_words = ", ".join(str(n) for n in members)
        coordinator = workspace["coordinator_id"] or workspace["owner_id"]
        body = (f"Please Audit item {item_words}, round {number}, at `{freeze['head_commit']}` "
                f"on `{freeze['base_commit']}`. [Builder's handoff]({link}) is at revision {handoff[1]}.\n\n"
                f"Record the verdict in this dossier and Tell {freeze['by']} and {coordinator}.")
        operation = _auto_operation(piece, freeze, number)
        snapshot = {"body": body, "intent": "ask", "addressees": [recipient], "attachments": [], "quotes": []}
        self._publish(db, HEALTH_ACTOR, operation, topic["id"], snapshot, topic=topic)
        if entering:
            self._leave(db, HEALTH_ACTOR, dict(piece, seq=piece["entry_seq"], piece_id=piece["id"]), "passed", now)
            self._enter(db, HEALTH_ACTOR, piece, stage, number, piece["size"], now)
            db.execute("UPDATE pipeline_pieces SET version=version+1 WHERE id=?", (piece["id"],))
            self._bump(db, workspace["id"], piece["id"])

    def _tick_audit_handoffs(self, db, now):
        workspace_id = release_workspace_id(db)
        if workspace_id is None or self._closed(db, workspace_id):
            return
        workspace = db.execute("SELECT * FROM workspaces WHERE id=?", (workspace_id,)).fetchone()
        coordinator = workspace["coordinator_id"] or workspace["owner_id"]
        pieces = _open_pieces(db, workspace_id)
        window = self._audit_window(db, workspace_id, pieces)
        holders = audit_holders(db, workspace_id)
        build_recipient = _build_actor(db, workspace)
        old_held = _record(db, HELD + workspace_id) or {}
        old_waits = _record(db, WAITS + workspace_id) or {}
        held, waits = {}, {}
        sends = 0
        for piece in pieces:
            if piece["kind"] != "piece" or piece["stage_id"] not in ("build", "review"):
                continue
            freeze = self._piece_freeze(db, piece["id"])
            if not freeze:
                continue
            identity = piece["id"]
            members = self._members(db, identity)
            if not members:
                continue
            revision = freeze["piece_revision"]
            if piece["stage_id"] == "build":
                exact_entry = _record(db, AUDIT_FREEZE + identity)
                if exact_entry and exact_entry["revision"] == revision:
                    if exact_entry["entry"] != piece["entry_seq"]:
                        continue
                elif freeze["at_ms"] < piece["entered_ms"]:
                    continue
            closed_while_frozen = (window.get("opened_ms") is not None and window.get("closed_ms") is not None
                                   and window["opened_ms"] <= freeze["at_ms"] <= window["closed_ms"])
            due_after_close = not window["open"] and (old_held.get(identity) == revision or closed_while_frozen)
            if now - freeze["at_ms"] < HANDOFF_MS and not due_after_close:
                if window["open"]:
                    held[identity] = revision
                continue
            clock_state = self._clock_state(db, identity)
            owner = coordinator if freeze["judged"] else clock_state["lane"] or freeze["by"]
            author = coordinator if freeze["judged"] else freeze["by"]
            independent = independent_auditors(holders, freeze["by"], build_recipient,
                                               lane=piece_build_lanes(clock_state))
            # The author of a judged handoff may be the coordinator instead of the freezer.
            recipients = [actor for actor in independent if actor != author]
            recipient = next(iter(recipients), None)
            destinations = set(recipients)
            number = self._audit_round(db, piece)
            manual = _auto_ask(db, piece, freeze, number, destinations)
            if manual != "sent":
                manual = _manual_ask(db, piece, {author, coordinator, owner}, destinations,
                                     freeze, number, now) or manual
            previous = old_waits.get(identity)
            if previous and (previous.get("round"), previous.get("freeze_revision")) != (number, revision):
                previous = None
            verdict = _verdict(db, dict(piece, round=number), independent, freeze, set(members), now, previous)
            if verdict and now - verdict[1] >= HANDOFF_MS:
                waits[identity] = dict(items=members, actor=owner, action=verdict[0], since_ms=verdict[1],
                                       verdict=verdict[2], round=number, freeze_revision=revision)
            if manual == "sent" or verdict:
                continue
            if window["open"] and freeze["judged"]:
                held[identity] = revision
                continue
            if manual == "unconfirmed":
                waits[identity] = dict(items=members, actor=owner, action="confirm the existing Audit request")
                held[identity] = revision
                continue
            handoff = _handoff(db, piece, author, freeze, now)
            if not handoff or not recipient:
                action = "record the builder’s Audit handoff" if not handoff else "assign an Auditor"
                waits[identity] = dict(items=members, actor=owner, action=action)
                held[identity] = revision
                continue
            if sends >= 8:
                held[identity] = revision
                continue
            db.execute("SAVEPOINT frozen_audit")
            try:
                self._send_frozen_audit(db, workspace, piece, freeze, recipient, handoff, members, now, number)
                sends += 1
            except Refusal:
                db.execute("ROLLBACK TO frozen_audit")
                held[identity] = revision
                waits[identity] = dict(items=members, actor=owner, action="complete the Audit handoff")
            finally:
                db.execute("RELEASE frozen_audit")
        if held != old_held:
            _save(db, HELD + workspace_id, held)
        if waits != old_waits:
            _save(db, WAITS + workspace_id, waits)
        if waits != old_waits or waits:
            self._refresh_audit_waits(db, workspace)
