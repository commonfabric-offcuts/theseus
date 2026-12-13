from __future__ import annotations

"""The most recent admission reading for an item piece."""

import json

from .contract import Refusal, _json
from .delivery import _now_ms
from .judgment import SHA
from .ordinary_landing import comparison_passed, group_member_state, offer_state, tell_offer
from .piece_freeze import relative_repo_paths
from .release_options import source_snapshot


KEY = "landing_path.v1:"
FIELDS = {"path", "refusal", "guarded_paths", "evidence_required", "blocking_waiters",
          "base_commit", "candidate_commit", "observation"}
COMPARE_FIELDS = {"base_commit", "carry_commit", "candidate_commit", "observation", "status", "reason"}
MAX_READING_BYTES = 16 * 1024
COMPARISON_LIFETIME_MS = 3 * 24 * 60 * 60 * 1000
UNCHECKED_FORECAST = {"path": "judged", "waiting_on": "landing_path"}


def forecast_wait(piece, live_base, slot_taken, now_ms, *, offer_unsent=False):
    """Estimate from the visible stage and current stored reading."""
    reading = piece.get("landing_path") or {}
    offer = piece.get("landing_offer") or {}
    stage = (piece.get("stage") or {}).get("stage_id")
    audit_hold = offer.get("reason") == "an Audit hold"
    if piece["kind"] == "release":
        if offer.get("status") == "ready":
            return {"path": "ordinary", "waiting_on": None}
        if offer.get("status") == "held":
            return {"path": "ordinary", "waiting_on": "auditor" if audit_hold else "holding_ask"}
        if (piece.get("freeze") or {}).get("judged") and stage in ("combine", "checks"):
            return {"path": "judged", "waiting_on": "hosted_evidence"}
    path = reading.get("path")
    if (path not in ("ordinary", "judged") or reading["needs_checking_again"]
            or reading["base_commit"] != live_base):
        return dict(UNCHECKED_FORECAST)
    if stage == "review" or audit_hold:
        waiting_on = "auditor"
    elif stage == "build":
        waiting_on = "build"
    elif piece["held"]:
        waiting_on = "holding_ask"
    elif path == "judged":
        waiting_on = "hosted_evidence"
    elif not piece["approval"]:
        waiting_on = "auditor"
    elif not comparison_passed(reading, now_ms):
        waiting_on = "local_comparison"
    elif offer.get("status") != "ready":
        waiting_on = "landing_offer" if offer_unsent else "auditor"
    else:
        waiting_on = "landing_slot" if slot_taken else None
    return {"path": path, "waiting_on": waiting_on}


def _observation(piece_revision, freeze, approval, release_count):
    return {"piece_revision": piece_revision, "freeze_revision": freeze["piece_revision"] if freeze else None,
            "approval": approval, "release_count": release_count}


def _reading(db, piece_id):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (KEY + piece_id,)).fetchone()
    return json.loads(row[0]) if row else None


def _shown(reading, observation):
    return dict(reading, needs_checking_again=reading["observation"] != observation) if reading else None


def _same_approval(before, current):
    return all(before[name] == current[name] for name in ("freeze_revision", "approval"))


def _release_count(db):
    # Release records are append-only. A backfill may have a lower number.
    return db.execute("SELECT count(*) FROM releases").fetchone()[0]


def _validate_reading(args):
    path, refusal = args["path"], args["refusal"]
    if path not in ("ordinary", "judged", "uncertain"):
        raise Refusal("INVALID_ARGUMENT", "A landing path is ordinary, judged or uncertain")
    if (path == "uncertain" and (not isinstance(refusal, str) or not refusal.strip())
            or path != "uncertain" and refusal is not None):
        raise Refusal("INVALID_ARGUMENT", "An uncertain landing path needs its refusal")
    commits = ("base_commit", "candidate_commit", "carry_commit") if "carry_commit" in args else ("base_commit", "candidate_commit")
    if any(not isinstance(args[key], str) or SHA.fullmatch(args[key]) is None for key in commits):
        raise Refusal("INVALID_ARGUMENT", "A landing path names full commits")
    paths, evidence, waiters = (args[key] for key in ("guarded_paths", "evidence_required", "blocking_waiters"))
    if not relative_repo_paths(paths) or len(set(paths)) != len(paths):
        raise Refusal("INVALID_ARGUMENT", "Guarded paths are unique relative repository paths")
    if not isinstance(evidence, list) or any(not isinstance(line, str) or not line.strip() for line in evidence):
        raise Refusal("INVALID_ARGUMENT", "Required evidence is a list of descriptions")
    if not isinstance(waiters, list) or any(type(n) is not int or n <= 0 or n > 9223372036854775807 for n in waiters):
        raise Refusal("INVALID_ARGUMENT", "Blocking waiters are pipeline item numbers")
    if len(set(waiters)) != len(waiters):
        raise Refusal("INVALID_ARGUMENT", "A blocking waiter is named once")
    if len(_json(args).encode("utf-8")) > MAX_READING_BYTES:
        raise Refusal("INVALID_ARGUMENT", "A landing path reading is at most 16 KiB")


class PieceLandingPaths:
    def _shown_landing_path(self, db, piece, freeze, approval, cache):
        reading = _reading(db, piece["id"])
        if reading is None:
            return None
        if "landing_path_release_count" not in cache:
            cache["landing_path_release_count"] = _release_count(db)
        current = _observation(piece["version"], freeze, approval, cache["landing_path_release_count"])
        return _shown(reading, current)

    def _landing_path_observation(self, db, piece):
        freeze = self._piece_freeze(db, piece["id"])
        return _observation(piece["version"], freeze, self._piece_approval(db, piece["id"], freeze),
                            _release_count(db))

    def _view_pipeline_landing_path(self, db, actor, args):
        piece, workspace = self._piece(db, actor, args.get("piece_id"))
        if piece["kind"] != "piece":
            raise Refusal("INVALID_ARGUMENT", "Read the landing path of an item piece")
        current = self._landing_path_observation(db, piece)
        freeze = self._piece_freeze(db, piece["id"])
        reading = _shown(_reading(db, piece["id"]), current)
        members = self._members(db, piece["id"])
        entry = self._open_entry(db, piece["id"])
        cache = {}
        offer = offer_state(self, db, workspace, piece, freeze, reading, members, entry, cache)
        group_source = source_snapshot(piece, members, freeze, reading, entry, offer)
        if offer is None and len(members) == 1:
            member = group_member_state(self, db, workspace, piece, freeze, reading, members, entry, cache)
            group_source = source_snapshot(piece, members, freeze, reading, entry, member)
            if member and member["status"] == "held":
                offer = member
        return {"instance_id": self.instance_id, "workspace_id": workspace["id"], "piece_id": piece["id"],
                "observation": current, "freeze": freeze, "landing_path": reading,
                "release_group_source": group_source,
                "offer": {key: value for key, value in offer.items() if key != "key"} if offer else None}

    def _command_pipeline_landing_path_record(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"piece_id"} or set(args) - {"carry_commit"} != FIELDS:
            raise Refusal("INVALID_ARGUMENT", "A landing path recording needs its piece, reading and observation")
        piece, workspace = self._piece_source_writer(db, actor, target["piece_id"], "landing path",
                                                    "Record the landing path of an item piece")
        self._check_revision(envelope, "piece_revision", piece["version"])
        self._moving_entry(db, piece)
        current = self._landing_path_observation(db, piece)
        # Compare the JSON shapes too. False and 0 must not match revisions or counts.
        if _json(args["observation"]) != _json(current):
            raise Refusal("REVISION_CONFLICT", "The landing path observation has changed", {"observation": current})
        _validate_reading(args)
        previous = _reading(db, piece["id"])
        if previous is not None and previous["by"] == actor and all(previous.get(key) == args.get(key) for key in FIELDS | {"carry_commit"}):
            return {"changed": False, "piece_id": piece["id"], "landing_path": _shown(previous, current)}, []
        reading = dict(args, by=actor, at_ms=_now_ms())
        comparison = (previous or {}).get("node_comparison")
        if comparison and _same_approval(previous["observation"], current) and (
                comparison["base_commit"] != reading["base_commit"]
                or comparison["carry_commit"] == reading.get("carry_commit")):
            reading["node_comparison"] = comparison
        return self._save_landing_path(db, piece, workspace, reading, current)

    def _command_pipeline_landing_path_compare(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"piece_id"} or set(args) != COMPARE_FIELDS:
            raise Refusal("INVALID_ARGUMENT", "A Node comparison names its piece, exact commits, observation and result")
        status, reason = args["status"], args["reason"]
        if not ((status == "passed" and reason is None)
                or (status == "failed" and isinstance(reason, str) and reason.strip()
                    and len(reason.encode("utf-8")) <= 4096)):
            raise Refusal("INVALID_ARGUMENT", "A failed Node comparison needs its reason")
        piece, workspace = self._piece_source_writer(db, actor, target["piece_id"], "Node comparison",
                                                    "Compare the Node suite for an item piece")
        self._check_revision(envelope, "piece_revision", piece["version"])
        self._moving_entry(db, piece)
        current = self._landing_path_observation(db, piece)
        previous = _reading(db, piece["id"])
        if (not previous or previous["path"] != "ordinary" or current["approval"] is None
                or _json(args["observation"]) != _json(current) or previous["observation"] != current
                or any(not isinstance(args[key], str) or args[key] != previous.get(key)
                       for key in ("base_commit", "carry_commit", "candidate_commit"))):
            raise Refusal("REVISION_CONFLICT", "Compare the approved head against its current ordinary landing path",
                          {"observation": current})
        at = _now_ms()
        comparison = {key: args[key] for key in ("base_commit", "carry_commit", "status", "reason")}
        comparison.update(by=actor, at_ms=at, expires_ms=at + COMPARISON_LIFETIME_MS)
        reading = dict(previous, node_comparison=comparison)
        return self._save_landing_path(db, piece, workspace, reading, current)

    def _save_landing_path(self, db, piece, workspace, reading, current):
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                   (KEY + piece["id"], _json(reading)))
        revision = self._bump(db, workspace["id"], piece["id"])
        return {"changed": True, "piece_id": piece["id"], "landing_path": _shown(reading, current),
                "pipeline_revision": revision}, []

    def _command_pipeline_landing_path_offer(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"piece_id"} or set(args) != {"base_commit", "carry_commit", "audit", "argv"}:
            raise Refusal("INVALID_ARGUMENT", "Offer the command for one exact ordinary carry")
        piece, workspace = self._piece_source_writer(db, actor, target["piece_id"], "landing offer",
                                                    "Offer the landing of one item piece")
        self._check_revision(envelope, "piece_revision", piece["version"])
        freeze = self._piece_freeze(db, piece["id"])
        observation = self._landing_path_observation(db, piece)
        reading = _shown(_reading(db, piece["id"]), observation)
        offer = offer_state(self, db, workspace, piece, freeze, reading, self._members(db, piece["id"]),
                            self._open_entry(db, piece["id"]), {})
        if (not offer or offer["status"] != "ready" or offer["base"] != args["base_commit"]
                or offer["head"] != args["carry_commit"] or _json(offer["audit"]) != _json(args["audit"])):
            raise Refusal("REVISION_CONFLICT", "The approved ordinary landing offer has changed")
        topic = self._topic(db, actor, piece["topic_id"])
        return tell_offer(self, db, actor, topic, offer, args["argv"])
