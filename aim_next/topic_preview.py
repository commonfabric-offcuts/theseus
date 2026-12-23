from __future__ import annotations

"""Newest public words for a returned page of topics (960).

Topic summaries choose the message; the edit helper chooses its current words
and protects held drafts. No history or per-topic query is needed.
"""

import json
import re

from . import removal
from .message_edit import mark, revision, withheld, words


OPENING_CHARS = 180
_OPENING_MARKER = re.compile(r"^\s*(?:#{1,6}\s+|[-+*]\s+|\d+[.)]\s+)")
_TABLE_DASHES = re.compile(r":?-+:?")
# Match the renderer's ECMAScript whitespace in cells, including pasted U+FEFF.
TABLE_WHITESPACE = (" \t\n\r\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004"
                    "\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029"
                    "\u202f\u205f\u3000\ufeff")


def table_cells(line):
    """Use the page's outer and escaped pipe rules for a table row."""
    text = line.strip(TABLE_WHITESPACE).removeprefix("|")
    if text.endswith("|") and not text.endswith("\\|"):
        text = text[:-1]
    return [cell.replace("\\|", "|").strip(TABLE_WHITESPACE) for cell in re.split(r"(?<!\\)\|", text)]


def table_delimiter(line):
    return bool(line and "-" in line and all(_TABLE_DASHES.fullmatch(cell) for cell in table_cells(line)))


def next_loose_table_row(lines, index, width):
    """Read the next equal-width row of a dashless table, across at most one blank."""
    index += 1
    if index < len(lines) and not lines[index].strip(TABLE_WHITESPACE):
        index += 1
    if index >= len(lines):
        return None
    line = lines[index]
    if "|" not in line or table_delimiter(line):
        return None
    cells = table_cells(line)
    return (index, cells) if len(cells) == width else None


def opening(text, *, limit=OPENING_CHARS, first_line=False):
    """Opening prose, without quoted passages, reply prefaces or Markdown marks."""
    lines = text.splitlines()
    prose = []
    separator_index = -1
    loose_row_index = -1
    in_aligned_table = False
    for index, line in enumerate(lines):
        line = line.strip()
        if line.startswith(">") or line.lower().startswith("reply without a quote:"):
            in_aligned_table = False
            continue
        if index == separator_index:
            continue
        if "|" in line:
            if table_delimiter(line):
                continue
            cells = table_cells(line)
            loose_row = index == loose_row_index
            following = lines[index + 1] if not in_aligned_table and not loose_row and index + 1 < len(lines) else ""
            # An alignment row identifies unframed table headers and their body.
            if table_delimiter(following) and len(table_cells(following)) == len(cells):
                separator_index = index + 1
                in_aligned_table = True
            if not in_aligned_table and len(cells) >= 3 and (loose_row or not _OPENING_MARKER.match(line)):
                following_row = next_loose_table_row(lines, index, len(cells))
                if following_row is not None:
                    loose_row_index, _ = following_row
                    loose_row = True
            has_outer_bar = line.startswith("|") or (line.endswith("|") and not line.endswith("\\|"))
            if in_aligned_table or loose_row or has_outer_bar:
                line = " ".join(cells)
        else:
            in_aligned_table = False
        # A picture is not prose; a link's label is. Leave punctuation inside
        # words intact (underscores in names, for example).
        line = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", line)
        line = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", line)
        line = _OPENING_MARKER.sub("", line)
        words_on_line = " ".join(_without_marks(line).split())
        if words_on_line:
            prose.append(words_on_line)
            if first_line:
                break
    text = " ".join(prose)
    return text[:limit], len(text) > limit


def _without_marks(line):
    def prose(text, *, before_url=False):
        text = re.sub(r"[`*~]", "", text)
        # A URL starts with a word character, so the break before it is
        # not an end of line when deciding whether an underscore closes.
        pattern = r"(?<!\w)_+|_+(?=\W)" if before_url else r"(?<!\w)_+|_+(?!\w)"
        return re.sub(pattern, "", text)

    if "://" not in line:
        return prose(line)

    # query_links also uses the cover reader, which imports this module.
    from .query_links import bare_address_spans

    parts = []
    copied = 0
    for start, stop in bare_address_spans(line):
        parts.append(prose(line[copied:start], before_url=True))
        parts.append(line[start:stop])
        copied = stop
    parts.append(prose(line[copied:]))
    return "".join(parts)


def latest_by_topic(db, topic_ids):
    """One indexed batch of newest public messages, only for these returned IDs.

    Stream the cursor: only one current message body is materialized at a time,
    and the returned page contains at most 180 code points per opening.
    """
    if not topic_ids:
        return {}
    rows = db.execute(
        "SELECT s.topic_id,m.id,m.author_id,m.writer_id,a.kind AS author_kind,m.sent_ms,"
        + revision("m") + " AS revision,r.kind AS removed,"
        + "CASE WHEN r.kind='retracted' THEN '' ELSE " + words("m", plain=True) + " END AS body "
        "FROM topic_summaries s JOIN messages m ON m.id=s.latest_message_id "
        "JOIN actors a ON a.id=m.author_id LEFT JOIN message_removals r ON r.message_id=m.id "
        "WHERE s.topic_id IN (SELECT value FROM json_each(?)) AND m.private_to IS NULL AND " + removal.VISIBLE,
        (json.dumps(topic_ids),))
    latest = {}
    for row in rows:
        text, truncated = opening(row["body"])
        preview = {
            "id": row["id"], "revision": row["revision"],
            "author_id": row["author_id"], "author_kind": row["author_kind"],
            "sent_ms": row["sent_ms"],
            "opening": mark(row["id"], row["revision"], text),
            "truncated": truncated, "withheld": withheld(row["id"]),
            "removed": row["removed"] == "retracted",
        }
        if row["writer_id"] is not None and not preview["withheld"] and not preview["removed"]:
            preview["writer_id"] = row["writer_id"]
        latest[row["topic_id"]] = preview
    return latest
