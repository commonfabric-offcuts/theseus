from __future__ import annotations

"""Cover visual parts and bounded usage counts for their writers."""

import json
import math
import re

from .contract import Refusal, _identifier, organises
from .cover_echo import _BAR_NUMBER, _bar_table, _checks, _sections, stands_markdown


_PART_FIELDS = ("id", "title", "data_shape", "presentation", "when_to_use", "example")
_PARTS = (
    ("payload-picture", "Payload picture", "The cover payload names a message with an inline picture.",
     "A full-width picture below the payload text and link.",
     "Use it when a picture is part of the result.",
     'aim-next cover ROOT --payload "Finished map" --from MESSAGE'),
    ("hero", "Hero", "The cover names a message and its picture.",
     "A wide crop under the header. A matching payload picture appears once.",
     "Use it when the picture should orient the reader before they read.",
     "aim-next cover ROOT --hero-from MESSAGE"),
    ("timeline", "Timeline", "A When table headed Time or When, with event text in a later column. Use Next for a future row.",
     "An open timeline with a dot and time per event, and a hollow dot for Next.",
     "Use it to show what happened in order and what happens next.",
     r"aim-next cover ROOT --when $'| Time | Event |\n| --- | --- |\n| 09:00 | Checked |\n| Next | Publish |'"),
    ("chart", "Chart", "A two-column label and numeric table below a heading ending in {bars} or {bars goal=300}. Values share a unit.",
     "Horizontal bars with their values and an optional dashed goal line.",
     "Use it to compare measurements on the same scale.",
     r"aim-next cover ROOT --what $'## Cycle time {bars goal=300}\n\n| Page | Time |\n| --- | --- |\n| Reader | 217 ms |'"),
    ("status-table", "Status table", "A What table with a State column.",
     "A table with state values shown as pills.",
     "Use it when several items are in different states.",
     r"aim-next cover ROOT --what $'| Work | State |\n| --- | --- |\n| Reader | Ready |'"),
    ("checks", "Checks", "A single Markdown task list.",
     "A checklist with completion marks and a count.",
     "Use it to show what has been verified and what remains.",
     r"aim-next cover ROOT --what $'- [x] Chromium\n- [ ] WebKit'"),
    ("now-next", "Now/Next", "A Slot table with a Now or Next row and its detail.",
     "A strip of labeled rows for the current and next actions.",
     "Use it to tell the reader what is happening and what follows.",
     'aim-next cover ROOT --now "Running the checks" --next "Review the results"'),
)
_PART_IDS = tuple(part[0] for part in _PARTS)
_GOAL_HEADING = re.compile(r"[ \t]+\{bars goal=(" + _BAR_NUMBER.pattern + r")\}$")


def visual_parts():
    return [dict(zip(_PART_FIELDS, part)) for part in _PARTS]


def parts_written(sections, *, payload_image=None, hero_image=None, hero_written=False, aligned_slots=False):
    """Match authored cover blocks, excluding quoted and fenced examples."""
    used = set()
    if hero_image and hero_written:
        used.add("hero")
    if payload_image:
        digest = payload_image.get("sha256")
        same_picture = hero_image and (payload_image["id"] == hero_image["id"] or
                                       digest and digest == hero_image.get("sha256"))
        if not same_picture:
            used.add("payload-picture")
    used.update(part for part, _ in _text_parts(sections, aligned_slots=aligned_slots))
    return used


def has_rendered_now(cover):
    """A Slot strip can display work in any detail cell, even if the editor cannot update it."""
    sections = {section["key"]: section["text"] for section in cover.get("sections", ())}
    sections["stands"] = cover.get("stands")
    return any(slot == "now" for _, slot in _text_parts(sections))


def _text_parts(sections, *, aligned_slots=False):
    """Yield each visible shape and the slot name, if any, in renderer precedence order."""
    sources = [(field, text) for field, text in sections.items() if field != "stands" and text]
    if stands := sections.get("stands"):
        sources.extend(("stands", fragment) for fragment in stands_markdown(stands) if fragment)
    for field, text in sources:
        for label, bars, lines, tables in _sections(field, text, keep_fold_marker=True):
            goal = _GOAL_HEADING.search(label)
            chart = bars is not None or goal and math.isfinite(float(goal[1]))
            if not tables and _checks(lines):
                yield "checks", None
            for header, rows in tables:
                if chart and _bar_table(header, rows, allow_units=True):
                    yield "chart", None
                    chart = False
                elif header[0] == "Slot":
                    for _, row in rows:
                        slot = row[0].casefold()
                        if slot in ("now", "next") and any(row[1:]) and (not aligned_slots or len(row) == len(header)):
                            yield "now-next", slot
                elif "Step" in header and "State" in header:
                    continue
                elif field == "when" and header[0].casefold() in ("time", "when") and len(header) >= 2:
                    if any(any(row[1:]) for _, row in rows):
                        yield "timeline", None
                elif field == "what" and "State" in header:
                    state = header.index("State")
                    if any(len(row) > state and row[state] for _, row in rows):
                        yield "status-table", None


def _usage_key(workspace, writer):
    return "cover_visual_parts_v1:" + json.dumps([workspace, writer], separators=(",", ":"))


def part_counts(db, workspace, writer):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (_usage_key(workspace, writer),)).fetchone()
    stored = json.loads(row[0]) if row else {}
    return {part: stored.get(part, 0) for part in _PART_IDS}


def record_part_use(db, workspace, writer, used):
    if not used:
        return
    counts = part_counts(db, workspace, writer)
    for part in used:
        counts[part] += 1
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (_usage_key(workspace, writer), json.dumps(counts, separators=(",", ":"))))


class VisualParts:
    def _view_visual_parts(self, db, actor, args):
        result = {"instance_id": self.instance_id, "parts": visual_parts()}
        if "workspace_id" not in args:
            if "actor_id" in args:
                raise Refusal("INVALID_ARGUMENT", "A writer's visual part usage names an outcome")
            return result
        workspace = self._workspace(db, actor, args["workspace_id"])
        writer = _identifier(args.get("actor_id", actor), "actor_id")
        if writer != actor and not organises(workspace, actor):
            raise Refusal("FORBIDDEN", "Only the outcome owner or coordinator can read another writer's counts")
        result["usage"] = {"workspace_id": workspace["id"], "actor_id": writer,
                           "counts": part_counts(db, workspace["id"], writer)}
        return result
