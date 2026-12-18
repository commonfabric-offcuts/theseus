from __future__ import annotations

"""Optional advice for newly written cover prose. Never copy the prose into a warning."""

import re
from collections import Counter

from . import visual_parts
from .cover_echo import _sections, stands_markdown


SUGGESTION = "COVER_PART_SUGGESTED"

# Mask common references before counting readings. A list's numbering is not data.
_MONTH = (r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|"
          r"Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?")
_DAY = r"(?:0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?"
_REFERENCE = re.compile(
    r"\x60[^\x60]*\x60|https?://\S+|^\s*\d+[.)]\s+|#\d+|"
    r"\b(?:item|release|build|pr|issue|revision)\s+\d+\b|\bv?\d+(?:\.\d+){2,}|"
    r"\b(?:\d{1,2}[/-]\d{1,2}[/-]\d{4}|\d{1,4}(?:[/-]\d{1,2}){2})\b|\b\d{1,2}:\d\d(?::\d\d)?\b|"
    rf"\b(?:{_MONTH}\s+{_DAY}|{_DAY}\s+{_MONTH})(?:,?\s+\d{{4}})?\b", re.I)
_READING = re.compile(r"(?<![\w.])[-+]?\d+(?:,\d{3})*(?:\.\d+)?[ \t]*"
                      r"(?:/[ \t]*(?P<scale>\d+(?:\.\d+)?)|(?P<unit>%|[a-zA-Z]+))?")
_MONTH_NUMBER = r"(?:0?[1-9]|1[0-2])"
_SHORT_DATE = rf"(?:{_MONTH_NUMBER}\s*/\s*{_DAY}|{_DAY}\s*/\s*{_MONTH_NUMBER})"
_DATE_JOIN = r"(?:,\s*(?:(?:and|or)\s+)?|(?:and|or|to|through)\s+|[–—-]\s*)"
_DATED = re.compile(rf"\b(?:on|by|since|until|as of|due|dated|dates?)\b(?:\s*:\s*|\s+){_SHORT_DATE}\b"
                    rf"(?:\s*{_DATE_JOIN}{_SHORT_DATE}\b)*", re.I)
_SCORE = re.compile(r"\b(?:scores?|scored|ratings?|rated|marks?)\b", re.I)
_DURATION = re.compile(r"((?:nano|micro|milli)?second|minute|hour|day|week|month|year|sec|min|hr)s?", re.I)
_ROW = re.compile(r"^\s*(?:[-*+]\s+)?\w[^:;|]{0,55}?(?::| [—–-])\s+\S")


def _comparison(heading, lines):
    """Read a whole Markdown section so headings and leads apply to the rows below."""
    prose = "\n".join(_REFERENCE.sub(" ", line).replace("**", "") for line in lines if line)
    if "/" in prose:
        prose = _DATED.sub(" ", prose)
    score_context = "/" in prose and (_SCORE.search(heading) or _SCORE.search(prose))
    units = Counter()
    scores = Counter()
    for match in _READING.finditer(prose):
        if scale := match["scale"]:
            # A slash pair is one reading on its own scale. Prefer a calendar
            # date for ambiguous pairs like 2/5 unless the prose names a score.
            if not score_context and re.fullmatch(_SHORT_DATE, match[0]):
                continue
            scores[scale] += 1
            if scores[scale] >= 3:
                return "chart"
            continue
        unit = match["unit"] or ""
        if duration := _DURATION.fullmatch(unit):
            unit = duration[1].casefold()
        if unit.casefold() in ("and", "or", "vs", "to", "then"):
            unit = ""
        # A series may state its shared unit only at the end.
        if unit and units[""] >= 2 and len(units) == 1:
            return "chart"
        units[unit] += 1
        if units[unit] >= 3:
            return "chart"
    rows = sum(bool(_ROW.match(row)) for row in re.split(r"[;\n]", prose))
    if rows >= 3:
        return "status-table"


def suggestion(before, value, cover):
    """Inspect changed text, but respect parts anywhere in the resulting cover."""
    fields = dict(value.get("sections", {}), stands=value["stands"])
    old = dict(before.get("sections", {}), stands=before["stands"])
    for key, text in fields.items():
        if not text or text == old.get(key):
            continue
        # A literal HTML Stands block hides prose in that field alone.
        if key == "stands" and not stands_markdown(text):
            continue
        for heading, _, lines, _ in _sections(key, text):
            part = _comparison(heading, lines)
            if not part:
                continue
            if any((cover.get(field) or {}).get("image") for field in ("payload", "hero")):
                return
            stands = fields["stands"]
            if stands and len(stands_markdown(stands)) > 1:  # Embedded chart.
                return
            if visual_parts.parts_written(fields):
                return
            title = next(p["title"] for p in visual_parts.visual_parts() if p["id"] == part)
            return {"code": SUGGESTION, "message": f"Try {title} for this comparison. See aim-next cover --parts."}
