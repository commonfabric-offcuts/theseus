from __future__ import annotations

"""Compare the next ordinary fix and a possible companion on the board."""


def _items(piece):
    return [{"number": number, "title": piece["titles"].get(str(number))}
            for number in piece["items"]]


def _release_duration(stage_rows):
    # Use the existing typical durations, and leave the estimate blank if
    # even one release stage lacks a usable reading.
    durations = [row["release"].get("ms") if row["release"] else None
                 for row in stage_rows if "release" in row]
    if durations and all(duration is not None for duration in durations):
        return sum(durations)
    return None


def release_options(work_pieces, release_piece, stage_rows, now_ms):
    if release_piece:
        return None
    ready = next((piece for piece in work_pieces
                  if len(piece["items"]) == 1 and piece["forecast"]["path"] == "ordinary"
                  and piece["forecast"]["waiting_on"] is None), None)
    if ready is None:
        return None

    duration = _release_duration(stage_rows)
    single = {"items": _items(ready), "estimated_live_ms": now_ms + duration if duration is not None else None,
              "deploys_saved": 0, "blocker": None}
    companion = next((piece for piece in work_pieces
                      if piece["id"] != ready["id"] and len(piece["items"]) == 1 and not piece["held"]
                      and not (piece.get("freeze") or {}).get("judged")), None)
    if companion is None:
        return {"single": single, "group": None}

    return {"single": single, "group": {
        "items": _items(ready) + _items(companion),
        "estimated_live_ms": None,
        "deploys_saved": 1,
        "blocker": "combined_evidence" if companion["approval"] else "companion_approval",
    }}
