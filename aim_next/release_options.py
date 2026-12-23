from __future__ import annotations

"""Durable release choices and their projection on the Next release card."""

import hashlib
import json

from .contract import _json


PLAN_KEY = "pipeline.release_plan.v1:"
MIN_GROUP_PIECES = 2
MAX_GROUP_PIECES = 8
GROUP_FALLBACK_WINDOW_MS = 3 * 24 * 60 * 60 * 1000
_SOURCE_IDENTITY_KEYS = ("piece_id", "number", "entry", "observation", "frozen_head", "carry", "base", "audit")


def read_plan(db, workspace_id):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (PLAN_KEY + workspace_id,)).fetchone()
    return json.loads(row[0]) if row else {"revision": 0, "group": None, "selected": None}


def save_plan(db, workspace_id, record):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (PLAN_KEY + workspace_id, _json(record)))


def source_snapshot(piece, members, freeze, reading, entry, offer):
    """The parts of a ready ordinary offer (or optimistic batch member) a plan will have to prove again."""
    if not offer or offer["status"] not in ("ready", "batch_ready") or len(members) != 1:
        return None
    if offer["status"] == "ready":
        comparison = reading["node_comparison"]
        expires_ms = comparison["expires_ms"]
        comparison_sha = hashlib.sha256(_json(comparison).encode()).hexdigest()
    else:
        expires_ms = None
        comparison_sha = None
    return {"piece_id": piece["id"], "number": members[0], "entry": entry["seq"],
            "observation": reading["observation"], "frozen_head": freeze["head_commit"],
            "carry": offer["head"], "base": offer["base"], "audit": offer["audit"],
            "comparison_expires_ms": expires_ms,
            "node_comparison_sha256": comparison_sha}


def group_source_matches(recorded, current):
    if current is None:
        return False
    if recorded.get("node_comparison_sha256") is not None:
        return current == recorded
    return all(current.get(key) == recorded.get(key) for key in _SOURCE_IDENTITY_KEYS)


def current_merge_gate(record, live_base):
    gate = record.get("merge_gate")
    return gate if gate and gate["base"] == live_base else None


def current_landing_gate(record, live_base):
    gate = record.get("landing_gate")
    return gate if gate and gate["base"] == live_base else None


def group_status(group, sources, live_base, now_ms, *, merge_admitted=False):
    if not group:
        return None
    if group["base_commit"] != live_base:
        return "predecessor_changed"
    if not merge_admitted and group["fallback_at_ms"] <= now_ms:
        return "fallback_time_passed"
    if any(not group_source_matches(source, sources.get(source["piece_id"])) for source in group["sources"]):
        return "source_changed"
    return "ready"


def _items(piece):
    return [{"number": number, "title": piece["titles"].get(str(number))}
            for number in piece["items"]]


def release_duration(stage_rows):
    # Use the existing typical durations, and leave the estimate blank if
    # even one release stage lacks a usable reading.
    durations = [row["release"].get("ms") if row["release"] else None
                 for row in stage_rows if "release" in row]
    if durations and all(duration is not None for duration in durations):
        return sum(durations)
    return None


def plan_token(option):
    # The estimate moves as time passes. Identity follows the bound source
    # evidence and candidate instead, so a stable offer stays selectable.
    binding = {key: value for key, value in option.items()
               if key not in {"estimated_live_ms", "items"}}
    return hashlib.sha256(_json(binding).encode()).hexdigest()


def _batch_ready_piece(piece, group_sources):
    if not piece["approval"] or piece["forecast"]["path"] != "ordinary":
        return False
    if (piece.get("landing_offer") or {}).get("status") == "held":
        return False
    if piece["forecast"]["waiting_on"] not in (None, "local_comparison", "landing_offer", "landing_slot"):
        return False
    if group_sources is not None:
        return piece["id"] in group_sources
    return True


def release_options(work_pieces, release_piece, stage_rows, now_ms, *,
                    record=None, sources=None, group_sources=None, live_base=None, shipped=False, express_current=False):
    record = record or {"revision": 0, "group": None, "selected": None}
    sources = sources or {}
    active_group_sources = sources if group_sources is None else group_sources
    group = record["group"]
    gate = current_merge_gate(record, live_base)
    status = group_status(group, active_group_sources, live_base, now_ms, merge_admitted=bool(gate))
    selected = record["selected"]
    if selected and not release_piece:
        if shipped:
            result = "shipped"
        elif selected["base_commit"] != live_base:
            result = "predecessor_changed"
        elif selected["option"] == "group" and selected["group"] != group:
            result = "group_changed"
        elif selected["option"] == "group" and status != "ready":
            result = status
        elif (any(not group_source_matches(source, active_group_sources.get(source["piece_id"])) for source in selected["sources"])
              if selected["option"] == "group"
              else any(sources.get(source["piece_id"]) != source for source in selected["sources"])):
            result = "source_changed"
        else:
            result = "merge_admitted" if gate else "ready"
        selected = dict(selected, status=result)
    options = {"revision": record["revision"], "single": None, "group": None,
               "selected": selected, "group_status": status}
    landing = current_landing_gate(record, live_base)
    mark = record.get("express")
    if mark:
        target = next((p for p in work_pieces if express_current and p["id"] == mark["piece_id"]), None)
        state = "current" if target else "stale"
        if (release_piece or landing or {}).get("express") == mark:
            state = "release_in_progress"
        elif target and (release_piece or gate or landing):
            state = "queued"
        options["express"] = dict(mark, status=state)
        if state == "current":
            duration = release_duration(stage_rows)
            options.update(selected=None, group_status=None, single={
                "items": _items(target), "estimated_live_ms": now_ms + duration if duration is not None else None,
                "deploys_saved": 0, "blocker": target["forecast"]["waiting_on"],
                "sources": [sources[target["id"]]] if target["id"] in sources else []})
            return options
    if release_piece:
        if not selected:
            return options if mark or record["revision"] else None
        if shipped:
            return dict(options, selected=dict(selected, status="shipped"))
        in_progress = (record.get("transfer") or {}).get("piece_id") == release_piece["id"]
        return dict(options, selected=dict(selected, status="release_in_progress" if in_progress else "landing_slot_taken"))
    if landing:
        return dict(options, landing_gate=landing, selected=None, group_status=None)
    if gate:
        return dict(options, merge_gate=gate)

    ready = next((piece for piece in work_pieces
                  if len(piece["items"]) == 1 and piece["forecast"]["path"] == "ordinary"
                  and piece["forecast"]["waiting_on"] is None), None)
    duration = release_duration(stage_rows)
    estimated = now_ms + duration if duration is not None else None
    if ready is not None:
        single = {"items": _items(ready), "estimated_live_ms": estimated,
                  "deploys_saved": 0, "blocker": None, "sources": [sources[ready["id"]]] if ready["id"] in sources else []}
        if single["sources"]:
            single["token"] = plan_token(single)
        options["single"] = single

    by_id = {piece["id"]: piece for piece in work_pieces}
    if status == "ready" and all(source["piece_id"] in by_id for source in group["sources"]):
        grouped = {"items": [item for source in group["sources"] for item in _items(by_id[source["piece_id"]])],
                   "estimated_live_ms": estimated, "deploys_saved": len(group["sources"]) - 1,
                   "blocker": None, "sources": group["sources"], "evidence": group}
        if grouped["estimated_live_ms"] is None or grouped["estimated_live_ms"] <= group["fallback_at_ms"]:
            grouped["token"] = plan_token(grouped)
        else:
            grouped["blocker"] = "fallback_time_too_soon"
        return dict(options, group=grouped)

    eligible = [piece for piece in work_pieces
                if len(piece["items"]) == 1 and not piece["held"]
                and not (piece.get("freeze") or {}).get("judged")]
    if ready is not None:
        ready_companions = [piece for piece in eligible
                            if piece["id"] != ready["id"] and _batch_ready_piece(piece, group_sources)]
        if ready_companions:
            batch = [ready, *ready_companions[:MAX_GROUP_PIECES - 1]]
        else:
            companion = next((piece for piece in eligible if piece["id"] != ready["id"]), None)
            batch = [ready, companion] if companion is not None else []
    else:
        approved_ordinary = [piece for piece in eligible if _batch_ready_piece(piece, group_sources)]
        batch = approved_ordinary[:MAX_GROUP_PIECES] if len(approved_ordinary) >= MIN_GROUP_PIECES else []
    if batch:
        pending_approvals = [number for piece in batch if not piece["approval"] for number in piece["items"]]
        options["group"] = {"items": [item for piece in batch for item in _items(piece)],
                            "estimated_live_ms": None, "deploys_saved": len(batch) - 1,
                            "blocker": "companion_approval" if pending_approvals else "combined_evidence",
                            "approval_pending_items": pending_approvals}
    if options["single"] is None and options["group"] is None:
        return options if mark or group or selected or record["revision"] else None
    return options
