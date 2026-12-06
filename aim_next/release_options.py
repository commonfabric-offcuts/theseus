from __future__ import annotations

"""Durable release choices and their projection on the Next release card."""

import hashlib
import json

from .contract import _json


PLAN_KEY = "pipeline.release_plan.v1:"


def read_plan(db, workspace_id):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (PLAN_KEY + workspace_id,)).fetchone()
    return json.loads(row[0]) if row else {"revision": 0, "group": None, "selected": None}


def save_plan(db, workspace_id, record):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (PLAN_KEY + workspace_id, _json(record)))


def source_snapshot(piece, members, freeze, reading, entry, offer):
    """The parts of a ready ordinary offer a plan will have to prove again."""
    if not offer or offer["status"] != "ready" or len(members) != 1:
        return None
    comparison = reading["node_comparison"]
    return {"piece_id": piece["id"], "number": members[0], "entry": entry["seq"],
            "observation": reading["observation"], "frozen_head": freeze["head_commit"],
            "carry": offer["head"], "base": offer["base"], "audit": offer["audit"],
            "comparison_expires_ms": comparison["expires_ms"],
            "node_comparison_sha256": hashlib.sha256(_json(comparison).encode()).hexdigest()}


def current_merge_gate(record, live_base):
    gate = record.get("merge_gate")
    return gate if gate and gate["base"] == live_base else None


def group_status(group, sources, live_base, now_ms, *, merge_admitted=False):
    if not group:
        return None
    if group["base_commit"] != live_base:
        return "predecessor_changed"
    if not merge_admitted and group["fallback_at_ms"] <= now_ms:
        return "fallback_time_passed"
    if any(sources.get(source["piece_id"]) != source for source in group["sources"]):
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


def release_options(work_pieces, release_piece, stage_rows, now_ms, *,
                    record=None, sources=None, live_base=None, shipped=False):
    record = record or {"revision": 0, "group": None, "selected": None}
    sources = sources or {}
    group = record["group"]
    gate = current_merge_gate(record, live_base)
    status = group_status(group, sources, live_base, now_ms, merge_admitted=bool(gate))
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
        elif any(sources.get(source["piece_id"]) != source for source in selected["sources"]):
            result = "source_changed"
        else:
            result = "merge_admitted" if gate else "ready"
        selected = dict(selected, status=result)
    options = {"revision": record["revision"], "single": None, "group": None,
               "selected": selected, "group_status": status}
    if release_piece:
        if not selected:
            return None
        if shipped:
            return dict(options, selected=dict(selected, status="shipped"))
        in_progress = (record.get("transfer") or {}).get("piece_id") == release_piece["id"]
        return dict(options, selected=dict(selected, status="release_in_progress" if in_progress else "landing_slot_taken"))
    if gate:
        return dict(options, merge_gate=gate)

    ready = next((piece for piece in work_pieces
                  if len(piece["items"]) == 1 and piece["forecast"]["path"] == "ordinary"
                  and piece["forecast"]["waiting_on"] is None), None)
    if ready is None:
        return options if group or selected else None

    duration = release_duration(stage_rows)
    single = {"items": _items(ready), "estimated_live_ms": now_ms + duration if duration is not None else None,
              "deploys_saved": 0, "blocker": None, "sources": [sources[ready["id"]]] if ready["id"] in sources else []}
    if single["sources"]:
        single["token"] = plan_token(single)
    options["single"] = single

    by_id = {piece["id"]: piece for piece in work_pieces}
    if status == "ready" and group["sources"][0]["piece_id"] == ready["id"]:
        grouped = {"items": [item for source in group["sources"] for item in _items(by_id[source["piece_id"]])],
                   "estimated_live_ms": single["estimated_live_ms"], "deploys_saved": 1,
                   "blocker": None, "sources": group["sources"], "evidence": group}
        if grouped["estimated_live_ms"] is None or grouped["estimated_live_ms"] <= group["fallback_at_ms"]:
            grouped["token"] = plan_token(grouped)
        else:
            grouped["blocker"] = "fallback_time_too_soon"
        return dict(options, group=grouped)
    companion = next((piece for piece in work_pieces
                      if piece["id"] != ready["id"] and len(piece["items"]) == 1 and not piece["held"]
                      and not (piece.get("freeze") or {}).get("judged")), None)
    if companion is not None:
        pending_approvals = [] if companion["approval"] else companion["items"]
        options["group"] = {"items": _items(ready) + _items(companion),
                            "estimated_live_ms": None, "deploys_saved": 1,
                            "blocker": "companion_approval" if pending_approvals else "combined_evidence",
                            "approval_pending_items": pending_approvals}
    return options
